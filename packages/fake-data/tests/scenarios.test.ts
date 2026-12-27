// docs/tasks/fake-data.md〈涵蓋哪些情況〉逐項核對；金額是手算的。
import { describe, expect, test } from 'vitest';
import { generate } from '../src/index.ts';

const { tables, scenarios, options } = generate({ seed: 3 });
type Charge = 'nhi_points' | 'copay' | 'copay_government' | 'self' | 'discount';

function visit(id: number | undefined) {
  const row = tables['visits.visit'].find((one) => one.id === id)!;
  const charges = tables['billing.charge'].filter((one) => one.visit_id === id);
  const payments = tables['billing.payment'].filter((one) => one.visit_id === id);
  const total = (kind: Charge) => charges.filter((one) => one.kind === kind).reduce((sum, one) => sum + Number(one.amount), 0);
  const paid = (kind: string) => payments.filter((one) => one.kind === kind).map((one) => Number(one.amount));
  const sum = (amounts: number[]) => amounts.reduce((all, amount) => all + amount, 0);
  const orders = tables['orders.order_item'].filter((one) => one.visit_id === id);
  return {
    row, orders, payments, paid,
    code: row.copay_code, copay: total('copay'), government: total('copay_government'), self: total('self'), discount: total('discount'), points: total('nhi_points'),
    /** 部分負擔＋自費－減免－收費－還欠款 */
    owes: total('copay') + total('self') - total('discount') - sum(paid('charge')) - sum(paid('debt')),
    registration: tables['registration.registration'].find((one) => one.id === row.registration_id)!,
    dispensed: tables['orders.dispensing'].filter((one) => one.visit_id === id),
    executed: tables['orders.execution'].filter((one) => one.visit_id === id),
    prescriptions: tables['orders.prescription'].filter((one) => one.visit_id === id),
  };
}
const first = (name: { visits: number[] }) => visit(name.visits[0]);
const patient = (id: number) => tables['patients.patient'].find((one) => one.id === id)!;
const daysBetween = (from: unknown, to: unknown) => (Date.parse(to as string) - Date.parse(from as string)) / 86_400_000;

describe('部分負擔', () => {
  test.each([
    ['copayBasic', { code: 'D12', copay: 50, government: 0, self: 100 }],
    ['drugCostExactly100', { code: 'D12', copay: 50, government: 0, self: 100 }],
    ['drugCost101', { code: 'D24', copay: 70, government: 0, self: 100 }],
    ['drugCostOver1000', { code: 'D24', copay: 250, government: 0, self: 100 }],
    ['emergency', { code: 'D00', copay: 150, government: 0, self: 100 }],
    ['severe', { code: '001', copay: 0, government: 0, self: 100 }],
    ['lowIncome', { code: '003', copay: 0, government: 70, self: 100 }],
    ['nearPoor', { code: 'D12', copay: 50, government: 0, self: 100 }],
    ['disabled', { code: 'D12', copay: 50, government: 0, self: 100 }],
    ['toddler', { code: '902', copay: 0, government: 50, self: 100 }],
  ] as const)('%s', (name, expected) => {
    const found = first(scenarios[name]);
    expect(found).toMatchObject(expected);
    expect(found.paid('charge')).toEqual([expected.copay + expected.self]);
    expect(found.owes).toBe(0);
  });

  test('健保點數：診察費 360＋藥 13.5＋19.8＋藥事服務費 35', () => {
    expect(first(scenarios.copayBasic).points).toBeCloseTo(428.3, 8);
  });
  test('轉診來的、一個月內回診、轉出去的', () => {
    const [came, returned] = scenarios.referral.visits.map(visit);
    expect([came!.code, returned!.code]).toEqual(['D30', 'D31']);
    expect([came!.copay, returned!.copay]).toEqual([50, 50]);
    expect(came!.row.referred_from).not.toBeNull();
    expect(daysBetween(came!.row.visit_date, returned!.row.visit_date)).toBeLessThanOrEqual(30);
    expect(first(scenarios.referredOut).row.referred_to).not.toBeNull();
  });
  test('三歲以下的真的不滿三歲', () => {
    const child = first(scenarios.toddler);
    expect(daysBetween(patient(scenarios.toddler.patient).birth_date, child.row.visit_date)).toBeLessThan(3 * 365);
  });
  test('復健：30 天內 6 次，每次都收 50 元', () => {
    const all = scenarios.physioCourse.visits.map(visit);
    expect(all.map((one) => [one.code, one.copay, one.executed.length])).toEqual(Array(6).fill(['D20', 50, 1]));
    expect(daysBetween(all[0]!.row.visit_date, all[5]!.row.visit_date)).toBeLessThan(30);
    expect(new Set(all.flatMap((one) => one.executed.map((done) => done.order_item_id))).size).toBe(1);
  });
  test('換藥：第 2 次起不收，也沒有收款', () => {
    const all = scenarios.dressingCourse.visits.map(visit);
    expect(all.map((one) => [one.code, one.copay, one.payments.length])).toEqual([['D12', 50, 1], ['009', 0, 0], ['009', 0, 0]]);
  });
});

