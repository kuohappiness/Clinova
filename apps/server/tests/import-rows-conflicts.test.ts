// 轉入時兩邊都改過、這邊先改過或先建好的（docs/tasks/import-rows.md〈重跑〉）：不蓋掉、不重複、列得出來。
import { asDay, deleteRow, saveAs, updateRow } from '@clinova/database';
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { decideLink, importRows } from '../src/importing/run.ts';
import { changeStatus, register, saveVisit } from '../src/visit-flow.ts';
import {
  ACTOR, amounts, db, type Drug, each, edit, everything, idOf, insert, inVisit, type Json, linesOf, linkId, loose, made, missing, newSource, one, type Pack, patient, type PatientOptions,
  PERSON, person, removeOrder, removeVisit, run, runWell, sourceRow, targets, theVisit, under, visit, type VisitOptions,
} from './import-rows-source.ts';

const setId = async (source: string, key: string, name: string) => `${await linkId(source, 'visits', key, 'registration.registration')}:${name}`;

// ---- 一筆一筆的 ----

test('這邊補正過的，來源沒變就不動；來源也改了就列出來，照決定的做', async () => {
  const source = newSource();
  const packs = (complaint: string, drugs: Drug[] = []) => [patient('a'), visit('1', { complaint, drugs }), visit('2', { complaint, date: '2026-12-03' })];
  await runWell(source, packs('原本'));
  for (const key of ['1', '2']) await edit('visits.visit', (await theVisit(source, key)).id, { chief_complaint: '人補正的' });
  // 同一包的別項照樣進得來。
  expect((await runWell(source, packs('原本', [{ code: 'x' }]))).changed['visits.visit']).toEqual({ count: 2, more: 2 });
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '人補正的' });
  expect(await under(source, '1', 'orders.order_item')).toHaveLength(1);

  const next = packs('來源改的', [{ code: 'x' }]);
  expect((await runWell(source, next)).waiting).toMatchObject([{ target_table: 'visits.visit', state: 'conflict' }, { target_table: 'visits.visit', state: 'conflict' }]);
  const before = await everything();
  await runWell(source, next);
  expect(await everything()).toEqual(before);

  await decideLink(db, ACTOR, await linkId(source, 'visits', '1', 'visits.visit'), 'ours');
  await decideLink(db, ACTOR, await linkId(source, 'visits', '2', 'visits.visit'), 'theirs');
  expect((await runWell(source, next)).waiting).toEqual([]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '人補正的' });
  expect(await theVisit(source, '2')).toMatchObject({ chief_complaint: '來源改的' });
  // 來源再變，才又列出來；在這邊改成一樣就恢復正常。
  expect((await runWell(source, packs('又改', [{ code: 'x' }]))).waiting).toHaveLength(1);
  await edit('visits.visit', (await theVisit(source, '1')).id, { chief_complaint: '又改' });
  expect((await runWell(source, packs('又改', [{ code: 'x' }]))).waiting).toEqual([]);
});

test('少了一筆：沒改過的刪掉；改過的不動、列出來，留著就成了這邊自己的', async () => {
  const source = newSource();
  const packs = (dx: string[]) => [patient('a'), visit('1', { dx })];
  const codes = async () => (await under(source, '1', 'visits.diagnosis')).map(({ code }) => code);
  await runWell(source, packs(['J00', 'R05', 'K30']));
  await edit('visits.diagnosis', (await under(source, '1', 'visits.diagnosis'))[2]!.id, { name: '人改的' });
  expect((await runWell(source, packs(['J00']))).waiting).toMatchObject([{ target_table: 'visits.diagnosis', part: '第 3 個' }]);
  expect(await codes()).toEqual(['J00', 'K30']);
  await decideLink(db, ACTOR, await linkId(source, 'visits', '1', 'visits.diagnosis', '第 3 個'), 'ours');
  expect((await runWell(source, packs(['J00']))).waiting).toEqual([]);
  expect(await codes()).toEqual(['J00', 'K30']);
});

test('位置被人加的占住：那一筆列出來，其他照存，人加的不動', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1')]);
  await inVisit(source, '1', (trx, { visit_id }) => insert(trx, 'visits.diagnosis', { visit_id, seq: 2, code_kind: 'icd10cm', code: 'K30', name: '人加的' }));
  await runWell(source, [patient('a'), visit('1', { dx: ['J00', 'R05', 'I10'] })]);
  expect((await under(source, '1', 'visits.diagnosis')).map(({ code }) => code)).toEqual(['J00', 'K30', 'I10']);
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'linked', unresolved: { '第 2 個': '這個位置已經有別的，沒有建立' } });
});

test('來源不再有的那一筆，別的還連著：不刪，列出來', async () => {
  const source = newSource();
  const packs = (hasSheet: boolean) => {
    const pack = visit('1', { drugs: [{ code: 'x' }] });
    if (hasSheet) pack.rows[0]!.pieces!.push({ table: 'orders.prescription', part: '處方箋', values: { kind: 'general', times: 1, total_days: 3, valid_to: '2026-12-31' } });
    return [patient('a'), pack];
  };
  await runWell(source, packs(true));
  const [sheet] = await under(source, '1', 'orders.prescription');
  await edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { prescription_id: sheet!.id });
  expect((await runWell(source, packs(false))).waiting).toMatchObject([{ target_table: 'orders.prescription', state: 'conflict' }]);
  expect(await under(source, '1', 'orders.prescription')).toHaveLength(1);
});

test('人正在存同一次就診：等他存完重讀，不蓋掉', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1')]);
  const seen = await theVisit(source, '1');
  let importing: ReturnType<typeof runWell> | undefined;
  await saveAs(db, PERSON, (trx) => saveVisit(trx, seen, async ({ version }) => {
    importing = runWell(source, [patient('a'), visit('1', { complaint: '來源改的' })]);
    await new Promise((resolve) => { setTimeout(resolve, 700); }); // 讓轉入那邊先讀到舊的版本，再卡在鎖上
    await updateRow(loose(trx) as never, 'visits.visit' as never, { id: seen.id, version }, { chief_complaint: '人正在寫的' } as never);
  }));
  expect((await importing)!.waiting).toMatchObject([{ target_table: 'visits.visit', state: 'conflict' }]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '人正在寫的' });
});

// ---- 整組一起換的 ----

test('收付款在一筆合計與逐筆之間換：沒人動過就整組重建，加起來都對', async () => {
  const source = newSource();
  for (const paid of [[170], [150, 20], [170], []]) {
    await runWell(source, [patient('a'), visit('1', { paid })]);
    expect(await amounts(source, '1')).toEqual(paid);
  }
});

test('收付款有人動過：整組不動；兩種決定都做得到，下一輪不再列出', async () => {
  const source = newSource();
  const packs = (...paid: number[]) => [patient('a'), visit('1', { paid }), visit('2', { paid, date: '2026-12-03' })];
  await runWell(source, packs(170));
  await edit('billing.payment', (await under(source, '1', 'billing.payment'))[0]!.id, { method: 'card' });
  // 人自己加的一筆也算動過。
  await inVisit(source, '2', (trx, columns) => insert(trx, 'billing.payment', { ...columns, visit_ref: columns.visit_id, kind: 'charge', amount: 5, method: 'cash', paid_on: '2026-12-03', paid_time: '10:00', received_by: '1' }));
  expect((await runWell(source, packs(150, 20))).waiting).toMatchObject([{ set: '收付款', state: 'conflict' }, { set: '收付款', state: 'conflict' }]);
  expect([await amounts(source, '1'), await amounts(source, '2')]).toEqual([[170], [170, 5]]);
  const before = await everything();
  await runWell(source, packs(150, 20));
  expect(await everything()).toEqual(before);

  await decideLink(db, ACTOR, await setId(source, '1', '收付款'), 'ours');
  await decideLink(db, ACTOR, await setId(source, '2', '收付款'), 'theirs');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(150, 20))).waiting).toEqual([]);
  expect([await amounts(source, '1'), await amounts(source, '2')]).toEqual([[170], [150, 20]]);
});

test('人已經照來源改好的一組：恢復正常，不重複', async () => {
  const source = newSource();
  const packs = (...paid: number[]) => [patient('a'), visit('1', { paid })];
  await runWell(source, packs(170));
  await edit('billing.payment', (await under(source, '1', 'billing.payment'))[0]!.id, { amount: 180 });
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(180))).waiting).toEqual([]);
  expect(await amounts(source, '1')).toEqual([180]);
});

