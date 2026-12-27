// 整批虛構資料真的寫進資料庫一次：規格、虛構資料與資料庫的規則三邊對得上。還沒有表的（後面的段）略過。
import { fileURLToPath } from 'node:url';
import { migrate, readMigrations, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { COLUMNS } from '../src/columns.ts';
import { generate, TABLE_NAMES } from '../src/index.ts';

let database: TestDatabase;
let client: Client;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  client = new Client({ connectionString: database.url });
  await client.connect();
});
afterAll(async () => {
  await client?.end();
  await database?.stop();
});

test('每一列都存得進去，存進去的和產生的一樣', async () => {
  const { tables } = generate({ patients: 300 });
  const existing = new Set((await client.query("select table_schema || '.' || table_name as name from information_schema.tables")).rows.map(({ name }) => name));
  const wanted = TABLE_NAMES.filter((table) => existing.has(table));
  expect(wanted).toEqual(expect.arrayContaining(['patients.patient', 'registration.registration', 'visits.diagnosis', 'imports.link']));

  // 系統用的帳號與病人狀態，升級檔已經建好了：略過不寫，下面照樣比對內容。帳號的登入名稱先改成虛構資料用的。
  await client.query('begin');
  await client.query("select set_config('clinova.account', $1, true), set_config('clinova.host', '測試電腦', true)", [SYSTEM_ACCOUNT_ID]);
  await client.query('update accounts.account set login_name = $1', [tables['accounts.account'][0]!.login_name]);
  for (const table of wanted) {
    const isStatus = table === 'registration.status';
    const columns = [...(isStatus ? [] : ['id', 'imported', 'review']), ...COLUMNS[table]].join(', ');
    const rows = JSON.stringify(tables[table]);
    const [skip, already] = isStatus ? ['on conflict (code) do nothing', 3] : table === 'accounts.account' ? ['on conflict (id) do nothing', 1] : ['', 0];
    const { rowCount } = await client.query(`insert into ${table} (${columns}) ${isStatus ? '' : 'overriding system value'} select ${columns} from jsonb_populate_recordset(null::${table}, $1) ${skip}`, [rows]);
    expect(rowCount, table).toBe(tables[table].length - already);
    // 有沒有哪一欄被資料庫改過：產生的那一份轉成同樣的型別，兩邊相減要是空的。
    const { rows: changed } = await client.query(`select ${columns} from ${table} except select ${columns} from jsonb_populate_recordset(null::${table}, $1)`, [rows]);
    expect(changed, table).toEqual([]);
  }
  await client.query('commit');
});
