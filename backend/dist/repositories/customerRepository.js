import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query as pgQuery } from '../config/database.js';
// In-memory fallback buffers for offline / demo mode
const inMemoryCustomers = [];
const inMemoryConsents = [];
const inMemoryTemplates = [
    {
        id: 'tmpl-001',
        companyId: 'company-a',
        templateName: 'Customer Welcome',
        metaTemplateName: 'customer_welcome',
        category: 'UTILITY',
        language: 'en_US',
        bodyText: 'Hello {{customer_name}},\n\nGreetings from {{sender_company}}!\n\nThank you for connecting with our team. We look forward to staying in touch.\n\nBest Regards,\n{{sender_company}} Team',
        variableMapping: [
            { placeholder: '{{customer_name}}', metaParamIndex: 1, description: 'Customer Name' },
            { placeholder: '{{sender_company}}', metaParamIndex: 2, description: 'Sender Company Name' }
        ],
        sampleValues: {
            customer_name: 'John Doe',
            sender_company: 'Businz Enterprise'
        },
        status: 'APPROVED',
        isActive: true,
        createdAt: new Date().toISOString()
    },
    {
        id: 'tmpl-002',
        companyId: 'company-a',
        templateName: 'Meeting Follow-up',
        metaTemplateName: 'meeting_followup',
        category: 'UTILITY',
        language: 'en_US',
        bodyText: 'Hi {{customer_name}},\n\nIt was a pleasure meeting you today regarding {{customer_company}}.\n\nOur executive {{employee_name}} will share the detailed proposal shortly.\n\nFeel free to reach us at {{company_phone}}.\n\nRegards,\n{{sender_company}}',
        variableMapping: [
            { placeholder: '{{customer_name}}', metaParamIndex: 1, description: 'Customer Name' },
            { placeholder: '{{customer_company}}', metaParamIndex: 2, description: 'Customer Company' },
            { placeholder: '{{employee_name}}', metaParamIndex: 3, description: 'Executive Name' },
            { placeholder: '{{company_phone}}', metaParamIndex: 4, description: 'Company Phone' },
            { placeholder: '{{sender_company}}', metaParamIndex: 5, description: 'Sender Company' }
        ],
        sampleValues: {
            customer_name: 'Ananya Sharma',
            customer_company: 'Apex Tech Solutions',
            employee_name: 'Rajesh Kumar',
            company_phone: '+91 9876543210',
            sender_company: 'Businz Enterprise'
        },
        status: 'APPROVED',
        isActive: true,
        createdAt: new Date().toISOString()
    }
];
const inMemoryMessages = [];
export class CustomerRepository {
    // Normalize Indian mobile numbers: strip non-digits, if 10 digits add 91, if starts with 0 replace with 91
    normalizePhoneNumber(phone) {
        const digits = phone.replace(/\D/g, '');
        if (digits.length === 10) {
            return `91${digits}`;
        }
        if (digits.length === 11 && digits.startsWith('0')) {
            return `91${digits.slice(1)}`;
        }
        if (digits.length >= 11 && digits.startsWith('91')) {
            return digits;
        }
        return digits;
    }
    // 1. Generate Next Customer ID for company
    async generateCustomerId(companyId) {
        const year = new Date().getFullYear();
        const prefix = `CUST-${year}`;
        try {
            const sqlRes = await pgQuery(`SELECT public.next_customer_contact_id($1) AS id`, [companyId]);
            if (sqlRes.rows[0]?.id)
                return String(sqlRes.rows[0].id);
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL generateCustomerId fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const supabase = getSupabaseAdmin();
            const { data, error } = await supabase.rpc('next_customer_contact_id', { p_company_id: companyId });
            if (error || !data)
                throw new Error(`Customer ID generation failed: ${error?.message || 'empty database response'}`);
            return String(data);
        }
        const companyCustomers = inMemoryCustomers.filter(c => c.companyId === companyId);
        const nextNum = (companyCustomers.length + 1).toString().padStart(4, '0');
        return `${prefix}-${nextNum}`;
    }
    // 2. Find duplicates by phone within company
    async findDuplicateCustomer(companyId, phone, excludeId) {
        const normalized = this.normalizePhoneNumber(phone);
        const variants = Array.from(new Set([phone, normalized, `+${normalized}`].filter(Boolean)));
        try {
            const params = [companyId, variants];
            let sql = `SELECT * FROM public.customer_contacts WHERE company_id = $1 AND contact_number = ANY($2::text[])`;
            if (excludeId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(excludeId)) {
                sql += ` AND id <> $3::uuid`;
                params.push(excludeId);
            }
            sql += ` LIMIT 1`;
            const res = await pgQuery(sql, params);
            if (res.rows[0])
                return this.mapContactRow(res.rows[0]);
            return null;
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL findDuplicateCustomer fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const supabase = getSupabaseAdmin();
            let query = supabase
                .from('customer_contacts')
                .select('*')
                .eq('company_id', companyId)
                .in('contact_number', variants)
                .limit(1);
            if (excludeId)
                query = query.neq('id', excludeId);
            const { data, error } = await query.maybeSingle();
            if (error)
                throw new Error(`Duplicate check failed: ${error.message}`);
            if (data)
                return this.mapContactRow(data);
        }
        const match = inMemoryCustomers.find(c => c.companyId === companyId &&
            c.id !== excludeId &&
            (this.normalizePhoneNumber(c.contactNumber) === normalized || c.contactNumber === phone));
        return match || null;
    }
    // 2b. Find previously saved customer by scan_idempotency_key (prevents duplicate records on repeated Save taps/retries)
    async findCustomerByScanIdempotencyKey(companyId, scanIdempotencyKey) {
        const cleanKey = scanIdempotencyKey.trim();
        if (!cleanKey)
            return null;
        try {
            const res = await pgQuery(`SELECT * FROM public.customer_contacts WHERE company_id = $1 AND scan_idempotency_key = $2 LIMIT 1`, [companyId, cleanKey]);
            if (res.rows[0])
                return this.mapContactRow(res.rows[0]);
            return null;
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL findCustomerByScanIdempotencyKey fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('customer_contacts')
                    .select('*')
                    .eq('company_id', companyId)
                    .eq('scan_idempotency_key', cleanKey)
                    .limit(1)
                    .maybeSingle();
                if (!error && data)
                    return this.mapContactRow(data);
            }
            catch (err) {
                console.warn('Idempotency key lookup fallback:', err);
            }
        }
        const memMatch = inMemoryCustomers.find(c => c.companyId === companyId && c.scanIdempotencyKey === cleanKey);
        return memMatch || null;
    }
    // 3. Save or Update Customer Contact
    async saveCustomer(data) {
        const companyId = data.companyId || 'company-a';
        const now = new Date().toISOString();
        if (data.id) {
            // Update existing (Direct PostgreSQL first — FORCE RLS safe!)
            const consentVal = !data.consentStatus || data.consentStatus === 'Unknown' ? 'Opted In' : data.consentStatus;
            try {
                const sets = [
                    'customer_name = $1',
                    'company_name = $2',
                    'designation = $3',
                    'contact_number = $4',
                    'alternate_contact_number = $5',
                    'email = $6',
                    'address = $7',
                    'website = $8',
                    'consent_status = $9::hr_whatsapp_consent_status',
                    'consent_timestamp = COALESCE($10::timestamptz, consent_timestamp)',
                    'consent_source = COALESCE($11, consent_source)',
                    'consent_purpose = COALESCE($12, consent_purpose)',
                    'notes = $13',
                    'updated_at = $14::timestamptz',
                ];
                const vals = [
                    data.customerName,
                    data.companyName || null,
                    data.designation || null,
                    data.contactNumber,
                    data.alternateContactNumber || null,
                    data.email || null,
                    data.address || null,
                    data.website || null,
                    consentVal,
                    data.consentTimestamp || null,
                    data.consentSource || null,
                    data.consentPurpose || null,
                    data.notes || null,
                    now,
                ];
                let idx = 15;
                if (data.visitingCardUrl !== undefined) {
                    sets.push(`visiting_card_url = $${idx++}`);
                    vals.push(data.visitingCardUrl);
                }
                if (data.visitingCardBackUrl !== undefined) {
                    sets.push(`visiting_card_back_url = $${idx++}`);
                    vals.push(data.visitingCardBackUrl);
                }
                if (data.additionalContactDetails !== undefined) {
                    sets.push(`additional_contact_details = $${idx++}::jsonb`);
                    vals.push(JSON.stringify(data.additionalContactDetails || {}));
                }
                vals.push(data.id, companyId);
                const updRes = await pgQuery(`UPDATE public.customer_contacts SET ${sets.join(', ')}
           WHERE id = $${idx}::uuid AND company_id = $${idx + 1}
           RETURNING *`, vals);
                if (updRes.rows[0])
                    return this.mapContactRow(updRes.rows[0]);
            }
            catch (sqlErr) {
                console.warn('[CustomerRepository] Direct SQL update customer fallback:', sqlErr);
            }
            if (isRealSupabaseConfigured()) {
                const supabase = getSupabaseAdmin();
                const baseUpdate = {
                    customer_name: data.customerName,
                    company_name: data.companyName,
                    designation: data.designation,
                    contact_number: data.contactNumber,
                    alternate_contact_number: data.alternateContactNumber,
                    email: data.email,
                    address: data.address,
                    website: data.website,
                    ...(data.visitingCardUrl !== undefined ? { visiting_card_url: data.visitingCardUrl } : {}),
                    consent_status: !data.consentStatus || data.consentStatus === 'Unknown' ? 'Opted In' : data.consentStatus,
                    consent_timestamp: data.consentTimestamp,
                    consent_source: data.consentSource,
                    consent_purpose: data.consentPurpose,
                    notes: data.notes,
                    updated_at: now
                };
                const extendedUpdate = {
                    ...baseUpdate,
                    ...(data.visitingCardBackUrl !== undefined ? { visiting_card_back_url: data.visitingCardBackUrl } : {}),
                    ...(data.additionalContactDetails !== undefined ? { additional_contact_details: data.additionalContactDetails } : {})
                };
                let { data: updated, error } = await supabase
                    .from('customer_contacts')
                    .update(extendedUpdate)
                    .eq('id', data.id)
                    .eq('company_id', companyId)
                    .select()
                    .single();
                if (error && /visiting_card_back_url|additional_contact_details|schema cache/i.test(error.message || '')) {
                    ({ data: updated, error } = await supabase
                        .from('customer_contacts')
                        .update(baseUpdate)
                        .eq('id', data.id)
                        .eq('company_id', companyId)
                        .select()
                        .single());
                }
                if (error || !updated)
                    throw new Error(`Customer update failed: ${error?.message || 'record not found in company scope'}`);
                return this.mapContactRow(updated);
            }
            const index = inMemoryCustomers.findIndex(c => c.id === data.id);
            if (index !== -1) {
                const merged = { ...inMemoryCustomers[index], ...data, updatedAt: now };
                inMemoryCustomers[index] = merged;
                return merged;
            }
        }
        // Create new customer
        const customerId = await this.generateCustomerId(companyId);
        const newRecord = {
            id: data.id || `cust-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            companyId,
            customerId,
            customerName: data.customerName,
            companyName: data.companyName,
            designation: data.designation,
            contactNumber: data.contactNumber,
            alternateContactNumber: data.alternateContactNumber,
            email: data.email,
            address: data.address,
            website: data.website,
            visitingCardUrl: data.visitingCardUrl,
            visitingCardBackUrl: data.visitingCardBackUrl,
            additionalContactDetails: data.additionalContactDetails,
            scanIdempotencyKey: data.scanIdempotencyKey,
            collectedById: data.collectedById,
            collectedByName: data.collectedByName,
            collectedDate: data.collectedDate || now,
            consentStatus: !data.consentStatus || data.consentStatus === 'Unknown' ? 'Opted In' : data.consentStatus,
            consentTimestamp: data.consentTimestamp,
            consentSource: data.consentSource,
            consentPurpose: data.consentPurpose,
            lastWhatsappStatus: data.lastWhatsappStatus,
            notes: data.notes,
            createdAt: now,
            updatedAt: now
        };
        try {
            const insRes = await pgQuery(`INSERT INTO public.customer_contacts (
           company_id, customer_id, customer_name, company_name, designation,
           contact_number, alternate_contact_number, email, address, website,
           visiting_card_url, visiting_card_back_url, additional_contact_details, scan_idempotency_key,
           collected_by_id, collected_by_name, collected_date,
           consent_status, consent_timestamp, consent_source, consent_purpose, notes
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17::timestamptz,
           $18::hr_whatsapp_consent_status,$19::timestamptz,$20,$21,$22
         )
         RETURNING *`, [
                newRecord.companyId,
                newRecord.customerId,
                newRecord.customerName,
                newRecord.companyName || null,
                newRecord.designation || null,
                newRecord.contactNumber,
                newRecord.alternateContactNumber || null,
                newRecord.email || null,
                newRecord.address || null,
                newRecord.website || null,
                newRecord.visitingCardUrl || null,
                newRecord.visitingCardBackUrl || null,
                JSON.stringify(newRecord.additionalContactDetails || {}),
                newRecord.scanIdempotencyKey || null,
                newRecord.collectedById && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(newRecord.collectedById) ? newRecord.collectedById : null,
                newRecord.collectedByName || null,
                newRecord.collectedDate,
                newRecord.consentStatus,
                newRecord.consentTimestamp || null,
                newRecord.consentSource || null,
                newRecord.consentPurpose || null,
                newRecord.notes || null,
            ]);
            if (insRes.rows[0])
                return this.mapContactRow(insRes.rows[0]);
        }
        catch (sqlErr) {
            if (newRecord.scanIdempotencyKey && /uq_customer_contacts_scan_idem|duplicate key/i.test(sqlErr?.message || '')) {
                const raced = await this.findCustomerByScanIdempotencyKey(companyId, newRecord.scanIdempotencyKey);
                if (raced)
                    return raced;
            }
            console.warn('[CustomerRepository] Direct SQL insert customer fallback:', sqlErr?.message || sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const supabase = getSupabaseAdmin();
            const baseInsert = {
                company_id: newRecord.companyId,
                customer_id: newRecord.customerId,
                customer_name: newRecord.customerName,
                company_name: newRecord.companyName,
                designation: newRecord.designation,
                contact_number: newRecord.contactNumber,
                alternate_contact_number: newRecord.alternateContactNumber,
                email: newRecord.email,
                address: newRecord.address,
                website: newRecord.website,
                visiting_card_url: newRecord.visitingCardUrl,
                collected_by_id: newRecord.collectedById,
                collected_by_name: newRecord.collectedByName,
                collected_date: newRecord.collectedDate,
                consent_status: newRecord.consentStatus,
                consent_timestamp: newRecord.consentTimestamp,
                consent_source: newRecord.consentSource,
                consent_purpose: newRecord.consentPurpose,
                notes: newRecord.notes
            };
            const extendedInsert = {
                ...baseInsert,
                visiting_card_back_url: newRecord.visitingCardBackUrl,
                additional_contact_details: newRecord.additionalContactDetails || {},
                scan_idempotency_key: newRecord.scanIdempotencyKey
            };
            let { data: inserted, error } = await supabase
                .from('customer_contacts')
                .insert(extendedInsert)
                .select()
                .single();
            // Handle concurrent double-tap hitting unique scan_idempotency_key index cleanly
            if (error && newRecord.scanIdempotencyKey && /uq_customer_contacts_scan_idem|duplicate key/i.test(error.message || '')) {
                const raced = await this.findCustomerByScanIdempotencyKey(companyId, newRecord.scanIdempotencyKey);
                if (raced)
                    return raced;
            }
            if (error && /visiting_card_back_url|additional_contact_details|scan_idempotency_key|schema cache/i.test(error.message || '')) {
                ({ data: inserted, error } = await supabase
                    .from('customer_contacts')
                    .insert(baseInsert)
                    .select()
                    .single());
            }
            if (error || !inserted)
                throw new Error(`Customer persistence failed: ${error?.message || 'empty database response'}`);
            return this.mapContactRow(inserted);
        }
        inMemoryCustomers.unshift(newRecord);
        return newRecord;
    }
    // 4. Record WhatsApp Consent Audit
    async recordConsent(data) {
        const now = new Date().toISOString();
        const record = {
            id: `cns-${Date.now()}`,
            ...data,
            timestamp: now
        };
        try {
            await pgQuery(`INSERT INTO public.customer_consent_records (
           company_id, customer_contact_id, consent_status, source, purpose,
           recorded_by_id, recorded_by_name, ip_address, notes
         ) VALUES ($1,$2::uuid,$3::hr_whatsapp_consent_status,$4,$5,$6,$7,$8,$9)`, [
                record.companyId,
                record.customerContactId,
                record.consentStatus,
                record.source || null,
                record.purpose || null,
                record.recordedById && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(record.recordedById) ? record.recordedById : null,
                record.recordedByName || null,
                record.ipAddress || null,
                record.notes || null,
            ]);
            await pgQuery(`UPDATE public.customer_contacts
         SET consent_status = $1::hr_whatsapp_consent_status,
             consent_timestamp = $2::timestamptz,
             consent_source = $3,
             consent_purpose = $4
         WHERE id = $5::uuid AND company_id = $6`, [record.consentStatus, now, record.source || null, record.purpose || null, record.customerContactId, record.companyId]);
            return record;
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL recordConsent fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                await supabase.from('customer_consent_records').insert({
                    company_id: record.companyId,
                    customer_contact_id: record.customerContactId,
                    consent_status: record.consentStatus,
                    source: record.source,
                    purpose: record.purpose,
                    recorded_by_id: record.recordedById,
                    recorded_by_name: record.recordedByName,
                    ip_address: record.ipAddress,
                    notes: record.notes
                });
                // Also update contact's current consent fields
                await supabase.from('customer_contacts')
                    .update({
                    consent_status: record.consentStatus,
                    consent_timestamp: now,
                    consent_source: record.source,
                    consent_purpose: record.purpose
                })
                    .eq('id', record.customerContactId);
            }
            catch (err) {
                console.warn('Database error recording consent:', err);
            }
        }
        inMemoryConsents.unshift(record);
        const cIdx = inMemoryCustomers.findIndex(c => c.id === record.customerContactId);
        if (cIdx !== -1) {
            inMemoryCustomers[cIdx].consentStatus = record.consentStatus;
            inMemoryCustomers[cIdx].consentTimestamp = now;
            inMemoryCustomers[cIdx].consentSource = record.source;
            inMemoryCustomers[cIdx].consentPurpose = record.purpose;
        }
        return record;
    }
    // 5. Get Customers List with filtering, pagination & company scoping
    async getCustomers(options) {
        const { companyId, search, employeeName, collectedFrom, collectedTo, consentStatus, page = 1, pageSize = 10 } = options;
        if (isRealSupabaseConfigured()) {
            // Fast lightweight list query via direct PostgreSQL: omits multi-MB base64 visiting_card_url blobs
            // and returns has_visiting_card / has_visiting_card_back flags so list pages stay ~8 KB instead of 60+ MB.
            try {
                const conditions = ['company_id = $1'];
                const params = [companyId];
                let idx = 2;
                if (search && search.trim()) {
                    const likeVal = `%${search.trim()}%`;
                    conditions.push(`(customer_name ILIKE $${idx} OR company_name ILIKE $${idx} OR contact_number ILIKE $${idx} OR customer_id ILIKE $${idx})`);
                    params.push(likeVal);
                    idx++;
                }
                if (employeeName && employeeName !== 'All') {
                    conditions.push(`collected_by_name = $${idx}`);
                    params.push(employeeName);
                    idx++;
                }
                if (consentStatus && consentStatus !== 'All') {
                    conditions.push(`consent_status::text = $${idx}`);
                    params.push(consentStatus);
                    idx++;
                }
                if (collectedFrom) {
                    const fromIso = /^\d{4}-\d{2}-\d{2}$/.test(collectedFrom)
                        ? `${collectedFrom}T00:00:00.000Z`
                        : collectedFrom;
                    conditions.push(`collected_date >= $${idx}`);
                    params.push(fromIso);
                    idx++;
                }
                if (collectedTo) {
                    const toIso = /^\d{4}-\d{2}-\d{2}$/.test(collectedTo)
                        ? `${collectedTo}T23:59:59.999Z`
                        : collectedTo;
                    conditions.push(`collected_date <= $${idx}`);
                    params.push(toIso);
                    idx++;
                }
                const offsetVal = Math.max(0, (page - 1) * pageSize);
                const limitIdx = idx++;
                const offsetIdx = idx++;
                params.push(pageSize, offsetVal);
                const sql = `
          SELECT
            id, company_id, customer_id, customer_name, company_name, designation,
            contact_number, alternate_contact_number, email, address, website,
            CASE WHEN visiting_card_url LIKE 'data:%' THEN NULL ELSE visiting_card_url END AS visiting_card_url,
            CASE WHEN visiting_card_back_url LIKE 'data:%' THEN NULL ELSE visiting_card_back_url END AS visiting_card_back_url,
            (visiting_card_url IS NOT NULL AND visiting_card_url <> '') AS has_visiting_card,
            (visiting_card_back_url IS NOT NULL AND visiting_card_back_url <> '') AS has_visiting_card_back,
            additional_contact_details, scan_idempotency_key,
            collected_by_id, collected_by_name, collected_date,
            consent_status, consent_timestamp, consent_source, consent_purpose,
            last_whatsapp_status, notes, created_at, updated_at,
            COUNT(*) OVER()::int AS _total_count
          FROM public.customer_contacts
          WHERE ${conditions.join(' AND ')}
          ORDER BY collected_date DESC NULLS LAST, created_at DESC
          LIMIT $${limitIdx} OFFSET $${offsetIdx}
        `;
                const sqlRes = await pgQuery(sql, params);
                const rows = sqlRes.rows || [];
                let totalCount = rows.length > 0 ? Number(rows[0]._total_count || 0) : 0;
                if (rows.length === 0 && offsetVal > 0) {
                    const countRes = await pgQuery(`SELECT COUNT(*)::int AS cnt FROM public.customer_contacts WHERE ${conditions.join(' AND ')}`, params.slice(0, params.length - 2));
                    totalCount = Number(countRes.rows?.[0]?.cnt || 0);
                }
                return {
                    customers: rows.map(this.mapContactRow),
                    total: totalCount,
                    page,
                    pageSize,
                    totalPages: Math.max(1, Math.ceil(totalCount / pageSize))
                };
            }
            catch (sqlErr) {
                console.warn('Direct lightweight getCustomers fallback to PostgREST:', sqlErr);
            }
            try {
                const supabase = getSupabaseAdmin();
                let query = supabase
                    .from('customer_contacts')
                    .select('*', { count: 'exact' })
                    .eq('company_id', companyId);
                if (search && search.trim()) {
                    const q = search.trim();
                    query = query.or(`customer_name.ilike.%${q}%,company_name.ilike.%${q}%,contact_number.ilike.%${q}%,customer_id.ilike.%${q}%`);
                }
                if (employeeName && employeeName !== 'All') {
                    query = query.eq('collected_by_name', employeeName);
                }
                if (consentStatus && consentStatus !== 'All') {
                    query = query.eq('consent_status', consentStatus);
                }
                if (collectedFrom) {
                    const fromIso = /^\d{4}-\d{2}-\d{2}$/.test(collectedFrom)
                        ? `${collectedFrom}T00:00:00.000Z`
                        : collectedFrom;
                    query = query.gte('collected_date', fromIso);
                }
                if (collectedTo) {
                    const toIso = /^\d{4}-\d{2}-\d{2}$/.test(collectedTo)
                        ? `${collectedTo}T23:59:59.999Z`
                        : collectedTo;
                    query = query.lte('collected_date', toIso);
                }
                const fromIndex = (page - 1) * pageSize;
                const toIndex = fromIndex + pageSize - 1;
                const { data, count, error } = await query
                    .order('collected_date', { ascending: false })
                    .range(fromIndex, toIndex);
                if (data && !error) {
                    const totalCount = count || 0;
                    return {
                        customers: data.map(this.mapContactRow),
                        total: totalCount,
                        page,
                        pageSize,
                        totalPages: Math.max(1, Math.ceil(totalCount / pageSize))
                    };
                }
            }
            catch (err) {
                console.warn('Database error in getCustomers:', err);
            }
        }
        let filtered = inMemoryCustomers.filter(c => c.companyId === companyId);
        if (search && search.trim()) {
            const q = search.toLowerCase().trim();
            filtered = filtered.filter(c => c.customerName.toLowerCase().includes(q) ||
                (c.companyName && c.companyName.toLowerCase().includes(q)) ||
                c.contactNumber.includes(q) ||
                c.customerId.toLowerCase().includes(q));
        }
        if (employeeName && employeeName !== 'All') {
            filtered = filtered.filter(c => c.collectedByName === employeeName);
        }
        if (consentStatus && consentStatus !== 'All') {
            filtered = filtered.filter(c => c.consentStatus === consentStatus);
        }
        if (collectedFrom) {
            const fromDay = collectedFrom.slice(0, 10);
            filtered = filtered.filter(c => (c.collectedDate || '').slice(0, 10) >= fromDay);
        }
        if (collectedTo) {
            const toDay = collectedTo.slice(0, 10);
            filtered = filtered.filter(c => (c.collectedDate || '').slice(0, 10) <= toDay);
        }
        const total = filtered.length;
        const startIndex = (page - 1) * pageSize;
        const paginated = filtered.slice(startIndex, startIndex + pageSize);
        return {
            customers: paginated,
            total,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(total / pageSize))
        };
    }
    // 6. Get Single Customer by ID (supports UUID `id` or human-readable `customer_id`)
    async getCustomerById(id, companyId) {
        const cleanId = id.trim();
        if (!cleanId)
            return null;
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
        try {
            const res = await pgQuery(isUuid
                ? `SELECT * FROM public.customer_contacts WHERE id = $1::uuid AND company_id = $2 LIMIT 1`
                : `SELECT * FROM public.customer_contacts WHERE customer_id = $1 AND company_id = $2 LIMIT 1`, [cleanId, companyId]);
            if (res.rows[0])
                return this.mapContactRow(res.rows[0]);
            return null;
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL getCustomerById fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data } = await supabase
                    .from('customer_contacts')
                    .select('*')
                    .eq(isUuid ? 'id' : 'customer_id', cleanId)
                    .eq('company_id', companyId)
                    .maybeSingle();
                if (data)
                    return this.mapContactRow(data);
            }
            catch (err) {
                console.warn('Database error in getCustomerById:', err);
            }
        }
        return (inMemoryCustomers.find(c => c.companyId === companyId && (c.id === cleanId || c.customerId === cleanId)) || null);
    }
    // 6b. Fetch Multiple Customers by IDs within company scope
    async getCustomersByIds(ids, companyId) {
        const uniqueIds = Array.from(new Set(ids.map(v => v.trim()).filter(Boolean)));
        if (uniqueIds.length === 0)
            return [];
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const uuidIds = uniqueIds.filter(v => uuidRegex.test(v));
        const codeIds = uniqueIds.filter(v => !uuidRegex.test(v));
        try {
            const foundById = new Map();
            if (uuidIds.length > 0) {
                const res = await pgQuery(`SELECT * FROM public.customer_contacts WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyId, uuidIds]);
                for (const row of res.rows || []) {
                    const mapped = this.mapContactRow(row);
                    foundById.set(mapped.id, mapped);
                }
            }
            if (codeIds.length > 0) {
                const res = await pgQuery(`SELECT * FROM public.customer_contacts WHERE company_id = $1 AND customer_id = ANY($2::text[])`, [companyId, codeIds]);
                for (const row of res.rows || []) {
                    const mapped = this.mapContactRow(row);
                    foundById.set(mapped.id, mapped);
                }
            }
            return Array.from(foundById.values());
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL getCustomersByIds fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const supabase = getSupabaseAdmin();
            const foundById = new Map();
            if (uuidIds.length > 0) {
                const { data, error } = await supabase
                    .from('customer_contacts')
                    .select('*')
                    .eq('company_id', companyId)
                    .in('id', uuidIds);
                if (error)
                    throw new Error(`Failed to fetch contacts: ${error.message}`);
                for (const row of data || []) {
                    const mapped = this.mapContactRow(row);
                    foundById.set(mapped.id, mapped);
                }
            }
            if (codeIds.length > 0) {
                const { data, error } = await supabase
                    .from('customer_contacts')
                    .select('*')
                    .eq('company_id', companyId)
                    .in('customer_id', codeIds);
                if (error)
                    throw new Error(`Failed to fetch contacts: ${error.message}`);
                for (const row of data || []) {
                    const mapped = this.mapContactRow(row);
                    foundById.set(mapped.id, mapped);
                }
            }
            return Array.from(foundById.values());
        }
        return inMemoryCustomers.filter(c => c.companyId === companyId && (uniqueIds.includes(c.id) || uniqueIds.includes(c.customerId)));
    }
    // 6c. Delete Single Customer Contact (strictly tenant-scoped)
    async deleteCustomer(id, companyId) {
        const cleanId = id.trim();
        if (!cleanId)
            return null;
        try {
            const existing = await this.getCustomerById(cleanId, companyId);
            if (!existing)
                return null;
            const delRes = await pgQuery(`DELETE FROM public.customer_contacts WHERE id = $1::uuid AND company_id = $2 RETURNING *`, [existing.id, companyId]);
            if (!delRes.rows[0])
                return null;
            const memIdx = inMemoryCustomers.findIndex(c => c.companyId === companyId && (c.id === existing.id || c.customerId === existing.customerId));
            if (memIdx !== -1)
                inMemoryCustomers.splice(memIdx, 1);
            return this.mapContactRow(delRes.rows[0]);
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL deleteCustomer fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const existing = await this.getCustomerById(cleanId, companyId);
            if (!existing)
                return null;
            const supabase = getSupabaseAdmin();
            const { data, error } = await supabase
                .from('customer_contacts')
                .delete()
                .eq('id', existing.id)
                .eq('company_id', companyId)
                .select('*')
                .maybeSingle();
            if (error)
                throw new Error(`Failed to delete contact: ${error.message}`);
            if (!data)
                return null;
            // Keep in-memory buffer consistent if populated
            const memIdx = inMemoryCustomers.findIndex(c => c.companyId === companyId && (c.id === existing.id || c.customerId === existing.customerId));
            if (memIdx !== -1)
                inMemoryCustomers.splice(memIdx, 1);
            return this.mapContactRow(data);
        }
        const idx = inMemoryCustomers.findIndex(c => c.companyId === companyId && (c.id === cleanId || c.customerId === cleanId));
        if (idx === -1)
            return null;
        const [removed] = inMemoryCustomers.splice(idx, 1);
        for (let i = inMemoryConsents.length - 1; i >= 0; i--) {
            if (inMemoryConsents[i].customerContactId === removed.id) {
                inMemoryConsents.splice(i, 1);
            }
        }
        return removed;
    }
    // 6d. Bulk Delete Customer Contacts (strictly tenant-scoped)
    async deleteCustomers(ids, companyId) {
        const matches = await this.getCustomersByIds(ids, companyId);
        if (matches.length === 0) {
            return { deletedCount: 0, deletedIds: [], deletedCustomers: [] };
        }
        const matchedIds = matches.map(m => m.id);
        try {
            const delRes = await pgQuery(`DELETE FROM public.customer_contacts WHERE id = ANY($1::uuid[]) AND company_id = $2 RETURNING *`, [matchedIds, companyId]);
            const deletedCustomers = (delRes.rows || []).map(row => this.mapContactRow(row));
            const deletedIdSet = new Set(deletedCustomers.map(c => c.id));
            for (let i = inMemoryCustomers.length - 1; i >= 0; i--) {
                if (inMemoryCustomers[i].companyId === companyId && deletedIdSet.has(inMemoryCustomers[i].id)) {
                    inMemoryCustomers.splice(i, 1);
                }
            }
            return {
                deletedCount: deletedCustomers.length,
                deletedIds: deletedCustomers.map(c => c.id),
                deletedCustomers,
            };
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL deleteCustomers fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            const supabase = getSupabaseAdmin();
            const { data, error } = await supabase
                .from('customer_contacts')
                .delete()
                .in('id', matchedIds)
                .eq('company_id', companyId)
                .select('*');
            if (error)
                throw new Error(`Failed to delete contacts: ${error.message}`);
            const deletedCustomers = (data || []).map(row => this.mapContactRow(row));
            const deletedIdSet = new Set(deletedCustomers.map(c => c.id));
            for (let i = inMemoryCustomers.length - 1; i >= 0; i--) {
                if (inMemoryCustomers[i].companyId === companyId && deletedIdSet.has(inMemoryCustomers[i].id)) {
                    inMemoryCustomers.splice(i, 1);
                }
            }
            return {
                deletedCount: deletedCustomers.length,
                deletedIds: deletedCustomers.map(c => c.id),
                deletedCustomers
            };
        }
        const idSet = new Set(matchedIds);
        const deletedCustomers = [];
        for (let i = inMemoryCustomers.length - 1; i >= 0; i--) {
            if (inMemoryCustomers[i].companyId === companyId && idSet.has(inMemoryCustomers[i].id)) {
                deletedCustomers.push(inMemoryCustomers[i]);
                inMemoryCustomers.splice(i, 1);
            }
        }
        for (let i = inMemoryConsents.length - 1; i >= 0; i--) {
            if (idSet.has(inMemoryConsents[i].customerContactId)) {
                inMemoryConsents.splice(i, 1);
            }
        }
        return {
            deletedCount: deletedCustomers.length,
            deletedIds: deletedCustomers.map(c => c.id),
            deletedCustomers
        };
    }
    // 7. WhatsApp Templates: List
    async getTemplates(companyId) {
        try {
            const res = await pgQuery(`SELECT * FROM public.whatsapp_templates WHERE company_id = $1 ORDER BY created_at DESC`, [companyId]);
            if (res.rows && res.rows.length > 0) {
                return res.rows.map(this.mapTemplateRow);
            }
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL getTemplates fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('whatsapp_templates')
                    .select('*')
                    .eq('company_id', companyId)
                    .order('created_at', { ascending: false });
                if (data && !error && data.length > 0) {
                    return data.map(this.mapTemplateRow);
                }
            }
            catch (err) {
                console.warn('Database error in getTemplates:', err);
            }
        }
        return inMemoryTemplates.filter(t => t.companyId === companyId);
    }
    // 8. WhatsApp Templates: Save/Update
    async saveTemplate(template) {
        const now = new Date().toISOString();
        const companyId = template.companyId || 'company-a';
        if (template.id) {
            try {
                const res = await pgQuery(`UPDATE public.whatsapp_templates
           SET template_name = $1, meta_template_name = $2, meta_template_id = $3,
               category = $4, language = $5, body_text = $6,
               variable_mapping = $7::jsonb, sample_values = $8::jsonb,
               status = $9, rejection_reason = $10, is_active = $11, updated_at = $12::timestamptz
           WHERE id = $13::uuid AND company_id = $14
           RETURNING *`, [
                    template.templateName,
                    template.metaTemplateName || null,
                    template.metaTemplateId || null,
                    template.category || 'MARKETING',
                    template.language || 'en',
                    template.bodyText || '',
                    JSON.stringify(template.variableMapping || []),
                    JSON.stringify(template.sampleValues || {}),
                    template.status || 'DRAFT',
                    template.rejectionReason || null,
                    template.isActive !== undefined ? template.isActive : true,
                    now,
                    template.id,
                    companyId,
                ]);
                if (res.rows[0])
                    return this.mapTemplateRow(res.rows[0]);
            }
            catch (sqlErr) {
                console.warn('[CustomerRepository] Direct SQL update template fallback:', sqlErr);
            }
            if (isRealSupabaseConfigured()) {
                try {
                    const supabase = getSupabaseAdmin();
                    const { data, error } = await supabase
                        .from('whatsapp_templates')
                        .update({
                        template_name: template.templateName,
                        meta_template_name: template.metaTemplateName,
                        meta_template_id: template.metaTemplateId,
                        category: template.category,
                        language: template.language,
                        body_text: template.bodyText,
                        variable_mapping: template.variableMapping,
                        sample_values: template.sampleValues,
                        status: template.status,
                        rejection_reason: template.rejectionReason,
                        is_active: template.isActive,
                        updated_at: now
                    })
                        .eq('id', template.id)
                        .select()
                        .single();
                    if (data && !error)
                        return this.mapTemplateRow(data);
                }
                catch (err) {
                    console.warn('Database error updating template:', err);
                }
            }
            const idx = inMemoryTemplates.findIndex(t => t.id === template.id);
            if (idx !== -1) {
                const updated = { ...inMemoryTemplates[idx], ...template, updatedAt: now };
                inMemoryTemplates[idx] = updated;
                return updated;
            }
        }
        const newTmpl = {
            id: template.id || `tmpl-${Date.now()}`,
            companyId,
            templateName: template.templateName,
            metaTemplateName: template.metaTemplateName,
            metaTemplateId: template.metaTemplateId,
            category: template.category,
            language: template.language,
            bodyText: template.bodyText,
            variableMapping: template.variableMapping || [],
            sampleValues: template.sampleValues || {},
            status: template.status || 'DRAFT',
            rejectionReason: template.rejectionReason,
            isActive: template.isActive !== undefined ? template.isActive : true,
            createdById: template.createdById,
            createdAt: now,
            updatedAt: now
        };
        try {
            const res = await pgQuery(`INSERT INTO public.whatsapp_templates (
           company_id, template_name, meta_template_name, meta_template_id,
           category, language, body_text, variable_mapping, sample_values,
           status, rejection_reason, is_active, created_by_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)
         RETURNING *`, [
                newTmpl.companyId,
                newTmpl.templateName,
                newTmpl.metaTemplateName || null,
                newTmpl.metaTemplateId || null,
                newTmpl.category || 'MARKETING',
                newTmpl.language || 'en',
                newTmpl.bodyText || '',
                JSON.stringify(newTmpl.variableMapping || []),
                JSON.stringify(newTmpl.sampleValues || {}),
                newTmpl.status || 'DRAFT',
                newTmpl.rejectionReason || null,
                newTmpl.isActive,
                newTmpl.createdById || null,
            ]);
            if (res.rows[0])
                return this.mapTemplateRow(res.rows[0]);
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL insert template fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('whatsapp_templates')
                    .insert({
                    company_id: newTmpl.companyId,
                    template_name: newTmpl.templateName,
                    meta_template_name: newTmpl.metaTemplateName,
                    meta_template_id: newTmpl.metaTemplateId,
                    category: newTmpl.category,
                    language: newTmpl.language,
                    body_text: newTmpl.bodyText,
                    variable_mapping: newTmpl.variableMapping,
                    sample_values: newTmpl.sampleValues,
                    status: newTmpl.status,
                    rejection_reason: newTmpl.rejectionReason,
                    is_active: newTmpl.isActive,
                    created_by_id: newTmpl.createdById
                })
                    .select()
                    .single();
                if (data && !error)
                    return this.mapTemplateRow(data);
            }
            catch (err) {
                console.warn('Database error inserting template:', err);
            }
        }
        inMemoryTemplates.unshift(newTmpl);
        return newTmpl;
    }
    // 9. Save WhatsApp Message
    async saveMessage(msg) {
        const now = new Date().toISOString();
        const newMsg = {
            id: msg.id || `wmsg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            companyId: msg.companyId,
            customerContactId: msg.customerContactId,
            customerName: msg.customerName,
            recipientPhone: msg.recipientPhone,
            templateId: msg.templateId,
            templateName: msg.templateName,
            renderedBody: msg.renderedBody,
            sentById: msg.sentById,
            sentByName: msg.sentByName,
            providerMessageId: msg.providerMessageId,
            status: msg.status || 'queued',
            errorCode: msg.errorCode,
            errorMessage: msg.errorMessage,
            sentAt: msg.sentAt || now,
            deliveredAt: msg.deliveredAt,
            readAt: msg.readAt,
            rawResponse: msg.rawResponse,
            createdAt: now,
            updatedAt: now
        };
        try {
            const res = await pgQuery(`INSERT INTO public.whatsapp_messages (
           company_id, customer_contact_id, customer_name, recipient_phone,
           template_id, template_name, rendered_body, sent_by_id, sent_by_name,
           provider_message_id, status, error_code, error_message, sent_at, raw_response
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::timestamptz,$15::jsonb)
         RETURNING *`, [
                newMsg.companyId,
                newMsg.customerContactId || null,
                newMsg.customerName || null,
                newMsg.recipientPhone,
                newMsg.templateId || null,
                newMsg.templateName || null,
                newMsg.renderedBody || null,
                newMsg.sentById || null,
                newMsg.sentByName || null,
                newMsg.providerMessageId || null,
                newMsg.status,
                newMsg.errorCode || null,
                newMsg.errorMessage || null,
                newMsg.sentAt,
                newMsg.rawResponse ? JSON.stringify(newMsg.rawResponse) : null,
            ]);
            if (res.rows[0]) {
                if (newMsg.customerContactId) {
                    await pgQuery(`UPDATE public.customer_contacts SET last_whatsapp_status = $1 WHERE id = $2::uuid AND company_id = $3`, [newMsg.status, newMsg.customerContactId, newMsg.companyId]).catch(() => { });
                }
                return this.mapMessageRow(res.rows[0]);
            }
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL saveMessage fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const { data, error } = await supabase
                    .from('whatsapp_messages')
                    .insert({
                    company_id: newMsg.companyId,
                    customer_contact_id: newMsg.customerContactId,
                    customer_name: newMsg.customerName,
                    recipient_phone: newMsg.recipientPhone,
                    template_id: newMsg.templateId,
                    template_name: newMsg.templateName,
                    rendered_body: newMsg.renderedBody,
                    sent_by_id: newMsg.sentById,
                    sent_by_name: newMsg.sentByName,
                    provider_message_id: newMsg.providerMessageId,
                    status: newMsg.status,
                    error_code: newMsg.errorCode,
                    error_message: newMsg.errorMessage,
                    sent_at: newMsg.sentAt,
                    raw_response: newMsg.rawResponse
                })
                    .select()
                    .single();
                if (data && !error) {
                    // Update customer contact last_whatsapp_status
                    if (newMsg.customerContactId) {
                        await supabase.from('customer_contacts')
                            .update({ last_whatsapp_status: newMsg.status })
                            .eq('id', newMsg.customerContactId);
                    }
                    return this.mapMessageRow(data);
                }
            }
            catch (err) {
                console.warn('Database error saving message:', err);
            }
        }
        inMemoryMessages.unshift(newMsg);
        if (newMsg.customerContactId) {
            const c = inMemoryCustomers.find(item => item.id === newMsg.customerContactId);
            if (c)
                c.lastWhatsappStatus = newMsg.status;
        }
        return newMsg;
    }
    // 10. Update WhatsApp Delivery Status via Webhook
    async updateMessageStatusByProviderId(providerMessageId, status, timestamp, errorInfo) {
        const now = timestamp || new Date().toISOString();
        try {
            const sets = ['status = $1', 'updated_at = NOW()'];
            const vals = [status];
            let idx = 2;
            if (status === 'delivered') {
                sets.push(`delivered_at = $${idx++}::timestamptz`);
                vals.push(now);
            }
            if (status === 'read') {
                sets.push(`read_at = $${idx++}::timestamptz`);
                vals.push(now);
            }
            if (errorInfo?.code) {
                sets.push(`error_code = $${idx++}`);
                vals.push(errorInfo.code);
            }
            if (errorInfo?.message) {
                sets.push(`error_message = $${idx++}`);
                vals.push(errorInfo.message);
            }
            vals.push(providerMessageId);
            const updRes = await pgQuery(`UPDATE public.whatsapp_messages SET ${sets.join(', ')} WHERE provider_message_id = $${idx} RETURNING customer_contact_id, company_id`, vals);
            const updatedRow = updRes.rows[0];
            if (updatedRow?.customer_contact_id) {
                await pgQuery(`UPDATE public.customer_contacts SET last_whatsapp_status = $1 WHERE id = $2::uuid AND company_id = $3`, [status, updatedRow.customer_contact_id, updatedRow.company_id]).catch(() => { });
            }
            return true;
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL updateMessageStatusByProviderId fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                const payload = {
                    status,
                    updated_at: new Date().toISOString()
                };
                if (status === 'delivered')
                    payload.delivered_at = now;
                if (status === 'read')
                    payload.read_at = now;
                if (errorInfo?.code)
                    payload.error_code = errorInfo.code;
                if (errorInfo?.message)
                    payload.error_message = errorInfo.message;
                const { data } = await supabase
                    .from('whatsapp_messages')
                    .update(payload)
                    .eq('provider_message_id', providerMessageId)
                    .select('customer_contact_id')
                    .maybeSingle();
                if (data?.customer_contact_id) {
                    await supabase.from('customer_contacts')
                        .update({ last_whatsapp_status: status })
                        .eq('id', data.customer_contact_id);
                }
                return true;
            }
            catch (err) {
                console.warn('Database error updating message status:', err);
            }
        }
        const msg = inMemoryMessages.find(m => m.providerMessageId === providerMessageId);
        if (msg) {
            msg.status = status;
            if (status === 'delivered')
                msg.deliveredAt = now;
            if (status === 'read')
                msg.readAt = now;
            if (errorInfo?.code)
                msg.errorCode = errorInfo.code;
            if (errorInfo?.message)
                msg.errorMessage = errorInfo.message;
            if (msg.customerContactId) {
                const c = inMemoryCustomers.find(item => item.id === msg.customerContactId);
                if (c)
                    c.lastWhatsappStatus = status;
            }
            return true;
        }
        return false;
    }
    // 11. Get Message History with Filters
    async getMessages(options) {
        const { companyId, customerName, employeeName, templateName, status, dateFrom, dateTo, page = 1, pageSize = 15 } = options;
        try {
            const conditions = ['company_id = $1'];
            const vals = [companyId];
            let idx = 2;
            if (customerName && customerName.trim()) {
                conditions.push(`customer_name ILIKE $${idx++}`);
                vals.push(`%${customerName.trim()}%`);
            }
            if (employeeName && employeeName !== 'All') {
                conditions.push(`sent_by_name = $${idx++}`);
                vals.push(employeeName);
            }
            if (templateName && templateName !== 'All') {
                conditions.push(`template_name = $${idx++}`);
                vals.push(templateName);
            }
            if (status && status !== 'All') {
                conditions.push(`status = $${idx++}`);
                vals.push(status);
            }
            if (dateFrom) {
                conditions.push(`sent_at >= $${idx++}::timestamptz`);
                vals.push(dateFrom);
            }
            if (dateTo) {
                conditions.push(`sent_at <= $${idx++}::timestamptz`);
                vals.push(`${dateTo}T23:59:59.999Z`);
            }
            const offsetVal = Math.max(0, (page - 1) * pageSize);
            const limitIdx = idx++;
            const offsetIdx = idx++;
            vals.push(pageSize, offsetVal);
            const res = await pgQuery(`SELECT *, COUNT(*) OVER()::int AS _total_count
         FROM public.whatsapp_messages
         WHERE ${conditions.join(' AND ')}
         ORDER BY sent_at DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`, vals);
            const rows = res.rows || [];
            const total = rows.length > 0 ? Number(rows[0]._total_count || 0) : 0;
            return {
                messages: rows.map(this.mapMessageRow),
                total,
                page,
                pageSize,
            };
        }
        catch (sqlErr) {
            console.warn('[CustomerRepository] Direct SQL getMessages fallback:', sqlErr);
        }
        if (isRealSupabaseConfigured()) {
            try {
                const supabase = getSupabaseAdmin();
                let query = supabase
                    .from('whatsapp_messages')
                    .select('*', { count: 'exact' })
                    .eq('company_id', companyId);
                if (customerName && customerName.trim()) {
                    query = query.ilike('customer_name', `%${customerName.trim()}%`);
                }
                if (employeeName && employeeName !== 'All') {
                    query = query.eq('sent_by_name', employeeName);
                }
                if (templateName && templateName !== 'All') {
                    query = query.eq('template_name', templateName);
                }
                if (status && status !== 'All') {
                    query = query.eq('status', status);
                }
                if (dateFrom) {
                    query = query.gte('sent_at', dateFrom);
                }
                if (dateTo) {
                    query = query.lte('sent_at', `${dateTo}T23:59:59.999Z`);
                }
                const fromIndex = (page - 1) * pageSize;
                const toIndex = fromIndex + pageSize - 1;
                const { data, count, error } = await query
                    .order('sent_at', { ascending: false })
                    .range(fromIndex, toIndex);
                if (data && !error) {
                    return {
                        messages: data.map(this.mapMessageRow),
                        total: count || 0,
                        page,
                        pageSize
                    };
                }
            }
            catch (err) {
                console.warn('Database error in getMessages:', err);
            }
        }
        let filtered = inMemoryMessages.filter(m => m.companyId === companyId);
        if (customerName && customerName.trim()) {
            const q = customerName.toLowerCase().trim();
            filtered = filtered.filter(m => m.customerName.toLowerCase().includes(q) || m.recipientPhone.includes(q));
        }
        if (employeeName && employeeName !== 'All') {
            filtered = filtered.filter(m => m.sentByName === employeeName);
        }
        if (templateName && templateName !== 'All') {
            filtered = filtered.filter(m => m.templateName === templateName);
        }
        if (status && status !== 'All') {
            filtered = filtered.filter(m => m.status === status);
        }
        if (dateFrom) {
            filtered = filtered.filter(m => m.sentAt >= dateFrom);
        }
        if (dateTo) {
            filtered = filtered.filter(m => m.sentAt <= `${dateTo}T23:59:59.999Z`);
        }
        const total = filtered.length;
        const startIndex = (page - 1) * pageSize;
        const paginated = filtered.slice(startIndex, startIndex + pageSize);
        return {
            messages: paginated,
            total,
            page,
            pageSize
        };
    }
    // Row mappers from DB snake_case to TS camelCase
    mapContactRow(row) {
        return {
            id: row.id,
            companyId: row.company_id,
            customerId: row.customer_id,
            customerName: row.customer_name,
            companyName: row.company_name,
            designation: row.designation,
            contactNumber: row.contact_number,
            alternateContactNumber: row.alternate_contact_number,
            email: row.email,
            address: row.address,
            website: row.website,
            visitingCardUrl: row.visiting_card_url || undefined,
            visitingCardBackUrl: row.visiting_card_back_url || undefined,
            hasVisitingCard: row.has_visiting_card !== undefined ? Boolean(row.has_visiting_card) : Boolean(row.visiting_card_url),
            hasVisitingCardBack: row.has_visiting_card_back !== undefined ? Boolean(row.has_visiting_card_back) : Boolean(row.visiting_card_back_url),
            additionalContactDetails: row.additional_contact_details && Object.keys(row.additional_contact_details).length > 0
                ? row.additional_contact_details
                : undefined,
            scanIdempotencyKey: row.scan_idempotency_key || undefined,
            collectedById: row.collected_by_id,
            collectedByName: row.collected_by_name,
            collectedDate: row.collected_date,
            consentStatus: row.consent_status,
            consentTimestamp: row.consent_timestamp,
            consentSource: row.consent_source,
            consentPurpose: row.consent_purpose,
            lastWhatsappStatus: row.last_whatsapp_status,
            notes: row.notes,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }
    mapTemplateRow(row) {
        return {
            id: row.id,
            companyId: row.company_id,
            templateName: row.template_name,
            metaTemplateName: row.meta_template_name,
            metaTemplateId: row.meta_template_id,
            category: row.category,
            language: row.language,
            bodyText: row.body_text,
            variableMapping: row.variable_mapping || row.variables || [],
            variables: row.variable_mapping || row.variables || [],
            sampleValues: row.sample_values || {},
            status: row.status,
            rejectionReason: row.rejection_reason,
            isActive: row.is_active,
            createdById: row.created_by_id,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }
    mapMessageRow(row) {
        return {
            id: row.id,
            companyId: row.company_id,
            customerContactId: row.customer_contact_id,
            customerName: row.customer_name,
            recipientPhone: row.recipient_phone,
            templateId: row.template_id,
            templateName: row.template_name,
            renderedBody: row.rendered_body,
            sentById: row.sent_by_id,
            sentByName: row.sent_by_name,
            providerMessageId: row.provider_message_id,
            status: row.status,
            errorCode: row.error_code,
            errorMessage: row.error_message,
            sentAt: row.sent_at,
            deliveredAt: row.delivered_at,
            readAt: row.read_at,
            rawResponse: row.raw_response,
            createdAt: row.created_at,
            updatedAt: row.updated_at
        };
    }
}
export const customerRepository = new CustomerRepository();
//# sourceMappingURL=customerRepository.js.map