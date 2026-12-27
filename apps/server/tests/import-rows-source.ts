// 轉入測試共用的：編的來源、送進去、看資料庫。來源是虛構的，表名也是編的。匯入這一檔就會開一個測試用的資料庫。
import { fileURLToPath } from 'node:url';
import { type Database, type DatabaseTransaction, migrate, openDatabase, readMigrations, saveAs, SYSTEM_ACCOUNT_ID, updateRow } from '@clinova/database';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, expect } from 'vitest';
import { importRows, type RunOptions } from '../src/importing/run.ts';
import { deleteOrderItem, deleteVisit, saveVisit } from '../src/visit-flow.ts';

export type Json = Record<string, any>;
export interface Row { table: string; key: string; raw: Json; state?: string; reason?: string; group?: boolean; ordering?: string[]; unresolved?: Json; pieces?: Json[] }
export interface Pack { visit?: boolean; rows: Row[] }

export const CLI = fileURLToPath(new URL('../src/import-rows.ts', import.meta.url));
export const ACTOR = { account: SYSTEM_ACCOUNT_ID, host: '測試電腦' };
export const PERSON = { account: SYSTEM_ACCOUNT_ID, host: '櫃台' };
export let database: TestDatabase;
export let db: Database;
beforeAll(async () => {
  database = await startTestDatabase();
  await migrate(database.url, readMigrations(fileURLToPath(new URL('../../..', import.meta.url))));
  db = openDatabase(database.url, () => {});
  await saveAs(db, ACTOR, (trx) => sql`insert into accounts.staff (name, role) values ('測試醫師', 'doctor')`.execute(trx));
});
afterAll(async () => {
  await db?.destroy();
  await database?.stop();
});

// ---- 編的來源 ----

export let made = 0;
/** 每個測試一個來源：編號互不相干。 */
export const newSource = () => `demo-${++made}`;
export const missing = (reason = '來源沒有') => ({ raw: null, reason });

export interface PatientOptions { chart?: string; name?: string; birth?: string; id?: string; phones?: string[]; note?: string }
export function patient(key: string, { chart = `${made}-${key}`, name = '虛構甲', birth = '1980-01-01', id, phones = [], note }: PatientOptions = {}): Pack {
  const refs = { patient_id: { row: 0, target: 'patients.patient' } };
  return { rows: [{ table: 'people', key, raw: { chart, name, birth, id, phones, note }, pieces: [
    { table: 'patients.patient', values: { name, birth_date: birth, sex: 'male' }, identity: ['name', 'birth_date'] },
    { table: 'patients.patient_number', part: '病歷號', values: { kind: 'chart', value: chart }, refs },
    ...(id ? [{ table: 'patients.patient_number', part: '證號', values: { kind: 'national_id', value: id }, refs }] : []),
    ...phones.map((value, at) => ({ table: 'patients.contact', part: `電話 ${at + 1}`, values: { kind: 'phone', value, seq: at + 1 }, refs, slot: true })),
  ] }] };
}

export interface Drug { code: string; sort?: number; dose?: string; funding?: string; price?: number }
export interface VisitOptions { person?: string; payer?: string; date?: string; status?: string; complaint?: string; dx?: string[]; drugs?: Drug[]; paid?: number[]; points?: boolean; doctor?: string | null; weight?: string | null }
/** 一次就診：掛號那一列，和每一項處方一列；費用與收款整組記在掛號那一列。 */
export function visit(key: string, { person = 'a', payer = 'nhi', date = '2026-12-01', status = 'done', complaint = '虛構主訴', dx = ['J00'], drugs = [], paid = [], points = false, doctor = '1', weight = null }: VisitOptions = {}): Pack {
  const byDoctor = doctor ? { values: { doctor_id: doctor }, review: {} } : { values: {}, review: { doctor_id: missing('對不到醫師') } };
  return { visit: true, rows: [
    { table: 'visits', key, raw: { person, payer, date, status, complaint, dx, paid, doctor, weight }, pieces: [
      { table: 'registration.registration', values: { payer, visit_date: date, status, session: 'morning', ...byDoctor.values }, refs: { patient_id: { table: 'people', key: person, target: 'patients.patient' } }, review: { registered_at: missing(), ...byDoctor.review } },
      { table: 'visits.visit', values: { chief_complaint: complaint, weight_kg: weight, ...byDoctor.values }, review: byDoctor.review },
      ...dx.map((code, at) => ({ table: 'visits.diagnosis', part: `第 ${at + 1} 個`, values: { seq: at + 1, code_kind: 'icd10cm', code, name: '虛構診斷' }, slot: true })),
      ...drugs.flatMap(({ price, funding = payer }, at) => (price === undefined ? [] : [{ table: 'billing.charge', part: `藥 ${at + 1}`, set: '費用', values: { kind: funding === 'nhi' ? 'nhi_points' : 'self', category: '藥費', name: '虛構藥', amount: price }, refs: { order_item_id: { row: at + 1, target: 'orders.order_item', missing: 'blank' } } }])),
      ...(points ? [{ table: 'billing.charge', part: '診察費', set: '費用', values: { kind: 'nhi_points', category: '診察費', name: '虛構診察費', amount: 300 } }] : []),
      ...paid.map((amount, at) => ({ table: 'billing.payment', part: `第 ${at + 1} 筆`, set: '收付款', values: { kind: 'charge', amount, method: 'cash', paid_on: date }, review: { paid_time: missing(), received_by: missing() } })),
    ] },
    ...drugs.map(({ code, sort = 0, dose = '1', funding = payer }) => ({ table: 'drugs', key: `${key}/${code}`, group: true, ordering: ['sort'], raw: { code, sort, dose, funding }, pieces: [
      { table: 'orders.order_item', auto_seq: true, values: { kind: 'drug', funding, name: `藥 ${code}`, dose, total: '3', prescriber_id: '1' } },
    ] })),
  ] };
}

