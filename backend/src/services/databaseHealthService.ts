import { env } from '../config/env.js';
import { databasePool, getNonSecretDatabaseIdentity, NonSecretDatabaseIdentity } from '../config/database.js';

export interface DatabaseHealth {
  configured: boolean;
  identity: NonSecretDatabaseIdentity & {
    liveDatabase?: string;
    liveSchema?: string;
    liveServerPort?: number;
  };
  postgres: { connected: boolean; latencyMs?: number; error?: string };
}

const safeMessage = (error: unknown): string => {
  const message = error instanceof Error ? error.message : 'Unknown database error';
  const code = (error as any)?.code ? String((error as any).code).toUpperCase() : '';
  if (
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', '57P01', '57P02', '57P03'].includes(code) ||
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|Connection terminated|timeout exceeded when trying to connect/i.test(message)
  ) {
    return 'Cannot connect to the database. Please try again.';
  }
  return message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, '[redacted]');
};

export async function checkDatabaseHealth(): Promise<DatabaseHealth> {
  const baseIdentity = getNonSecretDatabaseIdentity();
  const result: DatabaseHealth = {
    configured: Boolean(env.DATABASE_URL),
    identity: { ...baseIdentity },
    postgres: { connected: false },
  };

  if (env.DATABASE_URL) {
    const started = Date.now();
    try {
      const probe = await databasePool.query(
        `SELECT current_database() AS live_database, current_schema() AS live_schema, inet_server_port() AS live_port`
      );
      const row = probe.rows[0] || {};
      result.identity.liveDatabase = row.live_database || baseIdentity.database;
      result.identity.liveSchema = row.live_schema || baseIdentity.schema;
      result.identity.liveServerPort = row.live_port ? Number(row.live_port) : baseIdentity.port;
      result.postgres = { connected: true, latencyMs: Date.now() - started };
    } catch (error) {
      result.postgres = { connected: false, error: safeMessage(error) };
    }
  } else {
    result.postgres.error = 'DATABASE_URL is not configured';
  }

  return result;
}
