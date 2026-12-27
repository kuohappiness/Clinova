import { fileURLToPath } from 'node:url';
import { asDay, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { Insertable, Kysely } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { AccountsTables } from '../src/server/tables.ts';

let database: TestDatabase;
let db: Kysely<AccountsTables>;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {}).withTables<AccountsTables>();
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

const add = <Table extends keyof AccountsTables>(table: Table, values: Insertable<AccountsTables[Table]>) =>
  saveAs(db, { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' }, (trx) => trx.insertInto(table).values(values as never).returning('id').executeTakeFirstOrThrow());

test('一開始只有系統用的帳號，編號是 1，由它自己建立', async () => {
  expect(await db.selectFrom('accounts.account').select(['id', 'login_name', 'is_system', 'staff_id', 'disabled_at', 'created_by']).execute())
    .toEqual([{ id: SYSTEM_ACCOUNT_ID, login_name: 'system', is_system: true, staff_id: null, disabled_at: null, created_by: SYSTEM_ACCOUNT_ID }]);
});

test('人員與帳號存得進去；櫃台共用的帳號不用連到人員', async () => {
  const staff = await add('accounts.staff', { name: '測試醫師', role: 'doctor', start_date: asDay('2020-01-01'), end_date: asDay('2020-01-01') });
  await add('accounts.account', { login_name: 'doctor-a', staff_id: staff.id });
  await add('accounts.account', { login_name: '櫃台' });
  const { is_system } = await db.selectFrom('accounts.account').select('is_system').where('login_name', '=', '櫃台').executeTakeFirstOrThrow();
  expect(is_system).toBe(false);
});

test.each<[string, Insertable<AccountsTables['accounts.staff']>, string]>([
  ['沒有姓名', { role: 'doctor' }, 'staff_name_required'],
  ['沒有職類', { name: '甲' }, 'staff_role_required'],
  ['沒有的職類', { name: '甲', role: 'guest' as 'other' }, 'staff_role_check'],
  ['離職早於到職', { name: '甲', role: 'nurse', start_date: asDay('2020-01-02'), end_date: asDay('2020-01-01') }, 'staff_end_after_start'],
])('人員擋下：%s', async (_name, values, constraint) => {
  await expect(add('accounts.staff', values)).rejects.toMatchObject({ constraint });
});

test('帳號擋下：登入名稱重複（不分大小寫）、沒有登入名稱、連到不存在的人員', async () => {
  await add('accounts.account', { login_name: 'Nurse' });
  for (const login_name of ['Nurse', 'nurse', 'NURSE', 'SYSTEM']) await expect(add('accounts.account', { login_name })).rejects.toMatchObject({ constraint: 'account_login_name_once' });
  await expect(add('accounts.account', { login_name: null as unknown as string })).rejects.toMatchObject({ code: '23502' });
  await expect(add('accounts.account', { login_name: 'ghost', staff_id: '999' })).rejects.toMatchObject({ code: '23503' });
});