test('費用有人動過，處方從健保改自費：費用和那幾項處方不動，同一次的其他更新進得來', async () => {
  const source = newSource();
  const packs = (funding: string, complaint: string) => [patient('a'), visit('1', { complaint, drugs: [{ code: 'x', price: 30, funding }], points: true })];
  await runWell(source, packs('nhi', '原本'));
  await edit('billing.charge', (await under(source, '1', 'billing.charge'))[1]!.id, { amount: 310 });
  const { waiting } = await runWell(source, packs('self', '新的'));
  // 處方跟著費用一起決定，不另外列。
  expect(waiting).toMatchObject([{ id: await setId(source, '1', '費用'), set: '費用' }]);
  await expect(decideLink(db, ACTOR, await linkId(source, 'drugs', '1/x#1', 'orders.order_item'), 'ours')).rejects.toThrow('一起決定');
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '新的' });
  expect(await under(source, '1', 'orders.order_item')).toMatchObject([{ funding: 'nhi' }]);
  await decideLink(db, ACTOR, await setId(source, '1', '費用'), 'theirs');
  expect((await runWell(source, packs('self', '新的'))).waiting).toEqual([]);
  expect(await under(source, '1', 'orders.order_item')).toMatchObject([{ funding: 'self' }]);
  expect((await under(source, '1', 'billing.charge')).map(({ kind, amount }) => [kind, Number(amount)])).toEqual([['self', 30], ['nhi_points', 300]]);
});

test('費用連的處方分不出是哪一項：金額不少；處理完之後連結補得上', async () => {
  const source = newSource();
  const packs = (...drugs: Drug[]) => [patient('a'), visit('1', { drugs })];
  const [first, second, third] = ['1', '2', '3'].map((dose) => ({ code: 'x', dose, price: Number(dose) * 10 })) as [Drug, Drug, Drug];
  await runWell(source, packs(first, second));
  await runWell(source, packs(second));
  await runWell(source, packs(second, third));
  expect((await under(source, '1', 'billing.charge')).map(({ amount, order_item_id }) => [Number(amount), order_item_id === null])).toEqual([[20, false], [30, true]]);
  expect((await sourceRow(source, 'visits', '1')).unresolved).toEqual({ '藥 2：order_item_id': '連到的那一筆還沒轉好，或這邊已經刪掉' });
  await removeOrder(source, '1', '1/x#1');
  await runWell(source, packs(second, third), { acceptDeleted: true });
  const { id } = await one(source, 'drugs', '1/x#3', 'orders.order_item');
  expect((await under(source, '1', 'billing.charge')).map(({ amount, order_item_id }) => [Number(amount), order_item_id === id])).toEqual([[20, false], [30, true]]);
  expect((await sourceRow(source, 'visits', '1')).unresolved).toBeNull();
});

// ---- 換人、互換、人先建好的 ----

test('同一個編號換了人：新的就診不進舊病歷，兩輪都一樣；不能選以這邊為準', async () => {
  const source = newSource();
  await runWell(source, [patient('a', { phones: ['0000000001'], id: idOf(source) }), visit('1')]);
  const changed = [patient('a', { name: '虛構丙', birth: '1990-02-02', phones: ['0000000009', '0000000008'], chart: `${source}-new` }), visit('1'), visit('2', { date: '2026-12-20' })];
  for (let round = 0; round < 2; round += 1) {
    expect((await runWell(source, changed)).waiting).toMatchObject([{ target_table: 'patients.patient' }]);
    expect(await sourceRow(source, 'visits', '2')).toMatchObject({ state: 'pending', reason: '來源的這個編號可能換了人' });
    expect(await person(source, 'a')).toMatchObject({ name: '虛構甲' });
    // 新的人的電話與號碼也不能寫進舊病歷。
    expect(await targets(source, 'people', 'a', 'patients.contact')).toMatchObject([{ value: '0000000001' }]);
    expect((await targets(source, 'people', 'a', 'patients.patient_number')).map(({ value }) => value).sort()).toEqual([`${made}-a`, idOf(source)].sort());
  }
  await expect(decideLink(db, ACTOR, await linkId(source, 'people', 'a', 'patients.patient'), 'ours')).rejects.toThrow('可能換了人');
});

test('健保和純自費互換：不自動改，列出來', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1', { drugs: [{ code: 'x' }] })]);
  const { waiting } = await runWell(source, [patient('a'), visit('1', { payer: 'self', drugs: [{ code: 'x' }] })]);
  expect(waiting.map(({ target_table }) => target_table)).toContain('registration.registration');
  expect(await theVisit(source, '1')).toMatchObject({ payer: 'nhi' });
});

test('人先補建的掛號、先建的病歷號：不會多一筆', async () => {
  const source = newSource();
  await runWell(source, [patient('a')]);
  const { id: patient_id } = await person(source, 'a');
  await saveAs(db, PERSON, async (trx) => {
    await register(trx, { patient_id, payer: 'nhi', visit_date: asDay('2026-12-01'), session: 'morning', doctor_id: '1', status: 'waiting', registered_at: new Date() });
    const [other] = await loose(trx).insertInto('patients.patient').values({ name: '虛構丁', birth_date: '1970-01-01', sex: 'female' }).returning('id').execute();
    await insert(trx, 'patients.patient_number', { patient_id: other!.id, kind: 'chart', value: `人先建-${source}` });
  });
  await runWell(source, [patient('a'), patient('b', { chart: `人先建-${source}` }), visit('1')]);
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'pending', reason: expect.stringContaining('已經有一筆沒有來源的掛號') });
  expect(await sourceRow(source, 'people', 'b')).toMatchObject({ state: 'pending', reason: '存不進去：patient_number_chart_once 23505' });
  expect((await sql`select id from registration.registration where patient_id = ${patient_id}`.execute(db)).rows).toHaveLength(1);
});

// ---- 人填了來源沒送的欄位 ----

/** 換掉一個 pieces 的幾欄。 */
function tweak(pack: Pack, table: string, values: Json, refs?: Json): Pack {
  for (const row of pack.rows) for (const piece of row.pieces ?? []) if (piece.table === table) Object.assign(piece, { values: { ...piece.values, ...values }, ...(refs && { refs: { ...piece.refs, ...refs } }) });
  return pack;
}
const pay = (columns: Json, amount: number) => ({ ...columns, visit_ref: columns.visit_id, kind: 'charge', amount, method: 'cash', paid_on: '2026-12-01', paid_time: '10:00', received_by: '1' });

test('人填了來源沒送過的欄位：算改過，之後來源送來也不蓋掉、不刪掉', async () => {
  const source = newSource();
  const packs = (more: boolean) => [
    tweak(patient('a', { phones: more ? ['0000000001'] : ['0000000001', '0000000002'] }), 'patients.patient', more ? { memo: '來源的備註' } : {}),
    tweak(visit('1', { paid: more ? [500, 20] : [500] }), 'billing.payment', { kind: 'deposit' }),
  ];
  await runWell(source, packs(false));
  await edit('patients.patient', (await person(source, 'a')).id, { memo: '人寫的備註' });
  await edit('patients.contact', (await targets(source, 'people', 'a', 'patients.contact'))[1]!.id, { label: '家屬' });
  await edit('billing.payment', (await under(source, '1', 'billing.payment'))[0]!.id, { refunded_on: '2026-12-05', refund_method: 'cash' });
  const { changed } = await runWell(source, packs(false));
  expect([changed['patients.patient'], changed['patients.contact'], changed['billing.payment']]).toMatchObject([{ count: 1 }, { count: 1 }, { count: 1 }]);
  expect((await runWell(source, packs(true))).waiting).toMatchObject([{ target_table: 'patients.patient' }, { part: '電話 2' }, { set: '收付款' }]);
  expect(await person(source, 'a')).toMatchObject({ memo: '人寫的備註' });
  expect(await targets(source, 'people', 'a', 'patients.contact')).toHaveLength(2);
  expect(await under(source, '1', 'billing.payment')).toMatchObject([{ refunded_on: '2026-12-05' }]);
});

test('拿到病歷之後、存檔之前有人改了：不蓋掉', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1')]);
  const seen = await theVisit(source, '1');
  // 轉入一讀到就診那一筆，就有人去改；轉入先鎖住的話，人要等它存完，然後會說有人改過。
  let editing: Promise<boolean> | undefined;
  const watched = db.withPlugin({
    transformQuery: ({ node }) => node,
    transformResult: async ({ result }) => {
      if (!editing && result.rows.some((row) => (row.ours as Json | undefined)?.chief_complaint === '虛構主訴')) {
        editing = edit('visits.visit', seen.id, { chief_complaint: '人剛寫的' }).then(() => true, () => false);
        await Promise.race([editing, new Promise((resolve) => { setTimeout(resolve, 300); })]);
      }
      return result;
    },
  });
  await importRows(watched, ACTOR, each(linesOf(source, [patient('a'), visit('1', { complaint: '來源改的' })])), { noMerge: true });
  // 人存成功的一定還在。
  expect((await theVisit(source, '1')).chief_complaint).toBe(await editing ? '人剛寫的' : '來源改的');
});

