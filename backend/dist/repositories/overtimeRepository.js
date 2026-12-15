import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query } from '../config/database.js';
import { isCeoOrOwnerEmployee } from '../services/calculationEngine.js';
const APPROVED_OT_STATUSES = new Set(['approved', 'accepted', 'partially approved']);
export class OvertimeRepository {
    async getAllOvertime(companyId) {
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        const keys = cleanCompany !== 'company-a'
            ? [`overtime_records_data:${cleanCompany}`, `overtime_requests_data:${cleanCompany}`]
            : ['overtime_records_data', 'overtime_requests_data'];
        // Prefer direct authoritative PostgreSQL read first
        try {
            const res = await query(`SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key = ANY($1::text[])
            AND company_id = $2`, [keys, cleanCompany]);
            const merged = [];
            const seen = new Set();
            for (const key of keys) {
                const row = (res.rows || []).find(r => r.setting_key === key);
                if (row && Array.isArray(row.setting_val)) {
                    for (const item of row.setting_val) {
                        if (!item || typeof item !== 'object')
                            continue;
                        const idKey = String(item.id || `${item.employeeId}-${item.date}-${item.hours}`);
                        if (!seen.has(idKey)) {
                            seen.add(idKey);
                            merged.push(item);
                        }
                    }
                }
            }
            if (merged.length > 0)
                return merged;
        }
        catch (err) {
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
            }
            catch (err) {
                console.warn('Database error in getAllOvertime:', err);
            }
        }
        return [];
    }
    /**
     * Loads committed company-scoped Overtime Policies from PostgreSQL (`company_settings` + SQL `department_ot_policies` fallback).
     */
    async loadOvertimePolicies(companyId) {
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        const policyKey = cleanCompany !== 'company-a' ? `overtime_policy_data:${cleanCompany}` : 'overtime_policy_data';
        const deptKey = cleanCompany !== 'company-a' ? `department_ot_policies_data:${cleanCompany}` : 'department_ot_policies_data';
        const empKey = cleanCompany !== 'company-a' ? `employee_ot_policies_data:${cleanCompany}` : 'employee_ot_policies_data';
        let overtimePolicy = null;
        let departmentOtPolicies = [];
        let employeeOtPolicies = [];
        try {
            const res = await query(`SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key = ANY($1::text[])
            AND company_id = $2`, [[policyKey, deptKey, empKey], cleanCompany]);
            for (const row of res.rows || []) {
                if (row.setting_key === policyKey && row.setting_val && typeof row.setting_val === 'object') {
                    overtimePolicy = row.setting_val;
                }
                if (row.setting_key === deptKey && Array.isArray(row.setting_val)) {
                    departmentOtPolicies = row.setting_val;
                }
                if (row.setting_key === empKey && Array.isArray(row.setting_val)) {
                    employeeOtPolicies = row.setting_val;
                }
            }
        }
        catch (err) {
            console.warn('[OvertimeRepository] Error loading company_settings OT policies:', err?.message || err);
        }
        // Fallback to relational SQL tables from Migration 026 if company_settings arrays are empty
        if (departmentOtPolicies.length === 0) {
            try {
                const sqlDepts = await query(`SELECT * FROM public.department_ot_policies WHERE company_id = $1`, [cleanCompany]);
                if (Array.isArray(sqlDepts.rows) && sqlDepts.rows.length > 0) {
                    departmentOtPolicies = sqlDepts.rows.map((r) => ({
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
            }
            catch {
                // Optional SQL table
            }
        }
        if (employeeOtPolicies.length === 0) {
            try {
                const sqlEmps = await query(`SELECT * FROM public.employee_ot_policies WHERE company_id = $1`, [cleanCompany]);
                if (Array.isArray(sqlEmps.rows) && sqlEmps.rows.length > 0) {
                    employeeOtPolicies = sqlEmps.rows.map((r) => ({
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
            }
            catch {
                // Optional SQL table
            }
        }
        return { overtimePolicy, departmentOtPolicies, employeeOtPolicies };
    }
    async getApprovedOvertimeForMonth(employeeId, month, year, options) {
        if (isCeoOrOwnerEmployee({ employeeId })) {
            return [];
        }
        const all = await this.getAllOvertime(options?.companyId);
        const monthPrefix = `${year}-${String(month).padStart(2, '0')}`;
        const targetCode = employeeId.toLowerCase().trim();
        const targetUuid = String(options?.employeeUuid || '').toLowerCase().trim();
        return all.filter(ot => {
            if (!ot || isCeoOrOwnerEmployee({ employeeId: ot.employeeId }))
                return false;
            const otEmp = String(ot.employeeId || '').toLowerCase().trim();
            const matchesEmp = (targetCode && otEmp === targetCode) || (targetUuid && otEmp === targetUuid);
            if (!matchesEmp)
                return false;
            const statusNorm = String(ot.status || '').trim().toLowerCase();
            const isApproved = APPROVED_OT_STATUSES.has(statusNorm) ||
                (Boolean(options?.includePaid) && statusNorm === 'paid');
            if (!isApproved)
                return false;
            if (!options?.includePaid) {
                const pStatus = String(ot.payrollStatus || '').trim().toLowerCase();
                if (pStatus === 'paid' || pStatus === 'included')
                    return false;
            }
            if (ot.isBackdatedArrear && ot.targetPayrollMonth && ot.targetPayrollYear) {
                return Number(ot.targetPayrollMonth) === month && Number(ot.targetPayrollYear) === year;
            }
            return String(ot.date || '').trim().startsWith(monthPrefix);
        });
    }
    async createOvertime(record, companyId = 'company-a') {
        if (isCeoOrOwnerEmployee({ employeeId: record.employeeId })) {
            throw new Error('CEO is the company owner and is exempt from overtime calculation and records.');
        }
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        const settingKey = cleanCompany !== 'company-a' ? `overtime_records_data:${cleanCompany}` : 'overtime_records_data';
        const amount = Number((record.hours * record.hourlyRate).toFixed(2));
        const newRecord = {
            id: `ot-${Date.now()}`,
            ...record,
            amount,
            status: 'PENDING',
            createdAt: new Date().toISOString(),
        };
        const current = await this.getAllOvertime(cleanCompany);
        const updated = [newRecord, ...current];
        try {
            await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($2, $3, $1::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = $1::jsonb, updated_at = NOW()`, [JSON.stringify(updated), cleanCompany, settingKey]);
            return newRecord;
        }
        catch {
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
                }
                else {
                    await supabase
                        .from('company_settings')
                        .insert({ company_id: cleanCompany, setting_key: settingKey, setting_val: updated });
                }
            }
            catch (err) {
                console.warn('Could not insert overtime record to Supabase:', err);
            }
        }
        return newRecord;
    }
    async approveOvertime(id, approverName, companyId = 'company-a') {
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        const settingKey = cleanCompany !== 'company-a' ? `overtime_records_data:${cleanCompany}` : 'overtime_records_data';
        const now = new Date().toISOString();
        const all = await this.getAllOvertime(cleanCompany);
        const target = all.find(r => r.id === id);
        if (!target)
            return null;
        target.status = 'APPROVED';
        target.approvedBy = approverName;
        target.approvedAt = now;
        try {
            await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($2, $3, $1::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = $1::jsonb, updated_at = NOW()`, [JSON.stringify(all), cleanCompany, settingKey]);
            return target;
        }
        catch {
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
            }
            catch (err) {
                console.warn('Could not approve overtime in Supabase:', err);
            }
        }
        return target;
    }
}
export const overtimeRepository = new OvertimeRepository();
//# sourceMappingURL=overtimeRepository.js.map