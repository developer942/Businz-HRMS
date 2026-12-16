import pg, { PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from './env.js';
import {
  tenantTxStorage,
  runWithTenantContext,
  getActiveTenantContext,
} from './tenantTxContext.js';

export { runWithTenantContext, getActiveTenantContext };

const { Pool, types } = pg;

// Preserve PostgreSQL DATE (OID 1082) columns as exact YYYY-MM-DD calendar strings
// instead of local-timezone JS Date objects (which stringify to "Mon Nov 30 ..." and shift across TZs).
types.setTypeParser(1082, (val: string) => val);

export interface NonSecretDatabaseIdentity {
  host: string;
  port: number;
  database: string;
  schema: string;
  ssl: boolean;
  environment: string;
  connectionSource: 'DATABASE_URL';
  applicationName: string;
}

export const getNonSecretDatabaseIdentity = (): NonSecretDatabaseIdentity => {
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
  } catch {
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
  max: Number(process.env.PG_POOL_MAX) || 20,
  idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS) || 60_000,
  connectionTimeoutMillis: Number(process.env.PG_CONNECTION_TIMEOUT_MS) || 10_000,
  statement_timeout: 30_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
});

export const closeDatabase = async (): Promise<void> => {
  await databasePool.end();
};

databasePool.on('error', (error) => {
  console.error('[PostgreSQL] Unexpected idle client error:', error.message);
});

export const query = async <Row extends QueryResultRow = any>(text: string, values: unknown[] = []): Promise<QueryResult<Row>> => {
  const activeTenant = tenantTxStorage.getStore();
  if (!activeTenant) {
    return databasePool.query<Row>(text, values);
  }
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_company_id', $1, true), set_config('app.is_platform_super_admin', $2, true)`,
      [activeTenant.companyId || '', activeTenant.isPlatformSuperAdmin ? 'true' : 'false']
    );
    const result = await client.query<Row>(text, values);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

export const withTransaction = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
  const activeTenant = tenantTxStorage.getStore();
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    if (activeTenant) {
      await client.query(
        `SELECT set_config('app.current_company_id', $1, true), set_config('app.is_platform_super_admin', $2, true)`,
        [activeTenant.companyId || '', activeTenant.isPlatformSuperAdmin ? 'true' : 'false']
      );
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

/**
 * Executes work inside a PostgreSQL transaction with transaction-local (SET LOCAL)
 * multi-tenant session settings used by staged RLS policies.
 */
export const withTenantTransaction = async <T>(
  companyId: string | null,
  isPlatformSuperAdmin: boolean,
  work: (client: PoolClient) => Promise<T>
): Promise<T> => {
  const client = await databasePool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_company_id', $1, true), set_config('app.is_platform_super_admin', $2, true)`,
      [companyId || '', isPlatformSuperAdmin ? 'true' : 'false']
    );
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const tableCache = new Map<string, boolean>();

export const hasDatabaseTable = async (table: string): Promise<boolean> => {
  const clean = String(table || '').trim().toLowerCase();
  if (!clean) return false;
  const cached = tableCache.get(clean);
  if (cached !== undefined) return cached;
  const result = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = $1
     ) AS exists`,
    [clean]
  );
  const exists = Boolean(result.rows[0]?.exists);
  tableCache.set(clean, exists);
  return exists;
};

export const resetSchemaMetadataCacheForTests = (): void => {
  tableCache.clear();
  columnCache.clear();
};

const columnCache = new Map<string, boolean>();

export const hasDatabaseColumn = async (table: string, column: string): Promise<boolean> => {
  const cacheKey = `${table}.${column}`;
  const cached = columnCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2
     ) AS exists`,
    [table, column]
  );
  const exists = Boolean(result.rows[0]?.exists);
  columnCache.set(cacheKey, exists);
  return exists;
};