// ---- 換了人，另外送的資料 ----

const allergy = (key: string, substance: string): Pack => ({ rows: [{ table: 'allergies', key, raw: { substance }, pieces: [{ table: 'patients.allergy', values: { substance }, refs: { patient_id: { table: 'people', key: 'a', target: 'patients.patient' } } }] }] });

test('編號換了人：別張表的資料也不進舊病歷，原本的不動；病人沒有先送就停下來', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), allergy('1', '舊人的')]);
  const { id } = await person(source, 'a');
  const mine = async () => [(await sql<Json>`select substance from patients.allergy where patient_id = ${id} order by id`.execute(db)).rows.map(({ substance }) => substance), (await sql`select id from visits.visit where patient_id = ${id}`.execute(db)).rows.length];
  const other = patient('a', { name: '虛構丙', birth: '1990-02-02' });
  await runWell(source, [other, allergy('1', '新人改的'), allergy('2', '新人的')]);
  expect(await mine()).toEqual([['舊人的'], 0]);
  expect(await sourceRow(source, 'allergies', '2')).toMatchObject({ state: 'pending', reason: '來源的這個編號可能換了人' });

  const late = newSource();
  await runWell(late, [patient('a'), visit('1')]);
  await expect(run(late, [visit('1'), visit('2', { date: '2026-12-20' }), patient('a', { chart: `${late}-a`, name: '虛構丙', birth: '1990-02-02' })])).rejects.toThrow('病人要排在連到他的資料前面送');
  // 就算前面的已經存了，也沒有掛上去。
  const many = Array.from({ length: 60 }, (_, at) => visit(`m${at}`, { date: '2026-11-01' }));
  await expect(run(late, [...many, patient('a', { chart: `${late}-a`, name: '虛構丙', birth: '1990-02-02' })])).rejects.toThrow('前面送');
  expect(await sourceRow(late, 'visits', 'm0')).toMatchObject({ state: 'pending', reason: '來源這一輪沒有送這位病人，或現在不能轉' });
});

test('看不出是不是同一位：姓名和生日沒有一樣沒變的，連證號也比不出來，就先不動；改名、補生日照樣更新', async () => {
  const person0 = { name: '虛構甲', birth: '1980-01-01', phones: ['1'] };
  const blank = null as unknown as string;
  type Case = PatientOptions & { raw?: string };
  const cases: [string, Case, Case, boolean][] = [
    ['新的人生日空白', person0, { name: '虛構乙', birth: blank, phones: ['2'] }, false],
    ['新的人姓名空白', person0, { name: blank, birth: '1990-09-09', phones: ['2'] }, false],
    ['兩樣都變空白', person0, { name: blank, birth: blank, phones: ['2'] }, false],
    ['原本生日空白，姓名換掉', { ...person0, birth: blank }, { name: '虛構乙', birth: blank, phones: ['2'] }, false],
    ['兩樣都變了，證號沒變', { ...person0, id: 'ID' }, { name: '虛構乙', birth: '1990-09-09', phones: ['2'], id: 'ID' }, false],
    ['證號不同', { ...person0, id: 'ID' }, { name: '虛構乙', birth: blank, phones: ['2'], id: 'OTHER' }, false],
    ['改名', person0, { ...person0, name: '虛構乙', phones: ['2'] }, true],
    ['改生日', person0, { ...person0, birth: '1990-09-09', phones: ['2'] }, true],
    ['補上生日', { ...person0, birth: blank }, { ...person0, phones: ['2'] }, true],
    ['改名，生日空白但證號沒變', { ...person0, birth: blank, id: 'ID' }, { name: '虛構乙', birth: blank, phones: ['2'], id: 'ID' }, true],
    ['姓名都有解不開的字，生日換掉', { ...person0, name: '虛\ufffd' }, { name: '虛\ufffd', birth: '1990-09-09', phones: ['2'] }, false],
    ['姓名有解不開的字，生日沒變', { ...person0, name: '虛\ufffd' }, { ...person0, name: '虛\ufffd', phones: ['2'] }, true],
    ['生日空白，姓名從一個壞字換成另一個', { ...person0, name: '\ufffd', birth: blank, raw: 'ff' }, { name: '\ufffd', birth: blank, phones: ['2'], raw: 'fe' }, false],
    ['一直都空白', { name: blank, birth: blank, phones: ['1'] }, { name: blank, birth: blank, phones: ['2'] }, true],
  ];
  for (const [name, before, after, isUpdated] of cases) {
    const source = newSource();
    const packs = (options: Case, ...more: Pack[]) => {
      const pack = patient('a', { ...options, ...(options.id && { id: idOf(source, options.id) }) });
      pack.rows[0]!.pieces![0]!.review = { ...(!options.name && { name: missing() }), ...(options.raw && { name: { raw: { hex: options.raw }, reason: '要確認' } }), ...(!options.birth && { birth_date: missing() }) };
      return [pack, visit('1'), ...more];
    };
    await runWell(source, packs(before));
    const old = await person(source, 'a');
    for (let round = 0; round < 2; round += 1) await runWell(source, packs(after, visit('2', { date: '2026-12-09' })));
    const now = await person(source, 'a');
    expect([name, now.name, now.birth_date]).toEqual(isUpdated ? [name, after.name, after.birth] : [name, old.name, old.birth_date]);
    expect([name, (await targets(source, 'people', 'a', 'patients.contact')).map(({ value }) => value)]).toEqual([name, isUpdated ? ['2'] : ['1']]);
    expect([name, (await sourceRow(source, 'visits', '2')).state]).toEqual([name, isUpdated ? 'linked' : 'pending']);
  }
});

test('來源的同一個編號有兩位（送來的是待處理）：轉好的那位不動，新的就診不掛上去', async () => {
  const source = newSource();
  await runWell(source, [patient('a', { phones: ['1'] }), visit('1')]);
  const [pack] = [patient('a', { phones: ['2'] })];
  const waiting = (key: string): Pack => ({ rows: [{ ...pack!.rows[0]!, key, state: 'pending', reason: '編號重複', pieces: [] }] });
  await runWell(source, [waiting('a'), waiting('a#2'), visit('1'), visit('2', { date: '2026-12-09' })]);
  expect((await targets(source, 'people', 'a', 'patients.contact')).map(({ value }) => value)).toEqual(['1']);
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'linked' });
  expect(await sourceRow(source, 'visits', '2')).toMatchObject({ state: 'pending' });
  await runWell(source, [patient('a', { phones: ['2'] }), visit('1'), visit('2', { date: '2026-12-09' })], { allowMissing: true });
  expect((await targets(source, 'people', 'a', 'patients.contact')).map(({ value }) => value)).toEqual(['2']);
  expect(await sourceRow(source, 'visits', '2')).toMatchObject({ state: 'linked' });
});

