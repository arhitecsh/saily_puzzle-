import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export interface Sql {
  query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{rows:T[]}>;
}
export interface Database extends Sql {
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const MIGRATIONS = ['001_daily.sql', '002_leagues.sql'] as const;

export async function openDatabase(options: {dataDir?: string; databaseUrl?: string}): Promise<Database> {
  let database: Database;
  if (options.databaseUrl) {
    const useSsl = process.env.DATABASE_SSL === '1' || /sslmode=require/i.test(options.databaseUrl);
    const pool = new pg.Pool({
      connectionString: options.databaseUrl,
      max: 10,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
    database = {
      query: (sql, values) => pool.query(sql, values),
      async transaction(work) {
        const client = await pool.connect();
        try { await client.query('BEGIN');const value=await work(client);await client.query('COMMIT');return value; }
        catch(error) {await client.query('ROLLBACK');throw error;}
        finally {client.release();}
      },
      close: () => pool.end(),
    };
  } else {
    const dataDir=options.dataDir??'.data/postgres';
    if(!dataDir.startsWith('memory://')) await mkdir(dataDir.startsWith('file://')?fileURLToPath(dataDir):dataDir,{recursive:true});
    const local = await PGlite.create(dataDir);
    database = {query: (sql, values) => local.query(sql, values),
      transaction: work => local.transaction(tx => work(tx)), close: () => local.close()};
  }
  try {
    await database.transaction(async tx => {
      await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at BIGINT NOT NULL)');
      const applied = await tx.query<{name: string}>('SELECT name FROM schema_migrations');
      const done = new Set(applied.rows.map(row => row.name));
      for (const name of MIGRATIONS) {
        if (done.has(name)) continue;
        const migration = await readFile(new URL(`../../db/migrations/${name}`, import.meta.url), 'utf8');
        // Both adapters support the same PostgreSQL DDL; execute each statement through a single transaction.
        for (const statement of migration.split(';').filter(part => part.trim())) {
          await tx.query(statement);
        }
        await tx.query('INSERT INTO schema_migrations(name, applied_at) VALUES($1, $2) ON CONFLICT(name) DO NOTHING', [name, Date.now()]);
      }
    });
  } catch(error) {await database.close();throw error;}
  return database;
}
