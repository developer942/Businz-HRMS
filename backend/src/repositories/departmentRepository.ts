import { query } from '../config/database.js';
import { memoryCache } from '../services/cacheService.js';

export interface DepartmentRecord {
  id: string;
  company_id: string;
  name: string;
  code: string;
  head_id: string | null;
  head_name?: string | null;
  budget: number;
  employee_count?: number;
  created_at: string;
  updated_at: string;
}

export class DepartmentRepository {
  async getAll(companyId = 'company-a'): Promise<DepartmentRecord[]> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const deptRes = await query(
      `SELECT * FROM public.departments
       WHERE company_id = $1
       ORDER BY name ASC`,
      [cleanCompanyId]
    );

    const empRes = await query(
      `SELECT e.id, e.department_id, e.first_name, e.last_name, e.status, d.name AS department_name
       FROM public.employees e
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE e.company_id = $1`,
      [cleanCompanyId]
    );

    const empCountMap = new Map<string, number>();
    const headMap = new Map<string, string>();

    for (const e of empRes.rows || []) {
      if (e.id) {
        headMap.set(String(e.id), `${e.first_name || ''} ${e.last_name || ''}`.trim());
      }
      if (e.status !== 'Terminated' && e.status !== 'Inactive') {
        if (e.department_id) {
          const idKey = String(e.department_id);
          empCountMap.set(idKey, (empCountMap.get(idKey) || 0) + 1);
        }
        if (e.department_name) {
          const cleanName = String(e.department_name).trim().toLowerCase();
          empCountMap.set(cleanName, (empCountMap.get(cleanName) || 0) + 1);
        }
      }
    }