test('兩位病人病歷號重複：先拿到的那位留著，另一位的其他資料照樣更新；讓出來之後補得上', async () => {
  const source = newSource();
  const slotted = (key: string, options: PatientOptions) => {
    const made = patient(key, options);
    for (const piece of made.rows[0]!.pieces!) if (piece.part === '病歷號') piece.slot = true;
    return made;
  };
  const [x, y] = [`${source}-X`, `${source}-Y`];
  const charts = async () => (await Promise.all(['a', 'b'].map((key) => targets(source, 'people', key, 'patients.patient_number')))).map((rows) => rows.map(({ value }) => value));
  const phones = async () => (await targets(source, 'people', 'b', 'patients.contact')).map(({ value }) => value);
  await runWell(source, [slotted('a', { chart: x }), slotted('b', { chart: x, name: '虛構乙' })]);
  expect(await charts()).toEqual([[x], []]);
  expect((await sourceRow(source, 'people', 'b')).unresolved).toEqual({ 病歷號: '這個位置已經有別的，沒有建立' });
  // 換順序、前一位在來源刪掉，都不換人。
  await runWell(source, [slotted('b', { chart: x, name: '虛構乙', phones: ['1'] }), slotted('a', { chart: x })]);
  expect([await charts(), await phones()]).toEqual([[[x], []], ['1']]);
  await runWell(source, [slotted('b', { chart: x, name: '虛構乙', phones: ['2'] })], { allowMissing: true });
  expect([await charts(), await phones()]).toEqual([[[x], []], ['2']]);
  // 前一位改成別的號碼：下一輪就補上。
  for (let round = 0; round < 2; round += 1) await runWell(source, [slotted('a', { chart: y }), slotted('b', { chart: x, name: '虛構乙', phones: ['2'] })]);
  expect(await charts()).toEqual([[y], [x]]);
  // 改成別人的號碼：那一筆等人決定，其他照存。
  expect((await runWell(source, [slotted('a', { chart: y }), slotted('b', { chart: y, name: '虛構乙', phones: ['3'] })])).waiting).toMatchObject([{ target_table: 'patients.patient_number', state: 'conflict' }]);
  expect([await charts(), await phones()]).toEqual([[[y], [x]], ['3']]);
  expect((await runWell(source, [slotted('a', { chart: y }), slotted('b', { chart: x, name: '虛構乙', phones: ['3'] })])).waiting).toEqual([]);
  // 選以這邊為準：不再問，留著原本的號碼。
  const wrong = [slotted('a', { chart: y }), slotted('b', { chart: y, name: '虛構乙', phones: ['3'] })];
  await runWell(source, wrong);
  await decideLink(db, ACTOR, await linkId(source, 'people', 'b', 'patients.patient_number', '病歷號'), 'ours');
  expect((await runWell(source, wrong)).waiting).toEqual([]);
  expect(await charts()).toEqual([[y], [x]]);
  // 沒有來源的病人先用了這個號碼：可能就是同一位，不另建一位。
  const own = `${source}-Z`;
  await saveAs(db, PERSON, async (trx) => {
    const [found] = await loose(trx).insertInto('patients.patient').values({ name: '虛構甲', birth_date: '1980-01-01', sex: 'male' }).returning('id').execute();
    await insert(trx, 'patients.patient_number', { patient_id: found!.id, kind: 'chart', value: own });
  });
  await run(source, [slotted('a', { chart: y }), slotted('b', { chart: x, name: '虛構乙', phones: ['3'] }), slotted('c', { chart: own })]);
  expect(await sourceRow(source, 'people', 'c')).toMatchObject({ state: 'pending', reason: expect.stringContaining('沒有來源的病人') });
  // 已經轉好、後來才有號碼的：不會多一位，所以只有號碼不建立。
  const late = (options: PatientOptions, hasChart: boolean) => {
    const made = slotted('d', { name: '虛構丁', chart: own, ...options });
    if (!hasChart) made.rows[0]!.pieces = made.rows[0]!.pieces!.filter(({ part }) => part !== '病歷號');
    return made;
  };
  const rest = [slotted('a', { chart: y }), slotted('b', { chart: y, name: '虛構乙', phones: ['3'] })];
  await runWell(source, [...rest, late({}, false)], { allowMissing: true });
  await runWell(source, [...rest, late({ phones: ['4'] }, true)]);
  expect((await targets(source, 'people', 'd', 'patients.contact')).map(({ value }) => value)).toEqual(['4']);
  expect((await sourceRow(source, 'people', 'd')).unresolved).toEqual({ 病歷號: '這個位置已經有別的，沒有建立' });
});

test('病人的編號有過好幾列：留下的是同一天生日的另一個人，也擋得住；證號沒變的照常更新', async () => {
  for (const isSame of [false, true]) {
    const source = newSource();
    const before = patient('a', { id: idOf(source, 'a'), phones: ['1'] });
    const after = patient('a', { id: idOf(source, isSame ? 'a' : 'b'), name: '虛構乙', phones: ['2'] });
    await runWell(source, [before]);
    await runWell(source, [{ rows: [{ ...before.rows[0]!, state: 'pending', reason: '編號重複', pieces: [] }] }]);
    for (let round = 0; round < 3; round += 1) await runWell(source, [after]);
    expect(await person(source, 'a')).toMatchObject({ name: isSame ? '虛構乙' : '虛構甲' });
    expect((await targets(source, 'people', 'a', 'patients.contact')).map(({ value }) => value)).toEqual([isSame ? '2' : '1']);
  }
});

test('品項的編號有過好幾列，留下來的和原本不同：先不換、列出來，決定了才換', async () => {
  const source = newSource();
  const packs = (name: string, isWaiting = false): Pack[] => [{ rows: [{ table: 'items', key: 'k', raw: { name }, ...(isWaiting ? { state: 'pending', reason: '編號重複' } : { pieces: [{ table: 'codes.local_item', values: { kind: 'drug', short_code: source, name } }] }) }] }];
  const name = async () => (await targets(source, 'items', 'k', 'codes.local_item'))[0]!.name;
  const set = (key: string): Pack => ({ rows: [{ table: 'sets', key, raw: { key }, pieces: [
    { table: 'orders.item_set', part: '組合', values: { name: `${source} ${key}` } },
    { table: 'orders.item_set_line', part: 'k', auto_seq: true, values: {}, refs: { set_id: { row: 0, target: 'orders.item_set', part: '組合' }, local_item_id: { table: 'items', key: 'k', target: 'codes.local_item' } } },
  ] }] });
  const linesOfSet = async (key: string) => (await targets(source, 'sets', key, 'orders.item_set_line')).length;
  await runWell(source, packs('甲'));
  await runWell(source, packs('甲', true));
  expect((await runWell(source, packs('甲'))).waiting).toEqual([]);
  // 確定沒有換過，之後照平常的規則改。
  await runWell(source, [...packs('甲二'), set('old')]);
  expect([await name(), await linesOfSet('old')]).toEqual(['甲二', 1]);
  await runWell(source, [...packs('甲二', true), set('old')]);
  // 人把說明清掉了也一樣擋得住。
  await edit('imports.source_row', (await sourceRow(source, 'items', 'k')).id, { unresolved: null });
  // 還沒決定之前：原本連著的照舊，新的不連過去。
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, [...packs('乙'), set('old'), set('new')])).waiting).toMatchObject([{ target_table: 'codes.local_item', state: 'conflict' }]);
  expect([await name(), await linesOfSet('old'), await linesOfSet('new')]).toEqual(['甲二', 1, 0]);
  expect((await sourceRow(source, 'sets', 'new')).unresolved).toEqual({ k: '對不到items的那一筆' });
  await decideLink(db, ACTOR, await linkId(source, 'items', 'k', 'codes.local_item'), 'theirs');
  expect((await runWell(source, [...packs('乙'), set('old'), set('new')])).waiting).toEqual([]);
  expect([await name(), await linesOfSet('old'), await linesOfSet('new')]).toEqual(['乙', 1, 1]);
  await runWell(source, [...packs('丙'), set('old'), set('new')]);
  expect(await name()).toBe('丙');
});

test('組合換順序、前面插一項、人也加了一項：都更新得進來，排在哪裡由這邊接著排', async () => {
  const source = newSource();
  const items: Pack = { rows: ['A', 'B', 'C', 'D'].map((key) => ({ table: 'items', key, raw: { key }, pieces: [{ table: 'codes.local_item', values: { kind: 'drug', short_code: `${source}${key}`, name: `${source} ${key}` } }] })) };
  const packs = (...lines: [string, string][]): Pack[] => [items, { rows: [{ table: 'sets', key: 's', raw: { lines }, pieces: [
    { table: 'orders.item_set', part: '組合', values: { name: source } },
    ...lines.map(([key, dose]) => ({ table: 'orders.item_set_line', part: key, auto_seq: true, values: { dose }, refs: { set_id: { row: 0, target: 'orders.item_set', part: '組合' }, local_item_id: { table: 'items', key, target: 'codes.local_item' } } })),
  ] }] }];
  const lines = async () => (await sql<{ line: string }>`select l.seq || right(i.name, 1) || l.dose as line from orders.item_set s join orders.item_set_line l on l.set_id = s.id join codes.local_item i on i.id = l.local_item_id where s.name = ${source} order by l.seq`.execute(db)).rows.map(({ line }) => line);
  await runWell(source, packs(['A', '1'], ['B', '1']));
  expect(await lines()).toEqual(['1A1', '2B1']);
  await runWell(source, packs(['B', '1'], ['A', '2']));
  expect(await lines()).toEqual(['1A2', '2B1']);
  await runWell(source, packs(['C', '1'], ['B', '1'], ['A', '2']));
  expect(await lines()).toEqual(['1A2', '2B1', '3C1']);
  const set = (await targets(source, 'sets', 's', 'orders.item_set'))[0]!;
  const item = (await targets(source, 'items', 'D', 'codes.local_item'))[0]!;
  await saveAs(db, PERSON, (trx) => insert(trx, 'orders.item_set_line', { set_id: set.id, local_item_id: item.id, seq: 4, dose: '9' }));
  for (let round = 0; round < 2; round += 1) await runWell(source, packs(['D', '1'], ['B', '3'], ['A', '2']));
  expect(await lines()).toEqual(['1A2', '2B3', '4D9', '5D1']);
  // C 這個編號變成有兩項：原本連著 B 的照舊，新的 C 不連、列出來；只剩一項之後就連得上。
  const only = structuredClone(items);
  Object.assign(items.rows[2]!, { state: 'pending', reason: '編號重複', pieces: [] });
  await runWell(source, packs(['C', '1'], ['D', '1'], ['B', '3'], ['A', '2']));
  expect(await lines()).toEqual(['1A2', '2B3', '4D9', '5D1']);
  expect((await sourceRow(source, 'sets', 's')).unresolved).toEqual({ C: '對不到items的那一筆' });
  Object.assign(items.rows[2]!, only.rows[2]);
  Object.assign(items.rows[2]!, { state: 'linked', reason: undefined });
  Object.assign(items.rows[1]!, { state: 'pending', reason: '編號重複', pieces: [] });
  await runWell(source, packs(['C', '1'], ['D', '1'], ['B', '4'], ['A', '2']));
  expect(await lines()).toEqual(['1A2', '2B4', '4D9', '5D1', '6C1']);
});

