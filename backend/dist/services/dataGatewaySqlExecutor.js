import { withTenantTransaction } from '../config/database.js';
const VALID_IDENT = /^[a-z_][a-z0-9_]*$/;
const RESERVED_QUERY_KEYS = new Set([
    'select',
    'order',
    'limit',
    'offset',
    'on_conflict',
    'columns',
]);
// Explicit, allowlisted embedded foreign-key joins matching PostgREST embeds used by Mobile/Web.
// Every embedded join automatically enforces tenant scoping (`target.company_id = base.company_id`).
const EMBEDDED_RELATIONS = {
    employees: {
        departments: { targetTable: 'departments', localColumn: 'department_id', targetColumn: 'id' },
        department: { targetTable: 'departments', localColumn: 'department_id', targetColumn: 'id' },
    },
    assets: {
        assigned_employee: { targetTable: 'employees', localColumn: 'assigned_employee_id', targetColumn: 'id' },
        employee: { targetTable: 'employees', localColumn: 'assigned_employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'assigned_employee_id', targetColumn: 'id' },
    },
    company_assets: {
        assigned_employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    payroll_records: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    leave_requests: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    attendance_records: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    expenses: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    shift_assignments: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        shift: { targetTable: 'shifts', localColumn: 'shift_id', targetColumn: 'id' },
        shifts: { targetTable: 'shifts', localColumn: 'shift_id', targetColumn: 'id' },
    },
    employee_documents: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
    salary_structures: {
        employee: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
        employees: { targetTable: 'employees', localColumn: 'employee_id', targetColumn: 'id' },
    },
};
const schemaCache = new Map();
export function clearDataGatewaySchemaCache() {
    schemaCache.clear();
}
function quoteIdent(ident) {
    if (!VALID_IDENT.test(ident)) {
        throw Object.assign(new Error(`Invalid SQL identifier "${ident}"`), { statusCode: 400 });
    }
    return `"${ident}"`;
}
async function getTableColumns(client, table) {
    const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
    if (!isTest) {
        const hit = schemaCache.get(table);
        if (hit && hit.size > 0)
            return hit;
    }
    const res = await client.query(`SELECT column_name, data_type, udt_name, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position ASC`, [table]);
    const map = new Map();
    for (const row of res.rows) {
        map.set(String(row.column_name), {
            name: String(row.column_name),
            dataType: String(row.data_type || '').toLowerCase(),
            udtName: String(row.udt_name || '').toLowerCase(),
            isNullable: String(row.is_nullable || 'YES').toUpperCase() === 'YES',
        });
    }
    if (!isTest && map.size > 0) {
        schemaCache.set(table, map);
    }
    return map;
}
function isJsonColumn(meta) {
    return meta.dataType === 'json' || meta.dataType === 'jsonb' || meta.udtName === 'json' || meta.udtName === 'jsonb';
}
function isArrayColumn(meta) {
    return meta.dataType === 'array' || meta.udtName.startsWith('_');
}
function isNumericColumn(meta) {
    return (meta.dataType === 'integer' ||
        meta.dataType === 'bigint' ||
        meta.dataType === 'smallint' ||
        meta.dataType === 'numeric' ||
        meta.dataType === 'decimal' ||
        meta.dataType === 'real' ||
        meta.dataType === 'double precision');
}
function isBooleanColumn(meta) {
    return meta.dataType === 'boolean' || meta.udtName === 'bool';
}
function isDateLikeColumn(meta) {
    return (meta.dataType === 'date' ||
        meta.dataType.startsWith('timestamp') ||
        meta.dataType.startsWith('time'));
}
function formatDateOnly(val) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}
function normalizeOutputRow(row, colMap) {
    const out = {};
    for (const [key, value] of Object.entries(row)) {
        const meta = colMap.get(key);
        if (value instanceof Date && meta?.dataType === 'date') {
            out[key] = formatDateOnly(value);
        }
        else if (value instanceof Date) {
            out[key] = value.toISOString();
        }
        else if (typeof value === 'string' &&
            meta &&
            isNumericColumn(meta) &&
            value.trim() !== '' &&
            Number.isFinite(Number(value))) {
            // Match PostgREST JSON serialization of PostgreSQL numeric/decimal columns
            out[key] = Number(value);
        }
        else {
            out[key] = value;
        }
    }
    return out;
}
function prepareWriteParam(value, meta) {
    if (value === undefined || value === null) {
        return { bound: null, cast: '' };
    }
    if (isJsonColumn(meta)) {
        const cast = meta.dataType === 'json' ? '::json' : '::jsonb';
        return { bound: JSON.stringify(value), cast };
    }
    if (typeof value === 'string' && value.trim() === '') {
        if (meta.isNullable && (meta.dataType === 'uuid' || isNumericColumn(meta) || isDateLikeColumn(meta) || isBooleanColumn(meta))) {
            return { bound: null, cast: '' };
        }
    }
    if (isBooleanColumn(meta) && typeof value === 'string') {
        const lower = value.trim().toLowerCase();
        if (lower === 'true' || lower === '1')
            return { bound: true, cast: '' };
        if (lower === 'false' || lower === '0')
            return { bound: false, cast: '' };
    }
    if (isNumericColumn(meta) && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return { bound: Number(value), cast: '' };
    }
    if (isArrayColumn(meta) && typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed))
                return { bound: parsed, cast: '' };
        }
        catch {
            // keep raw
        }
    }
    return { bound: value, cast: '' };
}
/**
 * Splits a top-level comma-separated PostgREST expression while respecting
 * nested parentheses `(a,b)` and quoted segments `"a,b"`.
 */
