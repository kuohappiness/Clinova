// 每次都有的情況：docs/tasks/fake-data.md〈涵蓋哪些情況〉。每一種都有名稱，測試與試用時用名稱找得到是哪一位病人、哪一次就診。
import { addDays, openDay } from './dates.ts';
import type { Codes } from './codes.ts';
import type { Dataset } from './dataset.ts';
import type { People, Person } from './people.ts';
import type { VisitPlan, VisitResult, Visits } from './visits.ts';

export interface Scenario {
  patient: number;
  visits: number[];
}

type Orders = NonNullable<VisitPlan['orders']>;
type Diagnoses = NonNullable<VisitPlan['diagnoses']>;

const DAYS_PER_REFILL = 26;

export function addScenarios({ data, people, visits, codes, asOf }: { data: Dataset; people: People; visits: Visits; codes: Codes; asOf: string }) {
  const daysAgo = (days: number) => (days > 0 ? openDay(addDays(asOf, -days)) : asOf);
  const scenario = (patient: Person, ...done: VisitResult[]): Scenario => ({ patient: patient.id, visits: done.map((visit) => visit.key.visit_id) });
  const once = (patient: Person, days: number, plan: Partial<Omit<VisitPlan, 'patient'>>) => scenario(patient, visits.add({ patient, date: daysAgo(days), diagnoses: ['cold'], ...plan }));
  const cold: Orders = [{ item: 'fever' }, { item: 'cough' }];

  /** 連續處方：第一次來看診，之後每 26 天領一次。 */
  const chronic = (patient: Person, firstDaysAgo: number, times: number, orders: Orders, diagnoses: Diagnoses = ['hypertension']) => {
    const first = visits.add({ patient, date: daysAgo(firstDaysAgo), diagnoses, orders, vitals: true });
    const done = [first];
    for (let nth = 1; nth < times; nth++) done.push(visits.add({ patient, date: daysAgo(firstDaysAgo - nth * DAYS_PER_REFILL), diagnoses, copay: 'exempt', refill: first }));
    return scenario(patient, ...done);
  };
  const course = (patient: Person, firstDaysAgo: number, times: number, item: 'physio' | 'dressing', diagnoses: Diagnoses) => {
    const copay = item === 'physio' ? 'rehab' : 'normal';
    const first = visits.add({ patient, date: daysAgo(firstDaysAgo), diagnoses, orders: [{ item, course: { times: 6 } }], copay });
    const done = [first];
    for (let nth = 1; nth < times; nth++) done.push(visits.add({ patient, date: daysAgo(firstDaysAgo - nth * 4), diagnoses, copay: item === 'physio' ? 'rehab' : 'exempt', courseOf: first }));
    return scenario(patient, ...done);
  };

  const result = {
    // 部分負擔
    copayBasic: once(people.add({ age: 30 }), 30, { orders: cold, vitals: true }),
    drugCostExactly100: once(people.add({ age: 41 }), 28, { diagnoses: ['gastritis'], orders: [{ item: 'hundred' }] }),
    drugCost101: once(people.add({ age: 42 }), 27, { diagnoses: ['gastritis'], orders: [{ item: 'hundredOne' }] }),
    drugCostOver1000: once(people.add({ age: 55 }), 26, { diagnoses: ['dermatitis'], orders: [{ item: 'costly' }] }),
    emergency: once(people.add({ age: 25 }), 25, { orders: cold, copay: 'emergency', session: 'evening' }),
    referral: (() => {
      const patient = people.add({ age: 60 });
      return scenario(patient, ...(['referral', 'return'] as const).map((copay, index) => visits.add({ patient, date: daysAgo(24 - index * 10), diagnoses: ['dermatitis'], orders: cold, copay })));
    })(),
    referredOut: once(people.add({ age: 66 }), 23, { diagnoses: ['backPain'], referredTo: true }),
    severe: once(people.add({ age: 58, sex: 'female', identity: 'severe' }), 22, { diagnoses: ['severe', 'gastritis'], orders: [{ item: 'costly' }], severe: true }),
    lowIncome: once(people.add({ age: 47, identity: 'lowIncome' }), 21, { diagnoses: ['gastritis'], orders: [{ item: 'hundredOne' }] }),
    nearPoor: once(people.add({ age: 71, identity: 'nearPoor' }), 21, { orders: cold }),
    disabled: once(people.add({ age: 52, identity: 'disabled' }), 20, { orders: cold }),
    toddler: once(people.add({ age: 1 }), 20, { orders: [{ item: 'syrup' }] }),
    physioCourse: course(people.add({ age: 49 }), 40, 6, 'physio', ['backPain']),
    dressingCourse: course(people.add({ age: 36 }), 19, 3, 'dressing', ['wound']),

    // 慢性病。第一次在調價之前（codes.ts 的 PRICE_CHANGE_DAYS_AGO），之後領的照新的價格。
    chronicComplete: chronic(people.add({ age: 68 }), 80, 3, [{ item: 'pressure', chronic: { times: 3 } }, { item: 'sugar', chronic: { times: 3 } }], ['hypertension', 'diabetes']),
    chronicPartial: chronic(people.add({ age: 63 }), 35, 2, [{ item: 'pressure', chronic: { times: 3 } }]),
    chronicExternal: chronic(people.add({ age: 74 }), 33, 1, [{ item: 'pressure', chronic: { times: 3 }, dispense: 'external' }, { item: 'sugar', chronic: { times: 3 }, dispense: 'external' }], ['hypertension', 'diabetes']),
    generalExternal: once(people.add({ age: 39 }), 18, { orders: [{ item: 'fever', dispense: 'external' }, { item: 'cough', dispense: 'external' }] }),

    // 純自費
    selfOnly: once(people.add({ age: 34 }), 17, { payer: 'self', diagnoses: ['dermatitis'], orders: [{ item: 'laser' }, { item: 'vitamin' }], method: 'card' }),
    nhiAndSelfSameDay: (() => {
      const patient = people.add({ age: 45 });
      const plan = { patient, date: daysAgo(16), session: 'morning' } as const;
      const nhi = visits.add({ ...plan, diagnoses: ['cold'], orders: cold });
      return scenario(patient, nhi, visits.add({ ...plan, payer: 'self', addedTo: nhi, orders: [{ item: 'certificate' }] }));
    })(),

    // 收費
    selfItemsAndDiscount: once(people.add({ age: 33 }), 15, { diagnoses: ['wound'], orders: [{ item: 'dressing' }, { item: 'patch' }, { item: 'certificate' }], discount: 50, method: 'transfer' }),
    surgery: once(people.add({ age: 57 }), 15, { diagnoses: ['dermatitis'], orders: [{ item: 'excision' }, { item: 'suture' }, { item: 'pain' }], method: 'other' }),
    controlledDrug: once(people.add({ age: 62 }), 14, { diagnoses: ['insomnia'], orders: [{ item: 'sleep' }] }),
    depositsRefunded: (() => {
      const patient = people.add({ age: 29 });
      const refunds = (['cash', 'card', 'transfer', 'other'] as const).map((method, index) => {
        const date = daysAgo(60 - index * 10);
        return visits.add({ patient, date, diagnoses: ['cold'], orders: cold, deposit: { amount: 500, refund: { on: openDay(addDays(date, 3)), method } } });
      });
      return scenario(patient, ...refunds);
    })(),
    depositHeld: once(people.add({ age: 31 }), 3, { orders: cold, deposit: { amount: 500 } }),
    stillOwes: once(people.add({ age: 44 }), 13, { payer: 'self', orders: [{ item: 'laser' }], owe: 1000 }),
    owedThenRepaid: (() => {
      const patient = people.add({ age: 46 });
      const visit = visits.add({ patient, date: daysAgo(12), payer: 'self', orders: [{ item: 'laser' }], owe: 1000 });
      visits.repay(visit, 400, daysAgo(8));
      visits.repay(visit, 600, daysAgo(4));
      return scenario(patient, visit);
    })(),

    // 病人
    foreigner: (() => {
      const patient = people.add({ age: 38, foreign: true, more: { name_en: 'FAKE PERSON WITH A VERY LONG ENGLISH NAME' } });
      data.add('patients.patient_number', { patient_id: patient.id, kind: 'passport', value: 'FAKE0001' });
      return scenario(patient, visits.add({ patient, date: daysAgo(11), diagnoses: ['cold'], orders: cold }));
    })(),
    chartReplaced: (() => {
      const patient = people.add({ age: 53 });
      const chart = data.tables['patients.patient_number'].find((row) => row.patient_id === patient.id && row.kind === 'chart')!;
      chart.ended_on = daysAgo(100);
      data.add('patients.patient_number', { patient_id: patient.id, kind: 'chart', value: people.nextChart() });
      return scenario(patient);
    })(),
    merged: (() => {
      const kept = people.add({ age: 50, name: '虛構合併', sex: 'male' });
      const other = people.add({ age: 50, name: '虛構合併', sex: 'male', withoutId: true });
      const both = [kept, other].map((patient, index) => visits.add({ patient, date: daysAgo(90 - index * 30), diagnoses: ['cold'], orders: cold }));
      const merged_at = `${daysAgo(20)}T12:00:00+08:00`;
      const [first, second] = [kept, other].map(({ id }) => data.tables['patients.patient'].find((row) => row.id === id)!);
      Object.assign(second!, { birth_date: first!.birth_date, merged_into: kept.id, merged_at });
      data.add('patients.same_person_check', { patient_a: kept.id, patient_b: other.id, reason: '姓名和生日都相同', result: 'same', decided_at: merged_at, decided_by: codes.accounts.counter });
      return scenario(kept, ...both);
    })(),
    sameName: (() => {
      const pair = [26, 61].map((age) => people.add({ age, name: '虛構同名', sex: 'female' }));
      data.add('patients.same_person_check', {
        patient_a: pair[0]!.id, patient_b: pair[1]!.id, reason: '姓名相同', result: 'different', decided_at: `${daysAgo(18)}T12:00:00+08:00`, decided_by: codes.accounts.counter,
      });
      return scenario(pair[0]!);
    })(),
    allergyAndHistory: (() => {
      const patient = people.add({ age: 48, more: { history: '虛構病史\n第二行', memo: '虛構備註' } });
      data.add('patients.allergy', { patient_id: patient.id, substance: codes.items.pain.name, code: codes.items.pain.nhiCode, reaction: '起疹子', noted_on: daysAgo(200) });
      data.add('patients.allergy', { patient_id: patient.id, substance: '虛構海鮮' });
      data.add('patients.contact', { patient_id: patient.id, kind: 'phone', value: '00-0000-9999', label: '家屬', seq: 2 });
      data.add('patients.contact', { patient_id: patient.id, kind: 'email', value: 'fake.person@example.com', seq: 1 });
      return scenario(patient);
    })(),
    freeRegistration: (() => {
      const patient = people.add({ age: 77, registrationFee: 0 });
      data.add('patients.special_status', { patient_id: patient.id, kind: '院所優待', code: 'FK30', name: '虛構優待', note: '免掛號費', valid_from: daysAgo(300) });
      return scenario(patient, visits.add({ patient, date: daysAgo(10), diagnoses: ['cold'], orders: cold }));
    })(),

    // 當天與以後：照看診的順序排，候診的排在最後
    undelivered: once(people.add({ age: 43 }), 0, { stage: 'undelivered', session: 'morning', orders: cold }),
    inProgress: once(people.add({ age: 40 }), 0, { stage: 'in_progress', session: 'morning', vitals: true }),
    waiting: once(people.add({ age: 35 }), 0, { stage: 'waiting', session: 'morning' }),
    waitingWithDeposit: once(people.add({ age: 37 }), 0, { stage: 'waiting', session: 'morning', deposit: { amount: 500 } }),
    booked: once(people.add({ age: 51 }), 0, { date: openDay(addDays(asOf, 7)), stage: 'waiting', session: 'afternoon' }),

    deletedVisit: (() => {
      const patient = people.add({ age: 32 });
      visits.addDeleted(patient, daysAgo(9));
      return scenario(patient);
    })(),
  };

  const set = (name: string, items: (keyof typeof codes.items)[], more: { owner_id?: number; disabled_at?: string } = {}) => {
    const { id } = data.add('orders.item_set', { name, ...more });
    items.forEach((key, index) => {
      // 第一項整列自己寫，其他的留空白，用品項的預設。
      data.add('orders.item_set_line', {
        set_id: id, seq: index + 1, local_item_id: codes.items[key].id,
        ...(index === 0 && { dose: '1', frequency_code: 'TID', days: 5, total: '15', route_code: 'PO', body_site: '虛構部位', note: '飯後' }),
      });
    });
  };
  set('虛構感冒組合', ['fever', 'cough']);
  set('虛構皮膚組合', ['allergy', 'ointment'], { owner_id: codes.staff.doctors[0]! });
  set('虛構停用組合', ['retired'], { disabled_at: `${daysAgo(300)}T12:00:00+08:00` });
  return result;
}