test('來源不再送的病人：他的就診變了也不動，寫得出原因', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), patient('b'), visit('1')]);
  const next = [patient('b'), visit('1', { complaint: '來源改的' })];
  for (let round = 0; round < 2; round += 1) await runWell(source, next, { allowMissing: true });
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '虛構主訴' });
  expect((await sourceRow(source, 'visits', '1')).unresolved).toEqual({ 這一包: '來源這一輪沒有送這位病人，或現在不能轉' });
  await runWell(source, [patient('a'), ...next]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '來源改的' });
});

test('合併過的病歷，人用另一份先補建了掛號：不會多一筆', async () => {
  const source = newSource();
  const people = [patient('a', { id: idOf(source), chart: `${source}-9` }), patient('b', { id: idOf(source), chart: `${source}-10` })];
  await runWell(source, people, { noMerge: false });
  const [a, b] = [await person(source, 'a'), await person(source, 'b')];
  expect(a.merged_into).toBe(b.id);
  await saveAs(db, PERSON, (trx) => register(trx, { patient_id: b.id, payer: 'nhi', visit_date: asDay('2026-12-01'), session: 'morning', doctor_id: '1', status: 'waiting', registered_at: new Date() }));
  await runWell(source, [...people, visit('1')]);
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'pending', reason: expect.stringContaining('已經有一筆沒有來源的掛號') });
});

// ---- 整組的每一種都列得出來 ----

test('收付款：本來沒有而人先加了、人刪掉之後來源又改、整次就診刪掉之後只有金額改，都列出來，也都決定得了', async () => {
  const source = newSource();
  const packs = (first: number[], rest: number[]) => [patient('a'), visit('1', { paid: first }), visit('2', { paid: rest, date: '2026-12-03' }), visit('3', { paid: rest, date: '2026-12-04' })];
  await runWell(source, packs([], [100]));
  await inVisit(source, '1', (trx, columns) => insert(trx, 'billing.payment', pay(columns, 100)));
  const [paid] = await under(source, '2', 'billing.payment');
  await saveAs(db, PERSON, (trx) => deleteRow(loose(trx) as never, 'billing.payment' as never, paid as never));
  await removeVisit(source, '3');
  await runWell(source, packs([], [100]), { acceptDeleted: true });
  expect((await runWell(source, packs([], [100]))).waiting).toEqual([]);

  const next = packs([150], [120]);
  const report = await runWell(source, next);
  const gone = await linkId(source, 'visits', '3', 'registration.registration');
  expect(report.waiting).toMatchObject([{ id: await setId(source, '1', '收付款') }, { id: await setId(source, '2', '收付款') }, { id: gone, set: null, state: 'deleted_here_changed' }]);
  expect(report.waitingCount).toBe(3);
  expect([await amounts(source, '1'), await amounts(source, '2')]).toEqual([[100], []]);
  const before = await everything();
  await runWell(source, next);
  expect(await everything()).toEqual(before);

  await decideLink(db, ACTOR, await setId(source, '1', '收付款'), 'theirs');
  await decideLink(db, ACTOR, await setId(source, '2', '收付款'), 'ours');
  await decideLink(db, ACTOR, gone, 'ours');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, next)).waiting).toEqual([]);
  expect([await amounts(source, '1'), await amounts(source, '2')]).toEqual([[150], []]);
  await expect(decideLink(db, ACTOR, await setId(source, '1', '收付款'), 'ours')).rejects.toThrow('沒有在等決定');
  await expect(decideLink(db, ACTOR, await setId(source, '1', '沒有這組'), 'ours')).rejects.toThrow('沒有在等決定');
});

test('人刪掉有費用的處方：來源沒變就不列；以來源為準重建時，那一項的費用不回來', async () => {
  const source = newSource();
  const packs = (price: number) => [patient('a'), visit('1', { drugs: [{ code: 'x', price: 30 }, { code: 'y', price }] })];
  await runWell(source, packs(5));
  await removeOrder(source, '1', '1/x#1');
  await runWell(source, packs(5), { acceptDeleted: true });
  expect((await runWell(source, packs(5))).waiting).toEqual([]);
  expect((await runWell(source, packs(6))).waiting).toMatchObject([{ set: '費用' }]);
  await decideLink(db, ACTOR, await setId(source, '1', '費用'), 'theirs');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(6))).waiting).toEqual([]);
  expect((await under(source, '1', 'billing.charge')).map(({ amount }) => Number(amount))).toEqual([6]);
  expect((await sourceRow(source, 'visits', '1')).unresolved).toEqual({ '藥 1': '連到的那一筆這邊已經刪掉' });
});

test('費用以這邊為準：連著的處方也留這邊的，那一包存得進去', async () => {
  const source = newSource();
  const packs = (funding: string) => [patient('a'), visit('1', { drugs: [{ code: 'x', price: 30, funding }], points: true })];
  await runWell(source, packs('nhi'));
  await edit('billing.charge', (await under(source, '1', 'billing.charge'))[1]!.id, { amount: 310 });
  await runWell(source, packs('self'));
  await decideLink(db, ACTOR, await setId(source, '1', '費用'), 'ours');
  expect((await runWell(source, packs('self'))).waiting).toEqual([]);
  expect(await under(source, '1', 'orders.order_item')).toMatchObject([{ funding: 'nhi' }]);
});

// ---- 決定 ----

test('一次只決定那一件：掛號以來源為準，收付款還在等', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1', { paid: [100], status: 'waiting' })]);
  const id = await linkId(source, 'visits', '1', 'registration.registration');
  await edit('registration.registration', (await one(source, 'visits', '1', 'registration.registration')).id, { status: 'in_progress', visit_date: '2026-12-05' });
  await inVisit(source, '1', (trx, columns) => insert(trx, 'billing.payment', pay(columns, 7)));
  const next = [patient('a'), visit('1', { paid: [150], status: 'done' })];
  expect((await runWell(source, next)).waiting).toMatchObject([{ id, set: null }, { id: `${id}:收付款` }]);
  await decideLink(db, ACTOR, id, 'theirs');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, next)).waiting).toMatchObject([{ id: `${id}:收付款` }]);
  // 人更正過的日期，也照來源改回去。
  expect(await one(source, 'visits', '1', 'registration.registration')).toMatchObject({ status: 'done', visit_date: '2026-12-01' });
  expect(await amounts(source, '1')).toEqual([100, 7]);
});

test('決定以來源為準之後人又改了：不照舊的決定蓋掉，重新列出來', async () => {
  const source = newSource();
  const packs = (complaint: string, paid: number[], weight: string) => [patient('a'), visit('1', { complaint, paid, weight })];
  await runWell(source, packs('原本', [100], '60'));
  const visitId = (await theVisit(source, '1')).id;
  await edit('visits.visit', visitId, { chief_complaint: '人寫的' });
  await edit('billing.payment', (await under(source, '1', 'billing.payment'))[0]!.id, { method: 'card' });
  const next = packs('來源改的', [150], '61');
  await runWell(source, next);
  const ids = [await linkId(source, 'visits', '1', 'visits.visit'), await setId(source, '1', '收付款')];
  for (const id of ids) await decideLink(db, ACTOR, id, 'theirs');
  await edit('visits.visit', visitId, { examination: '決定之後才寫的' });
  await inVisit(source, '1', (trx, columns) => insert(trx, 'billing.payment', pay(columns, 33)));
  expect((await runWell(source, next)).waiting.map(({ id }) => id).sort()).toEqual([...ids].sort());
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '人寫的', examination: '決定之後才寫的' });
  expect(await amounts(source, '1')).toEqual([100, 33]);
  for (const id of ids) await decideLink(db, ACTOR, id, 'theirs');
  expect((await runWell(source, next)).waiting).toEqual([]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '來源改的' });
  expect(await amounts(source, '1')).toEqual([150]);
});