describe('慢性病', () => {
  test('領完 3 次：兩種藥開在同一張，領藥不收部分負擔，調價後用新的價格', () => {
    const all = scenarios.chronicComplete.visits.map(visit);
    expect(all.map((one) => [one.code, one.copay])).toEqual([['D12', 50], ['009', 0], ['009', 0]]);
    expect(all[0]!.prescriptions).toMatchObject([{ kind: 'chronic', times: 3, total_days: 84 }]);
    expect(all.map((one) => one.dispensed.map((given) => given.nth))).toEqual([[1, 1], [2, 2], [3, 3]]);
    // 360＋35＋28×3.9＋56×2.1；領藥那兩次 35＋28×3.65＋56×2.1
    [621.8, 254.8, 254.8].forEach((points, index) => expect(all[index]!.points).toBeCloseTo(points, 8));
  });
  test('只領 2 次、交付藥局的沒有調劑也不算藥費', () => {
    expect(scenarios.chronicPartial.visits.map((id) => visit(id).dispensed.length)).toEqual([1, 1]);
    const external = first(scenarios.chronicExternal);
    expect(external.orders.map((one) => [one.dispense_by, one.prescription_id])).toEqual(Array(2).fill(['external', external.prescriptions[0]!.id]));
    expect([external.dispensed.length, external.points]).toEqual([0, 360]);
    expect(first(scenarios.generalExternal).prescriptions).toMatchObject([{ kind: 'general', times: 1, total_days: 3 }]);
  });
  test('每次領藥都在上次的藥吃完前 10 天之內，也沒有超過有效期限', () => {
    for (const next of tables['orders.dispensing'].filter((one) => (one.nth as number) > 1)) {
      const before = tables['orders.dispensing'].find((one) => one.order_item_id === next.order_item_id && one.nth === (next.nth as number) - 1)!;
      const gap = daysBetween(before.dispensed_on, next.dispensed_on);
      expect(gap).toBeGreaterThanOrEqual(18);
      expect(gap).toBeLessThanOrEqual(28);
      expect(next.dispensed_on! <= tables['orders.prescription'].find((one) => one.id === next.prescription_id)!.valid_to!).toBe(true);
    }
  });
});

