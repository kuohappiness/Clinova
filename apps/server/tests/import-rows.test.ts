// 轉入舊系統的資料：重跑、刪除、中斷與核對（docs/tasks/import-rows.md）。兩邊都改過的在 import-rows-conflicts.test.ts。
import { spawn } from 'node:child_process';
import { deleteRow, saveAs } from '@clinova/database';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { decideLink, importRows } from '../src/importing/run.ts';
import {
  ACTOR, amounts, CLI, database, db, type Drug, each, edit, everything, idOf, insert, type Json, linesOf, loose, missing, newSource, one, type Pack, patient, PERSON,
  person, removeOrder, removeVisit, run, runWell, type Saved, type Sending, sourceRow, targets, theVisit, under, visit, type VisitOptions,
} from './import-rows-source.ts';

// ---- 重跑 ----

const FULL = (): Pack[] => [
  patient('a', { phones: ['0000000001', '0000000002'] }),
  visit('1', { drugs: [{ code: 'x', price: 30 }, { code: 'x', dose: '2', sort: 1 }, { code: 'y', price: 5 }], paid: [150, 20], dx: ['J00', 'R05'], points: true }),
  visit('2', { payer: 'self', drugs: [{ code: 'z', price: 200 }], paid: [200], doctor: null }),
  { rows: [{ table: 'papers', key: 'p', raw: { text: '虛構' }, state: 'later', reason: '表還沒建' }, { table: 'papers', key: 'q', raw: {}, state: 'pending', reason: '看不懂' }] },
];

test('轉一輪：逐欄對得上；再跑兩輪，除了輪次什麼都沒變', async () => {
  const source = newSource();
  const report = await runWell(source, FULL());
  const none = { linked: 0, pending: 0, later: 0, skipped: 0, missing: 0, unresolved: 0 };
  expect(report.counts).toEqual({ people: { ...none, linked: 1 }, visits: { ...none, linked: 2 }, drugs: { ...none, linked: 4 }, papers: { ...none, pending: 1, later: 1 } });
  expect(Object.values(report.changed).filter(({ count }) => count)).toEqual([]);
  const { id: patient_id, ...saved } = await person(source, 'a');
  expect(saved).toMatchObject({ name: '虛構甲', birth_date: '1980-01-01', sex: 'male', imported: true, review: null });
  expect(await one(source, 'visits', '1', 'registration.registration')).toMatchObject({ patient_id, payer: 'nhi', visit_date: '2026-12-01', status: 'done', session: 'morning', doctor_id: '1', registered_at: null, imported: true });
  expect(await theVisit(source, '1')).toMatchObject({ patient_id, chief_complaint: '虛構主訴', doctor_id: '1', completed_at: null });
  expect(await under(source, '1', 'visits.diagnosis')).toMatchObject([{ seq: 1, code: 'J00' }, { seq: 2, code: 'R05' }]);
  const orders = await under(source, '1', 'orders.order_item');
  expect(orders).toMatchObject([{ seq: 1, name: '藥 x', dose: '1' }, { seq: 2, name: '藥 x', dose: '2' }, { seq: 3, name: '藥 y' }]);
  expect((await under(source, '1', 'billing.charge')).map(({ amount, order_item_id }) => [Number(amount), order_item_id])).toEqual([[30, orders[0]!.id], [5, orders[2]!.id], [300, null]]);
  expect(await amounts(source, '1')).toEqual([150, 20]);
  expect((await theVisit(source, '2')).review).toEqual({ doctor_id: missing('對不到醫師') });

  const before = await everything();
  await runWell(source, FULL());
  await runWell(source, FULL());
  expect(await everything()).toEqual(before);
});

