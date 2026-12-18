import { isRealSupabaseConfigured } from '../config/supabase.js';
import { query, runWithTenantContext } from '../config/database.js';
import { DEFAULT_ATTENDANCE_DAY_START_TIME, DEFAULT_ATTENDANCE_TIMEZONE, normalizeAttendanceDayStartTime, } from '../services/attendanceDayEngine.js';
import { memoryCache } from '../services/cacheService.js';
import { encryptCredential } from '../utils/crypto.js';
import { parseGoogleMapsLink, compareOfficeCoordinates, buildCanonicalGoogleMapsUrl, isValidCoord, } from '../utils/googleMapsParser.js';
const inMemorySmtpConfigs = {};
const SETTINGS_CACHE_PREFIX = 'payroll_settings_';
const SETTINGS_TTL_MS = 60000; // 60 seconds
export class SettingsRepository {
    resolveCompanyId(companyId) {
        const cleaned = String(companyId || '').trim();
        return cleaned || 'company-a';
    }
    async getSettings(companyId) {
        const cid = this.resolveCompanyId(companyId);
        const cacheKey = `${SETTINGS_CACHE_PREFIX}${cid}`;
        const cached = memoryCache.get(cacheKey);
        if (cached) {
            return cached;
        }
        try {
            const pgRes = await query(`SELECT * FROM public.payroll_settings WHERE company_id = $1 ORDER BY updated_at DESC LIMIT 1`, [cid]);
            const data = pgRes.rows?.[0] || null;
            if (data) {
                const parsed = {
                    id: data.id,
                    orgKey: data.org_key || cid,
                    pfEnabled: data.pf_enabled ?? false,
                    pfRate: Number(data.pf_rate) || 12.0,
                    pfWageCeiling: Number(data.pf_wage_ceiling) || 15000.0,
                    pfWageComponents: data.pf_wage_components || {
                        basic: true,
                        da: true,
                        conveyance: true,
                        hra: false,
                        attendance_bonus: false,
                        overtime: false,
                        other_earnings: false,
                    },
                    esicEnabled: data.esic_enabled ?? false,
                    esicRate: Number(data.esic_rate) || 0.75,
                    esicSalaryThreshold: Number(data.esic_salary_threshold) || 21000.0,
                    esicWageComponents: data.esic_wage_components || {
                        basic: true,
                        da: true,
                        conveyance: true,
                        hra: true,
                        attendance_bonus: true,
                        overtime: true,
                        other_earnings: true,
                    },
                    professionalTaxEnabled: data.professional_tax_enabled ?? false,
                    professionalTaxAmount: Number(data.professional_tax_amount) || 0,
                    lopEnabled: data.lop_enabled ?? true,
                    attendanceBonusEnabled: data.attendance_bonus_enabled ?? false,
                    overtimeEnabled: data.overtime_enabled ?? false,
                    standardWorkingDays: Number(data.standard_working_days) || 26,
                    payrollCycleDay: Number(data.payroll_cycle_day) || 1,
                };
                memoryCache.set(cacheKey, parsed, SETTINGS_TTL_MS);
                return parsed;
            }
        }
        catch (err) {
            if (isRealSupabaseConfigured()) {
                console.warn('Database error in getSettings:', err);
            }
        }
        const emptyDefault = {
            id: cid,
            orgKey: cid === 'company-a' ? 'global' : cid,
            pfEnabled: false,
            pfRate: 12.0,
            pfWageCeiling: 15000.0,
            pfWageComponents: {
                basic: true,
                da: true,
                conveyance: true,
                hra: false,
                attendance_bonus: false,
                overtime: false,
                other_earnings: false,
            },
            esicEnabled: false,
            esicRate: 0.75,
            esicSalaryThreshold: 21000.0,
            esicWageComponents: {
                basic: true,
                da: true,
                conveyance: true,
                hra: true,
                attendance_bonus: true,
                overtime: true,
                other_earnings: true,
            },
            professionalTaxEnabled: false,
            professionalTaxAmount: 0,
            lopEnabled: true,
            attendanceBonusEnabled: false,
            overtimeEnabled: false,
            standardWorkingDays: 26,
            payrollCycleDay: 1,
        };
        return emptyDefault;
    }
    async updateSettings(updates, companyId) {
        const cid = this.resolveCompanyId(companyId);
        memoryCache.invalidate(`${SETTINGS_CACHE_PREFIX}${cid}`);
        try {
            const current = await this.getSettings(cid);
            const merged = {
                pfEnabled: updates.pfEnabled ?? current.pfEnabled,
                pfRate: updates.pfRate ?? current.pfRate,
                pfWageCeiling: updates.pfWageCeiling ?? current.pfWageCeiling,
                pfWageComponents: updates.pfWageComponents ?? current.pfWageComponents,
                esicEnabled: updates.esicEnabled ?? current.esicEnabled,
                esicRate: updates.esicRate ?? current.esicRate,
                esicSalaryThreshold: updates.esicSalaryThreshold ?? current.esicSalaryThreshold,
                esicWageComponents: updates.esicWageComponents ?? current.esicWageComponents,
                professionalTaxEnabled: updates.professionalTaxEnabled ?? current.professionalTaxEnabled,
                professionalTaxAmount: updates.professionalTaxAmount ?? current.professionalTaxAmount,
                lopEnabled: updates.lopEnabled ?? current.lopEnabled,
                attendanceBonusEnabled: updates.attendanceBonusEnabled ?? current.attendanceBonusEnabled,
                overtimeEnabled: updates.overtimeEnabled ?? current.overtimeEnabled,
                standardWorkingDays: updates.standardWorkingDays ?? current.standardWorkingDays,
                payrollCycleDay: updates.payrollCycleDay ?? current.payrollCycleDay,
            };
            const existing = await query(`SELECT id FROM public.payroll_settings WHERE company_id = $1 LIMIT 1`, [cid]);
            if (existing.rows[0]?.id) {
                await query(`UPDATE public.payroll_settings
              SET pf_enabled = $1,
                  pf_rate = $2,
                  pf_wage_ceiling = $3,
                  pf_wage_components = $4::jsonb,
                  esic_enabled = $5,
                  esic_rate = $6,
                  esic_salary_threshold = $7,
                  esic_wage_components = $8::jsonb,
                  professional_tax_enabled = $9,
                  professional_tax_amount = $10,
                  lop_enabled = $11,
                  attendance_bonus_enabled = $12,
                  overtime_enabled = $13,
                  standard_working_days = $14,
                  payroll_cycle_day = $15,
                  updated_at = NOW()
            WHERE id = $16::uuid AND company_id = $17`, [
                    merged.pfEnabled,
                    merged.pfRate,
                    merged.pfWageCeiling,
                    JSON.stringify(merged.pfWageComponents),
                    merged.esicEnabled,
                    merged.esicRate,
                    merged.esicSalaryThreshold,
                    JSON.stringify(merged.esicWageComponents),
                    merged.professionalTaxEnabled,
                    merged.professionalTaxAmount,
                    merged.lopEnabled,
                    merged.attendanceBonusEnabled,
                    merged.overtimeEnabled,
                    merged.standardWorkingDays,
                    merged.payrollCycleDay,
                    existing.rows[0].id,
                    cid,
                ]);
            }
            else {
                const orgKey = cid === 'company-a' ? 'global' : cid;
                await query(`INSERT INTO public.payroll_settings (
             company_id, org_key, pf_enabled, pf_rate, pf_wage_ceiling, pf_wage_components,
             esic_enabled, esic_rate, esic_salary_threshold, esic_wage_components,
             professional_tax_enabled, professional_tax_amount, lop_enabled,
             attendance_bonus_enabled, overtime_enabled, standard_working_days, payroll_cycle_day, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16, $17, NOW())`, [
                    cid,
                    orgKey,
                    merged.pfEnabled,
                    merged.pfRate,
                    merged.pfWageCeiling,
                    JSON.stringify(merged.pfWageComponents),
                    merged.esicEnabled,
                    merged.esicRate,
                    merged.esicSalaryThreshold,
                    JSON.stringify(merged.esicWageComponents),
                    merged.professionalTaxEnabled,
                    merged.professionalTaxAmount,
                    merged.lopEnabled,
                    merged.attendanceBonusEnabled,
                    merged.overtimeEnabled,
                    merged.standardWorkingDays,
                    merged.payrollCycleDay,
                ]);
            }
        }
        catch (err) {
            if (isRealSupabaseConfigured()) {
                console.warn('Could not write settings to PostgreSQL:', err);
            }
        }
        return this.getSettings(cid);
    }
    async getPayrollSettingsConfig(companyId) {
        const cleanCompany = this.resolveCompanyId(companyId);
        const cacheKey = `payroll_settings_config_cache:${cleanCompany}`;
        const cached = memoryCache.get(cacheKey);
        if (cached)
            return cached;
        const candidateKeys = ['payroll_settings_config', `payroll_settings_config:${cleanCompany}`];
        // Prefer direct authoritative PostgreSQL query scoped by company_id first
        try {
            const res = await query(`SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE company_id = $1
            AND setting_key = ANY($2::text[])`, [cleanCompany, candidateKeys]);
            const byKey = new Map();
            for (const row of res.rows || []) {
                byKey.set(row.setting_key, row.setting_val);
            }
            for (const key of candidateKeys) {
                const val = byKey.get(key);
                if (val && typeof val === 'object' && Array.isArray(val.components)) {
                    const config = val;
                    memoryCache.set(cacheKey, config, 30000);
                    return config;
                }
            }
        }
        catch (err) {
            console.warn('PostgreSQL query error in getPayrollSettingsConfig:', err?.message || err);
        }
        // Default fallback aligned with canonical Payroll Settings configuration
        const fallback = {
            components: [
                { id: 'c-basic', name: 'BASIC SALARY', code: 'BASIC', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 40, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'Basic Salary component', eligibilityType: 'ALL' },
                { id: 'c-hra', name: 'House Rent Allowance', code: 'HRA', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 35, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'HRA allowance', eligibilityType: 'ALL' },
                { id: 'c-da', name: 'Dearness Allowance', code: 'DA', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 20, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'DA allowance', eligibilityType: 'ALL' },
                { id: 'c-conv', name: 'Conveyance', code: 'CONV', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 5, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'Conveyance allowance', eligibilityType: 'ALL' },
                { id: 'c-pf', name: "Employees' Provident Fund", code: 'ERF', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: '(BASIC+DA+CONV)*12/100', percentageBase: 'GROSS', isStatutory: true, active: true, isConfidential: false, description: 'Provident Fund', eligibilityType: 'ALL' },
                { id: 'c-esic', name: "Employees' State Insurance Corporation", code: 'ESIC', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: '(BASIC+HRA+DA+CONV+OT)*0.75/100', percentageBase: 'GROSS', isStatutory: true, active: true, isConfidential: false, description: 'Statutory ESIC', eligibilityType: 'SALARY_CONDITION', eligibilityBase: 'CTC', eligibilityOperator: '<=', eligibilityLimit: 21000 },
            ],
        };
        return fallback;
    }
    async updatePayrollSettingsConfig(updates, companyId) {
        const cleanCompany = this.resolveCompanyId(companyId);
        const cacheKey = `payroll_settings_config_cache:${cleanCompany}`;
        memoryCache.invalidate(cacheKey);
        memoryCache.invalidate('payroll_settings_config_cache:payroll_settings_config');
        memoryCache.invalidate('payroll_settings_config_cache');
        const current = await this.getPayrollSettingsConfig(cleanCompany);
        const nextVersion = Number(current?.version || 1) + 1;
        const merged = {
            ...current,
            ...updates,
            version: nextVersion,
            companyId: cleanCompany,
            updatedAt: new Date().toISOString(),
        };
        let committed = false;
        try {
            const res = await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($1, 'payroll_settings_config', $2::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE
         SET setting_val = $2::jsonb, updated_at = NOW()
         RETURNING setting_key`, [cleanCompany, JSON.stringify(merged)]);
            if (res.rows && res.rows.length > 0) {
                committed = true;
            }
            // Flag DRAFT payroll runs ONLY for the active company
            await query(`UPDATE public.payroll_runs
            SET needs_recalculation = TRUE,
                recalculation_reason = 'Payroll settings updated (v' || $1::text || ')',
                updated_at = NOW()
          WHERE company_id = $2 AND status = 'DRAFT'`, [nextVersion, cleanCompany]).catch(() => { });
        }
        catch (err) {
            console.warn('PostgreSQL query error in updatePayrollSettingsConfig:', err?.message || err);
        }
        if (!committed) {
            throw new Error('Failed to commit payroll settings update to authoritative database.');
        }
        memoryCache.set(cacheKey, merged, 30000);
        return merged;
    }
    async getCompanySettings(companyId) {
        const cid = this.resolveCompanyId(companyId);
        const candidateKeys = ['company_info', `company_info_${cid}`, `company_info:${cid}`];
        try {
            const res = await query(`SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE company_id = $1
            AND setting_key = ANY($2::text[])`, [cid, candidateKeys]);
            const byKey = new Map();
            for (const r of res.rows || [])
                byKey.set(r.setting_key, r.setting_val);
            for (const key of candidateKeys) {
                const val = byKey.get(key);
                if (val && typeof val === 'object') {
                    return {
                        ...val,
                        company_id: cid,
                    };
                }
            }
            // Fall back to registered company metadata in public.companies when created via SaaS onboarding
            const compRes = await query(`SELECT name, company_code FROM public.companies WHERE id = $1 LIMIT 1`, [cid]).catch(() => ({ rows: [] }));
            if (compRes.rows[0]) {
                return {
                    company_id: cid,
                    companyCode: compRes.rows[0].company_code || '',
                    companyName: compRes.rows[0].name || '',
                    legalCompanyName: compRes.rows[0].name || '',
                    legalEntity: '',
                    logoUrl: '',
                    address: '',
                    registeredAddress: '',
                    branchAddress: '',
                    contactEmail: '',
                    officialEmail: '',
                    contactPhone: '',
                    officialPhone: '',
                    website: '',
                    taxIdGst: '',
                    gstNumber: '',
                    panNumber: '',
                    cinNumber: '',
                    registrationNumber: '',
                    ownerName: '',
                    authorizedSignatoryName: '',
                    authorizedSignatoryDesignation: '',
                    signatureImageUrl: '',
                    stampImageUrl: '',
                };
            }
        }
        catch (err) {
            if (isRealSupabaseConfigured()) {
                console.warn('Database error in getCompanySettings:', err);
            }
        }
        return {
            company_id: cid,
            companyCode: '',
            companyName: '',
            legalCompanyName: '',
            legalEntity: '',
            logoUrl: '',
            address: '',
            registeredAddress: '',
            branchAddress: '',
            contactEmail: '',
            officialEmail: '',
            contactPhone: '',
            officialPhone: '',
            website: '',
            taxIdGst: '',
            gstNumber: '',
            panNumber: '',
            cinNumber: '',
            registrationNumber: '',
            ownerName: '',
            authorizedSignatoryName: '',
            authorizedSignatoryDesignation: '',
            signatureImageUrl: '',
            stampImageUrl: '',
        };
    }
    async updateCompanySettings(updates, companyId) {
        const cid = this.resolveCompanyId(companyId || updates?.company_id);
        try {
            const current = await this.getCompanySettings(cid);
            const merged = { ...current, ...updates, company_id: cid };
            await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
         VALUES ($1, 'company_info', $2::jsonb, NOW(), NOW())
         ON CONFLICT (company_id, setting_key)
         DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`, [cid, JSON.stringify(merged)]);
            return merged;
        }
        catch (err) {
            if (isRealSupabaseConfigured()) {
                console.warn('Could not save company settings to PostgreSQL:', err);
            }
        }
        return { ...updates, company_id: cid };
    }
    inMemoryGeofenceSettingsByCompany = new Map();
    enrichGeofencePayload(raw) {
        const comparison = compareOfficeCoordinates(raw.lat, raw.lng, raw.googleMapsLink);
        return {
            officeName: raw.officeName,
            address: raw.address,
            latitude: raw.lat,
            longitude: raw.lng,
            centerLat: raw.lat,
            centerLng: raw.lng,
            radiusMeters: raw.radiusMeters,
            isEnabled: raw.isEnabled,
            enabled: raw.isEnabled,
            strictMode: raw.strictMode,
            enforceStrictly: raw.strictMode,
            googleMapsLink: raw.googleMapsLink,
            updatedBy: raw.updatedBy || '',
            updatedAt: raw.updatedAt || '',
            confirmedBy: raw.confirmedBy || raw.updatedBy || '',
            confirmedAt: raw.confirmedAt || raw.updatedAt || '',
            parsedGoogleMapsCoordinates: comparison.parsedCoordinates,
            coordinateDiscrepancyMeters: comparison.discrepancyMeters,
            hasCoordinateDiscrepancy: comparison.hasDiscrepancy,
        };
    }
    async getGeofenceSettings(companyId) {
        const cid = this.resolveCompanyId(companyId);
        // 1. Direct Hostinger VPS PostgreSQL query for company_settings scoped by company_id
        try {
            const res = await query(`SELECT setting_val, updated_at FROM public.company_settings WHERE company_id = $1 AND setting_key = $2 LIMIT 1`, [cid, 'geofence_config']);
            if (res.rows && res.rows[0]?.setting_val) {
                const v = res.rows[0].setting_val;
                const lat = Number(v.centerLat ?? v.latitude ?? 0);
                const lng = Number(v.centerLng ?? v.longitude ?? 0);
                if (isValidCoord(lat, lng)) {
                    return this.enrichGeofencePayload({
                        officeName: v.officeName || 'Main Office',
                        address: v.address || v.officeName || '',
                        lat,
                        lng,
                        radiusMeters: Number(v.radiusMeters) || 250,
                        isEnabled: v.enabled ?? v.isEnabled ?? true,
                        strictMode: v.enforceStrictly ?? v.strictMode ?? true,
                        googleMapsLink: v.googleMapsLink || buildCanonicalGoogleMapsUrl(lat, lng),
                        updatedBy: v.updatedBy || v.confirmedBy || '',
                        updatedAt: v.updatedAt || (res.rows[0].updated_at ? new Date(res.rows[0].updated_at).toISOString() : ''),
                        confirmedBy: v.confirmedBy || v.updatedBy || '',
                        confirmedAt: v.confirmedAt || v.updatedAt || '',
                    });
                }
            }
        }
        catch (err) {
            console.warn('PostgreSQL query error in getGeofenceSettings:', err.message);
        }
        // 2. Direct PostgreSQL query for geofence_config relational table scoped by company_id
        try {
            const gfRes = await query(`SELECT * FROM public.geofence_config WHERE company_id = $1 ORDER BY updated_at DESC LIMIT 1`, [cid]);
            if (gfRes.rows && gfRes.rows[0]) {
                const row = gfRes.rows[0];
                const lat = Number(row.center_lat || 0);
                const lng = Number(row.center_lng || 0);
                if (isValidCoord(lat, lng)) {
                    return this.enrichGeofencePayload({
                        officeName: row.office_name || 'Main Office',
                        address: row.office_name || '',
                        lat,
                        lng,
                        radiusMeters: Number(row.radius_meters) || 250,
                        isEnabled: row.enabled ?? true,
                        strictMode: row.enforce_strictly ?? true,
                        googleMapsLink: buildCanonicalGoogleMapsUrl(lat, lng),
                        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : '',
                    });
                }
            }
        }
        catch (err) {
            console.warn('PostgreSQL query error in geofence_config table:', err.message);
        }
        const memCached = this.inMemoryGeofenceSettingsByCompany.get(cid);
        if (memCached) {
            return memCached;
        }
        if (cid === 'company-a') {
            return this.enrichGeofencePayload({
                officeName: 'VRM Structures India Pvt Ltd',
                address: '',
                lat: 13.151660,
                lng: 80.208618,
                radiusMeters: 250,
                isEnabled: true,
                strictMode: true,
                googleMapsLink: 'https://www.google.com/maps?q=13.152218,80.209216',
            });
        }
        return this.enrichGeofencePayload({
            officeName: 'Office Location',
            address: '',
            lat: 0,
            lng: 0,
            radiusMeters: 250,
            isEnabled: false,
            strictMode: false,
            googleMapsLink: '',
        });
    }
    async updateGeofenceSettings(updates, companyId) {
        const cid = this.resolveCompanyId(companyId || updates?.company_id || updates?.companyId);
        const current = await this.getGeofenceSettings(cid);
        let lat = updates.latitude !== undefined
            ? Number(updates.latitude)
            : updates.centerLat !== undefined
                ? Number(updates.centerLat)
                : current.latitude;
        let lng = updates.longitude !== undefined
            ? Number(updates.longitude)
            : updates.centerLng !== undefined
                ? Number(updates.centerLng)
                : current.longitude;
        const rawLink = (updates.googleMapsLink !== undefined ? updates.googleMapsLink : current.googleMapsLink || '').trim();
        const parsedFromLink = rawLink ? parseGoogleMapsLink(rawLink) : null;
        // If the administrator explicitly confirmed the Google Maps link coordinates, or provided only a Google Maps link
        // without explicit lat/lng overrides, synchronize lat/lng from the parsed Google Maps URL.
        const hasExplicitLatLng = updates.latitude !== undefined ||
            updates.centerLat !== undefined ||
            updates.longitude !== undefined ||
            updates.centerLng !== undefined;
        if (parsedFromLink?.success &&
            parsedFromLink.lat !== null &&
            parsedFromLink.lng !== null &&
            (updates.confirmCoordinateSource === 'google_maps_link' || (!hasExplicitLatLng && updates.googleMapsLink !== undefined))) {
            lat = Number(parsedFromLink.lat.toFixed(6));
            lng = Number(parsedFromLink.lng.toFixed(6));
        }
        else {
            lat = Number(lat.toFixed(6));
            lng = Number(lng.toFixed(6));
        }
        const radius = Number(updates.radiusMeters ?? current.radiusMeters ?? 250);
        const isEnabled = updates.isEnabled !== undefined
            ? Boolean(updates.isEnabled)
            : updates.enabled !== undefined
                ? Boolean(updates.enabled)
                : current.isEnabled;
        const strictMode = updates.strictMode !== undefined
            ? Boolean(updates.strictMode)
            : updates.enforceStrictly !== undefined
                ? Boolean(updates.enforceStrictly)
                : current.strictMode;
        const officeName = (updates.officeName || current.officeName || 'VRM Structures India Pvt Ltd').trim();
        const address = (updates.address || current.address || officeName).trim();
        // Synchronize the Google Maps link with the confirmed coordinates unless synchronizeCoordinates is explicitly false
        const shouldSyncLink = updates.synchronizeCoordinates !== false;
        const linkComparison = compareOfficeCoordinates(lat, lng, rawLink);
        const googleMapsLink = shouldSyncLink && (linkComparison.hasDiscrepancy || !rawLink)
            ? buildCanonicalGoogleMapsUrl(lat, lng)
            : rawLink || buildCanonicalGoogleMapsUrl(lat, lng);
        const nowIso = new Date().toISOString();
        const actor = updates.confirmedBy || updates.updatedBy || current.updatedBy || 'Authorized Admin';
        const merged = this.enrichGeofencePayload({
            officeName,
            address,
            lat,
            lng,
            radiusMeters: radius,
            isEnabled,
            strictMode,
            googleMapsLink,
            updatedBy: actor,
            updatedAt: nowIso,
            confirmedBy: actor,
            confirmedAt: nowIso,
        });
        this.inMemoryGeofenceSettingsByCompany.set(cid, merged);
        const settingVal = {
            enabled: isEnabled,
            centerLat: lat,
            centerLng: lng,
            latitude: lat,
            longitude: lng,
            officeName,
            address,
            radiusMeters: radius,
            enforceStrictly: strictMode,
            googleMapsLink,
            updatedBy: actor,
            updatedAt: nowIso,
            confirmedBy: actor,
            confirmedAt: nowIso,
        };
        // 1. Persist to company_settings (PostgreSQL) scoped by company_id
        try {
            await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (company_id, setting_key) DO UPDATE
         SET setting_val = $3::jsonb, updated_at = NOW()`, [cid, 'geofence_config', JSON.stringify(settingVal)]);
        }
        catch (err) {
            console.warn('PostgreSQL save error in company_settings geofence_config:', err.message);
        }
        // 2. Synchronize to geofence_config table (PostgreSQL) scoped by company_id
        try {
            const gfExisting = await query(`SELECT id FROM public.geofence_config WHERE company_id = $1 LIMIT 1`, [cid]);
            if (gfExisting.rows && gfExisting.rows[0]) {
                await query(`UPDATE public.geofence_config
           SET office_name = $1, center_lat = $2, center_lng = $3, radius_meters = $4, enabled = $5, enforce_strictly = $6, updated_at = NOW()
           WHERE id = $7 AND company_id = $8`, [officeName, lat, lng, radius, isEnabled, strictMode, gfExisting.rows[0].id, cid]);
            }
            else {
                await query(`INSERT INTO public.geofence_config (company_id, office_name, center_lat, center_lng, radius_meters, enabled, enforce_strictly, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`, [cid, officeName, lat, lng, radius, isEnabled, strictMode]);
            }
        }
        catch (err) {
            console.warn('PostgreSQL save error in geofence_config table:', err.message);
        }
        return merged;
    }
    clearSmtpMemoryCacheForTests(companyId) {
        if (companyId) {
            delete inMemorySmtpConfigs[this.resolveCompanyId(companyId)];
        }
        else {
            for (const k of Object.keys(inMemorySmtpConfigs)) {
                delete inMemorySmtpConfigs[k];
            }
        }
    }
    async getCompanySmtpConfig(companyId) {
        const cId = this.resolveCompanyId(companyId);
        const candidateKeys = ['smtp_config', `smtp_config_${cId}`];
        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        if (isTestEnv && !query?.mock) {
            return inMemorySmtpConfigs[cId] || null;
        }
        // 1. Direct authoritative PostgreSQL query inside tenant RLS context so
        // unauthenticated flows (Forgot Password, Email OTP) and background jobs
        // ALWAYS hydrate saved SMTP config under FORCE ROW LEVEL SECURITY.
        try {
            const res = await runWithTenantContext(cId, false, () => query(`SELECT setting_key, setting_val
             FROM public.company_settings
            WHERE company_id = $1
              AND setting_key = ANY($2::text[])`, [cId, candidateKeys]));
            const byKey = new Map();
            for (const row of res.rows || [])
                byKey.set(row.setting_key, row.setting_val);
            for (const k of candidateKeys) {
                const val = byKey.get(k);
                if (val) {
                    const hasCreds = Boolean(val.senderEmail && val.appPasswordEncrypted);
                    // Backward compatibility: pre-existing saved DB rows without `connected` flag
                    // default to connected=true whenever valid credentials are stored.
                    const isConnected = val.connected !== undefined ? Boolean(val.connected) : hasCreds;
                    const config = {
                        companyId: cId,
                        smtpHost: val.smtpHost || 'smtp.gmail.com',
                        smtpPort: Number(val.smtpPort) || 587,
                        secure: val.secure ?? (Number(val.smtpPort) === 465),
                        senderEmail: val.senderEmail || '',
                        senderName: val.senderName || 'Businz HRMS',
                        appPasswordEncrypted: val.appPasswordEncrypted || '',
                        connected: isConnected,
                        verifiedAt: val.verifiedAt ?? (isConnected ? (val.updatedAt || null) : null),
                        disconnectedAt: val.disconnectedAt ?? null,
                        updatedAt: val.updatedAt || new Date().toISOString(),
                    };
                    inMemorySmtpConfigs[cId] = config;
                    return config;
                }
            }
            // DB query succeeded with 0 rows for this tenant — clear any stale RAM entry
            delete inMemorySmtpConfigs[cId];
            return null;
        }
        catch (err) {
            console.warn('PostgreSQL query error in getCompanySmtpConfig:', err.message);
        }
        return inMemorySmtpConfigs[cId] || null;
    }
    async saveCompanySmtpConfig(companyId, updates) {
        const cId = this.resolveCompanyId(companyId);
        const existing = await this.getCompanySmtpConfig(cId);
        const cleanHost = (updates.smtpHost || '').trim() || 'smtp.gmail.com';
        const cleanPort = Number(updates.smtpPort) || (cleanHost.includes('gmail') ? 587 : 465);
        const isSecure = updates.secure !== undefined ? Boolean(updates.secure) : cleanPort === 465;
        const cleanEmail = (updates.senderEmail || '').trim();
        let encryptedPassword = existing?.appPasswordEncrypted || '';
        if (updates.appPassword && updates.appPassword.trim() && !updates.appPassword.includes('•')) {
            // Strip any spaces from Google App Password
            const normalizedPassword = updates.appPassword.replace(/\s+/g, '').trim();
            encryptedPassword = encryptCredential(normalizedPassword);
        }
        const nowIso = new Date().toISOString();
        const isConnected = updates.connected !== undefined ? Boolean(updates.connected) : Boolean(cleanEmail && encryptedPassword);
        const verifiedAt = updates.verifiedAt !== undefined
            ? updates.verifiedAt
            : existing?.verifiedAt || (isConnected ? nowIso : null);
        const disconnectedAt = isConnected ? null : (updates.disconnectedAt || nowIso);
        const newConfig = {
            companyId: cId,
            smtpHost: cleanHost,
            smtpPort: cleanPort,
            secure: isSecure,
            senderEmail: cleanEmail,
            senderName: updates.senderName || existing?.senderName || 'Businz HRMS',
            appPasswordEncrypted: encryptedPassword,
            connected: isConnected,
            verifiedAt,
            disconnectedAt,
            updatedAt: nowIso,
        };
        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        if (isTestEnv && !query?.mock) {
            inMemorySmtpConfigs[cId] = newConfig;
            return newConfig;
        }
        // Persist durably in PostgreSQL public.company_settings inside tenant RLS context
        await runWithTenantContext(cId, false, () => query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
         VALUES ($1, 'smtp_config', $2::jsonb, NOW(), NOW())
         ON CONFLICT (company_id, setting_key)
         DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`, [cId, JSON.stringify(newConfig)]));
        inMemorySmtpConfigs[cId] = newConfig;
        return newConfig;
    }
    async disconnectCompanySmtpConfig(companyId) {
        const cId = this.resolveCompanyId(companyId);
        const existing = await this.getCompanySmtpConfig(cId);
        const nowIso = new Date().toISOString();
        const disconnectedConfig = {
            companyId: cId,
            smtpHost: existing?.smtpHost || 'smtp.gmail.com',
            smtpPort: existing?.smtpPort || 587,
            secure: existing?.secure ?? false,
            senderEmail: existing?.senderEmail || '',
            senderName: existing?.senderName || 'Businz HRMS',
            appPasswordEncrypted: existing?.appPasswordEncrypted || '',
            connected: false,
            verifiedAt: existing?.verifiedAt || null,
            disconnectedAt: nowIso,
            updatedAt: nowIso,
        };
        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        if (isTestEnv && !query?.mock) {
            inMemorySmtpConfigs[cId] = disconnectedConfig;
            return disconnectedConfig;
        }
        await runWithTenantContext(cId, false, () => query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
         VALUES ($1, 'smtp_config', $2::jsonb, NOW(), NOW())
         ON CONFLICT (company_id, setting_key)
         DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`, [cId, JSON.stringify(disconnectedConfig)]));
        inMemorySmtpConfigs[cId] = disconnectedConfig;
        return disconnectedConfig;
    }
    attendanceConfigCache = new Map();
    clearAttendanceConfigCache(companyId) {
        if (companyId) {
            this.attendanceConfigCache.delete(this.resolveCompanyId(companyId));
        }
        else {
            this.attendanceConfigCache.clear();
        }
    }
    async getAttendanceConfig(companyId) {
        const cid = this.resolveCompanyId(companyId);
        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        const nowMs = Date.now();
        const cached = this.attendanceConfigCache.get(cid);
        if (!isTestEnv && cached && nowMs - cached.fetchedAt < 30_000) {
            return cached.value;
        }
        const defaults = {
            attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
            attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
        };
        try {
            const res = await query(`SELECT setting_val FROM public.company_settings WHERE company_id = $1 AND setting_key = 'attendance_config_data' LIMIT 1`, [cid]);
            const raw = res.rows?.[0]?.setting_val;
            if (raw && typeof raw === 'object') {
                const merged = {
                    ...defaults,
                    ...raw,
                    attendanceDayStartTime: normalizeAttendanceDayStartTime(raw.attendanceDayStartTime || raw.attendance_day_start_time),
                    attendanceTimezone: typeof raw.attendanceTimezone === 'string' && raw.attendanceTimezone.trim()
                        ? raw.attendanceTimezone.trim()
                        : typeof raw.attendance_timezone === 'string' && raw.attendance_timezone.trim()
                            ? raw.attendance_timezone.trim()
                            : DEFAULT_ATTENDANCE_TIMEZONE,
                };
                this.attendanceConfigCache.set(cid, { value: merged, fetchedAt: nowMs });
                return merged;
            }
        }
        catch {
            // Fallback to defaults if table/column unavailable in test env
        }
        this.attendanceConfigCache.set(cid, { value: defaults, fetchedAt: nowMs });
        return defaults;
    }
    async updateAttendanceConfig(updates, updatedBy, companyId) {
        const cid = this.resolveCompanyId(companyId || updates?.company_id || updates?.companyId);
        const existing = await this.getAttendanceConfig(cid);
        const nextDayStart = normalizeAttendanceDayStartTime(updates.attendanceDayStartTime ?? updates.attendance_day_start_time ?? existing.attendanceDayStartTime);
        const nextTimezone = typeof (updates.attendanceTimezone ?? updates.attendance_timezone) === 'string' &&
            String(updates.attendanceTimezone ?? updates.attendance_timezone).trim()
            ? String(updates.attendanceTimezone ?? updates.attendance_timezone).trim()
            : existing.attendanceTimezone || DEFAULT_ATTENDANCE_TIMEZONE;
        const merged = {
            ...existing,
            ...updates,
            attendanceDayStartTime: nextDayStart,
            attendanceTimezone: nextTimezone,
            updatedBy: updatedBy || existing.updatedBy || 'Admin',
            updatedAt: new Date().toISOString(),
        };
        try {
            await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
         VALUES ($1, 'attendance_config_data', $2::jsonb, NOW(), NOW())
         ON CONFLICT (company_id, setting_key)
         DO UPDATE SET setting_val = $2::jsonb, updated_at = NOW()`, [cid, JSON.stringify(merged)]);
        }
        catch (err) {
            console.warn('PostgreSQL save error in updateAttendanceConfig:', err?.message || err);
        }
        this.attendanceConfigCache.set(cid, { value: merged, fetchedAt: Date.now() });
        return merged;
    }
}
export const settingsRepository = new SettingsRepository();
//# sourceMappingURL=settingsRepository.js.map