describe('純自費與收費', () => {
  test('單獨來看：雷射 3000＋維他命 300＋掛號費 100', () => {
    const found = first(scenarios.selfOnly);
    expect(found).toMatchObject({ code: null, copay: 0, points: 0, self: 3400, owes: 0 });
    expect(found.payments).toMatchObject([{ amount: '3400', method: 'card' }]);
  });
  test('同一天健保與純自費各一筆，各自收錢', () => {
    const [nhi, self] = scenarios.nhiAndSelfSameDay.visits.map(visit);
    expect([nhi!.row.payer, self!.row.payer]).toEqual(['nhi', 'self']);
    expect(nhi!.row.visit_date).toBe(self!.row.visit_date);
    expect([nhi!.paid('charge'), self!.paid('charge'), self!.registration.queue_no]).toEqual([[150], [100], null]);
  });
  test('健保那一筆含自費項目與減免：50＋100＋300＋100－50', () => {
    const found = first(scenarios.selfItemsAndDiscount);
    expect(found).toMatchObject({ copay: 50, self: 500, discount: 50, owes: 0 });
    expect(found.payments).toMatchObject([{ amount: '500', method: 'transfer' }]);
  });
  test('手術有手術碼；管制藥品有級別與執照號碼', () => {
    expect(first(scenarios.surgery).executed[0]!.procedure_code).toBe('0HBGXZZ');
    expect(first(scenarios.controlledDrug).orders).toMatchObject([{ controlled_level: 4, prescriber_license: expect.any(String) }]);
  });
  test('押金：退了的四種方式、還沒退的；不算進欠款', () => {
    const refunded = scenarios.depositsRefunded.visits.map(visit);
    expect(refunded.map((one) => one.payments[0]!.refund_method)).toEqual(['cash', 'card', 'transfer', 'other']);
    const held = first(scenarios.depositHeld);
    expect(held.payments[0]).toMatchObject({ kind: 'deposit', amount: '500', refunded_on: null });
    expect([...refunded, held].map((one) => one.owes)).toEqual([0, 0, 0, 0, 0]);
  });
  test('欠款：還欠 1000；分兩次還清', () => {
    expect(first(scenarios.stillOwes)).toMatchObject({ self: 3100, owes: 1000 });
    const repaid = first(scenarios.owedThenRepaid);
    expect([repaid.paid('charge'), repaid.paid('debt'), repaid.owes]).toEqual([[2100], [400, 600], 0]);
  });
  test('其他每一次都收清', () => {
    const done = tables['visits.visit'].filter((row) => !row.imported && row.completed_at !== null).map((row) => visit(row.id));
    expect(done.filter((one) => one.owes !== 0).map((one) => one.row.id)).toEqual(scenarios.stillOwes.visits);
  });
});

test('病人：外籍、換過病歷號、合併、同名、過敏、免掛號費', () => {
  const numbers = (id: number) => tables['patients.patient_number'].filter((one) => one.patient_id === id);
  expect(numbers(scenarios.foreigner.patient).map((one) => one.kind)).toEqual(['chart', 'resident_id', 'passport']);
  expect(numbers(scenarios.chartReplaced.patient).filter((one) => one.kind === 'chart').map((one) => one.ended_on === null)).toEqual([false, true]);
  const merged = tables['patients.patient'].filter((one) => one.merged_into === scenarios.merged.patient);
  expect(merged).toMatchObject([{ name: '虛構合併', birth_date: patient(scenarios.merged.patient).birth_date }]);
  expect(scenarios.merged.visits.map((id) => visit(id).row.patient_id)).toEqual([scenarios.merged.patient, merged[0]!.id]);
  expect(tables['patients.patient'].filter((one) => one.name === '虛構同名')).toHaveLength(2);
  expect(tables['patients.allergy'].filter((one) => one.patient_id === scenarios.allergyAndHistory.patient)).toHaveLength(2);
  expect(first(scenarios.freeRegistration)).toMatchObject({ self: 0, copay: 50, owes: 0 });
});

test('當天與以後：候診、看診中、還沒領藥、預約', () => {
  const status = (name: { visits: number[] }) => first(name).registration.status;
  expect([scenarios.waiting, scenarios.inProgress, scenarios.undelivered, scenarios.booked].map(status)).toEqual(['waiting', 'in_progress', 'done', 'waiting']);
  expect(first(scenarios.waiting).row).toMatchObject({ visit_date: options.asOf, doctor_id: null, started_at: null });
  expect(first(scenarios.waitingWithDeposit).payments).toMatchObject([{ kind: 'deposit' }]);
  expect(first(scenarios.undelivered).dispensed.map((one) => one.dispensed_on)).toEqual([null, null]);
  expect(first(scenarios.booked).row.visit_date! > options.asOf).toBe(true);
});