test('來源改了、這邊沒改：更新；掛號的日期改了，底下的跟著；待確認的改好了，原本的查得到', async () => {
  const source = newSource();
  const packs = (more: VisitOptions, who = {}) => [patient('a', who), visit('1', { drugs: [{ code: 'x' }], ...more })];
  await runWell(source, packs({ status: 'waiting', dx: ['J00', 'R05'], doctor: null }));
  const next = { status: 'done', dx: ['J01'], complaint: '改過', date: '2026-12-02' };
  await runWell(source, packs(next, { name: '虛構乙' }));
  expect(await person(source, 'a')).toMatchObject({ name: '虛構乙' });
  expect(await one(source, 'visits', '1', 'registration.registration')).toMatchObject({ status: 'done', visit_date: '2026-12-02' });
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '改過', visit_date: '2026-12-02', completed_at: null, doctor_id: '1' });
  expect(await under(source, '1', 'visits.diagnosis')).toMatchObject([{ seq: 1, code: 'J01' }]);
  expect(await under(source, '1', 'orders.order_item')).toMatchObject([{ visit_date: '2026-12-02' }]);
  expect((await theVisit(source, '1')).review).toEqual({ doctor_id: { ...missing('對不到醫師'), resolved_at: expect.any(String) } });
  // 程式標的處理完，不當成人改的。
  const report = await runWell(source, packs({ ...next, complaint: '再改' }, { name: '虛構乙' }));
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '再改' });
  expect(report.links).toEqual({ ok: 6 });
});

test('來源隨意改十五輪，最後和直接轉最後那一版一樣', async () => {
  let state = 7;
  const random = (size: number) => (state = (state * 16_807) % 2_147_483_647) % size;
  const pick = <Item>(items: Item[]) => items.filter(() => random(2));
  const version = (): Pack[] => [
    patient('a', { chart: 'random', name: ['虛構甲', '虛構乙'][random(2)]!, phones: pick(['0000000001', '0000000002', '0000000003']) }),
    ...['1', '2', '3'].map((key, at) => visit(key, {
      date: `2026-11-${10 + at * 6 + random(6)}`, status: ['waiting', 'done'][random(2)]!, complaint: `主訴 ${random(3)}`, dx: pick(['J00', 'R05', 'K30', 'I10']), paid: pick([10, 20, 30]), points: random(2) === 0, doctor: random(2) ? '1' : null,
      drugs: ['x', 'y'].map((code) => ({ code, dose: String(1 + random(3)), ...(random(2) && { price: random(50) }) })),
    })),
  ];
  // 病歷號在整個資料庫不能重複，所以兩個來源各用各的。
  const named = (packs: Pack[], source: string) => JSON.parse(JSON.stringify(packs).replaceAll('"random"', JSON.stringify(source))) as Pack[];
  const [source, fresh] = [newSource(), newSource()];
  let last = version();
  for (let round = 0; round < 15; round += 1, last = version()) await runWell(source, named(last, source));
  await runWell(source, named(last, source));
  await runWell(fresh, named(last, fresh));
  const shape = async (name: string) => {
    const strip = (rows: Saved[]) => rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !/(^|_)(id|ref)$|^(version|review|value)$|^(created|updated)_/.test(column) || column === 'doctor_id')));
    const all: Json = { person: strip([await person(name, 'a')]), phones: (await targets(name, 'people', 'a', 'patients.contact')).map(({ value }) => value) };
    for (const key of ['1', '2', '3']) {
      all[key] = [strip([await one(name, 'visits', key, 'registration.registration'), await theVisit(name, key)]), ...await Promise.all(['visits.diagnosis', 'orders.order_item', 'billing.charge', 'billing.payment'].map(async (table) => strip(await under(name, key, table)).map((row) => JSON.stringify(row)).sort()))];
    }
    return all;
  };
  expect(await shape(source)).toEqual(await shape(fresh));
});

test('沒轉完的欄位：人處理完清掉的不會跑回來，來源那一列變了才又列', async () => {
  const source = newSource();
  const packs = (note: string) => { const pack = patient('a', { note }); pack.rows[0]!.unresolved = { 備註: '沒地方放' }; return [pack]; };
  await runWell(source, packs('一'));
  const row = () => sourceRow(source, 'people', 'a');
  expect((await row()).unresolved).toEqual({ 備註: '沒地方放' });
  await edit('imports.source_row', (await row()).id, { unresolved: null });
  await runWell(source, packs('一'));
  expect((await row()).unresolved).toBeNull();
  // 換法改了、多說明一項：來源沒變也要列，處理完的照樣不回來。
  const more = packs('一');
  more[0]!.rows[0]!.unresolved = { 備註: '沒地方放', 代碼: '看不懂' };
  for (let round = 0; round < 2; round += 1) await runWell(source, more);
  expect((await row()).unresolved).toEqual({ 代碼: '看不懂' });
  await runWell(source, packs('二'));
  expect((await row()).unresolved).toEqual({ 備註: '沒地方放' });
});

