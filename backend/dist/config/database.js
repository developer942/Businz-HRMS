import pg from 'pg';
import { env } from './env.js';
const { Pool, types } = pg;
// Preserve PostgreSQL DATE (OID 1082) columns as exact YYYY-MM-DD calendar strings
// instead of local-timezone JS Date objects (which stringify to "Mon Nov 30 ..." and shift across TZs).
types.setTypeParser(1082, (val) => val);
export const getNonSecretDatabaseIdentity = () => {
    let host = 'localhost';
    let port = 5432;
    let database = 'hrms';
    let schema = 'public';
    try {
        const parsed = new URL(env.DATABASE_URL);
        host = parsed.hostname || host;
        port = parsed.port ? Number(parsed.port) || 5432 : 5432;
        database = (parsed.pathname || '/hrms').replace(/^\//, '') || database;
        schema = parsed.searchParams.get('schema') || parsed.searchParams.get('search_path') || 'public';
    }
    catch {
        // Keep safe defaults without leaking raw URL
    }
    return {
        host,
        port,
        database,
        schema,
        ssl: env.DATABASE_SSL === 'true',
        environment: env.NODE_ENV,
        connectionSource: 'DATABASE_URL',
        applicationName: 'businz-hrms-backend',
    };
};
export const databasePool = new Pool({
    connectionString: env.DATABASE_URL,
    ssl: env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
    application_name: 'businz-hrms-backend',
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
});
export const closeDatabase = async () => {
    await databasePool.end();
};
databasePool.on('error', (error) => {
    console.error('[PostgreSQL] Unexpected idle client error:', error.message);
});
export const query = (text, values = []) => databasePool.query(text, values);
export const withTransaction = async (work) => {
    const client = await databasePool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
};
const columnCache = new Map();
export const hasDatabaseColumn = async (table, column) => {
    const cacheKey = `${table}.${column}`;
    const cached = columnCache.get(cacheKey);
    if (cached !== undefined)
        return cached;
    const result = await query(`SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
     ) AS exists`, [table, column]);
    const exists = Boolean(result.rows[0]?.exists);
    columnCache.set(cacheKey, exists);
    return exists;
};
//# sourceMappingURL=database.js.map