function splitTopLevelCommas(input) {
    const parts = [];
    let cur = '';
    let depth = 0;
    let inQuotes = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '"' && input[i - 1] !== '\\') {
            inQuotes = !inQuotes;
            cur += ch;
        }
        else if (!inQuotes && ch === '(') {
            depth++;
            cur += ch;
        }
        else if (!inQuotes && ch === ')') {
            depth = Math.max(0, depth - 1);
            cur += ch;
        }
        else if (!inQuotes && depth === 0 && ch === ',') {
            if (cur.trim())
                parts.push(cur.trim());
            cur = '';
        }
        else {
            cur += ch;
        }
    }
    if (cur.trim())
        parts.push(cur.trim());
    return parts;
}
function parseInValues(rawInner) {
    const parts = splitTopLevelCommas(rawInner);
    return parts.map((p) => {
        const trimmed = p.trim();
        if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
            return trimmed.slice(1, -1).replace(/\\"/g, '"');
        }
        return trimmed;
    });
}
function buildFilterCondition(colName, rawExpr, colMap, params, tableAlias = 'b') {
    const meta = colMap.get(colName);
    if (!meta) {
        throw Object.assign(new Error(`Column "${colName}" does not exist`), { statusCode: 400 });
    }
    const colSql = `${tableAlias}.${quoteIdent(colName)}`;
    let expr = rawExpr.trim();
    let negated = false;
    if (expr.startsWith('not.')) {
        negated = true;
        expr = expr.slice(4);
    }
    const dotIdx = expr.indexOf('.');
    if (dotIdx <= 0) {
        throw Object.assign(new Error(`Invalid filter expression "${rawExpr}" for column "${colName}"`), { statusCode: 400 });
    }
    const op = expr.slice(0, dotIdx).toLowerCase();
    const val = expr.slice(dotIdx + 1);
    let sql;
    switch (op) {
        case 'eq': {
            params.push(val);
            sql = meta.dataType === 'uuid' ? `${colSql} = $${params.length}::uuid` : `${colSql} = $${params.length}`;
            break;
        }
        case 'neq': {
            params.push(val);
            sql = meta.dataType === 'uuid' ? `${colSql} <> $${params.length}::uuid` : `${colSql} <> $${params.length}`;
            break;
        }
        case 'gt': {
            params.push(val);
            sql = `${colSql} > $${params.length}`;
            break;
        }
        case 'gte': {
            params.push(val);
            sql = `${colSql} >= $${params.length}`;
            break;
        }
        case 'lt': {
            params.push(val);
            sql = `${colSql} < $${params.length}`;
            break;
        }
        case 'lte': {
            params.push(val);
            sql = `${colSql} <= $${params.length}`;
            break;
        }
        case 'like': {
            params.push(val.replace(/\*/g, '%'));
            sql = `${colSql}::text LIKE $${params.length}`;
            break;
        }
        case 'ilike': {
            params.push(val.replace(/\*/g, '%'));
            sql = `${colSql}::text ILIKE $${params.length}`;
            break;
        }
        case 'in': {
            if (!val.startsWith('(') || !val.endsWith(')')) {
                throw Object.assign(new Error(`Invalid in() filter "${rawExpr}"`), { statusCode: 400 });
            }
            const list = parseInValues(val.slice(1, -1));
            if (list.length === 0) {
                sql = 'FALSE';
            }
            else {
                params.push(list);
                sql = `${colSql}::text = ANY($${params.length}::text[])`;
            }
            break;
        }
        case 'is': {
            const lower = val.trim().toLowerCase();
            if (lower === 'null')
                sql = `${colSql} IS NULL`;
            else if (lower === 'true')
                sql = `${colSql} IS TRUE`;
            else if (lower === 'false')
                sql = `${colSql} IS FALSE`;
            else
                throw Object.assign(new Error(`Unsupported is.${val} filter`), { statusCode: 400 });
            break;
        }
        default:
            throw Object.assign(new Error(`Unsupported filter operator "${op}"`), { statusCode: 400 });
    }
    return negated ? `NOT (${sql})` : sql;
}
function buildWhereClause(searchParams, colMap, params, companyId, isGlobalLookup, tableAlias = 'b') {
    const conditions = [];
    let hasCompanyFilter = false;
    for (const [rawKey, rawVal] of searchParams.entries()) {
        const key = rawKey.trim();
        if (!key || RESERVED_QUERY_KEYS.has(key))
            continue;
        if (key === 'or') {
            const trimmed = rawVal.trim();
            if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
                const innerParts = splitTopLevelCommas(trimmed.slice(1, -1));
                const orClauses = [];
                for (const item of innerParts) {
                    const firstDot = item.indexOf('.');
                    if (firstDot <= 0)
                        continue;
                    const col = item.slice(0, firstDot).trim();
                    const rest = item.slice(firstDot + 1).trim();
                    orClauses.push(buildFilterCondition(col, rest, colMap, params, tableAlias));
                }
                if (orClauses.length > 0) {
                    conditions.push(`(${orClauses.join(' OR ')})`);
                }
            }
            continue;
        }
        if (key === 'company_id') {
            if (!colMap.has('company_id')) {
                continue;
            }
            hasCompanyFilter = true;
        }
        conditions.push(buildFilterCondition(key, rawVal, colMap, params, tableAlias));
    }
    // Defense-in-depth: ALWAYS enforce company_id filter on tenant-owned tables alongside PostgreSQL RLS
    if (!isGlobalLookup && colMap.has('company_id') && !hasCompanyFilter) {
        params.push(companyId);
        conditions.push(`${tableAlias}."company_id" = $${params.length}`);
    }
    return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
}
async function buildSelectClause(client, table, rawSelect, colMap, companyId) {
    const selectStr = (rawSelect || '*').trim();
    if (!selectStr || selectStr === '*') {
        return 'b.*';
    }
    const tokens = splitTopLevelCommas(selectStr);
    const projections = [];
    let embedIdx = 0;
    for (const token of tokens) {
        if (token === '*') {
            projections.push('b.*');
            continue;
        }
        // Embedded FK relation syntax:
        // e.g. `departments!employees_department_id_fkey(name)`
        // e.g. `employee:employees(id,employee_id,first_name,last_name)`
        // e.g. `assigned_employee:employees!assets_assigned_employee_id_fkey(id,employee_id,first_name,last_name)`
        const embedMatch = token.match(/^([a-z_][a-z0-9_]*)(?::([a-z_][a-z0-9_]*))?(?:!([a-z0-9_]+))?\(([^)]+)\)$/i);
        if (embedMatch) {
            const firstIdent = embedMatch[1];
            const secondIdent = embedMatch[2];
            const outputAlias = firstIdent;
            const lookupName = secondIdent || firstIdent;
            const innerColsRaw = splitTopLevelCommas(embedMatch[4]);
            const tableRels = EMBEDDED_RELATIONS[table] || {};
            const relSpec = tableRels[outputAlias] || tableRels[lookupName];
            if (!relSpec || !colMap.has(relSpec.localColumn)) {
                // Unknown embed requested — return NULL cleanly rather than crashing if optional
                projections.push(`NULL::jsonb AS ${quoteIdent(outputAlias)}`);
                continue;
            }
            const targetColMap = await getTableColumns(client, relSpec.targetTable);
            const localMeta = colMap.get(relSpec.localColumn);
            const targetKeyMeta = targetColMap.get(relSpec.targetColumn);
            if (!targetKeyMeta) {
                projections.push(`NULL::jsonb AS ${quoteIdent(outputAlias)}`);
                continue;
            }
            const embedAlias = `e${++embedIdx}`;
            let objExpr;
            if (innerColsRaw.length === 1 && innerColsRaw[0] === '*') {
                objExpr = `to_jsonb(${embedAlias}.*)`;
            }
            else {
                const pairs = [];
                for (const ic of innerColsRaw) {
                    const cleanCol = ic.trim();
                    if (!targetColMap.has(cleanCol)) {
                        throw Object.assign(new Error(`Column "${cleanCol}" does not exist on embedded relation "${relSpec.targetTable}"`), { statusCode: 400 });
                    }
                    pairs.push(`'${cleanCol}', ${embedAlias}.${quoteIdent(cleanCol)}`);
                }
                objExpr = `jsonb_build_object(${pairs.join(', ')})`;
            }
            // Match FK join safely even when text employee code or uuid is stored
            const joinPredicate = localMeta.dataType === targetKeyMeta.dataType
                ? `${embedAlias}.${quoteIdent(relSpec.targetColumn)} = b.${quoteIdent(relSpec.localColumn)}`
                : `${embedAlias}.${quoteIdent(relSpec.targetColumn)}::text = b.${quoteIdent(relSpec.localColumn)}::text`;
            const tenantGuard = targetColMap.has('company_id')
                ? colMap.has('company_id')
                    ? ` AND ${embedAlias}."company_id" = b."company_id"`
                    : ` AND ${embedAlias}."company_id" = '${companyId.replace(/'/g, "''")}'`
                : '';
            projections.push(`(SELECT ${objExpr} FROM public.${quoteIdent(relSpec.targetTable)} ${embedAlias} WHERE ${joinPredicate}${tenantGuard} LIMIT 1) AS ${quoteIdent(outputAlias)}`);
            continue;
        }
        // Optional column alias `alias:col`
        const aliasIdx = token.indexOf(':');
        if (aliasIdx > 0) {
            const alias = token.slice(0, aliasIdx).trim();
            const col = token.slice(aliasIdx + 1).trim();
            if (!colMap.has(col)) {
                throw Object.assign(new Error(`Column "${col}" does not exist on "${table}"`), { statusCode: 400 });
            }
            projections.push(`b.${quoteIdent(col)} AS ${quoteIdent(alias)}`);
            continue;
        }
        if (!colMap.has(token)) {
            throw Object.assign(new Error(`Column "${token}" does not exist on "${table}"`), { statusCode: 400 });
        }
        projections.push(`b.${quoteIdent(token)}`);
    }
    return projections.length > 0 ? projections.join(', ') : 'b.*';
}
function buildOrderByClause(rawOrder, colMap) {
    if (!rawOrder || !rawOrder.trim())
        return '';
    const specs = splitTopLevelCommas(rawOrder);
    const clauses = [];
    for (const spec of specs) {
        const parts = spec.split('.').map((p) => p.trim()).filter(Boolean);
        if (parts.length === 0)
            continue;
        const col = parts[0];
        if (!colMap.has(col)) {
            // Mobile's default gatewayList appends `order=created_at.desc` even on tables without `created_at`
            if (col === 'created_at' || col === 'updated_at')
                continue;
            throw Object.assign(new Error(`Order column "${col}" does not exist`), { statusCode: 400 });
        }
        const dir = parts.includes('desc') ? 'DESC' : 'ASC';
        const nulls = parts.includes('nullsfirst')
            ? ' NULLS FIRST'
            : parts.includes('nullslast')
                ? ' NULLS LAST'
                : '';
        clauses.push(`b.${quoteIdent(col)} ${dir}${nulls}`);
    }
    return clauses.length > 0 ? `ORDER BY ${clauses.join(', ')}` : '';
}
function resolveConflictColumns(table, searchParams, colMap) {
    const raw = searchParams.get('on_conflict');
    if (raw && raw.trim()) {
        const cols = raw
            .split(',')
            .map((c) => c.trim())
            .filter((c) => colMap.has(c));
        if (table === 'company_settings' && cols.includes('setting_key') && !cols.includes('company_id') && colMap.has('company_id')) {
            return ['company_id', 'setting_key'];
        }
        if (cols.length > 0)
            return cols;
    }
    if (table === 'company_settings' && colMap.has('company_id') && colMap.has('setting_key')) {
        return ['company_id', 'setting_key'];
    }
    if (colMap.has('id'))
        return ['id'];
    return [];
}
/**
 * Executes a validated Data Gateway request directly against PostgreSQL inside
 * `withTenantTransaction(companyId, false, ...)` so PostgreSQL `FORCE ROW LEVEL SECURITY`
 * receives `app.current_company_id` on every read and write.
 *
 * Replaces forwarding through PostgREST (`web_anon` with no tenant context), which caused
 * RLS to return empty `[]` for all Mobile Data Gateway queries.
 */