test('存進去的和送來的不同：退回那一包，留著待處理', async () => {
  const source = newSource();
  await saveAs(db, ACTOR, async (trx) => {
    await sql`create function core.spoil() returns trigger language plpgsql as $$ begin new.name := '被改掉'; return new; end $$`.execute(trx);
    await sql`create trigger spoil before insert on patients.patient for each row when (new.name = '虛構壞') execute function core.spoil()`.execute(trx);
  });
  await runWell(source, [patient('a', { name: '虛構壞' })]);
  await sql`drop function core.spoil() cascade`.execute(db);
  expect(await sourceRow(source, 'people', 'a')).toMatchObject({ state: 'pending', reason: '存不進去：patients.patient 存進去的和換好的不同：name' });
  await runWell(source, [patient('a', { name: '虛構壞' })]);
  expect(await person(source, 'a')).toMatchObject({ name: '虛構壞' });
});

// ---- 這邊刪掉、來源刪掉 ----

test('這邊刪掉的：確認之前每一輪都不算做完，不會跑回來；來源又改過的列出來', async () => {
  const source = newSource();
  const packs = (complaint = '原本', drugs: Drug[] = [{ code: 'x', price: 9 }]) => [patient('a'), visit('1', { complaint, drugs, paid: [9] }), visit('2', { date: '2026-12-03' })];
  await runWell(source, packs());
  await removeVisit(source, '1');
  for (let round = 0; round < 2; round += 1) expect((await run(source, packs())).problems).toContainEqual(expect.stringContaining('visits.visit：1 筆轉好的在這邊不見了'));
  expect((await runWell(source, packs(), { acceptDeleted: true })).links.deleted_here).toBeGreaterThan(3);
  // 新的列待處理，不把就診建回來。
  const next = packs('來源又改', [{ code: 'x', price: 9 }, { code: 'y' }]);
  const { waiting } = await runWell(source, next);
  expect(waiting).toMatchObject([{ target_table: 'visits.visit', state: 'deleted_here_changed' }]);
  expect(await targets(source, 'visits', '1', 'visits.visit')).toEqual([]);
  expect(await sourceRow(source, 'drugs', '1/y#1')).toMatchObject({ state: 'pending', reason: '這邊已經刪掉那次掛號' });
  await decideLink(db, ACTOR, waiting[0]!.id, 'ours');
  expect((await runWell(source, next)).waiting).toEqual([]);
});

test('來源刪掉一列：記下來、不跟著刪；又出現就恢復；人也刪了才出現的，列出來', async () => {
  const source = newSource();
  const all = [patient('a'), visit('1'), visit('2', { date: '2026-12-03' }), visit('3', { date: '2026-12-04' })];
  await runWell(source, all);
  expect((await runWell(source, all.slice(0, 3))).counts.visits).toMatchObject({ linked: 2, missing: 1 });
  expect(await targets(source, 'visits', '3', 'visits.visit')).toHaveLength(1);
  await runWell(source, all);
  expect(await sourceRow(source, 'visits', '3')).toMatchObject({ missing_since: null });

  await runWell(source, all.slice(0, 3));
  await removeVisit(source, '3');
  await runWell(source, all.slice(0, 3), { acceptDeleted: true });
  expect(new Set((await runWell(source, all)).waiting.map(({ state }) => state))).toEqual(new Set(['deleted_here_changed']));
  expect(await targets(source, 'visits', '3', 'visits.visit')).toEqual([]);
});

// ---- 編號重複的 ----