    return (deptRes.rows || []).map((d: any) => ({
      ...d,
      company_id: d.company_id || cleanCompanyId,
      budget: Number(d.budget) || 0,
      head_name: d.head_id ? headMap.get(String(d.head_id)) || 'Unassigned' : 'Unassigned',
      employee_count: empCountMap.get(String(d.id)) || empCountMap.get(String(d.name || '').trim().toLowerCase()) || 0,
    }));
  }

  async getById(id: string, companyId = 'company-a'): Promise<DepartmentRecord | null> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const res = await query(
      `SELECT * FROM public.departments WHERE id = $1::uuid AND company_id = $2 LIMIT 1`,
      [id, cleanCompanyId]
    );
    const data = res.rows[0];
    if (!data) return null;
    return {
      ...data,
      company_id: data.company_id || cleanCompanyId,
      budget: Number(data.budget) || 0,
    };
  }

  async create(
    payload: { name: string; code?: string; budget?: number; head_id?: string | null },
    companyId = 'company-a'
  ): Promise<DepartmentRecord> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const cleanName = payload.name.trim();
    if (!cleanName) {
      throw new Error('Department name is required');
    }

    const existingRes = await query(
      `SELECT * FROM public.departments WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER($2) LIMIT 1`,
      [cleanCompanyId, cleanName]
    );
    if (existingRes.rows[0]) {
      return {
        ...existingRes.rows[0],
        company_id: existingRes.rows[0].company_id || cleanCompanyId,
        budget: Number(existingRes.rows[0].budget) || 0,
      };
    }

    let cleanCode = (payload.code || cleanName.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanCode) cleanCode = 'DEPT';

    const codeCheck = await query(
      `SELECT id FROM public.departments WHERE company_id = $1 AND UPPER(TRIM(code)) = $2 LIMIT 1`,
      [cleanCompanyId, cleanCode]
    );
    if (codeCheck.rows.length > 0) {
      cleanCode = `${cleanCode.substring(0, 2)}${Math.floor(10 + Math.random() * 90)}`;
    }

    const insertRes = await query(
      `INSERT INTO public.departments (company_id, name, code, budget, head_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::uuid, NOW(), NOW())
       RETURNING *`,
      [cleanCompanyId, cleanName, cleanCode, payload.budget ?? 0, payload.head_id || null]
    );

    const created = insertRes.rows[0];
    if (!created) {
      throw new Error('Failed to create department');
    }

    await this.syncOrgStructure(cleanName, 'ADD', undefined, cleanCompanyId);

    return {
      ...created,
      company_id: created.company_id || cleanCompanyId,
      budget: Number(created.budget) || 0,
      employee_count: 0,
    };
  }

  async update(
    id: string,
    updates: { name?: string; code?: string; budget?: number; head_id?: string | null },
    companyId = 'company-a'
  ): Promise<DepartmentRecord> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const existing = await this.getById(id, cleanCompanyId);
    if (!existing) {
      throw new Error(`Department with ID ${id} not found`);
    }

    const setClauses: string[] = ['updated_at = NOW()'];
    const values: unknown[] = [];

    if (updates.name !== undefined) {
      values.push(updates.name.trim());
      setClauses.push(`name = $${values.length}`);
    }
    if (updates.code !== undefined) {
      values.push(updates.code.trim().toUpperCase());
      setClauses.push(`code = $${values.length}`);
    }
    if (updates.budget !== undefined) {
      values.push(Number(updates.budget) || 0);
      setClauses.push(`budget = $${values.length}`);
    }
    if (updates.head_id !== undefined) {
      values.push(updates.head_id || null);
      setClauses.push(`head_id = $${values.length}::uuid`);
    }

    values.push(id, cleanCompanyId);
    const updRes = await query(
      `UPDATE public.departments
       SET ${setClauses.join(', ')}
       WHERE id = $${values.length - 1}::uuid AND company_id = $${values.length}
       RETURNING *`,
      values
    );

    const updated = updRes.rows[0];
    if (!updated) {
      throw new Error(`Department with ID ${id} not found`);
    }

    if (updates.name && updates.name.trim() !== existing.name) {
      await this.syncOrgStructure(updates.name.trim(), 'RENAME', existing.name, cleanCompanyId);
      memoryCache.invalidatePattern(`emp_${cleanCompanyId}_`);
      memoryCache.invalidatePattern(`employees_${cleanCompanyId}_`);
    }

    return {
      ...updated,
      company_id: updated.company_id || cleanCompanyId,
      budget: Number(updated.budget) || 0,
    };
  }

  async delete(id: string, companyId = 'company-a'): Promise<{ success: boolean; reason?: string }> {
    const cleanCompanyId = String(companyId || 'company-a').trim() || 'company-a';
    const existing = await this.getById(id, cleanCompanyId);
    if (!existing) {
      return { success: false, reason: 'Department not found' };
    }

    const empRes = await query(
      `SELECT id, first_name, last_name
       FROM public.employees
       WHERE company_id = $1 AND department_id = $2::uuid AND status::text <> 'Terminated'
       LIMIT 5`,
      [cleanCompanyId, id]
    );
    if (empRes.rows.length > 0) {
      return {
        success: false,
        reason: `Cannot delete department "${existing.name}". It is assigned to ${empRes.rows.length}+ active employees (e.g. ${empRes.rows[0].first_name} ${empRes.rows[0].last_name}). Please reassign employees first.`,
      };
    }

    await query(
      `DELETE FROM public.departments WHERE id = $1::uuid AND company_id = $2`,
      [id, cleanCompanyId]
    );

    await this.syncOrgStructure(existing.name, 'REMOVE', undefined, cleanCompanyId);
    return { success: true };
  }

  private async syncOrgStructure(
    deptName: string,
    action: 'ADD' | 'RENAME' | 'REMOVE',
    oldName?: string,
    companyId = 'company-a'
  ) {
    try {
      const res = await query(
        `SELECT id, setting_val FROM public.company_settings
         WHERE company_id = $1 AND setting_key = 'org_structure'
         LIMIT 1`,
        [companyId]
      );
      const settingRow = res.rows[0];
      let org = settingRow?.setting_val;
      if (!org || typeof org !== 'object') {
        org = { departments: [], designations: [], workLocations: [], employmentTypes: [] };
      }
      let depts: string[] = Array.isArray(org.departments) ? [...org.departments] : [];

      if (action === 'ADD') {
        if (!depts.some((d) => d.toLowerCase() === deptName.toLowerCase())) {
          depts.push(deptName);
        }
      } else if (action === 'RENAME' && oldName) {
        depts = depts.map((d) => (d.toLowerCase() === oldName.toLowerCase() ? deptName : d));
      } else if (action === 'REMOVE') {
        depts = depts.filter((d) => d.toLowerCase() !== deptName.toLowerCase());
      }

      const updatedOrg = { ...org, departments: depts };
      if (settingRow?.id) {
        await query(
          `UPDATE public.company_settings SET setting_val = $1::jsonb, updated_at = NOW()
           WHERE id = $2::uuid AND company_id = $3`,
          [JSON.stringify(updatedOrg), settingRow.id, companyId]
        );
      } else {
        await query(
          `INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
           VALUES ($1, 'org_structure', $2::jsonb, NOW(), NOW())`,
          [companyId, JSON.stringify(updatedOrg)]
        );
      }
    } catch (err) {
      console.warn('[DepartmentRepository] syncOrgStructure notice:', err);
    }
  }
}

export const departmentRepository = new DepartmentRepository();