export async function executeTenantScopedDataGatewayQuery(req) {
    const table = String(req.table || '').trim();
    const method = String(req.method || 'GET').toUpperCase();
    const companyId = String(req.companyId || '').trim();
    const isGlobalLookup = Boolean(req.isGlobalLookup);
    const preferLower = String(req.prefer || '').toLowerCase();
    const searchParams = new URLSearchParams(req.queryString || '');
    if (!VALID_IDENT.test(table)) {
        return { ok: false, status: 400, data: null, errorText: `Invalid table name "${table}"` };
    }
    if (!companyId && !isGlobalLookup) {
        return { ok: false, status: 403, data: null, errorText: 'Missing tenant company context' };
    }
    try {
        const data = await withTenantTransaction(companyId || null, false, async (client) => {
            const colMap = await getTableColumns(client, table);
            if (colMap.size === 0) {
                throw Object.assign(new Error(`Relation "public.${table}" does not exist`), { statusCode: 404 });
            }
            if (method === 'GET' || method === 'HEAD') {
                const params = [];
                const selectSql = await buildSelectClause(client, table, searchParams.get('select'), colMap, companyId);
                const whereSql = buildWhereClause(searchParams, colMap, params, companyId, isGlobalLookup, 'b');
                const orderSql = buildOrderByClause(searchParams.get('order'), colMap);
                const rawLimit = searchParams.get('limit');
                const parsedLimit = rawLimit !== null ? Number(rawLimit) : 1000;
                const safeLimit = Number.isFinite(parsedLimit) && parsedLimit >= 0
                    ? Math.min(Math.floor(parsedLimit), 5000)
                    : 1000;
                params.push(safeLimit);
                const limitSql = `LIMIT $${params.length}`;
                const rawOffset = searchParams.get('offset');
                let offsetSql = '';
                if (rawOffset !== null && Number.isFinite(Number(rawOffset)) && Number(rawOffset) > 0) {
                    params.push(Math.floor(Number(rawOffset)));
                    offsetSql = `OFFSET $${params.length}`;
                }
                const sql = `SELECT ${selectSql} FROM public.${quoteIdent(table)} b ${whereSql} ${orderSql} ${limitSql} ${offsetSql}`;
                const result = await client.query(sql, params);
                if (method === 'HEAD')
                    return [];
                return result.rows.map((r) => normalizeOutputRow(r, colMap));
            }
            if (method === 'POST' || method === 'PUT') {
                const items = Array.isArray(req.payload)
                    ? req.payload.filter((x) => x && typeof x === 'object')
                    : req.payload && typeof req.payload === 'object'
                        ? [req.payload]
                        : [];
                if (items.length === 0) {
                    throw Object.assign(new Error('Request body must contain an object or non-empty array'), { statusCode: 400 });
                }
                const isUpsert = method === 'PUT' ||
                    preferLower.includes('resolution=merge-duplicates') ||
                    searchParams.has('on_conflict') ||
                    table === 'company_settings';
                const conflictCols = isUpsert ? resolveConflictColumns(table, searchParams, colMap) : [];
                const insertedRows = [];
                for (const rawItem of items) {
                    const item = { ...rawItem };
                    if (!isGlobalLookup && colMap.has('company_id')) {
                        item.company_id = companyId;
                    }
                    const validKeys = Object.keys(item).filter((k) => colMap.has(k) && item[k] !== undefined);
                    if (validKeys.length === 0) {
                        throw Object.assign(new Error(`No valid columns provided for insert into "${table}"`), { statusCode: 400 });
                    }
                    const params = [];
                    const colIdents = [];
                    const placeholders = [];
                    for (const k of validKeys) {
                        const meta = colMap.get(k);
                        const { bound, cast } = prepareWriteParam(item[k], meta);
                        params.push(bound);
                        colIdents.push(quoteIdent(k));
                        placeholders.push(`$${params.length}${cast}`);
                    }
                    let conflictSql = '';
                    if (isUpsert && conflictCols.length > 0) {
                        const conflictSet = new Set(conflictCols);
                        const updateCols = validKeys.filter((k) => !conflictSet.has(k) && k !== 'company_id');
                        if (updateCols.length > 0) {
                            const setList = updateCols.map((k) => `${quoteIdent(k)} = EXCLUDED.${quoteIdent(k)}`);
                            conflictSql = ` ON CONFLICT (${conflictCols.map(quoteIdent).join(', ')}) DO UPDATE SET ${setList.join(', ')}`;
                        }
                        else {
                            conflictSql = ` ON CONFLICT (${conflictCols.map(quoteIdent).join(', ')}) DO NOTHING`;
                        }
                    }
                    const sql = `INSERT INTO public.${quoteIdent(table)} (${colIdents.join(', ')}) VALUES (${placeholders.join(', ')})${conflictSql} RETURNING *`;
                    const res = await client.query(sql, params);
                    for (const row of res.rows) {
                        insertedRows.push(normalizeOutputRow(row, colMap));
                    }
                }
                return insertedRows;
            }
            if (method === 'PATCH') {
                if (!req.payload || typeof req.payload !== 'object' || Array.isArray(req.payload)) {
                    throw Object.assign(new Error('PATCH body must be a JSON object'), { statusCode: 400 });
                }
                const updateObj = { ...req.payload };
                if (!isGlobalLookup && colMap.has('company_id')) {
                    delete updateObj.company_id; // Never allow changing row company_id via PATCH
                }
                const validKeys = Object.keys(updateObj).filter((k) => colMap.has(k) && updateObj[k] !== undefined);
                if (validKeys.length === 0) {
                    throw Object.assign(new Error(`No valid columns provided for update on "${table}"`), { statusCode: 400 });
                }
                const params = [];
                const setParts = [];
                for (const k of validKeys) {
                    const meta = colMap.get(k);
                    const { bound, cast } = prepareWriteParam(updateObj[k], meta);
                    params.push(bound);
                    setParts.push(`${quoteIdent(k)} = $${params.length}${cast}`);
                }
                const whereSql = buildWhereClause(searchParams, colMap, params, companyId, isGlobalLookup, 'b');
                if (!whereSql) {
                    throw Object.assign(new Error('PATCH requires at least one filter condition'), { statusCode: 400 });
                }
                const sql = `UPDATE public.${quoteIdent(table)} b SET ${setParts.join(', ')} ${whereSql} RETURNING b.*`;
                const res = await client.query(sql, params);
                return res.rows.map((r) => normalizeOutputRow(r, colMap));
            }
            if (method === 'DELETE') {
                const params = [];
                const whereSql = buildWhereClause(searchParams, colMap, params, companyId, isGlobalLookup, 'b');
                if (!whereSql) {
                    throw Object.assign(new Error('DELETE requires at least one filter condition'), { statusCode: 400 });
                }
                const sql = `DELETE FROM public.${quoteIdent(table)} b ${whereSql} RETURNING b.*`;
                const res = await client.query(sql, params);
                return res.rows.map((r) => normalizeOutputRow(r, colMap));
            }
            throw Object.assign(new Error(`Unsupported HTTP method "${method}" on data gateway`), { statusCode: 405 });
        });
        return { ok: true, status: 200, data };
    }
    catch (err) {
        const pgCode = String(err?.code || '');
        let status = Number(err?.statusCode) || 500;
        if (!err?.statusCode) {
            if (pgCode === '42703' || pgCode === '22P02' || pgCode === '22007' || pgCode === '23502' || pgCode === '23514') {
                status = 400;
            }
            else if (pgCode === '23505' || pgCode === '23503') {
                status = 409;
            }
            else if (pgCode === '42501') {
                status = 403;
            }
            else if (pgCode === '42P01') {
                status = 404;
            }
        }
        return {
            ok: false,
            status,
            data: null,
            errorText: err?.message || `Database error (${pgCode || status})`,
        };
    }
}
//# sourceMappingURL=dataGatewaySqlExecutor.js.map