test('同一個代碼好幾項：換順序、加一項、改一項、少一項，每一種跑三輪都一樣', async () => {
  const source = newSource();
  const packs = (...drugs: Drug[]) => [patient('a'), visit('1', { drugs })];
  const orders = () => under(source, '1', 'orders.order_item');
  const doses = async () => (await orders()).map(({ dose }) => dose);
  const three = async (...drugs: Drug[]) => {
    await runWell(source, packs(...drugs));
    const before = await everything();
    for (let round = 0; round < 2; round += 1) await runWell(source, packs(...drugs));
    expect(await everything()).toEqual(before);
    return doses();
  };
  const x = (dose: string, sort = 0): Drug => ({ code: 'x', dose, sort });
  expect(await three(x('1'), x('2', 1))).toEqual(['1', '2']);
  const ids = (await orders()).map(({ id }) => id);
  expect(await three(x('2'), x('1', 1))).toEqual(['1', '2']);
  expect(await three(x('2'), x('3', 1), x('1', 2))).toEqual(['1', '2', '3']);
  expect(await three(x('2'), x('4', 1), x('1', 2))).toEqual(['1', '2', '4']);
  expect((await orders()).map(({ id }) => id).slice(0, 2)).toEqual(ids);
  // 少一項：那一項標不見，這邊留著。
  expect(await three(x('2'), x('4', 1))).toEqual(['1', '2', '4']);
  expect(await sourceRow(source, 'drugs', '1/x#1')).toMatchObject({ missing_since: expect.any(Date) });
  // 還有「來源不見、這邊還在」的，新的一項分不出是不是它改的。
  const added = [x('2'), x('4', 1), x('9', 2)];
  expect(await three(...added)).toEqual(['1', '2', '4']);
  expect(await sourceRow(source, 'drugs', '1/x#4')).toMatchObject({ state: 'pending', reason: '分不出是哪一項' });
  // 人把那一項刪掉之後就轉得進來。
  await removeOrder(source, '1', '1/x#1');
  await runWell(source, packs(...added), { acceptDeleted: true });
  expect(await doses()).toEqual(['2', '4', '9']);
  // 來源又開一項和刪掉的一樣的：用新的編號轉，不會當成那一項。
  expect(await three(...added, x('1', 3))).toEqual(['2', '4', '9', '1']);
  expect(await sourceRow(source, 'drugs', '1/x#5')).toMatchObject({ state: 'linked' });
});

test('整組不見又出現：內容一樣的認得回來；不一樣的待處理', async () => {
  const source = newSource();
  const packs = (...drugs: Drug[]) => [patient('a'), visit('1', { drugs }), visit('2', { date: '2026-12-03', drugs: [{ code: 'x' }] })];
  await runWell(source, packs({ code: 'x', dose: '1' }));
  await runWell(source, packs());
  await runWell(source, packs({ code: 'x', dose: '1', sort: 5 }));
  expect(await sourceRow(source, 'drugs', '1/x#1')).toMatchObject({ missing_since: null, raw: { sort: 5 } });
  await runWell(source, packs());
  await runWell(source, packs({ code: 'x', dose: '7' }));
  expect(await sourceRow(source, 'drugs', '1/x#2')).toMatchObject({ state: 'pending', reason: '分不出是哪一項' });
  expect(await under(source, '1', 'orders.order_item')).toMatchObject([{ dose: '1' }]);
});

// ---- 失敗與中斷 ----

test('一包存不進去：別包照存，那一包的列都在，修好就轉進來；已經轉好的更新不了，不算做完', async () => {
  const source = newSource();
  const packs = (weight: string) => [patient('a'), visit('1', { weight, drugs: [{ code: 'x' }] }), visit('2', { date: '2026-12-03' })];
  await runWell(source, packs('9999'));
  for (const [table, key] of [['visits', '1'], ['drugs', '1/x#1']] as const) expect(await sourceRow(source, table, key)).toMatchObject({ state: 'pending', reason: '存不進去：visit_weight_range 23514' });
  expect(await targets(source, 'visits', '2', 'visits.visit')).toHaveLength(1);
  await runWell(source, packs('60'));
  expect(await theVisit(source, '1')).toMatchObject({ weight_kg: '60' });
  expect((await run(source, packs('9999'))).problems).toEqual([expect.stringContaining('1 包有轉好的資料這次沒有更新到')]);
  expect(await theVisit(source, '1')).toMatchObject({ weight_kg: '60' });
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'linked', unresolved: { 這一包: '存不進去：visit_weight_range 23514' } });
});

