import { query, hasDatabaseTable } from '../config/database.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import {
  DEFAULT_STATUTORY_SETTING_HISTORY,
  getPayrollMonthEndDateIso,
  resolveStatutorySettingsAsOf,
  type ResolvedStatutorySettings,
  type StatutorySettingRecord,
  type StatutorySettingUnit,
} from '../services/statutoryFormulaEngine.js';

export interface CreateStatutorySettingInput {
  settingKey: string;
  label?: string;
  value: number;
  unit?: StatutorySettingUnit;
  effectiveFrom: string; // YYYY-MM-DD
  notes?: string;
  changedByUserId?: string | null;
  changedByName: string;
  changedByEmail?: string | null;
}

const DEFAULT_LABELS: Record<string, { label: string; unit: StatutorySettingUnit }> = {
  WAGE_PERCENT: { label: 'Statutory Wage Floor Percentage', unit: 'PERCENT' },
  EPF_RATE: { label: 'EPF Employee Contribution Rate', unit: 'PERCENT' },
  EPF_LIMIT: { label: 'EPF Statutory Wage Ceiling', unit: 'INR' },
  ESIC_RATE: { label: 'ESIC Employee Contribution Rate', unit: 'PERCENT' },
  ESIC_LIMIT: { label: 'ESIC Statutory Wage Ceiling', unit: 'INR' },
};

const mapRow = (row: any): StatutorySettingRecord => ({
  id: String(row.id),
  sequenceNo: row.sequence_no !== undefined && row.sequence_no !== null ? Number(row.sequence_no) : undefined,
  settingKey: String(row.setting_key || '').trim().toUpperCase(),
  label: String(row.label || row.setting_key || '').trim(),
  value: Number(row.value),
  unit: (String(row.unit || 'INR').toUpperCase() as StatutorySettingUnit),
  effectiveFrom: row.effective_from instanceof Date
    ? row.effective_from.toISOString().slice(0, 10)
    : String(row.effective_from || '').slice(0, 10),
  notes: row.notes !== undefined && row.notes !== null ? String(row.notes) : null,
  changedByUserId: row.changed_by_user_id ? String(row.changed_by_user_id) : null,
  changedByName: String(row.changed_by_name || 'System'),
  changedByEmail: row.changed_by_email ? String(row.changed_by_email) : null,
  createdAt: row.created_at instanceof Date
    ? row.created_at.toISOString()
    : String(row.created_at || new Date().toISOString()),
});

export class StatutorySettingsRepository {
  /**
   * Lists the full append-only statutory settings history ordered newest first.
   * Falls back to DEFAULT_STATUTORY_SETTING_HISTORY cleanly if Migration 059 has not been applied yet.
   */
  async listHistory(): Promise<StatutorySettingRecord[]> {
    try {
      const exists = await hasDatabaseTable('statutory_settings');
      if (!exists) {
        return [...DEFAULT_STATUTORY_SETTING_HISTORY];
      }
      const res = await runWithTenantContext(null, true, () =>
        query<any>(
          `SELECT id, sequence_no, setting_key, label, value, unit,
                  effective_from::text AS effective_from, notes,
                  changed_by_user_id, changed_by_name, changed_by_email, created_at
             FROM public.statutory_settings
            ORDER BY effective_from DESC, created_at DESC, sequence_no DESC`
        )
      );
      if (!res.rows || res.rows.length === 0) {
        return [...DEFAULT_STATUTORY_SETTING_HISTORY];
      }
      return res.rows.map(mapRow);
    } catch {
      return [...DEFAULT_STATUTORY_SETTING_HISTORY];
    }
  }

  /**
   * Resolves effective statutory settings on a specific ISO date (YYYY-MM-DD).
   */
  async getEffectiveAsOf(asOfDateIso: string): Promise<ResolvedStatutorySettings> {
    const history = await this.listHistory();
    return resolveStatutorySettingsAsOf(history, asOfDateIso);
  }

  /**
   * Resolves effective statutory settings on the last calendar day of a payroll month.
   */
  async getEffectiveForPayrollMonth(month: number, year: number): Promise<ResolvedStatutorySettings> {
    const monthEndIso = getPayrollMonthEndDateIso(month, year);
    return this.getEffectiveAsOf(monthEndIso);
  }

  /**
   * Appends a new effective-dated statutory setting row (NEVER overwrites or deletes existing rows).
   * Allows inserting a new row with the same (setting_key, effective_from) to correct a wrong entry;
   * the latest created row wins while the old row remains preserved in audit history.
   */
  async appendSetting(input: CreateStatutorySettingInput): Promise<StatutorySettingRecord> {
    const key = String(input.settingKey || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(key)) {
      throw new Error('Setting key must start with a letter and contain only uppercase letters, numbers, and underscores (e.g. EPF_LIMIT).');
    }

    const numericValue = Number(input.value);
    if (!Number.isFinite(numericValue) || numericValue < 0) {
      throw new Error('Setting value must be a valid non-negative number.');
    }

    const effectiveFrom = String(input.effectiveFrom || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) {
      throw new Error('Effective From must be a valid YYYY-MM-DD date.');
    }

    const defaults = DEFAULT_LABELS[key];
    const unitRaw = String(input.unit || defaults?.unit || 'INR').trim().toUpperCase();
    const unit: StatutorySettingUnit =
      unitRaw === 'PERCENT' || unitRaw === 'INR' || unitRaw === 'NUMBER'
        ? unitRaw
        : 'INR';
    if (unit === 'PERCENT' && numericValue > 100) {
      throw new Error('Percentage value cannot exceed 100%.');
    }

    const label = String(input.label || defaults?.label || key).trim();
    const notes = input.notes ? String(input.notes).trim() : null;

    const exists = await hasDatabaseTable('statutory_settings');
    if (!exists) {
      throw new Error('Statutory settings table (Migration 059) is not installed in this database yet.');
    }

    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const changedByUserId =
      input.changedByUserId && uuidRegex.test(String(input.changedByUserId))
        ? String(input.changedByUserId)
        : null;

    const res = await runWithTenantContext(null, true, () =>
      query<any>(
        `INSERT INTO public.statutory_settings (
           setting_key, label, value, unit, effective_from, notes,
           changed_by_user_id, changed_by_name, changed_by_email
         )
         VALUES ($1, $2, $3, $4, $5::date, $6, $7::uuid, $8, $9)
         RETURNING id, sequence_no, setting_key, label, value, unit,
                   effective_from::text AS effective_from, notes,
                   changed_by_user_id, changed_by_name, changed_by_email, created_at`,
        [
          key,
          label,
          numericValue,
          unit,
          effectiveFrom,
          notes,
          changedByUserId,
          String(input.changedByName || 'Platform Super Admin').trim(),
          input.changedByEmail ? String(input.changedByEmail).trim().toLowerCase() : null,
        ]
      )
    );

    return mapRow(res.rows[0]);
  }
}

export const statutorySettingsRepository = new StatutorySettingsRepository();