test('來源沒有的那一筆：先前兩邊都改過的，選以這邊為準一次就好；選以來源為準才刪', async () => {
  const source = newSource();
  const packs = (name: string, dx: string[]) => [patient('a'), tweak(visit('1', { dx }), 'visits.diagnosis', { name })];
  await runWell(source, packs('一', ['J00', 'R05', 'K30']));
  const all = await under(source, '1', 'visits.diagnosis');
  for (const { id } of all.slice(1)) await edit('visits.diagnosis', id, { name: '人改的' });
  await runWell(source, packs('二', ['J00', 'R05', 'K30']));
  expect((await runWell(source, packs('二', ['J00']))).waiting).toHaveLength(2);
  await decideLink(db, ACTOR, await linkId(source, 'visits', '1', 'visits.diagnosis', '第 2 個'), 'ours');
  await decideLink(db, ACTOR, await linkId(source, 'visits', '1', 'visits.diagnosis', '第 3 個'), 'theirs');
  expect((await runWell(source, packs('二', ['J00']))).waiting).toEqual([]);
  expect((await under(source, '1', 'visits.diagnosis')).map(({ code }) => code)).toEqual(['J00', 'R05']);
});

// ---- 掛號換病人、換健保或純自費 ----

test('來源把掛號改給別人，或健保和純自費互換：整次就診都不動，每一輪都列；在這邊更正好就恢復', async () => {
  const source = newSource();
  const packs = (first: VisitOptions, second: VisitOptions) => [patient('a'), patient('b'), visit('1', first), visit('2', { date: '2026-12-03', drugs: [{ code: 'x' }], ...second })];
  await runWell(source, packs({}, { payer: 'self' }));
  const next = packs({ person: 'b', complaint: '另一位的主訴' }, { payer: 'nhi', complaint: '新的', drugs: [{ code: 'x' }, { code: 'y' }] });
  for (let round = 0; round < 2; round += 1) {
    const { waiting } = await runWell(source, next);
    expect(waiting).toMatchObject([{ target_table: 'registration.registration' }, { target_table: 'registration.registration' }]);
    for (const { id } of waiting) for (const choice of ['ours', 'theirs'] as const) await expect(decideLink(db, ACTOR, id, choice)).rejects.toThrow('要先在這邊更正');
    expect(await theVisit(source, '1')).toMatchObject({ patient_id: (await person(source, 'a')).id, chief_complaint: '虛構主訴' });
    expect(await theVisit(source, '2')).toMatchObject({ payer: 'self', chief_complaint: '虛構主訴' });
    expect(await sourceRow(source, 'drugs', '2/y#1')).toMatchObject({ state: 'pending', reason: '那次掛號要先在這邊更正' });
  }
  const registration = await one(source, 'visits', '1', 'registration.registration');
  await edit('registration.registration', registration.id, { patient_id: (await person(source, 'b')).id });
  expect((await runWell(source, next)).waiting).toHaveLength(1);
  expect(await theVisit(source, '1')).toMatchObject({ patient_id: (await person(source, 'b')).id, chief_complaint: '另一位的主訴' });
});

test('來源從完診改回還沒完診：完診時間跟著清掉', async () => {
  const source = newSource();
  const packs = (status: string) => [patient('a'), visit('1', { status })];
  await runWell(source, packs('waiting'));
  // 人先標完診，來源也變完診，之後來源又改回去。
  const { id } = await one(source, 'visits', '1', 'registration.registration');
  await saveAs(db, PERSON, (trx) => changeStatus(trx, { id, version: 1 }, 'done'));
  await runWell(source, packs('done'));
  expect(await theVisit(source, '1')).toMatchObject({ completed_at: expect.any(Date) });
  expect((await runWell(source, packs('waiting'))).waiting).toEqual([]);
  expect(await theVisit(source, '1')).toMatchObject({ completed_at: null });
});

// ---- 刪掉時底下還有別的 ----

test('來源不再有的那一筆，底下有人加的：不刪，列出來', async () => {
  const source = newSource();
  const packs = (hasSet: boolean): Pack[] => [{ rows: [{ table: 'sets', key: 'k', raw: { hasSet }, pieces: ['留著', ...(hasSet ? ['拿掉'] : [])].map((name) => ({ table: 'orders.item_set', part: name, values: { name: `${source} ${name}` } })) }] }];
  await runWell(source, packs(true));
  const removed = (await targets(source, 'sets', 'k', 'orders.item_set')).find(({ name }) => name.endsWith('拿掉'))!;
  await saveAs(db, PERSON, async (trx) => {
    const [item] = await loose(trx).insertInto('codes.local_item').values({ kind: 'drug', short_code: source, name: '虛構藥' }).returning('id').execute();
    await insert(trx, 'orders.item_set_line', { set_id: removed.id, local_item_id: item!.id, seq: 1 });
  });
  expect((await runWell(source, packs(false))).waiting).toMatchObject([{ part: '拿掉' }]);
  expect((await sql`select id from orders.item_set_line where set_id = ${removed.id}`.execute(db)).rows).toHaveLength(1);
});

test('就診底下的內容對不起來：退回那一包，不擋別包的標不見', async () => {
  const source = newSource();
  const bad = visit('1', { drugs: [{ code: 'x', funding: 'self' }] });
  bad.rows[0]!.pieces!.push({ table: 'billing.charge', part: '錯的', set: '費用', values: { kind: 'nhi_points', category: '藥費', name: '虛構藥', amount: 3 }, refs: { order_item_id: { row: 1, target: 'orders.order_item' } } });
  await runWell(source, [patient('a'), patient('b'), visit('1', { drugs: [{ code: 'x', funding: 'self' }] })]);
  const { problems, counts } = await run(source, [patient('a'), bad], { allowMissing: true });
  expect(problems).toEqual([expect.stringContaining('1 包有轉好的資料這次沒有更新到')]);
  expect((await sourceRow(source, 'visits', '1')).unresolved).toEqual({ 這一包: '存不進去：就診底下的內容彼此對不起來' });
  expect(counts.people).toMatchObject({ linked: 1, missing: 1 });
  expect(await under(source, '1', 'billing.charge')).toEqual([]);
});

test('病人那一包存不進去：同一批連到他的就診待處理，原因是對不到病人', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), patient('b', { chart: `${made}-a` }), visit('1', { person: 'b' })]);
  expect(await sourceRow(source, 'people', 'b')).toMatchObject({ state: 'pending' });
  expect(await sourceRow(source, 'visits', '1')).toMatchObject({ state: 'pending', reason: '對不到病人' });
});

test('這邊刪掉的，確認之前來源就改過：確認之後要列出來，不能當成沒事', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1')]);
  await removeVisit(source, '1');
  const next = [patient('a'), visit('1', { complaint: '來源改的' })];
  expect((await run(source, next)).problems).not.toEqual([]);
  expect((await runWell(source, next, { acceptDeleted: true })).waiting).toMatchObject([{ target_table: 'visits.visit', state: 'deleted_here_changed' }]);
});

test('一列好幾項的資料，病人換了人或這一輪沒有送：項數變少也不刪，寫得出原因', async () => {
  const many = (...all: string[]): Pack => ({ rows: [{ table: 'allergies', key: 'a', raw: { all }, pieces: all.map((substance, at) => ({ table: 'patients.allergy', part: `第 ${at + 1} 項`, values: { substance }, refs: { patient_id: { table: 'people', key: 'a', target: 'patients.patient' } } })) }] });
  for (const isSent of [true, false]) {
    const source = newSource();
    await runWell(source, [patient('a'), patient('b'), many('甲', '乙')]);
    const other = isSent ? [patient('a', { name: '虛構丙', birth: '1990-02-02' })] : [];
    await runWell(source, [...other, patient('b'), many('丙')], { allowMissing: true });
    expect((await targets(source, 'allergies', 'a', 'patients.allergy')).map(({ substance }) => substance)).toEqual(['甲', '乙']);
    expect((await sourceRow(source, 'allergies', 'a')).unresolved).toEqual({ 整列: isSent ? '來源的這個編號可能換了人' : '來源這一輪沒有送這位病人，或現在不能轉' });
    await runWell(source, [patient('a'), patient('b'), many('丙')]);
    expect((await targets(source, 'allergies', 'a', 'patients.allergy')).map(({ substance }) => substance)).toEqual(['丙']);
  }
});