export interface Sending { tables?: Record<string, number>; end?: boolean }
export function linesOf(source: string, packs: Pack[], { tables, end = true }: Sending = {}): string[] {
  const counts: Record<string, number> = {};
  for (const pack of packs) for (const { table } of pack.rows) counts[table] = (counts[table] ?? 0) + 1;
  return [
    { type: 'start', source, tables: tables ?? counts },
    ...packs.map(({ visit: isVisit = false, rows }) => ({ type: 'pack', visit: isVisit, rows: rows.map((row) => ({ state: 'linked', ...row })) })),
    ...(end ? [{ type: 'end' }] : []),
  ].map((line) => JSON.stringify(line));
}
export async function* each(lines: string[]) { yield* lines; }
export const run = (source: string, packs: Pack[], options: RunOptions = {}, how?: Sending) => importRows(db, ACTOR, each(linesOf(source, packs, how)), { noMerge: true, ...options });
/** 跑一輪，而且要做得完。 */
export async function runWell(source: string, packs: Pack[], options?: RunOptions) {
  const report = await run(source, packs, options);
  expect(report.problems).toEqual([]);
  return report;
}

/** 對不對由讀來源的那一邊看；這裡只看是不是同一個號碼。 */
export const idOf = (source: string, name = '') => `A000000000-${source}${name}`.toUpperCase();

// ---- 看資料庫 ----

export const loose = (trx: unknown) => trx as Kysely<Record<string, Json>>;
export interface Saved extends Json { id: string; version: number }
/** 這個來源的這一列對到的，照部分的名稱排。 */
export async function targets(source: string, table: string, key: string, target: string): Promise<Saved[]> {
  const { rows } = await sql<Saved>`select t.* from imports.link l join imports.source_row r on r.id = l.source_row_id join ${sql.table(target)} t on t.id = l.target_id
    where r.source = ${source} and r.source_table = ${table} and r.source_key = ${key} and l.target_table = ${target} order by l.part`.execute(db);
  return rows;
}
export const one = async (...args: Parameters<typeof targets>) => (await targets(...args))[0]!;
export const person = (source: string, key: string) => one(source, 'people', key, 'patients.patient');
export const theVisit = (source: string, key: string) => one(source, 'visits', key, 'visits.visit');
export const under = async (source: string, key: string, table: string) => (await sql<Saved>`select t.* from ${sql.table(table)} t where t.visit_id = ${(await theVisit(source, key)).id} order by t.id`.execute(db)).rows;
export const amounts = async (source: string, key: string) => (await under(source, key, 'billing.payment')).map(({ amount }) => Number(amount));
export const sourceRow = async (source: string, table: string, key: string) =>
  (await sql<Saved>`select * from imports.source_row where source = ${source} and source_table = ${table} and source_key = ${key}`.execute(db)).rows[0]!;
export const linkId = async (source: string, table: string, key: string, target: string, part = '') =>
  (await sql<{ id: string }>`select l.id from imports.link l join imports.source_row r on r.id = l.source_row_id where source = ${source} and source_table = ${table} and source_key = ${key} and target_table = ${target} and part = ${part}`.execute(db)).rows[0]!.id;

/** 人改了一筆。 */
export const edit = (table: string, id: string, changes: Json) => saveAs(db, PERSON, async (trx) => {
  const { version } = (await sql<{ version: number }>`select version from ${sql.table(table)} where id = ${id}`.execute(trx)).rows[0]!;
  await updateRow(loose(trx) as never, table as never, { id, version }, changes as never);
});
export const insert = (trx: DatabaseTransaction, table: string, values: Json) => loose(trx).insertInto(table).values(values).execute();
/** 人在就診底下加東西。 */
export const inVisit = async (source: string, key: string, work: (trx: DatabaseTransaction, columns: Json) => Promise<unknown>) => {
  const { id, version, patient_id, payer, visit_date } = await theVisit(source, key);
  await saveAs(db, PERSON, (trx) => saveVisit(trx, { id, version }, () => work(trx, { visit_id: id, patient_id, payer, visit_date })));
};
export const removeVisit = async (source: string, key: string) => {
  const registration = await one(source, 'visits', key, 'registration.registration');
  const found = await theVisit(source, key);
  await saveAs(db, PERSON, (trx) => deleteVisit(trx, registration, found));
};
export const removeOrder = async (source: string, key: string, order: string) => {
  const found = await theVisit(source, key);
  const item = await one(source, 'drugs', order, 'orders.order_item');
  await saveAs(db, PERSON, (trx) => deleteOrderItem(trx, found, item));
};
/** 全部的表的全部內容。來源的列每一輪都會更新輪次，所以不看它的輪次、版本與修改時間；輪次的表不看。 */
export async function everything() {
  const { rows } = await sql<{ name: string }>`select table_schema || '.' || table_name as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema', 'imports') order by 1`.execute(db);
  const all: Json = {};
  for (const { name } of rows) all[name] = (await sql`select * from ${sql.table(name)} t order by t::text`.execute(db)).rows;
  all.rows = (await sql`select to_jsonb(r) - array['last_run_id', 'version', 'updated_at', 'updated_by', 'updated_host'] as row from imports.source_row r order by id`.execute(db)).rows;
  all.links = (await sql`select * from imports.link order by id`.execute(db)).rows;
  return all;
}
