import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query } from '../config/database.js';
import { isCeoOrOwnerEmployee } from '../services/calculationEngine.js';

export interface OvertimeModel {
  id: string;
  employeeId: string;
  date: string;
  hours: number;
  approvedOtHours?: number;
  otHours?: number;
  minutes?: number;
  hourlyRate: number;
  amount: number;
  otAmount?: number;
  rateType?: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID' | string;
  payrollStatus?: string;
  isBackdatedArrear?: boolean;
  targetPayrollMonth?: number | string;
  targetPayrollYear?: number;
  reason?: string;
  approvedBy?: string;
  approvedAt?: string;
  createdAt: string;
}

export interface LoadedOvertimePolicies {
  overtimePolicy: any | null;
  departmentOtPolicies: any[];
  employeeOtPolicies: any[];
}

const APPROVED_OT_STATUSES = new Set(['approved', 'accepted', 'partially approved']);

export class OvertimeRepository {
  async getAllOvertime(companyId?: string): Promise<OvertimeModel[]> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const keys = cleanCompany !== 'company-a'
      ? [`overtime_records_data:${cleanCompany}`, `overtime_requests_data:${cleanCompany}`, 'overtime_records_data', 'overtime_requests_data']
      : ['overtime_records_data', 'overtime_requests_data'];

    // Prefer direct authoritative PostgreSQL read first
    try {
      const res = await query<{ setting_key: string; setting_val: any }>(
        `SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key = ANY($1::text[])
            AND company_id = $2`,
        [keys, cleanCompany]
      );
      const merged: OvertimeModel[] = [];
      const seen = new Set<string>();
      for (const key of keys) {
        const row = (res.rows || []).find(r => r.setting_key === key);
        if (row && Array.isArray(row.setting_val)) {
          for (const item of row.setting_val) {
            if (!item || typeof item !== 'object') continue;
            const idKey = String(item.id || `${item.employeeId}-${item.date}-${item.hours}`);
            if (!seen.has(idKey)) {
              seen.add(idKey);
              merged.push(item as OvertimeModel);
            }
          }
        }
      }
      // Direct PostgreSQL succeeded authoritatively — return immediately (even if empty)
      // instead of hanging on retired Supabase HTTP fallbacks.
      return merged;
    } catch (err: any) {
      console.warn('[OvertimeRepository] Direct PG read error in getAllOvertime:', err?.message || err);
    }