test('來源換了病人或健保、純自費，別欄也不同：人更正好那兩欄就恢復，其他照平常的規則', async () => {
  const source = newSource();
  const packs = (first: VisitOptions, second: VisitOptions) => [patient('a'), patient('b'), visit('1', first), visit('2', { date: '2026-12-03', ...second })];
  const registration = (key: string) => one(source, 'visits', key, 'registration.registration');
  await runWell(source, packs({ payer: 'self', status: 'waiting' }, {}));
  await edit('registration.registration', (await registration('2')).id, { session: 'evening' });
  const next = packs({ payer: 'nhi', status: 'done', complaint: '新的' }, { person: 'b', complaint: '另一位的' });
  expect((await runWell(source, next)).waiting).toHaveLength(2);
  await edit('registration.registration', (await registration('1')).id, { payer: 'nhi' });
  await edit('registration.registration', (await registration('2')).id, { patient_id: (await person(source, 'b')).id });
  const { waiting } = await runWell(source, next);
  expect(waiting).toMatchObject([{ id: await linkId(source, 'visits', '2', 'registration.registration') }]);
  expect(await registration('1')).toMatchObject({ payer: 'nhi', status: 'done' });
  expect((await theVisit(source, '1')).chief_complaint).toBe('新的');
  expect((await theVisit(source, '2')).chief_complaint).toBe('另一位的');
  await decideLink(db, ACTOR, waiting[0]!.id, 'ours');
  expect((await runWell(source, next)).waiting).toEqual([]);
  expect(await registration('2')).toMatchObject({ session: 'evening' });
});

test('人更正過掛號的健保、純自費，來源改別欄：不能整筆以來源為準，以這邊為準就結束', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1', { status: 'waiting' })]);
  await edit('registration.registration', (await one(source, 'visits', '1', 'registration.registration')).id, { payer: 'self' });
  const next = [patient('a'), visit('1', { status: 'done' })];
  const { waiting } = await runWell(source, next);
  await expect(decideLink(db, ACTOR, waiting[0]!.id, 'theirs')).rejects.toThrow('更正過');
  await decideLink(db, ACTOR, waiting[0]!.id, 'ours');
  expect((await runWell(source, next)).waiting).toEqual([]);
});

test('人改過處方，來源把它在健保和自費之間改：連著的費用一起不動、一起決定，兩個方向都存得進去', async () => {
  for (const [from, to] of [['self', 'nhi'], ['nhi', 'self']] as const) {
    for (const choice of ['ours', 'theirs'] as const) {
      const source = newSource();
      const packs = (funding: string) => [patient('a'), visit('1', { drugs: [{ code: 'x', price: 30, funding }] })];
      const now = async () => [(await under(source, '1', 'orders.order_item'))[0]!.funding, (await under(source, '1', 'billing.charge'))[0]!.kind === 'nhi_points' ? 'nhi' : 'self'];
      await runWell(source, packs(from));
      const note = (text: string) => async () => edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { note: text });
      await note('人寫的')();
      const id = await setId(source, '1', '費用');
      for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(to))).waiting).toMatchObject([{ id }]);
      expect(await now()).toEqual([from, from]);
      await decideLink(db, ACTOR, id, choice);
      if (choice === 'theirs') {
        // 決定之後人又改了處方：重新列，不是存不進去。
        await note('決定之後才寫的')();
        expect((await runWell(source, packs(to))).waiting).toMatchObject([{ id }]);
        await decideLink(db, ACTOR, id, choice);
      }
      expect((await runWell(source, packs(to))).waiting).toEqual([]);
      expect(await now()).toEqual(choice === 'ours' ? [from, from] : [to, to]);
    }
  }
});

test('等決定的時候，來源那一列不見了：不能選以來源為準，選以這邊為準就結束；跟著整組的也一樣', async () => {
  const source = newSource();
  const other = visit('9', { date: '2026-12-09', drugs: [{ code: 'z' }] });
  const packs = (first: Drug[], second: Drug[]) => [patient('a'), other, visit('1', { drugs: first }), visit('2', { date: '2026-12-03', points: true, drugs: second })];
  await runWell(source, packs([{ code: 'x' }], [{ code: 'y', price: 30, funding: 'nhi' }]));
  await edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { note: '人寫的' });
  await edit('billing.charge', (await under(source, '2', 'billing.charge'))[1]!.id, { amount: 310 });
  await runWell(source, packs([{ code: 'x', dose: '2' }], [{ code: 'y', price: 30, funding: 'self' }]));
  const gone = packs([], []);
  await runWell(source, gone, { allowMissing: true });
  const id = await linkId(source, 'drugs', '1/x#1', 'orders.order_item');
  await expect(decideLink(db, ACTOR, id, 'theirs')).rejects.toThrow('只能以這邊為準');
  await decideLink(db, ACTOR, id, 'ours');
  await decideLink(db, ACTOR, await setId(source, '2', '費用'), 'theirs');
  const report = await runWell(source, gone);
  expect([report.waiting, report.links]).toEqual([[], { ok: expect.any(Number) }]);
});

test('人填「否」、人在這邊記的完診時間：來源後來送不一樣的，不蓋掉', async () => {
  const source = newSource();
  const packs = (status: string, more: Json, time: Json) => [patient('a'), tweak(tweak(visit('1', { status }), 'registration.registration', more), 'visits.visit', time)];
  await runWell(source, packs('waiting', {}, {}));
  const { id } = await one(source, 'visits', '1', 'registration.registration');
  await saveAs(db, PERSON, (trx) => changeStatus(trx, { id, version: 1 }, 'done'));
  await edit('registration.registration', id, { first_visit: false });
  const { completed_at } = await theVisit(source, '1');
  expect((await runWell(source, packs('done', { first_visit: true }, { completed_at: '2026-12-01T10:00:00+08:00' }))).waiting).toMatchObject([{ target_table: 'registration.registration' }, { target_table: 'visits.visit' }]);
  expect(await one(source, 'visits', '1', 'registration.registration')).toMatchObject({ first_visit: false });
  expect(await theVisit(source, '1')).toMatchObject({ completed_at });
});

test('刪掉的就診：還沒確認前不列整組；決定以這邊為準之後，收付款沒變就不再列', async () => {
  const source = newSource();
  const packs = (status: string, paid: number) => [patient('a'), visit('1', { status, paid: [paid] })];
  await runWell(source, packs('waiting', 9));
  await removeVisit(source, '1');
  expect((await run(source, packs('waiting', 10))).waiting).toEqual([]);
  await runWell(source, packs('waiting', 9), { acceptDeleted: true });
  const next = packs('done', 9);
  // 等決定的時候來源又改回去，就不用問；再改，用的是最後那一版。
  expect((await runWell(source, next)).waiting).toHaveLength(1);
  expect((await runWell(source, packs('waiting', 9))).waiting).toEqual([]);
  await runWell(source, packs('done', 11));
  for (const { id } of (await runWell(source, next)).waiting) await decideLink(db, ACTOR, id, 'ours');
  expect((await runWell(source, next)).waiting).toEqual([]);
});

test('刪不掉的原因不是別的還連著：退回那一包，不當成等人決定', async () => {
  const source = newSource();
  await runWell(source, [patient('a'), visit('1', { dx: ['J00', 'R05'] })]);
  await saveAs(db, ACTOR, async (trx) => {
    await sql`create function core.refuse() returns trigger language plpgsql as $$ begin raise check_violation; end $$`.execute(trx);
    await sql`create trigger refuse before delete on visits.diagnosis for each row execute function core.refuse()`.execute(trx);
  });
  const { problems, waiting } = await run(source, [patient('a'), visit('1')]);
  await sql`drop function core.refuse() cascade`.execute(db);
  expect(problems).toEqual([expect.stringContaining('1 包有轉好的資料這次沒有更新到')]);
  expect(waiting).toEqual([]);
});

