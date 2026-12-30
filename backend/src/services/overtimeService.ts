import { overtimeRepository, OvertimeModel } from '../repositories/overtimeRepository.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { isCeoOrOwnerEmployee } from './calculationEngine.js';
import { loadBackendOvertimePolicyContext } from './overtimePolicyService.js';
import { query } from '../config/database.js';

function getDaysInDateMonth(isoDate?: string): number {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return 30;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return 30;
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

async function computeAuthoritativeOvertimeHourlyRate(params: {
  companyId: string;
  emp: any;
  date: string;
}): Promise<number> {
  const { companyId, emp, date } = params;
  const policyCtx = await loadBackendOvertimePolicyContext(
    {
      query: (sql: string, qParams?: any[]) =>
        query(
          `${sql} AND company_id = $1`,
          qParams && qParams.length > 0 ? qParams : [companyId]
        ),
    },
    emp,
    date,
    8
  );

  // Respect fixed hourly rate if explicitly configured by company/department/employee OT policy
  const fixedRate = Number(
    policyCtx.empPolicy?.customHourlyRate ??
    policyCtx.deptPolicy?.otHourlyRate ??
    (String(policyCtx.overtimePolicy?.rateType || '').toLowerCase() === 'fixed'
      ? (policyCtx.overtimePolicy?.fixedHourlyRate ?? policyCtx.overtimePolicy?.hourlyRate)
      : 0)
  );
  if (Number.isFinite(fixedRate) && fixedRate > 0) {
    return Number(fixedRate.toFixed(2));
  }

  // Resolve authoritative monthly salary (active salary structure first, else basicSalary)
  let monthlySalary = Number(emp?.basicSalary ?? emp?.basic_salary ?? 0);
  if (emp?.id) {
    try {
      const ssRes = await query<{ monthly_salary: any }>(
        `SELECT monthly_salary
           FROM public.salary_structures
          WHERE company_id = $1 AND employee_id = $2::uuid AND COALESCE(is_active, TRUE) = TRUE
          ORDER BY effective_from DESC NULLS LAST, created_at DESC
          LIMIT 1`,
        [companyId, emp.id]
      );
      const ssSal = Number(ssRes.rows[0]?.monthly_salary || 0);
      if (Number.isFinite(ssSal) && ssSal > 0) {
        monthlySalary = ssSal;
      }
    } catch {
      // Fallback to emp.basicSalary
    }
  }

  const globalPolicy = policyCtx.overtimePolicy || {};
  const divisorMode = String(
    policyCtx.deptPolicy?.divisorMode || globalPolicy.divisorMode || globalPolicy.monthlyDivisorMode || 'ACTUAL_MONTH_DAYS'
  ).toUpperCase();
  const divisorDays =
    divisorMode.includes('26') ? 26
      : divisorMode.includes('30') ? 30
        : getDaysInDateMonth(date);
  const rateHoursPerDay = Math.max(1, Number(policyCtx.rateCalculationHours) || 8);
  const multiplier = Math.max(
    0.5,
    Number(
      policyCtx.empPolicy?.multiplier ??
      policyCtx.deptPolicy?.multiplier ??
      globalPolicy.multiplier ??
      globalPolicy.otMultiplier ??
      1
    ) || 1
  );

  if (!Number.isFinite(monthlySalary) || monthlySalary <= 0) {
    return 0;
  }
  const computed = (monthlySalary / divisorDays / rateHoursPerDay) * multiplier;
  return Number(computed.toFixed(2));
}

export class OvertimeService {
  async getAllOvertime(companyId = 'company-a'): Promise<OvertimeModel[]> {
    const all = await overtimeRepository.getAllOvertime(companyId);
    return all.filter(ot => !isCeoOrOwnerEmployee({ employeeId: ot.employeeId }));
  }

  async createOvertime(data: {
    employee_id: string;
    date: string;
    hours: number;
    hourly_rate?: number;
    reason?: string;
    company_id?: string;
  }, companyId = 'company-a', options?: { allowCustomHourlyRate?: boolean }): Promise<OvertimeModel> {
    const cleanCompany = String(companyId || data.company_id || '').trim() || 'company-a';
    if (isCeoOrOwnerEmployee({ employeeId: data.employee_id })) {
      throw new Error('CEO is the company owner and is exempt from overtime calculation and records.');
    }
    const emp = await employeeRepository.getEmployeeById(data.employee_id, cleanCompany).catch(() => null);
    if (!emp) {
      throw new Error(`Employee ${data.employee_id} not found in company ${cleanCompany}.`);
    }
    if (isCeoOrOwnerEmployee(emp as any)) {
      throw new Error('CEO is the company owner and is exempt from overtime calculation and records.');
    }

    const useAdminCustomRate = Boolean(
      options?.allowCustomHourlyRate &&
      data.hourly_rate !== undefined &&
      Number.isFinite(Number(data.hourly_rate)) &&
      Number(data.hourly_rate) > 0
    );
    const resolvedHourlyRate = useAdminCustomRate
      ? Number(Number(data.hourly_rate).toFixed(2))
      : await computeAuthoritativeOvertimeHourlyRate({
          companyId: cleanCompany,
          emp,
          date: data.date,
        });

    return overtimeRepository.createOvertime({
      employeeId: data.employee_id,
      date: data.date,
      hours: data.hours,
      hourlyRate: resolvedHourlyRate,
      reason: data.reason,
    }, cleanCompany);
  }

  async approveOvertime(id: string, approverName = 'Authorized Manager', companyId = 'company-a'): Promise<OvertimeModel> {
    const approved = await overtimeRepository.approveOvertime(id, approverName, companyId);
    if (!approved) {
      throw new Error(`Overtime record ${id} not found`);
    }
    return approved;
  }
}

export const overtimeService = new OvertimeService();
