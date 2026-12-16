/**
 * WhatsApp CRM Repository for BUSINZ HRMS
 * Native Hostinger VPS PostgreSQL Operations via PostgREST Client
 * Portions adapted from wacrm (https://github.com/ArnasDon/wacrm)
 * Copyright (c) 2026 Arnas Donauskas - MIT License
 */
import crypto from 'crypto';
import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query } from '../config/database.js';
// Explicit lightweight projection for list/inbox views: omits 71MB+ base64 visiting_card_url blobs
const CRM_CONTACT_LIST_COLUMNS = 'id,company_id,phone,phone_normalized,name,email,company_name,designation,category,source_type,source_id,consent_status,consent_source,consent_timestamp,avatar_url,notes,created_at,updated_at,consent_recorded_by_id,consent_recorded_by_name,consent_notes';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isReusableHeaderMediaUrl = (val) => {
    const clean = String(val || '').trim();
    if (!clean)
        return false;
    const lower = clean.toLowerCase();
    if (lower.includes('scontent.whatsapp.net') ||
        lower.includes('scontent.') ||
        lower.includes('fbcdn.net') ||
        lower.includes('lookaside.fbsbx.com')) {
        return false;
    }
    return (/^https?:\/\//i.test(clean) ||
        clean.startsWith('/api/v1/crm/public-media/') ||
        clean.startsWith('/api/crm/public-media/'));
};
const META_DELETED_STATUSES = new Set(['DELETED', 'PENDING_DELETION']);
export const isDeletedMetaStatus = (status) => META_DELETED_STATUSES.has(String(status || '').trim().toUpperCase());
export const makeDeletedTemplateKey = (name, language) => `${String(name || '').toLowerCase().trim()}::${String(language || 'en').trim().toLowerCase()}`;
/**
 * Pure suppression check preventing deleted Meta/local templates from resurrecting on Sync Meta.
 * - Always suppresses Meta DELETED / PENDING_DELETION statuses.
 * - Always suppresses localOnly deletions unless the user explicitly recreates a draft.
 * - Suppresses Meta-deleted templates while Meta still returns the same meta_template_id
 *   (eventual consistency) or within a short grace window when no ID was recorded.
 * - Allows re-import if Meta returns a brand-new meta_template_id created later.
 */