test('人把處方改成自費，來源之後加點數或改價：列成一件，兩種決定都存得進去', async () => {
  for (const choice of ['ours', 'theirs'] as const) {
    const source = newSource();
    const packs = (price: number | undefined, complaint: string) => [patient('a'), visit('1', { complaint, drugs: [{ code: 'x', ...(price && { price }) }] })];
    await runWell(source, packs(undefined, '原本'));
    await edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { funding: 'self' });
    const id = await setId(source, '1', '費用');
    for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(9, '新的'))).waiting).toMatchObject([{ id }]);
    expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '新的' });
    await decideLink(db, ACTOR, id, choice);
    for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(9, '新的'))).waiting).toEqual([]);
    expect((await under(source, '1', 'orders.order_item'))[0]).toMatchObject({ funding: choice === 'ours' ? 'self' : 'nhi' });
    expect(await under(source, '1', 'billing.charge')).toHaveLength(choice === 'ours' ? 0 : 1);
  }
});

test('人把就診更正成純自費，來源還是健保：健保的處方不建、點數列出來，別的更新照樣進得來', async () => {
  const source = newSource();
  const packs = (more: boolean) => [patient('a'), visit('1', { complaint: more ? '新的' : '原本', points: more, drugs: [{ code: 'q', funding: 'self' }, ...(more ? [{ code: 'x' }] : [])] })];
  await runWell(source, packs(false));
  await edit('registration.registration', (await one(source, 'visits', '1', 'registration.registration')).id, { payer: 'self' });
  const id = await setId(source, '1', '費用');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(true))).waiting).toMatchObject([{ id }]);
  expect(await theVisit(source, '1')).toMatchObject({ payer: 'self', chief_complaint: '新的' });
  expect(await sourceRow(source, 'drugs', '1/x#1')).toMatchObject({ state: 'pending', reason: expect.stringContaining('更正成純自費') });
  await decideLink(db, ACTOR, id, 'ours');
  expect((await runWell(source, packs(true))).waiting).toEqual([]);
});

test('來源把資料改掛到另一位、原本那位不再有：照樣改掛；存不進去或不能動的，列得出是哪一列', async () => {
  const source = newSource();
  const many = (key: string, ...all: string[]): Pack => ({ rows: [{ table: 'allergies', key: '1', raw: { key, all }, pieces: all.map((substance, at) => ({ table: 'patients.allergy', part: `第 ${at + 1} 項`, values: { substance }, refs: { patient_id: { table: 'people', key, target: 'patients.patient' } } })) }] });
  await runWell(source, [patient('a'), patient('b'), many('a', '甲')]);
  await runWell(source, [patient('b'), many('b', '甲', '乙')], { allowMissing: true });
  const { id } = await person(source, 'b');
  expect(await targets(source, 'allergies', '1', 'patients.allergy')).toMatchObject([{ patient_id: id, substance: '甲' }, { patient_id: id, substance: '乙' }]);
  // 上次那位換了人的，不動，但要看得到。
  const { kept, keptCount } = await runWell(source, [patient('b', { name: '虛構丙', birth: '1990-02-02' }), patient('a'), many('a', '丙')]);
  expect([kept, keptCount]).toEqual([[{ id: await linkId(source, 'allergies', '1', 'patients.allergy', '第 1 項'), source_table: 'allergies', reason: '來源的這個編號可能換了人' }], 1]);
  expect(await targets(source, 'allergies', '1', 'patients.allergy')).toHaveLength(2);
});

test('人照來源把掛號更正給另一位，來源卻又改回來：列出來，不寫進別人的病歷', async () => {
  const source = newSource();
  const packs = (who: string, complaint: string) => [patient('a'), patient('b'), visit('1', { person: who, complaint })];
  await runWell(source, packs('a', '原本'));
  await runWell(source, packs('b', '另一位的'));
  const registration = await one(source, 'visits', '1', 'registration.registration');
  await edit('registration.registration', registration.id, { patient_id: (await person(source, 'b')).id });
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs('a', '原來那位的'))).waiting).toMatchObject([{ target_table: 'registration.registration' }]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '原本' });
  await edit('registration.registration', registration.id, { patient_id: (await person(source, 'a')).id });
  expect((await runWell(source, packs('a', '原來那位的'))).waiting).toEqual([]);
  expect(await theVisit(source, '1')).toMatchObject({ chief_complaint: '原來那位的' });
});

test('每一輪都做不到的那一筆：就診的版本不變，正在看診的人存得了檔', async () => {
  const source = newSource();
  const packs = (hasSheet: boolean) => {
    const pack = visit('1', { dx: hasSheet ? ['J00'] : ['J00', 'R05'], drugs: [{ code: 'x' }] });
    if (hasSheet) pack.rows[0]!.pieces!.push({ table: 'orders.prescription', part: '處方箋', values: { kind: 'general', times: 1, total_days: 3, valid_to: '2026-12-31' } });
    return [patient('a'), pack];
  };
  await runWell(source, packs(true));
  await inVisit(source, '1', (trx, { visit_id }) => insert(trx, 'visits.diagnosis', { visit_id, seq: 2, code_kind: 'icd10cm', code: 'K30', name: '人加的' }));
  await edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { prescription_id: (await under(source, '1', 'orders.prescription'))[0]!.id });
  const { version } = await theVisit(source, '1');
  for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(false))).waiting).toMatchObject([{ target_table: 'orders.prescription' }]);
  expect(await theVisit(source, '1')).toMatchObject({ version });
});

test('人把就診更正成純自費、清掉科別，來源還是健保：科別不送進來，別的欄位照樣更新；更正回健保就補回來', async () => {
  for (const isSentBefore of [true, false]) {
    const source = newSource();
    const packs = (complaint: string, hasDepartment: boolean) => {
      const pack = visit('1', { complaint });
      if (hasDepartment) pack.rows[0]!.pieces![1]!.values.department_code = '01';
      return [patient('a'), pack];
    };
    await runWell(source, packs('原本', isSentBefore));
    const { id } = await one(source, 'visits', '1', 'registration.registration');
    if (isSentBefore) await edit('visits.visit', (await theVisit(source, '1')).id, { department_code: null });
    await edit('registration.registration', id, { payer: 'self' });
    let version: number | undefined;
    for (let round = 0; round < 3; round += 1) {
      const { waiting, kept } = await runWell(source, packs('新的', true));
      expect([waiting, kept]).toEqual([[], []]);
      const now = await theVisit(source, '1');
      expect(now).toMatchObject({ payer: 'self', chief_complaint: '新的', department_code: null, version: version ?? now.version });
      version = now.version;
    }
    expect((await sourceRow(source, 'visits', '1')).unresolved).toEqual({ visit: expect.stringContaining('更正成純自費') });
    await edit('registration.registration', id, { payer: 'nhi' });
    expect((await runWell(source, packs('新的', true))).waiting).toEqual([]);
    expect(await theVisit(source, '1')).toMatchObject({ payer: 'nhi', department_code: '01' });
    expect((await sourceRow(source, 'visits', '1')).unresolved).toBeNull();
  }
});

test('費用連的是調劑，人把處方改成自費：處方跟著整組一起決定，兩種決定都存得進去', async () => {
  for (const choice of ['ours', 'theirs'] as const) {
    const source = newSource();
    const packs = (amount: number) => {
      const pack = visit('1', { drugs: [{ code: 'x' }] });
      pack.rows[1]!.pieces!.push({ table: 'orders.dispensing', part: '調劑', values: { nth: 1, drug_name: '虛構藥', quantity: '1' }, refs: { order_item_id: { row: 1, target: 'orders.order_item' } } });
      pack.rows[0]!.pieces!.push({ table: 'billing.charge', part: '藥', set: '費用', values: { kind: 'nhi_points', category: '藥費', name: '虛構藥', amount }, refs: { dispensing_id: { row: 1, target: 'orders.dispensing', part: '調劑', missing: 'blank' } } });
      return [patient('a'), pack];
    };
    await runWell(source, packs(5));
    await edit('billing.charge', (await under(source, '1', 'billing.charge'))[0]!.id, { kind: 'self' });
    await edit('orders.order_item', (await under(source, '1', 'orders.order_item'))[0]!.id, { funding: 'self' });
    const id = await setId(source, '1', '費用');
    for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(9))).waiting).toMatchObject([{ id }]);
    await decideLink(db, ACTOR, id, choice);
    for (let round = 0; round < 2; round += 1) expect((await runWell(source, packs(9))).waiting).toEqual([]);
    const [order, charge] = [(await under(source, '1', 'orders.order_item'))[0]!, (await under(source, '1', 'billing.charge'))[0]!];
    expect([order.funding, charge.kind, Number(charge.amount)]).toEqual(choice === 'ours' ? ['self', 'self', 5] : ['nhi', 'nhi_points', 9]);
  }
});
