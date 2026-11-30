import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { Client } = pg;

async function run() {
  if (!process.argv.includes('--confirm-fresh-db')) {
    console.error(
      'ABORTED: backend/schema.sql contains DROP TYPE ... CASCADE statements and is ONLY safe on a brand-new empty database.\n' +
      'For existing databases, apply additive files in backend/migrations/ instead.\n' +
      'If this is genuinely a brand-new empty database, pass --confirm-fresh-db.'
    );
    process.exit(1);
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL environment variable is not defined.');
    process.exit(1);
  }

  // Authoritative schema is located in backend/schema.sql
  const sqlPath = path.join(__dirname, '..', 'schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf-8');
  
  const client = new Client({
    connectionString,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  });

  console.log('Connecting to PostgreSQL...');
  await client.connect();

  // Safety refusal: never run schema.sql on a database that already has employee records
  const existingCheck = await client.query(`
    SELECT to_regclass('public.employees') AS tbl
  `);
  if (existingCheck.rows[0]?.tbl) {
    const countRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.employees`);
    if ((countRes.rows[0]?.cnt || 0) > 0) {
      console.error(
        `ABORTED: public.employees already exists with ${countRes.rows[0].cnt} record(s). Refusing to run destructive schema.sql.`
      );
      await client.end();
      process.exit(1);
    }
  }

  console.log('Verified empty database. Executing schema.sql...');
  
  await client.query(sql);
  console.log('Schema executed successfully!');
  
  const res = await client.query(`
    SELECT table_name 
    FROM information_schema.tables 
    WHERE table_schema = 'public' 
    ORDER BY table_name;
  `);
  
  console.log(`Public tables created (${res.rows.length}):`);
  res.rows.forEach(r => console.log(' - ' + r.table_name));
  
  await client.end();
}

run().catch(err => {
  console.error('Migration failed:', err);
  process.exit(1);
});
