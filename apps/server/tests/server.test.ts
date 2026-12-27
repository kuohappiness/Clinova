import { fileURLToPath } from 'node:url';
import { type Migration, readMigrations } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { startServer } from '../src/server.ts';

let database: TestDatabase;
beforeAll(async () => { database = await startTestDatabase(); });
afterAll(() => database?.stop());

const options = () => ({ databaseUrl: database.url, host: '127.0.0.1', port: 0, webRoot: import.meta.dirname });
const tables = async () => {
  const client = new Client({ connectionString: database.url });
  await client.connect();
  try {
    return (await client.query("select schemaname || '.' || tablename as name from pg_tables where schemaname in ('accounts', 'codes')")).rows.map(({ name }) => name);
  } finally {
    await client.end();
  }
};
const broken: Migration = { number: 9999, file: 'modules/x/migrations/9999-broken.sql', name: '9999-broken.sql', sql: 'select 1 / 0', sha256: '' };

test('升級失敗：主程式不啟動、說是哪一個檔，資料庫維持原樣；修好後啟動就升級，再啟動一次也沒事', async () => {
  const migrations = readMigrations(fileURLToPath(new URL('../../..', import.meta.url)));
  await expect(startServer({ ...options(), migrations: [...migrations, broken] })).rejects.toThrow('modules/x/migrations/9999-broken.sql（22012）');
  expect(await tables()).toEqual([]);
  for (let time = 0; time < 2; time += 1) {
    const server = await startServer(options());
    expect((await fetch(`${server.url}/api/health`)).status).toBe(200);
    await server.close();
  }
  expect(await tables()).toContain('codes.nhi_item');
});

test('資料庫連不上：主程式不啟動', async () => {
  await expect(startServer({ ...options(), databaseUrl: 'postgres://nobody@127.0.0.1:1/none' })).rejects.toThrow('資料庫連不上');
});