test('連原始內容都存不進去：整輪停，訊息不帶內容；停掉的重跑接得起來', async () => {
  const source = newSource();
  await expect(run(source, [patient('a'), patient('b', { note: '虛構的內容\0' })])).rejects.toThrow(/^停在第 2 包（people）：22P05$/);
  await runWell(source, [patient('a'), patient('b')]);
});

test('讀到一半斷了：不標不見、不算做完；重跑和一次跑完一樣', async () => {
  const [source, whole] = [newSource(), newSource()];
  const packs = (name: string) => Array.from({ length: 120 }, (_, at) => patient(`k${at}`, { chart: `${name}-${at}` }));
  expect((await run(source, packs(source).slice(0, 70), {}, { tables: { people: 120 }, end: false })).problems).toEqual([expect.stringContaining('沒有收到結束')]);
  await expect(importRows(db, ACTOR, each([...linesOf(source, packs(source), { end: false }).slice(0, 90), '{"type":"pa']))).rejects.toThrow('第 91 行不是完整的 JSON');
  await runWell(source, packs(source));
  await runWell(whole, packs(whole));
  const shape = async (name: string) => (await sql`select source_key, state, missing_since, (select count(*)::int from imports.link where source_row_id = r.id) as links from imports.source_row r where source = ${name} order by source_key`.execute(db)).rows;
  expect(await shape(source)).toEqual(await shape(whole));
});

test('來源少了很多：存任何東西之前就停；總數一樣、內容換掉一批的，不標不見', async () => {
  const source = newSource();
  const packs = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => patient(`k${from + at}`));
  await runWell(source, packs(0, 100));
  const before = await everything();
  await expect(run(source, packs(0, 70))).rejects.toThrow('來源可能不完整，什麼都沒有存：people 從 100 列變成 70 列');
  await expect(run(source, [], {}, { tables: { people: 0 } })).rejects.toThrow('不完整');
  expect(await everything()).toEqual(before);
  const { problems } = await run(source, packs(30, 130));
  expect(problems).toContain('一次不見太多列，沒有標成來源已經刪除：people 30 列');
  expect(problems).toContain('people：30 列最近一輪沒有讀到，也沒有標來源已經找不到');
  expect(await sourceRow(source, 'people', 'k0')).toMatchObject({ missing_since: null });
  expect((await runWell(source, packs(30, 130), { allowMissing: true })).counts.people).toMatchObject({ linked: 100, missing: 30 });
});

test('核對真的會失敗：收到的列數不同、對照指到的那一筆不見、一條對照不見', async () => {
  const source = newSource();
  const packs = [patient('a'), patient('b')];
  expect((await run(source, packs, {}, { tables: { people: 3 } })).problems).toContain('people：來源說有 3 列，收到 2 列');
  await runWell(source, packs);
  const found = await person(source, 'a');
  await saveAs(db, PERSON, (trx) => deleteRow(loose(trx) as never, 'patients.patient' as never, found));
  expect((await run(source, packs)).problems).toEqual(['patients.patient', 'patients.patient_number'].map((table) => `${table}：1 筆轉好的在這邊不見了。確定是人刪的，加 --accept-deleted 再跑一次`));
  // 對照整條不見：下一輪當成還沒轉，撞到自己的病歷號，留下來等人看，不會多一份。
  await saveAs(db, PERSON, (trx) => sql`delete from imports.link l using imports.source_row r where r.id = l.source_row_id and r.source = ${source} and r.source_key = 'b'`.execute(trx)); // version-ok: 測試故意弄壞
  await run(source, packs);
  expect(await sourceRow(source, 'people', 'b')).toMatchObject({ state: 'pending', reason: '存不進去：patient_number_chart_once 23505' });
});

test('不合格式的整輪停：不收的表、共同的欄位、就診底下的放錯包、同一個編號兩次', async () => {
  const source = newSource();
  const row = (piece: Json): Pack[] => [{ rows: [{ table: 'people', key: 'a', raw: {}, pieces: [piece] }] }];
  await expect(run(source, row({ table: 'accounts.account', values: { name: '虛構甲' } }))).rejects.toThrow(/^第 2 行不合格式：rows\.0\.pieces\.0\.table（custom）$/);
  await expect(run(source, row({ table: 'patients.patient', values: { imported: false } }))).rejects.toThrow('不合格式');
  await expect(run(source, row({ table: 'visits.diagnosis', values: { seq: 1 } }))).rejects.toThrow('只能放在就診的那一包裡');
  await expect(run(source, [patient('a'), patient('a', { chart: `${source}-another` })])).rejects.toThrow('同一個編號在這一輪送了兩次');
  await runWell(source, [patient('a')]);
  await expect(run(source, [patient('a'), patient('a')])).rejects.toThrow('同一個編號在這一輪送了兩次');
});