test('刪掉的就診：收款與調劑還在，查得到病人與日期', () => {
  for (const table of ['orders.dispensing', 'billing.payment'] as const) {
    const left = (tables[table] as { patient_id: unknown; visit_id: unknown; visit_ref: unknown }[]).filter((one) => one.patient_id === scenarios.deletedVisit.patient);
    expect(left).toMatchObject([{ visit_id: null, payer: 'nhi', visit_date: expect.any(String) }]);
    expect(tables['visits.visit'].some((one) => one.id === left[0]!.visit_ref)).toBe(false);
  }
});

test('有缺漏的舊資料：留空白，查得到原本的內容', () => {
  expect(patient(scenarios.legacyMissingBirth.patient)).toMatchObject({ birth_date: null, imported: true, review: { birth_date: { raw: '' } } });
  expect(patient(scenarios.legacyImpossibleBirth.patient)).toMatchObject({ birth_date: null, review: { birth_date: { raw: '089.13.40', reason: '日期不存在' } } });
  expect(patient(scenarios.legacyUnreadableName.patient)).toMatchObject({ name: '虛構\ue000', review: { name: { raw: '虛構\ue000' } } });
  expect(patient(scenarios.legacyMissingNameAndSex.patient)).toMatchObject({ name: null, sex: null });
  expect(patient(scenarios.legacyCorrected.patient)).toMatchObject({ birth_date: '1966-06-06', review: { birth_date: { raw: '055.06.31', resolved_at: expect.any(String) } } });
  const id = tables['patients.patient_number'].find((one) => one.patient_id === scenarios.legacySharedId.patient && one.kind === 'national_id')!.value;
  const owners = tables['patients.patient_number'].filter((one) => one.value === id).map((one) => one.patient_id);
  expect(owners).toHaveLength(2);
  expect(tables['patients.same_person_check']).toContainEqual(expect.objectContaining({ patient_a: owners[0], patient_b: owners[1], result: null }));
  expect(tables['imports.source_row'].find((one) => one.id === scenarios.legacyUnmatched.sourceRow)).toMatchObject({ state: 'pending', reason: '對不到病人' });
  expect(first(scenarios.legacyImpossibleBirth).row).toMatchObject({ payer: 'self', department_code: null, review: { department_code: { raw: '99' } } });
});

test('用量算得出總量：一次的量 × 一天幾次 × 天數', () => {
  const perDay = Object.fromEntries(tables['codes.term'].filter((one) => one.kind === 'frequency').map((one) => [one.code, one.times_per_day]));
  const drugs = tables['orders.order_item'].filter((one) => one.kind === 'drug' && !one.imported && one.route_code === 'PO' && perDay[one.frequency_code as string] !== null);
  expect(drugs.length).toBeGreaterThan(50);
  for (const drug of drugs) expect(Number(drug.total)).toBeCloseTo(Number(drug.dose) * Number(perDay[drug.frequency_code as string]) * Number(drug.days), 8);
});

test('藥品部分負擔照級距表，沒有剛好落在兩級之間、要靠進位才分得出的藥費', () => {
  const table: [upTo: number, amount: number][] = [[100, 0], [200, 20], [300, 40], [400, 60], [500, 80], [600, 100], [700, 120], [800, 140], [900, 160], [1000, 180], [Infinity, 200]];
  for (const { id } of tables['visits.visit'].filter((one) => !one.imported && ['D12', 'D24', '003', '902'].includes(one.copay_code as string))) {
    const { orders } = visit(id);
    const charges = tables['billing.charge'].filter((one) => one.visit_id === id);
    const cost = charges.filter((one) => orders.some((order) => order.id === one.order_item_id && order.kind === 'drug' && order.funding === 'nhi' && order.prescription_id === null))
      .reduce((sum, one) => sum + Number(one.amount), 0);
    expect(cost % 100 === 0 || cost % 100 >= 1).toBe(true);
    expect(Number(charges.find((one) => one.name === '藥品部分負擔')?.amount ?? 0)).toBe(table.find(([upTo]) => cost <= upTo)![1]);
  }
});