    if (isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { data } = await supabase
          .from('company_settings')
          .select('setting_val')
          .eq('company_id', cleanCompany)
          .eq('setting_key', keys[0])
          .maybeSingle();

        if (data?.setting_val && Array.isArray(data.setting_val)) {
          return data.setting_val;
        }
      } catch (err) {
        console.warn('Database error in getAllOvertime:', err);
      }
    }

    return [];
  }

  /**
   * Loads committed company-scoped Overtime Policies from PostgreSQL (`company_settings` + SQL `department_ot_policies` fallback).
   */
  async loadOvertimePolicies(companyId?: string): Promise<LoadedOvertimePolicies> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const policyKey = cleanCompany !== 'company-a' ? `overtime_policy_data:${cleanCompany}` : 'overtime_policy_data';
    const deptKey = cleanCompany !== 'company-a' ? `department_ot_policies_data:${cleanCompany}` : 'department_ot_policies_data';
    const empKey = cleanCompany !== 'company-a' ? `employee_ot_policies_data:${cleanCompany}` : 'employee_ot_policies_data';
    const queryKeys = cleanCompany !== 'company-a'
      ? [policyKey, deptKey, empKey, 'overtime_policy_data', 'department_ot_policies_data', 'employee_ot_policies_data']
      : [policyKey, deptKey, empKey];

    let overtimePolicy: any | null = null;
    let departmentOtPolicies: any[] = [];
    let employeeOtPolicies: any[] = [];

    try {
      const res = await query<{ setting_key: string; setting_val: any }>(
        `SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key = ANY($1::text[])
            AND company_id = $2`,
        [queryKeys, cleanCompany]
      );
      const rows = res.rows || [];
      const pickObj = (primary: string, fallback: string) => {
        const p = rows.find(r => r.setting_key === primary && r.setting_val && typeof r.setting_val === 'object');
        if (p) return p.setting_val;
        const f = rows.find(r => r.setting_key === fallback && r.setting_val && typeof r.setting_val === 'object');
        return f ? f.setting_val : null;
      };
      const pickArr = (primary: string, fallback: string) => {
        const p = rows.find(r => r.setting_key === primary && Array.isArray(r.setting_val) && r.setting_val.length > 0);
        if (p) return p.setting_val;
        const f = rows.find(r => r.setting_key === fallback && Array.isArray(r.setting_val) && r.setting_val.length > 0);
        return f ? f.setting_val : [];
      };
      overtimePolicy = pickObj(policyKey, 'overtime_policy_data');
      departmentOtPolicies = pickArr(deptKey, 'department_ot_policies_data');
      employeeOtPolicies = pickArr(empKey, 'employee_ot_policies_data');
    } catch (err: any) {
      console.warn('[OvertimeRepository] Error loading company_settings OT policies:', err?.message || err);
    }

    // Fallback to relational SQL tables from Migration 026 if company_settings arrays are empty
    if (departmentOtPolicies.length === 0) {
      try {
        const sqlDepts = await query<any>(
          `SELECT * FROM public.department_ot_policies WHERE company_id = $1`,
          [cleanCompany]
        );
        if (Array.isArray(sqlDepts.rows) && sqlDepts.rows.length > 0) {
          departmentOtPolicies = sqlDepts.rows.map((r: any) => ({
            departmentId: r.department_id || undefined,
            department: r.department_name,
            otAllowed: Boolean(r.ot_allowed),
            standardShiftHours: Number(r.standard_shift_hours) || 9,
            otHourlyRate: Number(r.hourly_rate) || 0,
            wageBase: r.wage_base || 'CTC',
            defaultMultiplier: r.multiplier || '1x Salary',
            effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : undefined,
            effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : undefined,
          }));
        }
      } catch {
        // Optional SQL table
      }
    }

    if (employeeOtPolicies.length === 0) {
      try {
        const sqlEmps = await query<any>(
          `SELECT * FROM public.employee_ot_policies WHERE company_id = $1`,
          [cleanCompany]
        );
        if (Array.isArray(sqlEmps.rows) && sqlEmps.rows.length > 0) {
          employeeOtPolicies = sqlEmps.rows.map((r: any) => ({
            employeeId: r.employee_id,
            exceptionRule: r.exception_rule,
            statutoryEntitlement: Boolean(r.statutory_entitlement),
            customShiftHours: r.override_shift_hours ? Number(r.override_shift_hours) : undefined,
            customHourlyRate: r.override_hourly_rate ? Number(r.override_hourly_rate) : undefined,
            customWageBase: r.override_wage_base || undefined,
            customMultiplier: r.override_multiplier || undefined,
            effectiveFrom: r.effective_from ? String(r.effective_from).slice(0, 10) : undefined,
            effectiveTo: r.effective_to ? String(r.effective_to).slice(0, 10) : undefined,
          }));
        }
      } catch {
        // Optional SQL table
      }
    }

    return { overtimePolicy, departmentOtPolicies, employeeOtPolicies };
  }

  filterApprovedOvertimeForMonth(
    all: OvertimeModel[],
    employeeId: string,
    month: number,
    year: number,
    options?: { employeeUuid?: string; includePaid?: boolean }
  ): OvertimeModel[] {
    if (isCeoOrOwnerEmployee({ employeeId })) {
      return [];
    }
    const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
    const targetCode = employeeId.toLowerCase().trim();
    const targetUuid = String(options?.employeeUuid || '').toLowerCase().trim();

    return all.filter(ot => {
      if (!ot || isCeoOrOwnerEmployee({ employeeId: ot.employeeId })) return false;
      const otEmp = String(ot.employeeId || '').toLowerCase().trim();
      const matchesEmp = (targetCode && otEmp === targetCode) || (targetUuid && otEmp === targetUuid);
      if (!matchesEmp) return false;

      const statusNorm = String(ot.status || '').trim().toLowerCase();
      const isApproved =
        APPROVED_OT_STATUSES.has(statusNorm) ||
        (Boolean(options?.includePaid) && statusNorm === 'paid');
      if (!isApproved) return false;

      if (!options?.includePaid) {
        const pStatus = String(ot.payrollStatus || '').trim().toLowerCase();
        if (pStatus === 'paid' || pStatus === 'included') return false;
      }

      if (ot.isBackdatedArrear && ot.targetPayrollMonth && ot.targetPayrollYear) {
        return Number(ot.targetPayrollMonth) === month && Number(ot.targetPayrollYear) === year;
      }

      return String(ot.date || '').trim().startsWith(monthPrefix);
    });
  }

  async getApprovedOvertimeForMonth(
    employeeId: string,
    month: number,
    year: number,
    options?: { employeeUuid?: string; companyId?: string; includePaid?: boolean }
  ): Promise<OvertimeModel[]> {
    if (isCeoOrOwnerEmployee({ employeeId })) {
      return [];
    }
    const all = await this.getAllOvertime(options?.companyId);
    return this.filterApprovedOvertimeForMonth(all, employeeId, month, year, options);
  }

  async createOvertime(
    record: Omit<OvertimeModel, 'id' | 'createdAt' | 'status' | 'amount'>,
    companyId = 'company-a'
  ): Promise<OvertimeModel> {
    if (isCeoOrOwnerEmployee({ employeeId: record.employeeId })) {
      throw new Error('CEO is the company owner and is exempt from overtime calculation and records.');
    }
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const settingKey = cleanCompany !== 'company-a' ? `overtime_records_data:${cleanCompany}` : 'overtime_records_data';
    const amount = Number((record.hours * record.hourlyRate).toFixed(2));
    const newRecord: OvertimeModel = {
      id: `ot-${Date.now()}`,
      ...record,
      amount,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    };

    const current = await this.getAllOvertime(cleanCompany);
    const updated = [newRecord, ...current];

    try {
      await query(
        `INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($2, $3, $1::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = $1::jsonb, updated_at = NOW()`,
        [JSON.stringify(updated), cleanCompany, settingKey]
      );
      return newRecord;
    } catch {
      // Fallback to Supabase client if PG direct unavailable
    }

    if (isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { data: existing } = await supabase
          .from('company_settings')
          .select('id')
          .eq('company_id', cleanCompany)
          .eq('setting_key', settingKey)
          .maybeSingle();

        if (existing?.id) {
          await supabase
            .from('company_settings')
            .update({ setting_val: updated, updated_at: new Date().toISOString() })
            .eq('id', existing.id);
        } else {
          await supabase
            .from('company_settings')
            .insert({ company_id: cleanCompany, setting_key: settingKey, setting_val: updated });
        }
      } catch (err) {
        console.warn('Could not insert overtime record to Supabase:', err);
      }
    }

    return newRecord;
  }

  async approveOvertime(id: string, approverName: string, companyId = 'company-a'): Promise<OvertimeModel | null> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const settingKey = cleanCompany !== 'company-a' ? `overtime_records_data:${cleanCompany}` : 'overtime_records_data';
    const now = new Date().toISOString();
    const all = await this.getAllOvertime(cleanCompany);
    const target = all.find(r => r.id === id);
    if (!target) return null;

    target.status = 'APPROVED';
    target.approvedBy = approverName;
    target.approvedAt = now;

    try {
      await query(
        `INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($2, $3, $1::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = $1::jsonb, updated_at = NOW()`,
        [JSON.stringify(all), cleanCompany, settingKey]
      );
      return target;
    } catch {
      // Fallback
    }

    if (isRealSupabaseConfigured()) {
      try {
        const supabase = getSupabaseAdmin();
        const { data: existing } = await supabase
          .from('company_settings')
          .select('id')
          .eq('company_id', cleanCompany)
          .eq('setting_key', settingKey)
          .maybeSingle();

        if (existing?.id) {
          await supabase
            .from('company_settings')
            .update({ setting_val: all, updated_at: new Date().toISOString() })
            .eq('id', existing.id);
        }
      } catch (err) {
        console.warn('Could not approve overtime in Supabase:', err);
      }
    }

    return target;
  }
}

export const overtimeRepository = new OvertimeRepository();