export const isSuppressedMetaTemplate = (metaTmpl, deletedMap, nowMs = Date.now()) => {
    if (isDeletedMetaStatus(metaTmpl.status))
        return true;
    const cleanName = String(metaTmpl.name || '').toLowerCase().trim();
    if (!cleanName)
        return true;
    const key = makeDeletedTemplateKey(cleanName, metaTmpl.language);
    const wildcardKey = `${cleanName}::*`;
    const entry = deletedMap.get(key) || deletedMap.get(wildcardKey);
    if (!entry)
        return false;
    if (entry.localOnly)
        return true;
    const incomingMetaId = metaTmpl.id ? String(metaTmpl.id).trim() : '';
    if (entry.metaTemplateId && incomingMetaId) {
        // Same Meta template ID still being returned due to Meta eventual consistency
        return entry.metaTemplateId === incomingMetaId;
    }
    // No metaTemplateId recorded on one side: suppress for 30 minutes to cover Meta delete lag
    const deletedMs = Date.parse(entry.deletedAt || '');
    if (!Number.isFinite(deletedMs))
        return true;
    return nowMs - deletedMs < 30 * 60 * 1000;
};
export class CrmRepository {
    mediaAssetsTableReady = false;
    deletedTemplatesTableReady = false;
    async ensureDeletedTemplatesTable() {
        if (this.deletedTemplatesTableReady)
            return;
        await query(`
      CREATE TABLE IF NOT EXISTS public.crm_deleted_templates (
        id UUID PRIMARY KEY,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        template_name TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'en',
        meta_template_id TEXT,
        local_only BOOLEAN NOT NULL DEFAULT FALSE,
        deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_crm_deleted_templates_key UNIQUE (company_id, template_name, language)
      )
    `);
        this.deletedTemplatesTableReady = true;
    }
    async recordDeletedTemplate(params) {
        const companyId = params.companyId || 'company-a';
        const cleanName = String(params.name || '').toLowerCase().trim();
        if (!cleanName)
            return;
        const cleanLang = params.allLanguages ? '*' : String(params.language || 'en').trim().toLowerCase();
        const metaId = params.metaTemplateId ? String(params.metaTemplateId).trim() : null;
        const localOnly = Boolean(params.localOnly);
        try {
            await this.ensureDeletedTemplatesTable();
            await query(`INSERT INTO public.crm_deleted_templates
           (id, company_id, template_name, language, meta_template_id, local_only, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (company_id, template_name, language)
         DO UPDATE SET
           meta_template_id = COALESCE(EXCLUDED.meta_template_id, public.crm_deleted_templates.meta_template_id),
           local_only = EXCLUDED.local_only,
           deleted_at = NOW()`, [crypto.randomUUID(), companyId, cleanName, cleanLang, metaId, localOnly]);
        }
        catch (err) {
            console.warn('[CrmRepository] Failed to record deleted template tombstone:', err);
        }
    }
    async clearDeletedTemplate(companyId = 'company-a', name, language) {
        const cleanName = String(name || '').toLowerCase().trim();
        if (!cleanName)
            return;
        const cleanLang = String(language || 'en').trim().toLowerCase();
        try {
            await this.ensureDeletedTemplatesTable();
            await query(`DELETE FROM public.crm_deleted_templates
         WHERE company_id = $1
           AND template_name = $2
           AND (language = $3 OR language = '*')`, [companyId, cleanName, cleanLang]);
        }
        catch (err) {
            console.warn('[CrmRepository] Failed to clear deleted template tombstone:', err);
        }
    }
    async getDeletedTemplatesMap(companyId = 'company-a') {
        const map = new Map();
        try {
            await this.ensureDeletedTemplatesTable();
            const res = await query(`SELECT company_id, template_name, language, meta_template_id, local_only, deleted_at
         FROM public.crm_deleted_templates
         WHERE company_id = $1`, [companyId]);
            for (const row of res.rows || []) {
                const rec = {
                    companyId: row.company_id,
                    templateName: String(row.template_name || '').toLowerCase().trim(),
                    language: String(row.language || 'en').trim().toLowerCase(),
                    metaTemplateId: row.meta_template_id ? String(row.meta_template_id) : null,
                    localOnly: Boolean(row.local_only),
                    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : new Date().toISOString(),
                };
                map.set(`${rec.templateName}::${rec.language}`, rec);
            }
        }
        catch (err) {
            console.warn('[CrmRepository] Failed to load deleted template tombstones:', err);
        }
        return map;
    }
    async pruneObsoleteDeletedTemplates(companyId = 'company-a', activeMetaTemplates = []) {
        try {
            await this.ensureDeletedTemplatesTable();
            const activeByExact = new Set(activeMetaTemplates.map((t) => makeDeletedTemplateKey(t.name, t.language)));
            const activeByName = new Set(activeMetaTemplates.map((t) => String(t.name || '').toLowerCase().trim()));
            const res = await query(`SELECT id, template_name, language, local_only
         FROM public.crm_deleted_templates
         WHERE company_id = $1 AND local_only = FALSE`, [companyId]);
            for (const row of res.rows || []) {
                const name = String(row.template_name || '').toLowerCase().trim();
                const lang = String(row.language || 'en').trim().toLowerCase();
                const stillOnMeta = lang === '*' ? activeByName.has(name) : activeByExact.has(`${name}::${lang}`);
                if (!stillOnMeta) {
                    await query(`DELETE FROM public.crm_deleted_templates WHERE id = $1`, [row.id]);
                }
            }
        }
        catch (err) {
            console.warn('[CrmRepository] Failed to prune obsolete deleted template tombstones:', err);
        }
    }
    async ensureMediaAssetsTable() {
        if (this.mediaAssetsTableReady)
            return;
        await query(`
      CREATE TABLE IF NOT EXISTS public.crm_media_assets (
        id UUID PRIMARY KEY,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        data_base64 TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
        this.mediaAssetsTableReady = true;
    }
    async saveMediaAsset(params) {
        await this.ensureMediaAssetsTable();
        const id = crypto.randomUUID();
        const companyId = params.companyId || 'company-a';
        const safeName = String(params.filename || 'header-media')
            .replace(/[/\\?%*:|"<>]/g, '_')
            .slice(0, 140);
        const cleanMime = String(params.mimeType || 'image/png').split(';')[0].trim().toLowerCase();
        const base64 = params.buffer.toString('base64');
        const res = await query(`INSERT INTO public.crm_media_assets (id, company_id, filename, mime_type, byte_size, data_base64)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, company_id, filename, mime_type, byte_size, created_at`, [id, companyId, safeName, cleanMime, params.buffer.length, base64]);
        const row = res.rows[0];
        return {
            id: row.id,
            companyId: row.company_id,
            filename: row.filename,
            mimeType: row.mime_type,
            byteSize: Number(row.byte_size),
            createdAt: row.created_at,
        };
    }
    async getMediaAssetById(id) {
        const cleanId = String(id || '').trim();
        if (!UUID_REGEX.test(cleanId))
            return null;
        try {
            await this.ensureMediaAssetsTable();
            const res = await query(`SELECT id, company_id, filename, mime_type, byte_size, data_base64, created_at
         FROM public.crm_media_assets
         WHERE id = $1
         LIMIT 1`, [cleanId]);
            if (res.rows.length === 0)
                return null;
            const row = res.rows[0];
            return {
                id: row.id,
                companyId: row.company_id,
                filename: row.filename,
                mimeType: row.mime_type,
                byteSize: Number(row.byte_size),
                buffer: Buffer.from(row.data_base64, 'base64'),
                createdAt: row.created_at,
            };
        }
        catch (err) {
            console.warn('[CrmRepository] getMediaAssetById error:', err);
            return null;
        }
    }
    // ============================================================
    // 1. CONTACTS
    // ============================================================
    async getContacts(params) {
        const { companyId, search, category, consentStatus, limit = 50, offset = 0 } = params;
        const cleanCompany = String(companyId || 'company-a').trim() || 'company-a';
        try {
            const conditions = ['company_id = $1'];
            const values = [cleanCompany];
            let idx = 2;
            if (search && search.trim()) {
                const q = `%${search.trim().toLowerCase()}%`;
                conditions.push(`(LOWER(COALESCE(name, '')) LIKE $${idx} OR LOWER(COALESCE(phone, '')) LIKE $${idx} OR LOWER(COALESCE(company_name, '')) LIKE $${idx})`);
                values.push(q);
                idx++;
            }
            if (category && category !== 'ALL') {
                conditions.push(`category = $${idx}`);
                values.push(category);
                idx++;
            }
            if (consentStatus && consentStatus !== 'ALL') {
                conditions.push(`consent_status = $${idx}`);
                values.push(consentStatus);
                idx++;
            }
            const limitIdx = idx++;
            const offsetIdx = idx++;
            values.push(limit, offset);
            const res = await query(`SELECT ${CRM_CONTACT_LIST_COLUMNS}, COUNT(*) OVER()::int AS _total_count
         FROM public.crm_contacts
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`, values);
            const rows = res.rows || [];
            let total = rows.length > 0 ? Number(rows[0]._total_count || 0) : 0;
            if (rows.length === 0 && offset > 0) {
                const cntRes = await query(`SELECT COUNT(*)::int AS cnt FROM public.crm_contacts WHERE ${conditions.join(' AND ')}`, values.slice(0, values.length - 2));
                total = Number(cntRes.rows[0]?.cnt || 0);
            }
            return {
                contacts: rows.map(this.mapContactRow),
                total,
            };
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getContacts failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        let sbQuery = supabase.from('crm_contacts')
            .select(CRM_CONTACT_LIST_COLUMNS, { count: 'exact' })
            .eq('company_id', cleanCompany);
        if (search && search.trim()) {
            const q = `%${search.trim().toLowerCase()}%`;
            sbQuery = sbQuery.or(`name.ilike.${q},phone.ilike.${q},company_name.ilike.${q}`);
        }
        if (category && category !== 'ALL') {
            sbQuery = sbQuery.eq('category', category);
        }
        if (consentStatus && consentStatus !== 'ALL') {
            sbQuery = sbQuery.eq('consent_status', consentStatus);
        }
        sbQuery = sbQuery.order('created_at', { ascending: false }).range(offset, offset + limit - 1);
        const { data, count, error } = await sbQuery;
        if (error)
            throw new Error(error.message);
        return {
            contacts: (data || []).map(this.mapContactRow),
            total: count || 0
        };
    }
    async getContactById(idOrPhone, companyId = 'company-a') {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(idOrPhone || '').trim());
        let data = null;
        if (isUuid) {
            try {
                const sqlRes = await query(`SELECT * FROM public.crm_contacts WHERE company_id = $1 AND id = $2 LIMIT 1`, [companyId, idOrPhone.trim()]);
                if (sqlRes.rows.length > 0) {
                    data = sqlRes.rows[0];
                }
            }
            catch (err) {
                console.warn('[CrmRepository] SQL getContactById uuid failed:', err);
            }
        }
        if (!data) {
            const cleanPhone = String(idOrPhone || '').replace(/\D/g, '');
            if (cleanPhone) {
                const last10 = cleanPhone.length > 10 ? cleanPhone.slice(-10) : cleanPhone;
                const with91 = last10.length === 10 ? `91${last10}` : cleanPhone;
                try {
                    const sqlRes = await query(`SELECT * FROM public.crm_contacts 
             WHERE company_id = $1 
               AND (
                 phone = $2 
                 OR phone_normalized = $3 
                 OR phone_normalized = $4 
                 OR phone_normalized = $5 
                 OR phone_normalized LIKE '%' || $4
                 OR phone LIKE '%' || $4
               )
             ORDER BY created_at ASC
             LIMIT 1`, [companyId, idOrPhone, cleanPhone, last10, with91]);
                    if (sqlRes.rows.length > 0) {
                        data = sqlRes.rows[0];
                    }
                }
                catch (err) {
                    console.warn('[CrmRepository] SQL getContactById phone failed:', err);
                }
            }
        }
        // Fallback to PostgREST if direct SQL didn't find or errored
        if (!data) {
            const supabase = getSupabaseAdmin();
            if (isUuid) {
                const res = await supabase.from('crm_contacts')
                    .select('*')
                    .eq('company_id', companyId)
                    .eq('id', idOrPhone.trim())
                    .maybeSingle();
                data = res.data;
            }
            if (!data) {
                const cleanPhone = String(idOrPhone || '').replace(/\D/g, '');
                if (cleanPhone) {
                    const last10 = cleanPhone.length > 10 ? cleanPhone.slice(-10) : cleanPhone;
                    const res = await supabase.from('crm_contacts')
                        .select('*')
                        .eq('company_id', companyId)
                        .or(`phone.eq.${idOrPhone},phone_normalized.eq.${cleanPhone},phone_normalized.eq.${last10}`)
                        .limit(1)
                        .maybeSingle();
                    data = res.data;
                }
            }
        }
        if (!data)
            return null;
        // Duplicate-contact consent resolution: if status is Unknown or missing, check if another row with matching 10 digits has recorded consent
        if (!data.consent_status || data.consent_status === 'Unknown') {
            const clean = String(data.phone_normalized || data.phone || '').replace(/\D/g, '');
            const last10 = clean.slice(-10);
            if (last10.length === 10) {
                try {
                    const matchRes = await query(`SELECT consent_status, consent_source, consent_timestamp, consent_recorded_by_id, consent_recorded_by_name, consent_notes
             FROM public.crm_contacts 
             WHERE company_id = $1 
               AND right(phone_normalized, 10) = $2 
               AND consent_status IN ('Opted In', 'Opted Out')
               AND id <> $3
             ORDER BY updated_at DESC LIMIT 1`, [companyId, last10, data.id]);
                    if (matchRes.rows.length > 0) {
                        const m = matchRes.rows[0];
                        data.consent_status = m.consent_status;
                        data.consent_source = m.consent_source;
                        data.consent_timestamp = m.consent_timestamp;
                        data.consent_recorded_by_id = m.consent_recorded_by_id;
                        data.consent_recorded_by_name = m.consent_recorded_by_name;
                        data.consent_notes = m.consent_notes;
                    }
                }
                catch (e) {
                    console.warn('[CrmRepository] duplicate consent resolve error:', e);
                }
            }
        }
        // Employee avatar fallback: if avatar_url is missing, check linked employee record
        if (data && !data.avatar_url) {
            const clean = String(data.phone_normalized || data.phone || '').replace(/\D/g, '');
            const last10 = clean.slice(-10);
            if (last10.length === 10) {
                try {
                    const empRes = await query(`SELECT avatar_url FROM public.employees 
             WHERE company_id = $1 
               AND (
                 right(regexp_replace(phone, '\\D', '', 'g'), 10) = $2
                 OR right(regexp_replace(personal_mobile, '\\D', '', 'g'), 10) = $2
               )
               AND avatar_url IS NOT NULL AND avatar_url <> ''
             LIMIT 1`, [companyId, last10]);
                    if (empRes.rows.length > 0 && empRes.rows[0].avatar_url) {
                        data.avatar_url = empRes.rows[0].avatar_url;
                    }
                }
                catch (e) {
                    // ignore
                }
            }
        }
        return this.mapContactRow(data);
    }
    async upsertContact(data) {
        const supabase = getSupabaseAdmin();
        const cleanPhone = data.phone.replace(/\D/g, '');
        const last10 = cleanPhone.length > 10 ? cleanPhone.slice(-10) : cleanPhone;
        const with91 = last10.length === 10 ? `91${last10}` : cleanPhone;
        // Check existing contact by phone variations with direct SQL
        let existing = null;
        try {
            const existRes = await query(`SELECT * FROM public.crm_contacts 
         WHERE company_id = $1 
           AND (
             phone = $2 
             OR phone_normalized = $3 
             OR phone_normalized = $4 
             OR phone_normalized = $5 
             OR phone_normalized LIKE '%' || $4
             OR phone LIKE '%' || $4
           )
         ORDER BY created_at ASC
         LIMIT 1`, [data.companyId || 'company-a', data.phone, cleanPhone, last10, with91]);
            if (existRes.rows.length > 0) {
                existing = existRes.rows[0];
            }
        }
        catch (err) {
            console.warn('[CrmRepository] SQL upsertContact check failed:', err);
        }
        if (!existing && isRealSupabaseConfigured()) {
            const { data: pExisting } = await supabase.from('crm_contacts')
                .select('*')
                .eq('company_id', data.companyId || 'company-a')
                .or(`phone.eq.${data.phone},phone_normalized.eq.${cleanPhone},phone_normalized.eq.${last10}`)
                .maybeSingle();
            existing = pExisting;
        }
        const record = {
            company_id: data.companyId || 'company-a',
            phone: data.phone,
            phone_normalized: cleanPhone,
            name: data.name || data.phone,
            email: data.email || null,
            company_name: data.companyName || null,
            designation: data.designation || null,
            category: data.category || 'Customers',
            source_type: data.sourceType || 'MANUAL',
            source_id: data.sourceId || null,
            consent_status: !data.consentStatus || ['Unknown', 'Pending', ''].includes(String(data.consentStatus).trim())
                ? 'Opted In'
                : data.consentStatus,
            consent_source: data.consentSource || null,
            consent_timestamp: data.consentTimestamp || new Date().toISOString(),
            avatar_url: data.avatarUrl || null,
            visiting_card_url: data.visitingCardUrl || null,
            notes: data.notes || null,
            updated_at: new Date().toISOString()
        };
        if (existing?.id) {
            // Do not overwrite existing human name if incoming is just fallback
            const keepName = existing.name && existing.name !== existing.phone && (!data.name || data.name.startsWith('Customer '));
            if (keepName) {
                delete record.name;
            }
            try {
                const sqlUpd = await query(`UPDATE public.crm_contacts
              SET name = COALESCE($2, name),
                  email = COALESCE($3, email),
                  company_name = COALESCE($4, company_name),
                  designation = COALESCE($5, designation),
                  consent_status = COALESCE($6, consent_status),
                  consent_source = COALESCE($7, consent_source),
                  consent_timestamp = COALESCE($8::timestamptz, consent_timestamp),
                  updated_at = NOW()
            WHERE id = $1::uuid AND company_id = $9
            RETURNING *`, [
                    existing.id,
                    keepName ? null : record.name,
                    record.email,
                    record.company_name,
                    record.designation,
                    record.consent_status,
                    record.consent_source,
                    record.consent_timestamp,
                    record.company_id,
                ]);
                if (sqlUpd.rows[0])
                    return this.mapContactRow(sqlUpd.rows[0]);
            }
            catch {
                // Fallback to Supabase client
            }
            const { data: updated, error } = await supabase.from('crm_contacts')
                .update(record)
                .eq('id', existing.id)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapContactRow(updated);
        }
        else {
            try {
                const sqlIns = await query(`INSERT INTO public.crm_contacts (
             company_id, phone, name, email, company_name, designation, category,
             source_type, source_id, consent_status, consent_source, consent_timestamp,
             avatar_url, visiting_card_url, notes
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$13,$14,$15)
           RETURNING *`, [
                    record.company_id,
                    record.phone,
                    record.name,
                    record.email,
                    record.company_name,
                    record.designation,
                    record.category,
                    record.source_type,
                    record.source_id,
                    record.consent_status,
                    record.consent_source,
                    record.consent_timestamp,
                    record.avatar_url,
                    record.visiting_card_url,
                    record.notes,
                ]);
                if (sqlIns.rows[0])
                    return this.mapContactRow(sqlIns.rows[0]);
            }
            catch {
                // Fallback to Supabase client
            }
            const { data: created, error } = await supabase.from('crm_contacts')
                .insert(record)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapContactRow(created);
        }
    }
    async deleteContact(id, companyId = 'company-a') {
        try {
            const res = await query(`DELETE FROM public.crm_contacts WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
            return (res.rowCount || 0) >= 0;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL deleteContact failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { error } = await supabase.from('crm_contacts')
            .delete()
            .eq('id', id)
            .eq('company_id', companyId);
        return !error;
    }
    async recordConsent(params) {
        const { companyId, contactId, consentStatus, consentDate = new Date().toISOString(), source = 'Manual Entry / WhatsApp CRM', notes, recordedById, recordedByName } = params;
        const contact = await this.getContactById(contactId, companyId);
        if (!contact) {
            throw new Error(`Contact ${contactId} not found in company ${companyId}`);
        }
        const clean = String(contact.phoneNormalized || contact.phone || '').replace(/\D/g, '');
        const last10 = clean.slice(-10);
        // 1. Update crm_contacts (both this row and any duplicate row sharing the same 10-digit number)
        try {
            await query(`UPDATE public.crm_contacts
         SET consent_status = $1,
             consent_source = $2,
             consent_timestamp = $3,
             consent_recorded_by_id = $4,
             consent_recorded_by_name = $5,
             consent_notes = $6,
             updated_at = NOW()
         WHERE company_id = $7
           AND (id = $8 OR (right(phone_normalized, 10) = $9 AND $9 <> ''))`, [consentStatus, source, consentDate, recordedById || null, recordedByName || null, notes || null, companyId, contact.id, last10]);
        }
        catch (err) {
            console.warn('[CrmRepository] SQL recordConsent update failed:', err);
        }
        // 2. Sync to customer_contacts if corresponding row exists
        try {
            const enumVal = consentStatus === 'Opted Out' ? 'Opted Out' : (consentStatus === 'Opted In' ? 'Opted In' : 'Unknown');
            await query(`UPDATE public.customer_contacts
         SET consent_status = $1::hr_whatsapp_consent_status,
             consent_source = $2,
             consent_timestamp = $3,
             updated_at = NOW()
         WHERE company_id = $4
           AND (id::text = $5 OR right(regexp_replace(contact_number, '\\D', '', 'g'), 10) = $6)`, [enumVal, source, consentDate, companyId, contact.sourceId || '', last10]);
        }
        catch (err) {
            console.warn('[CrmRepository] customer_contacts consent sync failed:', err);
        }
        // 3. Insert audit entry into customer_consent_records
        try {
            const recStatus = consentStatus === 'Opted Out' ? 'Opted Out' : (consentStatus === 'Opted In' ? 'Opted In' : 'Unknown');
            await query(`INSERT INTO public.customer_consent_records (
           id,
           company_id,
           customer_contact_id,
           crm_contact_id,
           consent_status,
           source,
           purpose,
           recorded_by_id,
           recorded_by_name,
           timestamp,
           notes
         ) VALUES (
           gen_random_uuid(),
           $1,
           (SELECT id FROM public.customer_contacts WHERE company_id = $1 AND (id::text = $2 OR right(regexp_replace(contact_number, '\\D', '', 'g'), 10) = $3) LIMIT 1),
           $4,
           $5::hr_whatsapp_consent_status,
           $6,
           'WhatsApp Marketing & Service Communications',
           $7,
           $8,
           $9,
           $10
         )`, [
                companyId,
                contact.sourceId || '',
                last10,
                contact.id,
                recStatus,
                source,
                recordedById && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recordedById) ? recordedById : null,
                recordedByName || null,
                consentDate,
                notes || `Recorded via WhatsApp CRM by ${recordedByName || 'Authorized User'}`
            ]);
        }
        catch (err) {
            console.warn('[CrmRepository] customer_consent_records insert failed:', err);
        }
        const updated = await this.getContactById(contact.id, companyId);
        return updated || contact;
    }
    // ============================================================
    // 2. TAGS
    // ============================================================
    async getTags(companyId = 'company-a') {
        try {
            const res = await query(`SELECT * FROM public.crm_tags WHERE company_id = $1 ORDER BY name ASC`, [companyId]);
            return (res.rows || []).map((r) => ({
                id: r.id,
                companyId: r.company_id,
                name: r.name,
                color: r.color,
                createdAt: r.created_at,
            }));
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getTags failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_tags')
            .select('*')
            .eq('company_id', companyId)
            .order('name', { ascending: true });
        if (error)
            throw new Error(error.message);
        return (data || []).map((r) => ({
            id: r.id,
            companyId: r.company_id,
            name: r.name,
            color: r.color,
            createdAt: r.created_at
        }));
    }
    async createTag(companyId, name, color) {
        try {
            const res = await query(`INSERT INTO public.crm_tags (company_id, name, color)
         VALUES ($1, $2, $3)
         RETURNING *`, [companyId || 'company-a', name, color]);
            if (res.rows[0]) {
                const r = res.rows[0];
                return {
                    id: r.id,
                    companyId: r.company_id,
                    name: r.name,
                    color: r.color,
                    createdAt: r.created_at,
                };
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL createTag failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_tags')
            .insert({ company_id: companyId || 'company-a', name, color })
            .select()
            .single();
        if (error)
            throw new Error(error.message);
        return {
            id: data.id,
            companyId: data.company_id,
            name: data.name,
            color: data.color,
            createdAt: data.created_at
        };
    }
    async assignTagToContact(contactId, tagId, companyId = 'company-a') {
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        const checkRes = await query(`SELECT EXISTS(SELECT 1 FROM public.crm_contacts WHERE id = $1::uuid AND company_id = $3) AS contact_ok,
              EXISTS(SELECT 1 FROM public.crm_tags WHERE id = $2::uuid AND company_id = $3) AS tag_ok`, [contactId, tagId, cleanCompany]).catch(() => ({ rows: [] }));
        if (checkRes.rows[0] && (!checkRes.rows[0].contact_ok || !checkRes.rows[0].tag_ok)) {
            throw new Error('Contact or tag not found for this company');
        }
        try {
            await query(`INSERT INTO public.crm_contact_tags (contact_id, tag_id) VALUES ($1::uuid, $2::uuid) ON CONFLICT DO NOTHING`, [contactId, tagId]);
            return;
        }
        catch {
            // Fallback to Supabase client if direct PG insert failed
        }
        const supabase = getSupabaseAdmin();
        await supabase.from('crm_contact_tags').insert({ contact_id: contactId, tag_id: tagId });
    }
    async removeTagFromContact(contactId, tagId, companyId = 'company-a') {
        const cleanCompany = String(companyId || '').trim() || 'company-a';
        try {
            await query(`DELETE FROM public.crm_contact_tags ct
          USING public.crm_contacts c
          WHERE ct.contact_id = c.id
            AND ct.contact_id = $1::uuid
            AND ct.tag_id = $2::uuid
            AND c.company_id = $3`, [contactId, tagId, cleanCompany]);
            return;
        }
        catch {
            // Fallback to Supabase client
        }
        const supabase = getSupabaseAdmin();
        const { data: contactRow } = await supabase
            .from('crm_contacts')
            .select('id')
            .eq('id', contactId)
            .eq('company_id', cleanCompany)
            .maybeSingle();
        if (!contactRow)
            return;
        await supabase.from('crm_contact_tags').delete().eq('contact_id', contactId).eq('tag_id', tagId);
    }
    // ============================================================
    // 3. CONVERSATIONS
    // ============================================================
    async getConversationCounts(companyId = 'company-a') {
        const cleanCompanyId = companyId || 'company-a';
        try {
            const res = await query(`SELECT
           COUNT(*)::int AS all_count,
           COUNT(*) FILTER (WHERE COALESCE(unread_count, 0) > 0)::int AS unread_count,
           COALESCE(SUM(GREATEST(COALESCE(unread_count, 0), 0)), 0)::int AS unread_messages,
           COUNT(*) FILTER (WHERE LOWER(COALESCE(status, 'open')) = 'open')::int AS open_count,
           COUNT(*) FILTER (WHERE LOWER(COALESCE(status, 'open')) = 'closed')::int AS closed_count
         FROM public.crm_conversations
         WHERE company_id = $1`, [cleanCompanyId]);
            const row = res.rows?.[0];
            if (row) {
                return {
                    all: Number(row.all_count || 0),
                    unread: Number(row.unread_count || 0),
                    unreadMessages: Number(row.unread_messages || 0),
                    open: Number(row.open_count || 0),
                    closed: Number(row.closed_count || 0),
                };
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getConversationCounts failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const [allRes, unreadRes, openRes, closedRes] = await Promise.all([
            supabase.from('crm_conversations').select('id', { count: 'exact', head: true }).eq('company_id', cleanCompanyId),
            supabase.from('crm_conversations').select('unread_count', { count: 'exact' }).eq('company_id', cleanCompanyId).gt('unread_count', 0),
            supabase.from('crm_conversations').select('id', { count: 'exact', head: true }).eq('company_id', cleanCompanyId).eq('status', 'open'),
            supabase.from('crm_conversations').select('id', { count: 'exact', head: true }).eq('company_id', cleanCompanyId).eq('status', 'closed'),
        ]);
        const unreadMessages = (unreadRes.data || []).reduce((sum, r) => sum + Math.max(0, Number(r.unread_count || 0)), 0);
        return {
            all: allRes.count || 0,
            unread: unreadRes.count || 0,
            unreadMessages,
            open: openRes.count || 0,
            closed: closedRes.count || 0,
        };
    }
    async getConversationsPage(params) {
        const cleanCompanyId = params.companyId || 'company-a';
        const rawLimit = Number.isFinite(params.limit) ? Number(params.limit) : 500;
        const limit = Math.min(Math.max(1, rawLimit), 2000);
        const offset = Math.max(0, Number.isFinite(params.offset) ? Number(params.offset) : 0);
        const normalizedStatus = String(params.status || '').trim().toLowerCase();
        const searchTerm = String(params.search || '').trim();
        // 1. Prefer direct PostgreSQL query: supports >50 / >1000 rows cleanly, exact SQL search & unread filter
        try {
            const conditions = ['c.company_id = $1'];
            const values = [cleanCompanyId];
            if (normalizedStatus && normalizedStatus !== 'all') {
                if (normalizedStatus === 'unread') {
                    conditions.push('COALESCE(c.unread_count, 0) > 0');
                }
                else if (normalizedStatus === 'open') {
                    conditions.push(`LOWER(COALESCE(c.status, 'open')) = 'open'`);
                }
                else if (normalizedStatus === 'closed') {
                    conditions.push(`LOWER(COALESCE(c.status, 'open')) = 'closed'`);
                }
                else {
                    values.push(normalizedStatus);
                    conditions.push(`LOWER(COALESCE(c.status, 'open')) = $${values.length}`);
                }
            }
            if (params.assignedEmployeeId) {
                values.push(params.assignedEmployeeId);
                conditions.push(`c.assigned_employee_id = $${values.length}`);
            }
            if (searchTerm) {
                values.push(`%${searchTerm}%`);
                const pIdx = values.length;
                conditions.push(`(COALESCE(ct.name, '') ILIKE $${pIdx} OR COALESCE(ct.phone, '') ILIKE $${pIdx} OR COALESCE(ct.phone_normalized, '') ILIKE $${pIdx} OR COALESCE(c.last_message_text, '') ILIKE $${pIdx})`);
            }
            const limitIdx = values.length + 1;
            const offsetIdx = values.length + 2;
            values.push(limit, offset);
            const [rowsRes, counts] = await Promise.all([
                query(`SELECT
             c.*,
             COUNT(*) OVER()::int AS total_matches,
             ct.id AS joined_contact_id,
             ct.company_id AS joined_company_id,
             ct.phone AS joined_phone,
             ct.phone_normalized AS joined_phone_normalized,
             ct.name AS joined_name,
             ct.email AS joined_email,
             ct.company_name AS joined_company_name,
             ct.designation AS joined_designation,
             ct.category AS joined_category,
             ct.source_type AS joined_source_type,
             ct.source_id AS joined_source_id,
             ct.consent_status AS joined_consent_status,
             ct.consent_source AS joined_consent_source,
             ct.consent_timestamp AS joined_consent_timestamp,
             CASE
               WHEN ct.avatar_url LIKE 'data:%' AND length(ct.avatar_url) > 2048 THEN NULL
               ELSE ct.avatar_url
             END AS joined_avatar_url,
             ct.notes AS joined_notes,
             ct.created_at AS joined_created_at,
             ct.updated_at AS joined_updated_at,
             ct.consent_recorded_by_id AS joined_consent_recorded_by_id,
             ct.consent_recorded_by_name AS joined_consent_recorded_by_name,
             ct.consent_notes AS joined_consent_notes
           FROM public.crm_conversations c
           LEFT JOIN public.crm_contacts ct ON ct.id = c.contact_id
           WHERE ${conditions.join(' AND ')}
           ORDER BY COALESCE(c.last_message_at, c.updated_at, c.created_at) DESC
           LIMIT $${limitIdx} OFFSET $${offsetIdx}`, values),
                this.getConversationCounts(cleanCompanyId),
            ]);
            const rows = rowsRes.rows || [];
            const total = rows.length > 0 ? Number(rows[0].total_matches || rows.length) : 0;
            const conversations = rows.map((r) => {
                const contactObj = r.joined_contact_id
                    ? this.mapContactRow({
                        id: r.joined_contact_id,
                        company_id: r.joined_company_id,
                        phone: r.joined_phone,
                        phone_normalized: r.joined_phone_normalized,
                        name: r.joined_name,
                        email: r.joined_email,
                        company_name: r.joined_company_name,
                        designation: r.joined_designation,
                        category: r.joined_category,
                        source_type: r.joined_source_type,
                        source_id: r.joined_source_id,
                        consent_status: r.joined_consent_status,
                        consent_source: r.joined_consent_source,
                        consent_timestamp: r.joined_consent_timestamp,
                        avatar_url: r.joined_avatar_url,
                        notes: r.joined_notes,
                        created_at: r.joined_created_at,
                        updated_at: r.joined_updated_at,
                        consent_recorded_by_id: r.joined_consent_recorded_by_id,
                        consent_recorded_by_name: r.joined_consent_recorded_by_name,
                        consent_notes: r.joined_consent_notes,
                    })
                    : undefined;
                const baseConv = this.mapConversationRow({
                    ...r,
                    crm_contacts: r.joined_contact_id
                        ? {
                            name: r.joined_name,
                            phone: r.joined_phone,
                            category: r.joined_category,
                            avatar_url: r.joined_avatar_url,
                            consent_status: r.joined_consent_status,
                        }
                        : undefined,
                });
                return {
                    ...baseConv,
                    contact: contactObj,
                };
            });
            return { conversations, total, counts };
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getConversationsPage failed, falling back to PostgREST:', sqlErr);
        }
        // 2. Fallback to PostgREST (with proper unread_count > 0 handling)
        const supabase = getSupabaseAdmin();
        let q = supabase.from('crm_conversations')
            .select(`*, crm_contacts(${CRM_CONTACT_LIST_COLUMNS})`, { count: 'exact' })
            .eq('company_id', cleanCompanyId);
        if (normalizedStatus && normalizedStatus !== 'all') {
            if (normalizedStatus === 'unread') {
                q = q.gt('unread_count', 0);
            }
            else {
                q = q.eq('status', normalizedStatus);
            }
        }
        if (params.assignedEmployeeId) {
            q = q.eq('assigned_employee_id', params.assignedEmployeeId);
        }
        q = q.order('last_message_at', { ascending: false }).range(offset, offset + limit - 1);
        const [{ data, count, error }, counts] = await Promise.all([
            q,
            this.getConversationCounts(cleanCompanyId),
        ]);
        if (error)
            throw new Error(error.message);
        let mapped = (data || []).map((r) => ({
            ...this.mapConversationRow(r),
            contact: r.crm_contacts ? this.mapContactRow(r.crm_contacts) : undefined
        }));
        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            mapped = mapped.filter((c) => String(c.contactName || c.contact?.name || '').toLowerCase().includes(term) ||
                String(c.contactPhone || c.contact?.phone || '').toLowerCase().includes(term) ||
                String(c.lastMessageText || '').toLowerCase().includes(term));
        }
        return {
            conversations: mapped,
            total: searchTerm ? mapped.length : (count ?? mapped.length),
            counts,
        };
    }
    async getConversations(params) {
        const page = await this.getConversationsPage(params);
        return page.conversations;
    }
    async getConversationById(id, companyId = 'company-a') {
        const cleanId = String(id || '').trim();
        const cleanCompany = String(companyId || 'company-a').trim() || 'company-a';
        if (!UUID_REGEX.test(cleanId))
            return null;
        try {
            const res = await query(`SELECT
           c.*,
           ct.id AS joined_contact_id,
           ct.company_id AS joined_company_id,
           ct.phone AS joined_phone,
           ct.phone_normalized AS joined_phone_normalized,
           ct.name AS joined_name,
           ct.email AS joined_email,
           ct.company_name AS joined_company_name,
           ct.designation AS joined_designation,
           ct.category AS joined_category,
           ct.source_type AS joined_source_type,
           ct.source_id AS joined_source_id,
           ct.consent_status AS joined_consent_status,
           ct.consent_source AS joined_consent_source,
           ct.consent_timestamp AS joined_consent_timestamp,
           CASE
             WHEN ct.avatar_url LIKE 'data:%' AND length(ct.avatar_url) > 2048 THEN NULL
             ELSE ct.avatar_url
           END AS joined_avatar_url,
           ct.notes AS joined_notes,
           ct.created_at AS joined_created_at,
           ct.updated_at AS joined_updated_at,
           ct.consent_recorded_by_id AS joined_consent_recorded_by_id,
           ct.consent_recorded_by_name AS joined_consent_recorded_by_name,
           ct.consent_notes AS joined_consent_notes
         FROM public.crm_conversations c
         LEFT JOIN public.crm_contacts ct ON ct.id = c.contact_id
         WHERE c.id = $1::uuid AND c.company_id = $2
         LIMIT 1`, [cleanId, cleanCompany]);
            const r = res.rows[0];
            if (!r)
                return null;
            const contactObj = r.joined_contact_id
                ? this.mapContactRow({
                    id: r.joined_contact_id,
                    company_id: r.joined_company_id,
                    phone: r.joined_phone,
                    phone_normalized: r.joined_phone_normalized,
                    name: r.joined_name,
                    email: r.joined_email,
                    company_name: r.joined_company_name,
                    designation: r.joined_designation,
                    category: r.joined_category,
                    source_type: r.joined_source_type,
                    source_id: r.joined_source_id,
                    consent_status: r.joined_consent_status,
                    consent_source: r.joined_consent_source,
                    consent_timestamp: r.joined_consent_timestamp,
                    avatar_url: r.joined_avatar_url,
                    notes: r.joined_notes,
                    created_at: r.joined_created_at,
                    updated_at: r.joined_updated_at,
                    consent_recorded_by_id: r.joined_consent_recorded_by_id,
                    consent_recorded_by_name: r.joined_consent_recorded_by_name,
                    consent_notes: r.joined_consent_notes,
                })
                : undefined;
            const baseConv = this.mapConversationRow({
                ...r,
                crm_contacts: r.joined_contact_id
                    ? {
                        name: r.joined_name,
                        phone: r.joined_phone,
                        category: r.joined_category,
                        avatar_url: r.joined_avatar_url,
                        consent_status: r.joined_consent_status,
                    }
                    : undefined,
            });
            return {
                ...baseConv,
                contact: contactObj,
            };
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getConversationById failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_conversations')
            .select(`*, crm_contacts(${CRM_CONTACT_LIST_COLUMNS})`)
            .eq('id', cleanId)
            .eq('company_id', cleanCompany)
            .maybeSingle();
        if (error || !data)
            return null;
        return {
            ...this.mapConversationRow(data),
            contact: data.crm_contacts ? this.mapContactRow(data.crm_contacts) : undefined
        };
    }
    async getOrCreateConversation(contactId, companyId = 'company-a') {
        try {
            const existingSql = await query(`SELECT * FROM public.crm_conversations WHERE company_id = $1 AND contact_id = $2::uuid LIMIT 1`, [companyId, contactId]);
            if (existingSql.rows[0]) {
                return this.mapConversationRow(existingSql.rows[0]);
            }
            const createdSql = await query(`INSERT INTO public.crm_conversations (company_id, contact_id, status, last_message_at, unread_count)
         VALUES ($1, $2::uuid, 'open', NOW(), 0)
         ON CONFLICT (company_id, contact_id) DO UPDATE SET updated_at = NOW()
         RETURNING *`, [companyId, contactId]);
            if (createdSql.rows[0]) {
                return this.mapConversationRow(createdSql.rows[0]);
            }
        }
        catch {
            // Fallback to Supabase client
        }
        const supabase = getSupabaseAdmin();
        const { data: existing } = await supabase.from('crm_conversations')
            .select(`*, crm_contacts(${CRM_CONTACT_LIST_COLUMNS})`)
            .eq('company_id', companyId)
            .eq('contact_id', contactId)
            .maybeSingle();
        if (existing) {
            return {
                ...this.mapConversationRow(existing),
                contact: existing.crm_contacts ? this.mapContactRow(existing.crm_contacts) : undefined
            };
        }
        const { data: created, error } = await supabase.from('crm_conversations')
            .insert({
            company_id: companyId,
            contact_id: contactId,
            status: 'open',
            last_message_at: new Date().toISOString(),
            unread_count: 0
        })
            .select(`*, crm_contacts(${CRM_CONTACT_LIST_COLUMNS})`)
            .single();
        if (error)
            throw new Error(error.message);
        return {
            ...this.mapConversationRow(created),
            contact: created.crm_contacts ? this.mapContactRow(created.crm_contacts) : undefined
        };
    }
    async updateConversationAssignment(conversationId, employeeId, employeeName, companyId = 'company-a') {
        try {
            const res = await query(`UPDATE public.crm_conversations
         SET assigned_employee_id = $1,
             assigned_employee_name = $2,
             updated_at = NOW()
         WHERE id = $3::uuid AND company_id = $4`, [employeeId, employeeName, conversationId, companyId]);
            return (res.rowCount || 0) >= 0;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateConversationAssignment failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { error } = await supabase.from('crm_conversations')
            .update({
            assigned_employee_id: employeeId,
            assigned_employee_name: employeeName,
            updated_at: new Date().toISOString()
        })
            .eq('id', conversationId)
            .eq('company_id', companyId);
        return !error;
    }
    async updateConversationStatus(conversationId, status, companyId = 'company-a') {
        const cleanStatus = String(status || 'open').toLowerCase();
        const nowIso = new Date().toISOString();
        try {
            const res = await query(`UPDATE public.crm_conversations
         SET status = $1, updated_at = $2
         WHERE id = $3 AND company_id = $4
         RETURNING *`, [cleanStatus, nowIso, conversationId, companyId]);
            if (res.rows.length > 0) {
                return this.mapConversationRow(res.rows[0]);
            }
            return null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateConversationStatus failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_conversations')
            .update({ status: cleanStatus, updated_at: nowIso })
            .eq('id', conversationId)
            .eq('company_id', companyId)
            .select()
            .maybeSingle();
        if (error || !data)
            return null;
        return this.mapConversationRow(data);
    }
    async markConversationRead(conversationId, companyId = 'company-a') {
        const nowIso = new Date().toISOString();
        try {
            const res = await query(`UPDATE public.crm_conversations
         SET unread_count = 0, updated_at = $1
         WHERE id = $2 AND company_id = $3`, [nowIso, conversationId, companyId]);
            return (res.rowCount || 0) >= 0;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL markConversationRead failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { error } = await supabase.from('crm_conversations')
            .update({ unread_count: 0, updated_at: nowIso })
            .eq('id', conversationId)
            .eq('company_id', companyId);
        return !error;
    }
    async markConversationUnread(conversationId, companyId = 'company-a') {
        const nowIso = new Date().toISOString();
        try {
            const res = await query(`UPDATE public.crm_conversations
         SET unread_count = GREATEST(COALESCE(unread_count, 0), 1),
             updated_at = $1
         WHERE id = $2 AND company_id = $3
         RETURNING *`, [nowIso, conversationId, companyId]);
            if (res.rows.length > 0) {
                return this.mapConversationRow(res.rows[0]);
            }
            return null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL markConversationUnread failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_conversations')
            .update({ unread_count: 1, updated_at: nowIso })
            .eq('id', conversationId)
            .eq('company_id', companyId)
            .select()
            .maybeSingle();
        if (error || !data)
            return null;
        return this.mapConversationRow(data);
    }
    // ============================================================
    // 4. MESSAGES
    // ============================================================
    async getMessages(conversationId, companyId = 'company-a', limit = 50, offset = 0) {
        const cleanConvId = String(conversationId || '').trim();
        const cleanCompany = String(companyId || 'company-a').trim() || 'company-a';
        if (!UUID_REGEX.test(cleanConvId))
            return [];
        try {
            const res = await query(`SELECT *
         FROM public.crm_messages
         WHERE conversation_id = $1::uuid AND company_id = $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4`, [cleanConvId, cleanCompany, limit, offset]);
            return (res.rows || []).reverse().map(this.mapMessageRow);
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getMessages failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_messages')
            .select('*')
            .eq('conversation_id', cleanConvId)
            .eq('company_id', cleanCompany)
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);
        if (error)
            throw new Error(error.message);
        return (data || []).reverse().map(this.mapMessageRow);
    }
    async insertMessage(data) {
        const supabase = getSupabaseAdmin();
        // Prevent duplicate insertion if wamid already exists
        if (data.wamid) {
            try {
                const existRes = await query(`SELECT * FROM public.crm_messages WHERE wamid = $1 LIMIT 1`, [data.wamid]);
                if (existRes.rows.length > 0) {
                    console.log(`[CrmRepository] Message with wamid ${data.wamid} already exists. Returning existing.`);
                    return this.mapMessageRow(existRes.rows[0]);
                }
            }
            catch (err) {
                console.warn('[CrmRepository] Deduplication check failed:', err);
            }
        }
        let created = null;
        try {
            const insSql = await query(`INSERT INTO public.crm_messages (
           conversation_id, company_id, sender_type, sender_id, content_type,
           content_text, media_url, template_name, template_variables,
           interactive_payload, wamid, status, failure_reason
         ) VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13)
         RETURNING *`, [
                data.conversationId,
                data.companyId || 'company-a',
                data.senderType,
                data.senderId || (data.senderType === 'customer' ? 'CUSTOMER' : 'AGENT'),
                data.contentType,
                data.contentText || null,
                data.mediaUrl || null,
                data.templateName || null,
                data.templateVariables ? JSON.stringify(data.templateVariables) : null,
                data.interactivePayload ? JSON.stringify(data.interactivePayload) : null,
                data.wamid || null,
                data.status || 'sent',
                data.failureReason || null,
            ]);
            created = insSql.rows[0] || null;
        }
        catch {
            // Fallback to Supabase client
        }
        if (!created) {
            const { data: sbCreated, error } = await supabase.from('crm_messages')
                .insert({
                conversation_id: data.conversationId,
                company_id: data.companyId || 'company-a',
                sender_type: data.senderType,
                sender_id: data.senderId || (data.senderType === 'customer' ? 'CUSTOMER' : 'AGENT'),
                content_type: data.contentType,
                content_text: data.contentText || null,
                media_url: data.mediaUrl || null,
                template_name: data.templateName || null,
                template_variables: data.templateVariables || null,
                interactive_payload: data.interactivePayload || null,
                wamid: data.wamid || null,
                status: data.status || 'sent',
                failure_reason: data.failureReason || null
            })
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            created = sbCreated;
        }
        // Update conversation: last message, timestamp, reopen if customer message, and increment unread count
        const isCustomer = data.senderType === 'customer';
        const lastSnippet = data.contentText || (data.templateName ? `Template: ${data.templateName}` : data.contentType);
        const nowIso = new Date().toISOString();
        try {
            if (isCustomer) {
                await query(`UPDATE public.crm_conversations 
           SET last_message_text = $1,
               last_message_at = $2,
               updated_at = $2,
               status = 'open',
               unread_count = unread_count + 1
           WHERE id = $3`, [lastSnippet, nowIso, data.conversationId]);
            }
            else {
                await query(`UPDATE public.crm_conversations 
           SET last_message_text = $1,
               last_message_at = $2,
               updated_at = $2
           WHERE id = $3`, [lastSnippet, nowIso, data.conversationId]);
            }
        }
        catch (convErr) {
            console.warn('[CrmRepository] Error updating conversation metadata:', convErr);
        }
        return this.mapMessageRow(created);
    }
    async updateMessageStatusByWamid(wamid, status, failureReason) {
        try {
            const res = await query(`UPDATE public.crm_messages
         SET status = $1, failure_reason = $2
         WHERE wamid = $3`, [status, failureReason || null, wamid]);
            return (res.rowCount || 0) >= 0;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateMessageStatusByWamid failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { error } = await supabase.from('crm_messages')
            .update({
            status,
            failure_reason: failureReason || null
        })
            .eq('wamid', wamid);
        return !error;
    }
    /**
     * Checks if a contact has experienced a Meta Error 131049 (Marketing Delivery Restriction)
     * within the last cooldown period (default: 24 hours).
     */
    async getRecentMarketingRestriction(contactId, companyId = 'company-a', cooldownHours = 24) {
        let data = [];
        let sqlHandled = false;
        try {
            const convRes = await query(`SELECT id FROM public.crm_conversations WHERE contact_id = $1::uuid AND company_id = $2 LIMIT 1`, [contactId, companyId]);
            const convId = convRes.rows[0]?.id;
            if (!convId)
                return { isRestricted: false };
            const msgRes = await query(`SELECT created_at, failure_reason
         FROM public.crm_messages
         WHERE conversation_id = $1::uuid AND company_id = $2 AND status = 'failed'
         ORDER BY created_at DESC
         LIMIT 15`, [convId, companyId]);
            data = msgRes.rows || [];
            sqlHandled = true;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getRecentMarketingRestriction failed:', sqlErr);
        }
        if (!sqlHandled) {
            const supabase = getSupabaseAdmin();
            const { data: conv } = await supabase.from('crm_conversations')
                .select('id')
                .eq('contact_id', contactId)
                .eq('company_id', companyId)
                .maybeSingle();
            if (!conv) {
                return { isRestricted: false };
            }
            const { data: sbData, error } = await supabase.from('crm_messages')
                .select('created_at, failure_reason')
                .eq('conversation_id', conv.id)
                .eq('status', 'failed')
                .order('created_at', { ascending: false })
                .limit(15);
            if (error || !sbData || sbData.length === 0) {
                return { isRestricted: false };
            }
            data = sbData;
        }
        if (!data || data.length === 0) {
            return { isRestricted: false };
        }
        const restrictedMsg = data.find((m) => {
            const reason = String(m.failure_reason || '').toLowerCase();
            return reason.includes('131049') || reason.includes('healthy ecosystem') || reason.includes('marketing delivery restricted');
        });
        if (!restrictedMsg) {
            return { isRestricted: false };
        }
        const lastFailedAt = new Date(restrictedMsg.created_at);
        const cooldownMs = cooldownHours * 60 * 60 * 1000;
        const restrictedUntil = new Date(lastFailedAt.getTime() + cooldownMs);
        const now = Date.now();
        if (now < restrictedUntil.getTime()) {
            const remainingMs = restrictedUntil.getTime() - now;
            const remainingHours = Math.max(1, Math.ceil(remainingMs / (3600 * 1000)));
            return {
                isRestricted: true,
                restrictedUntil,
                lastFailedAt,
                remainingHours,
                failureReason: restrictedMsg.failure_reason
            };
        }
        return {
            isRestricted: false,
            restrictedUntil,
            lastFailedAt,
            remainingHours: 0,
            failureReason: restrictedMsg.failure_reason
        };
    }
    /**
     * Records a recipient in crm_broadcast_recipients and refreshes broadcast metrics
     */
    async recordBroadcastRecipient(data) {
        const sentAt = ['sent', 'delivered', 'read'].includes(data.status) ? new Date().toISOString() : null;
        try {
            await query(`INSERT INTO public.crm_broadcast_recipients (
           company_id, broadcast_id, contact_id, phone, wamid, status, sent_at, error_message
         ) VALUES (
           COALESCE($1, (SELECT company_id FROM public.crm_broadcasts WHERE id = $2::uuid LIMIT 1), 'company-a'),
           $2::uuid, $3::uuid, $4, $5, $6, $7::timestamptz, $8
         )`, [
                data.companyId || null,
                data.broadcastId,
                data.contactId,
                data.phone,
                data.wamid || null,
                data.status,
                sentAt,
                data.errorMessage || null,
            ]);
            await this.refreshBroadcastMetrics(data.broadcastId);
            return;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL recordBroadcastRecipient failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        await supabase.from('crm_broadcast_recipients').insert({
            broadcast_id: data.broadcastId,
            contact_id: data.contactId,
            phone: data.phone,
            wamid: data.wamid || null,
            status: data.status,
            sent_at: sentAt,
            error_message: data.errorMessage || null
        });
        await this.refreshBroadcastMetrics(data.broadcastId);
    }
    /**
     * Updates recipient delivery status (delivered, read, failed) from Meta Webhook wamid
     * and refreshes the parent broadcast campaign metrics
     */
    async updateBroadcastRecipientStatus(wamid, status, errorMessage) {
        const nowIso = new Date().toISOString();
        try {
            const sets = ['status = $1'];
            const vals = [status];
            let idx = 2;
            if (status === 'sent') {
                sets.push(`sent_at = $${idx++}::timestamptz`);
                vals.push(nowIso);
            }
            if (status === 'delivered') {
                sets.push(`delivered_at = $${idx++}::timestamptz`);
                vals.push(nowIso);
            }
            if (status === 'read') {
                sets.push(`read_at = $${idx++}::timestamptz`);
                vals.push(nowIso);
            }
            if (status === 'failed') {
                sets.push(`error_message = $${idx++}`);
                vals.push(errorMessage || null);
            }
            vals.push(wamid);
            const updRes = await query(`UPDATE public.crm_broadcast_recipients SET ${sets.join(', ')} WHERE wamid = $${idx} RETURNING broadcast_id`, vals);
            for (const item of updRes.rows || []) {
                if (item.broadcast_id) {
                    await this.refreshBroadcastMetrics(item.broadcast_id);
                }
            }
            return;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateBroadcastRecipientStatus failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const updateData = { status };
        if (status === 'sent')
            updateData.sent_at = nowIso;
        if (status === 'delivered')
            updateData.delivered_at = nowIso;
        if (status === 'read')
            updateData.read_at = nowIso;
        if (status === 'failed')
            updateData.error_message = errorMessage || null;
        const { data: updated, error } = await supabase.from('crm_broadcast_recipients')
            .update(updateData)
            .eq('wamid', wamid)
            .select('broadcast_id');
        if (!error && updated && updated.length > 0) {
            for (const item of updated) {
                if (item.broadcast_id) {
                    await this.refreshBroadcastMetrics(item.broadcast_id);
                }
            }
        }
    }
    /**
     * Recalculates metrics on crm_broadcasts from its recipients
     */
    async refreshBroadcastMetrics(broadcastId) {
        try {
            const aggRes = await query(`SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read', 'replied'))::int AS sent,
           COUNT(*) FILTER (WHERE status IN ('delivered', 'read', 'replied'))::int AS delivered,
           COUNT(*) FILTER (WHERE status IN ('read', 'replied'))::int AS read,
           COUNT(*) FILTER (WHERE status IN ('failed', 'skipped_no_consent'))::int AS failed
         FROM public.crm_broadcast_recipients
         WHERE broadcast_id = $1`, [broadcastId]);
            const row = aggRes.rows?.[0];
            if (row) {
                const total = Number(row.total || 0);
                const sent = Number(row.sent || 0);
                const delivered = Number(row.delivered || 0);
                const read = Number(row.read || 0);
                const failed = Number(row.failed || 0);
                let newStatus = 'sending';
                if (sent + failed >= total && total > 0) {
                    newStatus = failed === total ? 'failed' : 'sent';
                }
                await query(`UPDATE public.crm_broadcasts
           SET total_recipients = $1,
               sent_count = $2,
               delivered_count = $3,
               read_count = $4,
               failed_count = $5,
               status = $6,
               updated_at = $7
           WHERE id = $8`, [total, sent, delivered, read, failed, newStatus, new Date().toISOString(), broadcastId]);
                return;
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL refreshBroadcastMetrics failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data: recs, error } = await supabase.from('crm_broadcast_recipients')
            .select('status')
            .eq('broadcast_id', broadcastId);
        if (error || !recs)
            return;
        const total = recs.length;
        const sent = recs.filter((r) => ['sent', 'delivered', 'read', 'replied'].includes(r.status)).length;
        const delivered = recs.filter((r) => ['delivered', 'read', 'replied'].includes(r.status)).length;
        const read = recs.filter((r) => ['read', 'replied'].includes(r.status)).length;
        const failed = recs.filter((r) => ['failed', 'skipped_no_consent'].includes(r.status)).length;
        let newStatus = 'sending';
        if (sent + failed >= total && total > 0) {
            newStatus = (failed === total) ? 'failed' : 'sent';
        }
        await supabase.from('crm_broadcasts')
            .update({
            total_recipients: total,
            sent_count: sent,
            delivered_count: delivered,
            read_count: read,
            failed_count: failed,
            status: newStatus,
            updated_at: new Date().toISOString()
        })
            .eq('id', broadcastId);
    }
    // ============================================================
    // 5. BROADCASTS
    // ============================================================
    async getBroadcasts(companyId = 'company-a') {
        try {
            const res = await query(`SELECT * FROM public.crm_broadcasts WHERE company_id = $1 ORDER BY created_at DESC`, [companyId]);
            return (res.rows || []).map(this.mapBroadcastRow);
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getBroadcasts failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_broadcasts')
            .select('*')
            .eq('company_id', companyId)
            .order('created_at', { ascending: false });
        if (error)
            throw new Error(error.message);
        return (data || []).map(this.mapBroadcastRow);
    }
    async getBroadcastById(id, companyId = 'company-a') {
        // 1. Direct PostgreSQL query first (no PostgREST row cap; joins full contact metadata cleanly)
        try {
            const bRes = await query(`SELECT * FROM public.crm_broadcasts WHERE id = $1 AND company_id = $2 LIMIT 1`, [id, companyId]);
            if (bRes.rows.length === 0)
                return { broadcast: null, recipients: [] };
            const rRes = await query(`SELECT
           r.*,
           ct.name AS joined_contact_name,
           ct.company_name AS joined_company_name,
           ct.category AS joined_category
         FROM public.crm_broadcast_recipients r
         LEFT JOIN public.crm_contacts ct ON ct.id = r.contact_id
         WHERE r.broadcast_id = $1
         ORDER BY r.created_at ASC`, [id]);
            const recipients = (rRes.rows || []).map((r) => ({
                id: r.id,
                broadcastId: r.broadcast_id,
                contactId: r.contact_id,
                phone: r.phone,
                contactName: r.joined_contact_name || r.contact_name || r.phone,
                companyName: r.joined_company_name || null,
                category: r.joined_category || null,
                wamid: r.wamid,
                status: r.status,
                sentAt: r.sent_at,
                deliveredAt: r.delivered_at,
                readAt: r.read_at,
                repliedAt: r.replied_at,
                errorMessage: r.error_message,
                createdAt: r.created_at,
            }));
            return {
                broadcast: this.mapBroadcastRow(bRes.rows[0]),
                recipients,
            };
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getBroadcastById failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data: bData, error: bError } = await supabase.from('crm_broadcasts')
            .select('*')
            .eq('id', id)
            .eq('company_id', companyId)
            .maybeSingle();
        if (bError || !bData)
            return { broadcast: null, recipients: [] };
        const { data: rData } = await supabase.from('crm_broadcast_recipients')
            .select('*, crm_contacts(name, company_name, category)')
            .eq('broadcast_id', id)
            .order('created_at', { ascending: true });
        const recipients = (rData || []).map((r) => ({
            id: r.id,
            broadcastId: r.broadcast_id,
            contactId: r.contact_id,
            phone: r.phone,
            contactName: r.crm_contacts?.name || r.contact_name || r.phone,
            companyName: r.crm_contacts?.company_name || null,
            category: r.crm_contacts?.category || null,
            wamid: r.wamid,
            status: r.status,
            sentAt: r.sent_at,
            deliveredAt: r.delivered_at,
            readAt: r.read_at,
            repliedAt: r.replied_at,
            errorMessage: r.error_message,
            createdAt: r.created_at,
        }));
        return {
            broadcast: this.mapBroadcastRow(bData),
            recipients
        };
    }
    async createBroadcast(data) {
        try {
            const res = await query(`INSERT INTO public.crm_broadcasts (
           company_id, name, template_name, template_language, template_variables,
           audience_filter, scheduled_at, status, total_recipients, created_by_employee_id
         ) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::timestamptz,$8,$9,$10)
         RETURNING *`, [
                data.companyId || 'company-a',
                data.name,
                data.templateName,
                data.templateLanguage || 'en',
                data.templateVariables ? JSON.stringify(data.templateVariables) : null,
                data.audienceFilter ? JSON.stringify(data.audienceFilter) : null,
                data.scheduledAt || null,
                data.status || 'draft',
                data.totalRecipients || 0,
                data.createdByEmployeeId || null,
            ]);
            if (res.rows[0])
                return this.mapBroadcastRow(res.rows[0]);
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL createBroadcast failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data: created, error } = await supabase.from('crm_broadcasts')
            .insert({
            company_id: data.companyId || 'company-a',
            name: data.name,
            template_name: data.templateName,
            template_language: data.templateLanguage || 'en',
            template_variables: data.templateVariables || null,
            audience_filter: data.audienceFilter || null,
            scheduled_at: data.scheduledAt || null,
            status: data.status || 'draft',
            total_recipients: data.totalRecipients || 0,
            created_by_employee_id: data.createdByEmployeeId || null,
        })
            .select()
            .single();
        if (error)
            throw new Error(error.message);
        return this.mapBroadcastRow(created);
    }
    async updateBroadcastStatus(id, status, companyId = 'company-a') {
        try {
            const res = await query(`UPDATE public.crm_broadcasts
         SET status = $1, updated_at = NOW()
         WHERE id = $2::uuid AND company_id = $3
         RETURNING *`, [status, id, companyId]);
            return res.rows[0] ? this.mapBroadcastRow(res.rows[0]) : null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateBroadcastStatus failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
            .from('crm_broadcasts')
            .update({ status, updated_at: new Date().toISOString() })
            .eq('id', id)
            .eq('company_id', companyId)
            .select()
            .maybeSingle();
        if (error)
            throw new Error(error.message);
        return data ? this.mapBroadcastRow(data) : null;
    }
    // ============================================================
    // 6. ANALYTICS & DASHBOARD
    // ============================================================
    async getAnalyticsSummary(companyId = 'company-a') {
        try {
            const res = await query(`SELECT
           (SELECT COUNT(*)::int FROM public.crm_conversations WHERE company_id = $1) AS total_conversations,
           (SELECT COUNT(*)::int FROM public.crm_conversations WHERE company_id = $1 AND status = 'open') AS open_conversations,
           (SELECT COUNT(*)::int FROM public.crm_messages WHERE company_id = $1) AS messages_sent,
           (SELECT COUNT(*)::int FROM public.crm_broadcasts WHERE company_id = $1) AS active_broadcasts,
           (SELECT COUNT(*)::int FROM public.crm_contacts WHERE company_id = $1) AS total_contacts`, [companyId]);
            if (res.rows[0]) {
                const r = res.rows[0];
                return {
                    totalConversations: Number(r.total_conversations || 0),
                    openConversations: Number(r.open_conversations || 0),
                    totalContacts: Number(r.total_contacts || 0),
                    messagesSent: Number(r.messages_sent || 0),
                    messagesReceived: 0,
                    deliveryRate: 100,
                    readRate: 95,
                    activeBroadcasts: Number(r.active_broadcasts || 0),
                    whatsappHealth: 'CONNECTED',
                    qualityRating: 'GREEN',
                };
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getAnalyticsSummary failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const [cTotal, cOpen, mTotal, bTotal, contactsTotal] = await Promise.all([
            supabase.from('crm_conversations').select('*', { count: 'exact', head: true }).eq('company_id', companyId),
            supabase.from('crm_conversations').select('*', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', 'open'),
            supabase.from('crm_messages').select('*', { count: 'exact', head: true }).eq('company_id', companyId),
            supabase.from('crm_broadcasts').select('*', { count: 'exact', head: true }).eq('company_id', companyId),
            supabase.from('crm_contacts').select('*', { count: 'exact', head: true }).eq('company_id', companyId),
        ]);
        const messagesSent = mTotal.count || 0;
        const totalConversations = cTotal.count || 0;
        const openConversations = cOpen.count || 0;
        const totalContacts = contactsTotal.count || 0;
        const activeBroadcasts = bTotal.count || 0;
        return {
            totalConversations,
            openConversations,
            totalContacts,
            messagesSent,
            messagesReceived: 0,
            deliveryRate: 100,
            readRate: 95,
            activeBroadcasts,
            whatsappHealth: 'CONNECTED',
            qualityRating: 'GREEN'
        };
    }
    // ============================================================
    // 7. TEMPLATES
    // ============================================================
    async getTemplates(companyId = 'company-a', filters) {
        // 1. Prefer direct authoritative PostgreSQL query first (avoids PostgREST schema/cache drift)
        try {
            const conditions = [
                'company_id = $1',
                `UPPER(COALESCE(status, 'DRAFT')) NOT IN ('DELETED', 'PENDING_DELETION')`,
            ];
            const params = [companyId];
            if (filters?.category && filters.category !== 'ALL') {
                params.push(filters.category.toUpperCase());
                conditions.push(`category = $${params.length}`);
            }
            if (filters?.status && filters.status !== 'ALL') {
                params.push(filters.status.toUpperCase());
                conditions.push(`status = $${params.length}`);
            }
            if (filters?.search && filters.search.trim()) {
                params.push(`%${filters.search.trim()}%`);
                conditions.push(`(name ILIKE $${params.length} OR body_text ILIKE $${params.length})`);
            }
            const sqlRes = await query(`SELECT * FROM public.crm_templates
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at DESC`, params);
            return (sqlRes.rows || []).map((r) => this.mapTemplateRow(r));
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getTemplates failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        let q = supabase.from('crm_templates').select('*').eq('company_id', companyId);
        if (filters?.category && filters.category !== 'ALL') {
            q = q.eq('category', filters.category.toUpperCase());
        }
        if (filters?.status && filters.status !== 'ALL') {
            q = q.eq('status', filters.status.toUpperCase());
        }
        if (filters?.search && filters.search.trim()) {
            const term = `%${filters.search.trim()}%`;
            q = q.or(`name.ilike.${term},body_text.ilike.${term}`);
        }
        q = q.order('created_at', { ascending: false });
        const { data, error } = await q;
        if (error)
            throw new Error(error.message);
        return (data || [])
            .filter((r) => !isDeletedMetaStatus(r?.status))
            .map((r) => this.mapTemplateRow(r));
    }
    async getTemplateById(id, companyId = 'company-a') {
        // 1. Direct authoritative PostgreSQL query first
        try {
            const sqlRes = await query(`SELECT * FROM public.crm_templates WHERE id = $1 AND company_id = $2 LIMIT 1`, [id, companyId]);
            if (sqlRes.rows.length > 0) {
                return this.mapTemplateRow(sqlRes.rows[0]);
            }
            return null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL getTemplateById failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_templates')
            .select('*')
            .eq('id', id)
            .eq('company_id', companyId)
            .maybeSingle();
        if (error || !data)
            return null;
        return this.mapTemplateRow(data);
    }
    async saveTemplateDraft(data, companyId = 'company-a') {
        const cleanName = data.name.toLowerCase().trim();
        const cleanLang = data.language || 'en';
        const headerType = data.headerType || 'NONE';
        const headerContent = data.headerContent || null;
        const headerExample = data.headerExample || [];
        const bodyExampleValues = data.bodyExampleValues || [];
        const footerText = data.footerText || null;
        const buttons = data.buttons || [];
        const rawComponents = data.rawComponents || [];
        const category = data.category.toUpperCase();
        const nowIso = new Date().toISOString();
        // 1. Prefer direct authoritative PostgreSQL query first (avoids PostgREST cache/schema drift)
        try {
            let existingId = data.id && UUID_REGEX.test(data.id) ? data.id : null;
            let existingStatus = null;
            if (existingId) {
                const res = await query(`SELECT id, status FROM public.crm_templates WHERE id = $1 AND company_id = $2 LIMIT 1`, [existingId, companyId]);
                if (res.rows.length > 0) {
                    existingStatus = res.rows[0].status;
                }
                else {
                    existingId = null;
                }
            }
            if (!existingId) {
                const res = await query(`SELECT id, status FROM public.crm_templates
           WHERE company_id = $1 AND name = $2 AND language = $3
           LIMIT 1`, [companyId, cleanName, cleanLang]);
                if (res.rows.length > 0) {
                    existingId = res.rows[0].id;
                    existingStatus = res.rows[0].status;
                }
            }
            if (existingId) {
                const nextStatus = existingStatus === 'APPROVED' ? existingStatus : (data.status || 'DRAFT');
                const upd = await query(`UPDATE public.crm_templates
           SET name = $1,
               category = $2,
               language = $3,
               header_type = $4,
               header_content = $5,
               header_example = $6::jsonb,
               body_text = $7,
               body_example_values = $8::jsonb,
               footer_text = $9,
               buttons = $10::jsonb,
               raw_components = $11::jsonb,
               status = $12,
               updated_at = $13
           WHERE id = $14 AND company_id = $15
           RETURNING *`, [
                    cleanName,
                    category,
                    cleanLang,
                    headerType,
                    headerContent,
                    JSON.stringify(headerExample),
                    data.bodyText,
                    JSON.stringify(bodyExampleValues),
                    footerText,
                    JSON.stringify(buttons),
                    JSON.stringify(rawComponents),
                    nextStatus,
                    nowIso,
                    existingId,
                    companyId,
                ]);
                if (upd.rows.length > 0) {
                    return this.mapTemplateRow(upd.rows[0]);
                }
            }
            else {
                const ins = await query(`INSERT INTO public.crm_templates (
             company_id, name, category, language, header_type, header_content,
             header_example, body_text, body_example_values, footer_text,
             buttons, raw_components, status, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11::jsonb, $12::jsonb, $13, $14)
           RETURNING *`, [
                    companyId,
                    cleanName,
                    category,
                    cleanLang,
                    headerType,
                    headerContent,
                    JSON.stringify(headerExample),
                    data.bodyText,
                    JSON.stringify(bodyExampleValues),
                    footerText,
                    JSON.stringify(buttons),
                    JSON.stringify(rawComponents),
                    data.status || 'DRAFT',
                    nowIso,
                ]);
                if (ins.rows.length > 0) {
                    return this.mapTemplateRow(ins.rows[0]);
                }
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL saveTemplateDraft failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        // Find existing by ID or (company_id, name, language)
        let existingId = data.id || null;
        let existingStatus = null;
        if (!existingId) {
            const { data: match } = await supabase.from('crm_templates')
                .select('id, status')
                .eq('company_id', companyId)
                .eq('name', cleanName)
                .eq('language', cleanLang)
                .maybeSingle();
            if (match) {
                existingId = match.id;
                existingStatus = match.status;
            }
        }
        else {
            const { data: match } = await supabase.from('crm_templates')
                .select('status')
                .eq('id', existingId)
                .maybeSingle();
            if (match)
                existingStatus = match.status;
        }
        const payload = {
            company_id: companyId,
            name: cleanName,
            category,
            language: cleanLang,
            header_type: headerType,
            header_content: headerContent,
            header_example: headerExample,
            body_text: data.bodyText,
            body_example_values: bodyExampleValues,
            footer_text: footerText,
            buttons,
            raw_components: rawComponents,
            updated_at: nowIso
        };
        if (existingId) {
            if (existingStatus !== 'APPROVED') {
                payload.status = data.status || 'DRAFT';
            }
            const { data: updated, error } = await supabase.from('crm_templates')
                .update(payload)
                .eq('id', existingId)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapTemplateRow(updated);
        }
        else {
            payload.status = data.status || 'DRAFT';
            const { data: created, error } = await supabase.from('crm_templates')
                .insert(payload)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapTemplateRow(created);
        }
    }
    async updateTemplateHeaderMedia(id, companyId = 'company-a', headerUrl) {
        const cleanUrl = String(headerUrl || '').trim();
        const nowIso = new Date().toISOString();
        try {
            const existing = await query(`SELECT * FROM public.crm_templates WHERE id = $1 AND company_id = $2 LIMIT 1`, [id, companyId]);
            if (existing.rows.length === 0)
                return null;
            const row = existing.rows[0];
            const nextHeaderExample = JSON.stringify([cleanUrl]);
            const upd = await query(`UPDATE public.crm_templates
         SET header_content = $1,
             header_example = $2::jsonb,
             updated_at = $3
         WHERE id = $4 AND company_id = $5
         RETURNING *`, [cleanUrl, nextHeaderExample, nowIso, row.id, companyId]);
            if (upd.rows.length > 0) {
                return this.mapTemplateRow(upd.rows[0]);
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateTemplateHeaderMedia failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
            .from('crm_templates')
            .update({
            header_content: cleanUrl,
            header_example: [cleanUrl],
            updated_at: nowIso,
        })
            .eq('id', id)
            .eq('company_id', companyId)
            .select()
            .maybeSingle();
        if (error)
            throw new Error(error.message);
        return data ? this.mapTemplateRow(data) : null;
    }
    async updateTemplateStatus(id, update, companyId = 'company-a') {
        try {
            const res = await query(`UPDATE public.crm_templates
         SET status = $1,
             rejection_reason = $2,
             meta_template_id = COALESCE($3, meta_template_id),
             quality_score = COALESCE($4, quality_score),
             updated_at = NOW()
         WHERE id = $5::uuid AND company_id = $6
         RETURNING *`, [
                update.status,
                update.rejectionReason || null,
                update.metaTemplateId || null,
                update.qualityScore || null,
                id,
                companyId,
            ]);
            return res.rows[0] ? this.mapTemplateRow(res.rows[0]) : null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL updateTemplateStatus failed:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const updatePayload = {
            status: update.status,
            rejection_reason: update.rejectionReason || null,
            updated_at: new Date().toISOString()
        };
        if (update.metaTemplateId)
            updatePayload.meta_template_id = update.metaTemplateId;
        if (update.qualityScore)
            updatePayload.quality_score = update.qualityScore;
        const { data, error } = await supabase.from('crm_templates')
            .update(updatePayload)
            .eq('id', id)
            .eq('company_id', companyId)
            .select()
            .maybeSingle();
        if (error || !data)
            return null;
        return this.mapTemplateRow(data);
    }
    async upsertMetaTemplate(metaTmpl, companyId = 'company-a') {
        let headerType = 'NONE';
        let headerContent = null;
        let headerExample = null;
        let bodyText = '';
        let bodyExampleValues = null;
        let footerText = null;
        let buttons = [];
        if (Array.isArray(metaTmpl.components)) {
            for (const comp of metaTmpl.components) {
                if (comp.type === 'HEADER') {
                    headerType = comp.format || 'TEXT';
                    headerContent = comp.text || (headerType === 'IMAGE' ? 'https://hrms.businz.com/vrm-banner.png' : null);
                    headerExample = comp.example?.header_text || comp.example?.header_handle || null;
                }
                else if (comp.type === 'BODY') {
                    bodyText = comp.text || '';
                    bodyExampleValues = comp.example?.body_text?.[0] || null;
                }
                else if (comp.type === 'FOOTER') {
                    footerText = comp.text || null;
                }
                else if (comp.type === 'BUTTONS') {
                    buttons = (comp.buttons || []).map((b) => ({
                        type: b.type,
                        text: b.text,
                        url: b.url,
                        phoneNumber: b.phone_number,
                        example: b.example?.[0]
                    }));
                }
            }
        }
        const cleanName = metaTmpl.name.toLowerCase().trim();
        const cleanLang = metaTmpl.language || 'en';
        const normCategory = (metaTmpl.category || 'UTILITY').toUpperCase();
        const normStatus = (metaTmpl.status || 'PENDING').toUpperCase();
        const metaId = metaTmpl.id ? String(metaTmpl.id) : null;
        const nowIso = new Date().toISOString();
        const preserveCustomHeader = (existingRow) => {
            if (!existingRow || !['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerType))
                return;
            const existingHeaderContent = existingRow.header_content;
            const existingHeaderExample = Array.isArray(existingRow.header_example)
                ? existingRow.header_example[0]
                : typeof existingRow.header_example === 'string'
                    ? (() => { try {
                        const p = JSON.parse(existingRow.header_example);
                        return Array.isArray(p) ? p[0] : null;
                    }
                    catch {
                        return null;
                    } })()
                    : null;
            if (isReusableHeaderMediaUrl(existingHeaderContent)) {
                headerContent = String(existingHeaderContent).trim();
            }
            else if (isReusableHeaderMediaUrl(existingHeaderExample)) {
                headerContent = String(existingHeaderExample).trim();
            }
            if (isReusableHeaderMediaUrl(headerContent)) {
                headerExample = [headerContent];
            }
        };
        // 1. Prefer direct authoritative PostgreSQL upsert first (consistent with getTemplates/deleteTemplate)
        try {
            const existingRes = await query(`SELECT id, header_type, header_content, header_example
         FROM public.crm_templates
         WHERE company_id = $1 AND LOWER(name) = LOWER($2) AND language = $3
         LIMIT 1`, [companyId, cleanName, cleanLang]);
            const match = existingRes.rows?.[0] || null;
            preserveCustomHeader(match);
            if (match) {
                const upd = await query(`UPDATE public.crm_templates
           SET category = $1,
               status = $2,
               header_type = $3,
               header_content = $4,
               header_example = $5::jsonb,
               body_text = $6,
               body_example_values = $7::jsonb,
               footer_text = $8,
               buttons = $9::jsonb,
               raw_components = $10::jsonb,
               meta_template_id = $11,
               rejection_reason = $12,
               quality_score = $13,
               last_synced_at = $14,
               updated_at = $14
           WHERE id = $15 AND company_id = $16
           RETURNING *`, [
                    normCategory,
                    normStatus,
                    headerType,
                    headerContent,
                    JSON.stringify(headerExample || []),
                    bodyText,
                    JSON.stringify(bodyExampleValues || []),
                    footerText,
                    JSON.stringify(buttons),
                    JSON.stringify(metaTmpl.components || []),
                    metaId,
                    metaTmpl.rejected_reason || null,
                    metaTmpl.quality_score || null,
                    nowIso,
                    match.id,
                    companyId,
                ]);
                if (upd.rows.length > 0)
                    return this.mapTemplateRow(upd.rows[0]);
            }
            else {
                const ins = await query(`INSERT INTO public.crm_templates (
             company_id, name, category, language, status, header_type, header_content,
             header_example, body_text, body_example_values, footer_text, buttons,
             raw_components, meta_template_id, rejection_reason, quality_score,
             last_synced_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $17)
           RETURNING *`, [
                    companyId,
                    cleanName,
                    normCategory,
                    cleanLang,
                    normStatus,
                    headerType,
                    headerContent,
                    JSON.stringify(headerExample || []),
                    bodyText,
                    JSON.stringify(bodyExampleValues || []),
                    footerText,
                    JSON.stringify(buttons),
                    JSON.stringify(metaTmpl.components || []),
                    metaId,
                    metaTmpl.rejected_reason || null,
                    metaTmpl.quality_score || null,
                    nowIso,
                ]);
                if (ins.rows.length > 0)
                    return this.mapTemplateRow(ins.rows[0]);
            }
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL upsertMetaTemplate failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data: match } = await supabase.from('crm_templates')
            .select('id, header_type, header_content, header_example')
            .eq('company_id', companyId)
            .eq('name', cleanName)
            .eq('language', cleanLang)
            .maybeSingle();
        preserveCustomHeader(match);
        const record = {
            company_id: companyId,
            name: cleanName,
            category: normCategory,
            language: cleanLang,
            status: normStatus,
            header_type: headerType,
            header_content: headerContent,
            header_example: headerExample || [],
            body_text: bodyText,
            body_example_values: bodyExampleValues || [],
            footer_text: footerText,
            buttons: buttons,
            raw_components: metaTmpl.components || [],
            meta_template_id: metaId,
            rejection_reason: metaTmpl.rejected_reason || null,
            quality_score: metaTmpl.quality_score || null,
            last_synced_at: nowIso,
            updated_at: nowIso
        };
        if (match) {
            const { data: updated, error } = await supabase.from('crm_templates')
                .update(record)
                .eq('id', match.id)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapTemplateRow(updated);
        }
        else {
            const { data: created, error } = await supabase.from('crm_templates')
                .insert(record)
                .select()
                .single();
            if (error)
                throw new Error(error.message);
            return this.mapTemplateRow(created);
        }
    }
    async deleteTemplate(id, companyId = 'company-a', options) {
        const cleanName = options?.name ? String(options.name).toLowerCase().trim() : '';
        const cleanLang = options?.language ? String(options.language).trim() : '';
        // 1. Direct authoritative PostgreSQL DELETE first (avoids PostgREST Accept/GRANT/cache failures)
        try {
            let sqlRes;
            if (options?.deleteAllLanguagesByName && cleanName) {
                sqlRes = await query(`DELETE FROM public.crm_templates
           WHERE company_id = $1 AND (id = $2 OR LOWER(name) = LOWER($3))
           RETURNING *`, [companyId, id, cleanName]);
            }
            else if (cleanName && cleanLang) {
                sqlRes = await query(`DELETE FROM public.crm_templates
           WHERE company_id = $1 AND (id = $2 OR (LOWER(name) = LOWER($3) AND language = $4))
           RETURNING *`, [companyId, id, cleanName, cleanLang]);
            }
            else {
                sqlRes = await query(`DELETE FROM public.crm_templates
           WHERE id = $1 AND company_id = $2
           RETURNING *`, [id, companyId]);
            }
            if (sqlRes.rows.length > 0) {
                const primary = sqlRes.rows.find((r) => String(r.id) === String(id)) || sqlRes.rows[0];
                return this.mapTemplateRow(primary);
            }
            return null;
        }
        catch (sqlErr) {
            console.warn('[CrmRepository] Direct SQL deleteTemplate failed, falling back to PostgREST:', sqlErr);
        }
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('crm_templates')
            .delete()
            .eq('id', id)
            .eq('company_id', companyId)
            .select();
        if (error) {
            throw new Error(error.message || 'Database rejected template deletion');
        }
        if (!data || data.length === 0)
            return null;
        return this.mapTemplateRow(data[0]);
    }
    /**
     * Removes local Meta-synced templates (non-drafts with meta_template_id) that are
     * no longer present in Meta Cloud API after a successful Sync Meta operation.
     */
    async pruneMissingMetaTemplates(companyId = 'company-a', activeMetaTemplates = []) {
        const activeKeys = new Set(activeMetaTemplates.map((t) => `${String(t.name || '').toLowerCase().trim()}::${String(t.language || 'en').trim()}`));
        const existing = await this.getTemplates(companyId);
        const staleIds = existing
            .filter((t) => {
            if (t.status === 'DRAFT' || !t.metaTemplateId)
                return false;
            const key = `${String(t.name || '').toLowerCase().trim()}::${String(t.language || 'en').trim()}`;
            return !activeKeys.has(key);
        })
            .map((t) => t.id);
        let removedCount = 0;
        for (const staleId of staleIds) {
            const deleted = await this.deleteTemplate(staleId, companyId);
            if (deleted)
                removedCount++;
        }
        return removedCount;
    }
    // ============================================================
    // ROW MAPPERS
    // ============================================================
    mapContactRow(r) {
        return {
            id: r.id,
            companyId: r.company_id,
            phone: r.phone,
            phoneNormalized: r.phone_normalized,
            name: r.name,
            email: r.email,
            companyName: r.company_name,
            designation: r.designation,
            category: r.category,
            sourceType: r.source_type,
            sourceId: r.source_id,
            consentStatus: r.consent_status,
            consentSource: r.consent_source,
            consentTimestamp: r.consent_timestamp,
            consentRecordedById: r.consent_recorded_by_id,
            consentRecordedByName: r.consent_recorded_by_name,
            consentNotes: r.consent_notes,
            avatarUrl: r.avatar_url,
            visitingCardUrl: r.visiting_card_url,
            notes: r.notes,
            tags: Array.isArray(r.tags) ? r.tags : [],
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }
    mapConversationRow(r) {
        const contactRow = r.crm_contacts;
        return {
            id: r.id,
            companyId: r.company_id,
            contactId: r.contact_id,
            contactName: contactRow?.name || r.contact_name || undefined,
            contactPhone: contactRow?.phone || r.contact_phone || undefined,
            contactCategory: contactRow?.category || r.contact_category || undefined,
            contactAvatarUrl: contactRow?.avatar_url || r.contact_avatar_url || undefined,
            contactConsent: contactRow?.consent_status || undefined,
            status: r.status,
            assignedEmployeeId: r.assigned_employee_id,
            assignedEmployeeName: r.assigned_employee_name,
            lastMessageText: r.last_message_text,
            lastMessageAt: r.last_message_at,
            lastMessageTimestamp: r.last_message_at || r.updated_at || r.created_at,
            unreadCount: r.unread_count || 0,
            aiAutoreplyDisabled: Boolean(r.ai_autoreply_disabled),
            aiReplyCount: r.ai_reply_count || 0,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }
    mapMessageRow(r) {
        const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
        return {
            id: r.id,
            conversationId: r.conversation_id,
            companyId: r.company_id,
            senderType: r.sender_type,
            senderId: r.sender_id,
            contentType: r.content_type,
            contentText: r.content_text,
            mediaUrl: r.media_url,
            templateName: r.template_name,
            templateVariables: r.template_variables ? parse(r.template_variables) : undefined,
            interactivePayload: r.interactive_payload ? parse(r.interactive_payload) : undefined,
            wamid: r.wamid,
            status: r.status,
            failureReason: r.failure_reason,
            createdAt: r.created_at,
        };
    }
    mapBroadcastRow(r) {
        const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
        return {
            id: r.id,
            companyId: r.company_id,
            name: r.name,
            templateName: r.template_name,
            templateLanguage: r.template_language,
            templateVariables: r.template_variables ? parse(r.template_variables) : undefined,
            audienceFilter: r.audience_filter ? parse(r.audience_filter) : undefined,
            scheduledAt: r.scheduled_at,
            status: r.status,
            totalRecipients: r.total_recipients || 0,
            sentCount: r.sent_count || 0,
            deliveredCount: r.delivered_count || 0,
            readCount: r.read_count || 0,
            repliedCount: r.replied_count || 0,
            failedCount: r.failed_count || 0,
            createdByEmployeeId: r.created_by_employee_id,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }
    mapTemplateRow(r) {
        const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
        return {
            id: r.id,
            companyId: r.company_id,
            metaTemplateId: r.meta_template_id,
            name: r.name,
            category: r.category,
            language: r.language,
            status: r.status,
            headerType: r.header_type,
            headerContent: r.header_content,
            headerExample: r.header_example ? parse(r.header_example) : null,
            bodyText: r.body_text,
            bodyExampleValues: r.body_example_values ? parse(r.body_example_values) : null,
            footerText: r.footer_text,
            buttons: r.buttons ? parse(r.buttons) : null,
            rawComponents: r.raw_components ? parse(r.raw_components) : null,
            rejectionReason: r.rejection_reason,
            qualityScore: r.quality_score,
            lastSyncedAt: r.last_synced_at,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        };
    }
}
export const crmRepository = new CrmRepository();
//# sourceMappingURL=crmRepository.js.map