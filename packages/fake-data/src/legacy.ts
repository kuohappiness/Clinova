// 有缺漏的舊資料：docs/tasks/database-tables.md〈轉入時不知道的怎麼存〉。來源的表名與欄名都是編的。
import type { Codes } from './codes.ts';
import { addDays, openDay } from './dates.ts';
import type { Dataset, Review, Row, Tables, Values } from './dataset.ts';
import type { TableName } from './columns.ts';
import type { IdNumbers } from './people.ts';

const SOURCE = 'fake-legacy';

interface Origin {
  /** 來源的「表/編號」；同一列可以分成好幾筆。 */
  from: string;
  part?: string;
  raw?: Record<string, unknown>;
  unresolved?: Record<string, string>;
  origin?: 'created' | 'paired';
  state?: 'ok' | 'conflict';
}
/** 來源的欄名：同一列分成好幾部分時，前面加上是哪一部分。 */
const rawKey = (part: string | undefined, column: string) => (part ? `${part}.${column}` : column);

/** 待確認的欄位：[原本的內容, 原因]。 */
type Missing = Record<string, [raw: string, reason: string]>;

export function addLegacy({ data, ids, codes, asOf }: { data: Dataset; ids: IdNumbers; codes: Codes; asOf: string }) {
  const daysAgo = (days: number) => openDay(addDays(asOf, -days));
  const doctor = codes.staff.doctors[0]!;
  const { fever } = codes.items;
  // 第一輪讀到一半停掉，第二輪才做完。
  const stopped = data.add('imports.run', { source: SOURCE, counts: {} });
  const run = data.add('imports.run', { source: SOURCE, finished_at: `${daysAgo(3)}T23:30:00+08:00`, counts: {} });

  const sourceRow = (from: string, { raw, ...values }: Omit<Values<'imports.source_row'>, 'raw'> & { raw?: Record<string, unknown> }) => {
    const [source_table, source_key] = from.split('/') as [string, string];
    return data.add('imports.source_row', { source: SOURCE, source_table, source_key, last_run_id: run.id, raw: { 編號: source_key, ...raw }, ...values });
  };
  const linked = new Map<string, Row<'imports.source_row'>>();
  /** 就診 → 來源的編號：處方、調劑、費用、收款的原始內容靠它找到是哪一次。 */
  const visitKeys = new Map<unknown, string>();
  const add = <T extends TableName>(table: T, values: Values<T>, from: Origin, missing: Missing = {}): Row<T> => {
    const entries = Object.entries(missing).map(([column, [raw, reason]]) => [column, { raw, reason }]);
    const review: Review | null = entries.length ? Object.fromEntries(entries) : null;
    const row = data.add(table, values, { imported: true, review });
    const source = linked.get(from.from) ?? sourceRow(from.from, { state: 'linked' });
    linked.set(from.from, source);
    // 原始內容放整列：有值的照抄，待確認的放看不懂的原文；連到別筆的編號是這邊才有的，不放。
    const original = Object.entries({ ...values, ...Object.fromEntries(Object.entries(missing).map(([column, [raw]]) => [column, raw])) })
      .filter(([column, value]) => value !== null && (column in missing || !/_(?:id|ref)$|^received_by$/.test(column)))
      .map(([column, value]) => [rawKey(from.part, column), value]);
    Object.assign(source.raw as object, Object.fromEntries(original), from.raw);
    const visitKey = visitKeys.get((values as { visit_id?: unknown }).visit_id);
    if (visitKey) Object.assign(source.raw as object, { 就診編號: visitKey });
    if (from.unresolved) source.unresolved = from.unresolved;
    data.add('imports.link', {
      source_row_id: source.id, target_table: table, part: from.part ?? '', target_id: row.id, origin: from.origin ?? 'created', state: from.state ?? 'ok', base: { ...values },
    });
    return row;
  };

  // 病人
  let chart = 500;
  const charts = new Map<number, string>();
  const patient = (key: string, values: Values<'patients.patient'>, missing: Missing = {}, from: Partial<Origin> = {}) => {
    const row = add('patients.patient', { name: '虛構舊病人', birth_date: '1970-01-01', sex: 'male', ...values }, { from: `舊病人/${key}`, ...from }, missing);
    chart += 1;
    charts.set(row.id, String(chart));
    add('patients.patient_number', { patient_id: row.id, kind: 'chart', value: String(chart) }, { from: `舊病人/${key}`, part: '病歷號' });
    return row;
  };
  const missingBirth = patient('1', { birth_date: null }, { birth_date: ['', '來源是空的'] });
  const impossibleBirth = patient('2', { birth_date: null }, { birth_date: ['089.13.40', '日期不存在'] });
  // U+E000 是自行造字的區域，沒有那台電腦的字型就顯示不出來。
  const unreadableName = patient('3', { name: '虛構\ue000' }, { name: ['虛構\ue000', '有字顯示不出來'] });
  const missingNameAndSex = patient('4', { name: null, sex: null }, { name: ['', '來源是空的'], sex: ['9', '看不懂的代碼'] });
  // 轉入時生日空白，後來有人補上：原文與上次轉入的內容（base）都不變。
  const corrected = patient('5', { birth_date: null }, { birth_date: ['055.06.31', '日期不存在'] });
  corrected.birth_date = '1966-06-06';
  corrected.review!.birth_date!.resolved_at = `${daysAgo(1)}T10:00:00+08:00`;
  // 上次轉入之後，來源和這邊各改了一次：三個地方的內容都不同。
  const changedHere = patient('6', { memo: '上次轉入的備註' }, {}, { state: 'conflict', raw: { memo: '來源改過的備註' } });
  changedHere.memo = '這邊改過的備註';
  patient('7', { sex: 'other' }, {}, { origin: 'paired' });
  // 第一輪還在，第二輪就找不到了。
  Object.assign(linked.get('舊病人/7')!, { last_run_id: stopped.id, missing_since: run.finished_at });
  const sharedId = ids.next('male');
  const pair = [patient('8', { name: '虛構同號甲', birth_date: '1950-05-05' }), patient('9', { name: '虛構同號乙', birth_date: '1985-08-08' })];
  pair.forEach((row, index) => add('patients.patient_number', { patient_id: row.id, kind: 'national_id', value: sharedId }, { from: `舊病人/${8 + index}`, part: '證號' }));
  data.add('patients.same_person_check', { patient_a: pair[0]!.id, patient_b: pair[1]!.id, reason: '證號相同但姓名和生日都不同' });
  add('patients.patient_number', { patient_id: corrected.id, kind: 'other', value: 'FAKE-OLD-5' }, { from: '舊病人/5', part: '其他號碼' });
  add('patients.special_status', { patient_id: corrected.id, kind: '健保身分', code: 'FK11', valid_from: '2020-01-01' }, { from: '舊病人/5', part: '身分' }, { valid_to: ['999.99.99', '日期不存在'] });
  // 大小寫不同是兩列不同的來源。
  patient('a1', { name: '虛構小寫' });
  patient('A1', { name: '虛構大寫' });

  // 人員與品項
  add('accounts.staff', {}, { from: '舊人員/1', raw: { 沒有讀進來的欄位: ['密碼'] } }, { name: ['', '來源是空的'], role: ['X', '看不懂的代碼'], end_date: ['離職', '不知道哪一天'] });
  add('codes.local_item', { kind: 'drug' }, { from: '舊品項/1' }, { short_code: ['', '來源是空的'], name: ['', '來源是空的'] });

  /** 掛號與就診；沒有 registered 的，掛號時該有的都缺。 */
  const visit = (key: string, who: Row<'patients.patient'>, payer: 'nhi' | 'self', visit_date: string, registered: boolean, values: Values<'visits.visit'>, missing: Missing = {}) => {
    const link = { patient_id: who.id, payer, visit_date };
    const registration = add('registration.registration', {
      ...link, status: 'done', ...(registered && { session: 'morning', doctor_id: doctor, registered_at: `${visit_date}T08:30:00+08:00`, queue_no: 1, room: '1' }),
    }, { from: `舊就診/${key}`, part: '掛號' }, registered ? {} : { session: ['', '來源是空的'], doctor_id: ['ZZ', '找不到這位醫師'], registered_at: ['', '來源是空的'] });
    const { id } = add('visits.visit', { ...link, registration_id: registration.id, completed_at: `${visit_date}T09:00:00+08:00`, ...(registered && { doctor_id: doctor }), ...values }, {
      from: `舊就診/${key}`, part: '就診', raw: { 病歷號: charts.get(who.id), 醫師代號: registered ? 'D1' : 'ZZ', 備用欄: 'Q' }, unresolved: { 備用欄: '沒有地方放' },
    }, missing);
    visitKeys.set(id, key);
    return { ...link, visit_id: id };
  };

  // 能缺的都缺的那一次
  // 用 ICD-9 的年代。
  const oldDay = '2015-03-04';
  const gaps = visit('1', missingBirth, 'nhi', oldDay, false, { copay_code: 'D12' }, { doctor_id: ['ZZ', '找不到這位醫師'] });
  add('visits.diagnosis', { visit_id: gaps.visit_id, seq: 1, code: '4019', name: '原發性高血壓' }, { from: '舊就診/1', part: '診斷 1' }, { code_kind: ['', '分不出是哪一種診斷碼'] });
  add('visits.diagnosis', { visit_id: gaps.visit_id, seq: 2 }, { from: '舊就診/1', part: '診斷 2' }, { code: ['??', '看不懂'], name: ['', '來源是空的'] });
  const course = add('orders.course', gaps, { from: '舊處方/1', part: '療程' }, { max_times: ['', '來源是空的'] });
  const prescription = add('orders.prescription', { ...gaps, kind: 'general', times: 1 }, { from: '舊處方/1', part: '處方箋' }, { total_days: ['', '來源是空的'], valid_to: ['', '來源是空的'] });
  const order = add('orders.order_item', { ...gaps, seq: 1, course_id: course.id, prescription_id: prescription.id }, { from: '舊處方/1', part: '處方' }, {
    kind: ['', '查不到代碼'], funding: ['', '來源是空的'], name: ['', '來源是空的'], total: ['-3', '數量是負的'], prescriber_id: ['ZZ', '找不到這位醫師'],
  });
  add('orders.execution', { ...gaps, order_item_id: order.id }, { from: '舊處方/1', part: '執行' }, { staff_id: ['ZZ', '找不到這位人員'] });
  add('orders.dispensing', { ...gaps, visit_ref: gaps.visit_id, nth: 1 }, { from: '舊調劑/1' }, {
    drug_name: ['', '來源沒有逐項寫藥'], quantity: ['', '來源是空的'], dispensed_on: ['', '不知道哪一天發的'],
  });
  add('billing.charge', gaps, { from: '舊費用/1' }, { kind: ['', '分不出是哪一種'], category: ['', '來源是空的'], name: ['', '來源是空的'], amount: ['-50', '金額是負的'] });
  add('billing.payment', { ...gaps, visit_ref: gaps.visit_id, kind: 'charge' }, { from: '舊收款/1' }, {
    amount: ['abc', '看不懂'], method: ['', '來源是空的'], paid_on: ['', '來源是空的'], paid_time: ['', '來源是空的'], received_by: ['', '來源是空的'],
  });
  add('billing.payment', {
    ...gaps, visit_ref: gaps.visit_id, kind: 'deposit', amount: '500', method: 'cash', paid_on: oldDay, paid_time: '08:40', received_by: codes.accounts.system,
  }, { from: '舊收款/2' }, { refunded_on: ['', '不知道有沒有退'] });

  // 純自費的那一筆帶著健保才有的內容：不默默改掉，原本的值留在待確認。
  const selfPaid = visit('2', impossibleBirth, 'self', '2015-04-08', true, {}, { department_code: ['99', '純自費不應該有科別'], copay_code: ['X9', '純自費不應該有部分負擔代號'] });
  add('orders.order_item', { ...selfPaid, seq: 1, kind: 'drug', name: fever.name, total: '3', prescriber_id: doctor }, { from: '舊處方/2' }, { funding: ['健保', '純自費的就診不應該有健保項目'] });
  // 內容完整的一次；費用沒有逐項，各存一筆合計，單價空白。
  const whole = visit('3', unreadableName, 'nhi', '2015-05-06', true, { copay_code: 'D12' });
  add('visits.diagnosis', { visit_id: whole.visit_id, seq: 1, code_kind: 'icd9cm', code: '4019', name: '原發性高血壓' }, { from: '舊就診/3', part: '診斷 1' });
  const wholeOrder = add('orders.order_item', {
    ...whole, seq: 1, kind: 'drug', funding: 'nhi', local_item_id: fever.id, nhi_code: fever.nhiCode, name: fever.name, total: '9', days: 3, dispense_by: 'own', prescriber_id: doctor,
  }, { from: '舊處方/3' });
  add('orders.dispensing', {
    ...whole, visit_ref: whole.visit_id, order_item_id: wholeOrder.id, nth: 1, drug_code: fever.nhiCode, drug_name: fever.name, quantity: '9', days: 3, dispensed_on: whole.visit_date, pharmacist_id: codes.staff.pharmacist,
  }, { from: '舊調劑/3' });
  add('billing.charge', { ...whole, kind: 'nhi_points', category: '合計', name: '健保點數合計', amount: '408.5' }, { from: '舊費用/3', part: '點數' });
  add('billing.charge', { ...whole, kind: 'copay', category: '部分負擔', name: '部分負擔合計', amount: '50' }, { from: '舊費用/3', part: '部分負擔' });
  add('billing.payment', { ...whole, visit_ref: whole.visit_id, kind: 'charge', amount: '50', method: 'cash', paid_on: whole.visit_date, received_by: codes.accounts.system }, { from: '舊收款/3' }, { paid_time: ['', '來源是空的'] });

  // 沒有轉成任何一筆的
  const unmatched = sourceRow('舊就診/4', { state: 'pending', reason: '對不到病人', raw: { 病歷號: '99999', 日期: '112.03.04' } });
  sourceRow('舊就診/5', { state: 'pending', reason: '分不出是健保還是純自費', raw: { 病歷號: '501', 種類: '?' } });
  sourceRow('舊申報/1', { state: 'later', reason: '等申報的表建好', raw: { 月份: '112.03' } });
  sourceRow('舊暫存/1', { state: 'skipped', reason: '決定不轉', raw: { 內容: { hex: 'fa40fe00' } } });
  // 這邊刪掉的：對照還在，那一筆已經不見了。
  for (const [key, state] of [['10', 'deleted_here'], ['11', 'deleted_here_changed']] as const) {
    const { id } = sourceRow(`舊病人/${key}`, { state: 'linked', raw: { name: state === 'deleted_here' ? '虛構已刪除' : '虛構來源又改過' } });
    data.add('imports.link', { source_row_id: id, target_table: 'patients.patient', part: '', target_id: data.skipId('patients.patient'), origin: 'created', state, base: { name: '虛構已刪除' } });
  }

  run.counts = countRows(data.tables['imports.source_row']);
  return {
    legacyMissingBirth: { patient: missingBirth.id, visits: [gaps.visit_id] },
    legacyImpossibleBirth: { patient: impossibleBirth.id, visits: [selfPaid.visit_id] },
    legacyUnreadableName: { patient: unreadableName.id, visits: [whole.visit_id] },
    legacyMissingNameAndSex: { patient: missingNameAndSex.id, visits: [] },
    legacyCorrected: { patient: corrected.id, visits: [] },
    legacySharedId: { patient: pair[0]!.id, visits: [] },
    /** 這一種沒有病人：看 imports.source_row。 */
    legacyUnmatched: { sourceRow: unmatched.id },
  };
}

/** 每一種來源：讀到幾筆，四種狀態各幾筆；來源已經找不到的另外算在 missing，不算讀到。 */
function countRows(rows: Tables['imports.source_row']): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    const count = (counts[row.source_table as string] ??= { read: 0, linked: 0, pending: 0, later: 0, skipped: 0, missing: 0 });
    if (row.missing_since !== null) {
      count.missing! += 1;
      continue;
    }
    count.read! += 1;
    count[row.state as string]! += 1;
  }
  return counts;
}