// ---- 合併 ----

test('證號相同的併到最近來過的那一份；拆開之後重跑不會又併', async () => {
  const source = newSource();
  const id = idOf(source);
  const packs = [patient('a', { id, chart: `${source}-9` }), patient('b', { id, chart: `${source}-10`, name: '虛構乙' }), visit('1', { person: 'a' })];
  expect((await runWell(source, packs, { noMerge: false })).merge).toMatchObject({ merged: 1 });
  const [a, b] = [await person(source, 'a'), await person(source, 'b')];
  expect([a.merged_into, b.merged_into]).toEqual([null, a.id]);
  // 已經併好的不換方向；又多一份也併到原本那一位。掛號留在原本那一份。
  const more = [...packs, visit('2', { person: 'b', date: '2026-12-20' }), patient('c', { id, chart: `${source}-11` }), visit('3', { person: 'c', date: '2026-12-25' })];
  expect((await runWell(source, more, { noMerge: false })).merge).toMatchObject({ merged: 1 });
  expect(await person(source, 'c')).toMatchObject({ merged_into: a.id });
  expect(await theVisit(source, '2')).toMatchObject({ patient_id: b.id });
  await edit('patients.patient', b.id, { merged_into: null, merged_at: null });
  expect((await runWell(source, more, { noMerge: false })).merge).toMatchObject({ merged: 0 });
  expect(await person(source, 'b')).toMatchObject({ merged_into: null });
});

test('沒來過的併到病歷號大的；有一對姓名生日都不同或比不出來，整組不併、列出來核對', async () => {
  const source = newSource();
  const [tie, differ, blank, broken] = [idOf(source, 'x'), idOf(source, 'y'), idOf(source, 'z'), idOf(source, 'w')];
  const noName = patient('blank2', { id: blank });
  Object.assign(noName.rows[0]!.pieces![0]!, { values: { birth_date: '1980-01-01', sex: 'male' }, review: { name: missing('解不開') } });
  const packs = [
    patient('t9', { id: tie, chart: `${source}-9` }), patient('t10', { id: tie, chart: `${source}-10` }),
    patient('d1', { id: differ }), patient('d2', { id: differ }), patient('d3', { id: differ, name: '虛構戊', birth: '1999-09-09' }),
    patient('blank1', { id: blank }), noName,
    patient('broken1', { id: broken, name: '\ufffd' }), patient('broken2', { id: broken, name: '\ufffd', birth: '1980-01-02' }),
  ];
  expect((await runWell(source, packs, { noMerge: false })).merge).toMatchObject({ merged: 1 });
  expect(await person(source, 't9')).toMatchObject({ merged_into: (await person(source, 't10')).id });
  const names = new Map<string, string>();
  for (const key of ['d1', 'd2', 'd3', 'blank1', 'blank2', 'broken1', 'broken2']) names.set((await person(source, key)).id, key);
  const checks = async () => (await sql<Saved>`select * from patients.same_person_check order by id`.execute(db)).rows.filter(({ patient_a }) => names.has(patient_a));
  expect((await checks()).map((row) => [names.get(row.patient_a), names.get(row.patient_b), row.result])).toEqual([['d1', 'd3', null], ['d2', 'd3', null], ['blank1', 'blank2', null], ['broken1', 'broken2', null]]);
  // 核對過是同一人的就併；還沒核對的不重複列。
  await edit('patients.same_person_check', (await checks())[2]!.id, { result: 'same', decided_at: new Date(), decided_by: '1' });
  expect((await runWell(source, packs, { noMerge: false })).merge).toMatchObject({ merged: 1 });
  expect(await checks()).toHaveLength(4);
});

