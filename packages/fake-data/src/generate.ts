import { addCodes } from './codes.ts';
import { Dataset } from './dataset.ts';
import { addDays, ageOn, isDate, openDay } from './dates.ts';
import { addLegacy } from './legacy.ts';
import { IdNumbers, People } from './people.ts';
import { Random } from './random.ts';
import { addScenarios } from './scenarios.ts';
import { Visits } from './visits.ts';
import type { VisitPlan } from './visits.ts';

export interface Options {
  seed: number;
  /** 病人總數，含固定的情況與舊資料。 */
  patients: number;
  /** 資料的「今天」。 */
  asOf: string;
}
export const DEFAULTS: Options = { seed: 1, patients: 100, asOf: '2026-12-25' };
/** 再多的話，一診會排到半夜之後。 */
const MAX_PATIENTS = 1000;

export function generate(options: Partial<Options> = {}) {
  const { seed, patients, asOf } = { ...DEFAULTS, ...options };
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) throw new Error('seed 要是 0 到 4294967295 的整數');
  if (!Number.isInteger(patients) || patients > MAX_PATIENTS) throw new Error(`patients 要是整數，最多 ${MAX_PATIENTS}`);
  // 部分負擔用 2023-07-01 起的金額；除了轉入的舊資料，最早的就診在這一天的四個月前。
  if (!isDate(asOf) || asOf < '2025-01-01' || asOf > '2099-12-31') throw new Error('as-of 要是 2025-01-01 到 2099-12-31 的日期，寫成 YYYY-MM-DD');

  const data = new Dataset();
  const random = new Random(seed);
  const ids = new IdNumbers(random);
  const codes = addCodes(data, asOf, (sex) => ids.next(sex));
  data.add('registration.status', { code: 'waiting', name: '候診', seq: 1, enabled: true });
  data.add('registration.status', { code: 'in_progress', name: '看診', seq: 2, enabled: true });
  data.add('registration.status', { code: 'done', name: '完診', seq: 3, enabled: true });
  const people = new People(data, random, ids, asOf);
  const visits = new Visits(data, random, codes, asOf);
  const scenarios = { ...addScenarios({ data, people, visits, codes, asOf }), ...addLegacy({ data, ids, codes, asOf }) };

  const fixed = data.tables['patients.patient'].length;
  if (patients < fixed) throw new Error(`patients 最少 ${fixed}：固定的情況就要這麼多位`);
  while (data.tables['patients.patient'].length < patients) addRandomPatient(people, visits, random, asOf);
  return { options: { seed, patients, asOf }, scenarios, tables: data.tables };
}

export type FakeData = ReturnType<typeof generate>;

const COMMON: Pick<VisitPlan, 'diagnoses' | 'orders'>[] = [
  { diagnoses: ['cold'], orders: [{ item: 'fever' }, { item: 'cough' }] },
  { diagnoses: ['cold', 'gastritis'], orders: [{ item: 'fever' }, { item: 'hundred' }] },
  { diagnoses: ['gastritis'], orders: [{ item: 'hundredOne' }] },
  { diagnoses: ['dermatitis'], orders: [{ item: 'allergy' }, { item: 'ointment' }] },
  { diagnoses: ['insomnia'], orders: [{ item: 'sleep' }] },
  { diagnoses: ['wound'], orders: [{ item: 'dressing' }, { item: 'patch' }] },
  { diagnoses: ['backPain'], orders: [] },
];
const TODDLER: typeof COMMON = [{ diagnoses: ['cold'], orders: [{ item: 'syrup' }] }, { diagnoses: ['wound'], orders: [{ item: 'dressing' }, { item: 'patch' }] }];
const SELF_PAID = [[{ item: 'laser' }], [{ item: 'vitamin' }], [{ item: 'certificate' }]] satisfies VisitPlan['orders'][];
const ADULT_ITEMS = new Set(['sleep', 'laser', 'vitamin']);
/** 助眠藥、雷射與維他命只給成人；挑剩下的。 */
const suitable = (orders: VisitPlan['orders'], age: number) => age >= 18 || !orders?.some((order) => ADULT_ITEMS.has(order.item));

/** 隨機的病人：約兩成有慢性病，其他的在這四個月來 1 到 4 次，其中約一成五是純自費。 */
function addRandomPatient(people: People, visits: Visits, random: Random, asOf: string): void {
  if (random.chance(0.2)) {
    const patient = people.add({ age: random.int(45, 90) });
    const first = visits.add({
      patient, date: openDay(addDays(asOf, -random.int(70, 110))), diagnoses: ['hypertension'], orders: [{ item: 'pressure', chronic: { times: 3 } }], vitals: true,
    });
    const refills = random.int(0, 2);
    for (let nth = 1; nth <= refills; nth++) {
      visits.add({ patient, date: openDay(addDays(first.key.visit_date, nth * 26)), diagnoses: ['hypertension'], copay: 'exempt', refill: first });
    }
    return;
  }
  const patient = random.chance(0.05)
    ? people.add({ age: 1 })
    : people.add({ identity: random.chance(0.3) ? random.pick(['lowIncome', 'nearPoor', 'disabled'] as const) : 'normal' });
  const count = random.int(1, 4);
  for (let nth = 0; nth < count; nth++) {
    // 每次至少隔 14 天，同一位病人不會兩次排在同一天。
    const plan = { patient, date: openDay(addDays(asOf, -((count - nth) * 27 - random.int(0, 12)))) };
    const age = ageOn(patient.birth, plan.date);
    const common = age < 3 ? TODDLER : COMMON.filter(({ orders }) => suitable(orders, age));
    if (random.chance(0.15)) visits.add({ ...plan, payer: 'self', diagnoses: ['dermatitis'], orders: random.pick(SELF_PAID.filter((orders) => suitable(orders, age))) });
    else visits.add({ ...plan, ...random.pick(common), vitals: random.chance(0.3) });
  }
}