test('中間一份把兩份連在一起：頭尾的姓名和生日都不同，第三份就不併', async () => {
  const source = newSource();
  const [first, second] = [idOf(source, 'x'), idOf(source, 'y')];
  const middle = patient('m', { id: first, name: '虛構甲', birth: '1990-02-02' });
  middle.rows[0]!.pieces!.push({ table: 'patients.patient_number', part: '證號 2', values: { kind: 'national_id', value: second }, refs: { patient_id: { row: 0, target: 'patients.patient' } } });
  const packs = [patient('a', { id: first, name: '虛構甲', birth: '1980-01-01' }), middle, patient('b', { id: second, name: '虛構乙', birth: '1990-02-02' })];
  expect((await runWell(source, packs, { noMerge: false })).merge).toMatchObject({ merged: 1 });
  const [a, m, b] = [await person(source, 'a'), await person(source, 'm'), await person(source, 'b')];
  expect([a, m, b].filter(({ merged_into }) => merged_into === null)).toHaveLength(2);
  expect(b).toMatchObject({ merged_into: null });
  expect((await sql<Saved>`select * from patients.same_person_check where patient_a = ${a.id} and patient_b = ${b.id}`.execute(db)).rows).toMatchObject([{ reason: '合併後會是同一人，但姓名和生日都不同', result: null }]);
});

// ---- 照人會用的方式跑 ----

const start = (args: string[] = []) => spawn(process.execPath, [CLI, ...args], { env: { ...process.env, DATABASE_URL: database.url } });
async function cli(args: string[], input: string) {
  const child = start(args);
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  child.stdin.on('error', () => {}); // 那一邊先停了
  child.stdin.end(input);
  const status = await new Promise((resolve) => { child.on('close', resolve); });
  return { status, ...output };
}

test('指令：印筆數，不印內容；沒做完的結束代碼不是 0', async () => {
  const source = newSource();
  const text = (packs: Pack[], how?: Sending) => `${linesOf(source, packs, how).join('\n')}\n`;
  // U+2028 不能當成換行。
  const good = await cli([], text([patient('a', { note: '一\u2028二' }), visit('1')]));
  expect(good).toMatchObject({ status: 0, stderr: '', stdout: expect.stringContaining('people：轉好 1（0 列還有沒轉完的）＋待處理 0') });
  expect(good.stdout).toContain('這一輪做完了');
  expect(good.stdout).not.toContain('虛構');
  expect(await cli([], text([patient('a'), visit('1')], { end: false }))).toMatchObject({ status: 2, stdout: expect.stringContaining('這一輪沒有做完') });
  expect(await cli([], text([patient('a', { note: '虛構\0' }), visit('1')]))).toEqual({ status: 1, stdout: '', stderr: '停在第 1 包（people）：22P05\n' });
  expect(await cli(['--keep-ours', '999999999'], '')).toEqual({ status: 1, stdout: '', stderr: '沒有這一條對照\n' });
  expect(await cli(['--keep-ours', 'x'], '')).toMatchObject({ status: 1, stderr: expect.stringContaining('清單上的編號') });
});

test('存到一半被強制結束：一包不會只有一半，重跑接得起來；同時只能跑一個', async () => {
  const source = newSource();
  const packs = Array.from({ length: 400 }, (_, at) => patient(`k${at}`));
  const saved = async () => (await sql`select id from imports.source_row where source = ${source}`.execute(db)).rows.length;
  // 送一半就停住，等它存了一些再強制結束。
  const child = start();
  child.stdin.write(`${linesOf(source, packs).slice(0, 230).join('\n')}\n`);
  await expect.poll(saved, { timeout: 20_000 }).toBeGreaterThan(99);
  await expect(run(source, packs)).rejects.toThrow('另一個轉入正在跑');
  child.kill('SIGKILL');
  await new Promise((resolve) => { child.on('close', resolve); });
  expect((await sql`select id from imports.source_row r where source = ${source} and not exists (select from imports.link where source_row_id = r.id)`.execute(db)).rows).toEqual([]);
  // 鎖跟著連線，資料庫發現斷線才放開。
  await expect.poll(() => run(source, packs).then(({ problems }) => problems, (error: Error) => error.message), { timeout: 20_000 }).toEqual([]);
  expect(await saved()).toBe(400);
});
