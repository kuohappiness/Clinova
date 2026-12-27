// 把一次來看診的安排（VisitPlan）展開成掛號、就診、診斷、處方、執行、調劑、費用與收付款。
import { BENEFIT, DEPARTMENT, FEES, HOSPITAL, IDENTITY } from './codes.ts';
import type { Codes, DiagnosisKey, Item, ItemKey } from './codes.ts';
import { addDays, ageOn, timestamp, clock } from './dates.ts';
import type { Dataset, Values } from './dataset.ts';
import { decimal, format, multiply, sum } from './decimal.ts';
import type { Decimal } from './decimal.ts';
import type { Person } from './people.ts';
import type { Random } from './random.ts';

export const REGISTRATION_FEE = 100;
/** 部分負擔的金額：docs/references/nhi-copayment.md〈各項部分負擔標準〉的基層診所。 */
const BASIC_COPAY = 50;
const EMERGENCY_COPAY = 150;

/** 藥品部分負擔：100 元以下不收，之後每多 100 元加 20 元，最多 200 元。 */
export function drugCopay(cost: Decimal): number {
  const hundreds = Number((cost + decimal(100) - 1n) / decimal(100));
  return Math.min(Math.max(hundreds - 1, 0) * 20, 200);
}

/** 量測照年齡給：小朋友不會有大人的身高體重。 */
function vitals(age: number): Values<'visits.visit'> {
  if (age >= 15) return { weight_kg: '60.5', height_cm: '165', temperature_c: '36.7', systolic: 128, diastolic: 82, pulse: 72 };
  return { weight_kg: String(8 + age * 2.5), height_cm: String(76 + age * 6), temperature_c: '36.9', systolic: 95, diastolic: 60, pulse: 100 };
}

export type Session = 'morning' | 'afternoon' | 'evening';
const SESSION_START: Record<Session, number> = { morning: 8 * 60 + 30, afternoon: 14 * 60, evening: 18 * 60 };

export type Method = 'cash' | 'card' | 'transfer' | 'other';

export interface OrderPlan {
  item: ItemKey;
  /** 沒寫就看品項：有健保價而且是健保的就診就算健保。 */
  funding?: 'nhi' | 'self';
  /** external 是交付藥局。 */
  dispense?: 'own' | 'external';
  /** 連續處方；times 是可以領幾次。 */
  chronic?: { times: number };
  /** 療程；times 是最多幾次。 */
  course?: { times: number };
}

/** 一般、急診、轉診來的、轉診回診、復健、不收（連續處方領藥、換藥第 2 次起）。 */
export type CopayKind = 'normal' | 'emergency' | 'referral' | 'return' | 'rehab' | 'exempt';

export interface VisitPlan {
  patient: Person;
  date: string;
  payer?: 'nhi' | 'self';
  stage?: 'waiting' | 'in_progress' | 'undelivered' | 'done';
  session?: Session;
  /** 看診中加開的純自費：同一位醫師接著看，不給序號。 */
  addedTo?: VisitResult;
  diagnoses?: DiagnosisKey[];
  orders?: OrderPlan[];
  copay?: CopayKind;
  severe?: boolean;
  referredTo?: boolean;
  /** 照之前開的處方再領一次藥，或再做一次療程；這一次沒有新的處方。 */
  refill?: VisitResult;
  courseOf?: VisitResult;
  vitals?: boolean;
  discount?: number;
  method?: Method;
  /** 這次先欠多少。 */
  owe?: number;
  deposit?: { amount: number; refund?: { on: string; method: Method } };
}

interface PlacedOrder {
  id: number;
  item: Item;
  funding: 'nhi' | 'self';
  prescriptionId: number | null;
  isExternal: boolean;
}

/** 每張表都要重複的那幾欄。 */
interface VisitKey {
  visit_id: number;
  patient_id: number;
  payer: 'nhi' | 'self';
  visit_date: string;
}

export interface VisitResult {
  key: VisitKey;
  session: Session;
  /** 第幾位醫師。 */
  doctorIndex: number;
  orders: PlacedOrder[];
  /** 這張處方領過幾次。 */
  timesDispensed: number;
}

export class Visits {
  #data: Dataset;
  #random: Random;
  #codes: Codes;
  #asOf: string;
  #queues = new Map<string, number>();
  #seen = new Set<number>();

  constructor(data: Dataset, random: Random, codes: Codes, asOf: string) {
    this.#data = data;
    this.#random = random;
    this.#codes = codes;
    this.#asOf = asOf;
  }

  add(plan: VisitPlan): VisitResult {
    const data = this.#data;
    const random = this.#random;
    const { patient, date } = plan;
    const payer = plan.payer ?? 'nhi';
    const stage = plan.stage ?? 'done';
    const doctorIndex = plan.addedTo?.doctorIndex ?? random.int(0, this.#codes.staff.doctors.length - 1);
    const doctor = this.#codes.staff.doctors[doctorIndex]!;
    const room = String(doctorIndex + 1);
    const session = plan.addedTo?.session ?? plan.session ?? random.pick(['morning', 'afternoon', 'evening'] as const);
    const queueKey = `${date} ${session} ${room}`;
    const turn = (this.#queues.get(queueKey) ?? 0) + 1;
    this.#queues.set(queueKey, turn);
    // 一位醫師每 6 分鐘看一位，看 5 分鐘。
    const started = SESSION_START[session] + 10 + turn * 6;
    const arrived = plan.addedTo ? started - 1 : started - 10;
    const completed = started + 5;
    const hasStarted = stage !== 'waiting';
    const isDone = stage === 'done' || stage === 'undelivered';

    const registration = data.add('registration.registration', {
      patient_id: patient.id, payer, visit_date: date, session, room, doctor_id: doctor, queue_no: plan.addedTo ? null : turn, first_visit: !this.#seen.has(patient.id),
      status: isDone ? 'done' : stage, registered_at: timestamp(date > this.#asOf ? this.#asOf : date, arrived),
    });
    this.#seen.add(patient.id);
    const diagnoses = plan.diagnoses ?? [];
    const visit = data.add('visits.visit', {
      registration_id: registration.id, patient_id: patient.id, payer, visit_date: date,
      ...(hasStarted && {
        doctor_id: doctor, started_at: timestamp(date, started), chief_complaint: '虛構主訴',
        examination: isDone ? '虛構檢查所見\n沒有異常' : null, treatment_note: isDone ? '虛構診療說明' : null,
      }),
      ...(isDone && { completed_at: timestamp(date, completed), referred_to: plan.referredTo ? HOSPITAL : null }),
      ...(plan.vitals && vitals(ageOn(patient.birth, date))),
      referred_from: plan.copay === 'referral' || plan.copay === 'return' ? HOSPITAL : null,
    });
    const key: VisitKey = { visit_id: visit.id, patient_id: patient.id, payer, visit_date: date };
    const result: VisitResult = { key, session, doctorIndex, orders: [], timesDispensed: 0 };
    if (plan.deposit) {
      const { amount, refund } = plan.deposit;
      this.#pay(key, 'deposit', amount, plan.method ?? 'cash', date, arrived + 2, refund && {
        refunded_on: refund.on, refunded_time: '12:00', refund_method: refund.method, refunded_by: this.#codes.accounts.counter,
      });
    }
    if (!hasStarted) return result;

    diagnoses.forEach((name, index) => {
      data.add('visits.diagnosis', { visit_id: visit.id, seq: index + 1, code_kind: 'icd10cm', ...this.#codes.diagnoses[name] });
    });
    if (!isDone) return result;

    result.orders = this.#order(key, plan.orders ?? [], doctor);
    const charges: Decimal[] = [];
    let nhiDrugCost: Decimal = 0n;
    let hasDispensed = false;
    const charge = (kind: string, category: string, name: string, unitPrice: string, quantity: string, link: object = {}, code: string | null = null) => {
      const amount = multiply(decimal(unitPrice), decimal(quantity));
      data.add('billing.charge', { ...key, kind, category, code, name, unit_price: unitPrice, quantity, amount: format(amount), ...link });
      if (kind === 'copay' || kind === 'self') charges.push(amount);
      return amount;
    };
    const chargeItem = (order: PlacedOrder, quantity: string, link: object) => {
      const { item } = order;
      const category = { drug: '藥費', procedure: '處置費', material: '材料費', other: '其他' }[item.kind];
      if (order.funding === 'self') return charge('self', category, item.name, String(item.selfPrice), quantity, link, item.selfCode);
      return charge('nhi_points', category, item.name, this.#codes.nhiPrice(item, date), quantity, link, item.nhiCode);
    };
    const dispense = (order: PlacedOrder, nth: number) => {
      hasDispensed ||= order.funding === 'nhi';
      const isDelivered = stage === 'done';
      return data.add('orders.dispensing', {
        ...key, visit_ref: key.visit_id, order_item_id: order.id, prescription_id: order.prescriptionId, nth, drug_code: order.item.nhiCode ?? order.item.selfCode,
        drug_name: order.item.name, quantity: order.item.total, controlled_level: order.item.controlledLevel ?? null, days: order.item.days ?? null,
        dispensed_on: isDelivered ? date : null, dispensed_time: isDelivered ? clock(completed + 5) : null, pharmacist_id: isDelivered ? this.#codes.staff.pharmacist : null,
      });
    };
    const execute = (order: PlacedOrder) => {
      const { nurse, therapist } = this.#codes.staff;
      const staff_id = { doctor, nurse, therapist }[order.item.performer ?? 'doctor'];
      return data.add('orders.execution', {
        ...key, order_item_id: order.id, staff_id, ...(staff_id === doctor
          ? { started_at: timestamp(date, started + 1), ended_at: timestamp(date, completed) }
          : { started_at: timestamp(date, completed + 5), ended_at: timestamp(date, completed + 25) }),
        procedure_code: order.item.procedureCode ?? null,
        note: order.item.procedureCode ? '虛構手術備註' : null,
      });
    };

    const isRepeat = Boolean(plan.refill ?? plan.courseOf);
    if (!isRepeat && !plan.addedTo) {
      const fee = patient.registrationFee ?? REGISTRATION_FEE;
      if (fee) charge('self', '掛號費', '掛號費', String(fee), '1');
    }
    if (payer === 'nhi' && !isRepeat) charge('nhi_points', '診察費', FEES.consult.name, FEES.consult.price, '1', {}, FEES.consult.code);
    for (const order of result.orders) {
      if (order.item.kind === 'procedure') execute(order);
      // 交付的由藥局收費，這裡不算。
      if (order.isExternal) continue;
      if (order.item.kind === 'drug') dispense(order, 1);
      const cost = chargeItem(order, order.item.total, { order_item_id: order.id });
      if (order.item.kind === 'drug' && order.funding === 'nhi' && order.prescriptionId === null) nhiDrugCost += cost;
    }
    result.timesDispensed = result.orders.some((order) => order.item.kind === 'drug' && !order.isExternal) ? 1 : 0;
    if (plan.refill) {
      plan.refill.timesDispensed += 1;
      for (const order of plan.refill.orders.filter((one) => one.prescriptionId !== null)) {
        chargeItem(order, order.item.total, { dispensing_id: dispense(order, plan.refill.timesDispensed).id });
      }
    }
    for (const order of plan.courseOf?.orders.filter((one) => one.item.kind === 'procedure') ?? []) chargeItem(order, '1', { execution_id: execute(order).id });
    if (hasDispensed) charge('nhi_points', '藥事服務費', FEES.dispense.name, FEES.dispense.price, '1', {}, FEES.dispense.code);

    if (payer === 'nhi') {
      const copay = this.#copay(plan, drugCopay(nhiDrugCost));
      visit.department_code = plan.copay === 'rehab' ? DEPARTMENT.rehab : DEPARTMENT.general;
      visit.identity_code = IDENTITY[plan.severe ? 'severe' : patient.identity];
      visit.benefit_code = BENEFIT;
      visit.copay_code = copay.code;
      if (copay.basic) charge(copay.kind, '部分負擔', '基本部分負擔', String(copay.basic), '1');
      if (copay.drug) charge(copay.kind, '部分負擔', '藥品部分負擔', String(copay.drug), '1');
    }
    if (plan.discount) charge('discount', '減免', '虛構減免', String(plan.discount), '1');

    const due = Number(format(sum(charges))) - (plan.discount ?? 0) - (plan.owe ?? 0);
    if (due > 0) this.#pay(key, 'charge', due, plan.method ?? random.pick(['cash', 'cash', 'card'] as const), date, completed + 30);
    return result;
  }

  /** 還欠款：錢算在欠款的那一次就診。 */
  repay(visit: VisitResult, amount: number, date: string): void {
    this.#pay(visit.key, 'debt', amount, 'cash', date, 10 * 60);
  }

  /** 這次就診刪掉了：收款與調劑留著，其他的都不在。 */
  addDeleted(patient: Person, date: string): void {
    const visit_ref = this.#data.skipId('visits.visit');
    this.#data.skipId('registration.registration');
    const key = { visit_ref, visit_id: null, patient_id: patient.id, payer: 'nhi', visit_date: date };
    const { fever } = this.#codes.items;
    this.#data.add('orders.dispensing', {
      ...key, nth: 1, drug_code: fever.nhiCode, drug_name: fever.name, quantity: fever.total, days: 3, dispensed_on: date, dispensed_time: '10:00', pharmacist_id: this.#codes.staff.pharmacist,
    });
    this.#data.add('billing.payment', { ...key, kind: 'charge', amount: '150', method: 'cash', paid_on: date, paid_time: '10:05', received_by: this.#codes.accounts.counter });
  }

  #copay(plan: VisitPlan, drug: number): { code: string; kind: 'copay' | 'copay_government'; basic: number; drug: number } {
    const kind = plan.copay ?? 'normal';
    if (kind === 'exempt') return { code: '009', kind: 'copay', basic: 0, drug: 0 };
    if (plan.severe) return { code: '001', kind: 'copay', basic: 0, drug: 0 };
    const basic = kind === 'emergency' ? EMERGENCY_COPAY : BASIC_COPAY;
    // 低收入戶與三歲以下由政府代付：金額照記，病人不用付。
    if (plan.patient.identity === 'lowIncome') return { code: '003', kind: 'copay_government', basic, drug };
    if (ageOn(plan.patient.birth, plan.date) < 3) return { code: '902', kind: 'copay_government', basic, drug };
    const code = { normal: drug ? 'D24' : 'D12', emergency: 'D00', referral: 'D30', return: 'D31', rehab: 'D20' }[kind];
    return { code, kind: 'copay', basic, drug };
  }

  #order(key: VisitKey, plans: OrderPlan[], doctor: number): PlacedOrder[] {
    const data = this.#data;
    const items = this.#codes.items as Record<ItemKey, Item>;
    const prescriptions = new Map<string, number>();
    /** 同一次就診的同一種處方箋開在同一張。 */
    const prescribe = (plan: OrderPlan, item: Item): number | null => {
      if (!plan.chronic && plan.dispense !== 'external') return null;
      const kind = plan.chronic ? 'chronic' : 'general';
      const existing = prescriptions.get(kind);
      if (existing) return existing;
      const times = plan.chronic?.times ?? 1;
      const total_days = item.days! * times;
      // 有效期限：一般的是開立日起算 3 天；連續的到最後一次的藥吃完那天（docs/references/prescription-rules.md）。
      const valid_to = addDays(key.visit_date, (plan.chronic ? total_days : 3) - 1);
      const { id } = data.add('orders.prescription', { ...key, kind, times, total_days, valid_to });
      prescriptions.set(kind, id);
      return id;
    };
    return plans.map((plan, index) => {
      const item = items[plan.item];
      const funding = plan.funding ?? (key.payer === 'nhi' && item.nhiCode ? 'nhi' : 'self');
      const prescriptionId = prescribe(plan, item);
      const course_id = plan.course ? data.add('orders.course', { ...key, max_times: plan.course.times, note: '虛構療程' }).id : null;
      const { id } = data.add('orders.order_item', {
        ...key, seq: index + 1, kind: item.kind, funding, local_item_id: item.id, nhi_code: funding === 'nhi' ? item.nhiCode : null, name: item.name, unit: item.unit,
        dose: item.dose ?? null, frequency_code: item.frequency ?? null, days: item.days ?? null, total: item.total, route_code: item.route ?? null,
        body_site: item.route === 'EXT' ? '手臂' : null, note: item.frequency === 'PRN' ? '需要時才吃' : null,
        dispense_by: item.kind === 'drug' ? plan.dispense ?? 'own' : null, prescription_id: prescriptionId, course_id, prescriber_id: doctor,
        controlled_level: item.controlledLevel ?? null, prescriber_license: item.controlledLevel ? this.#codes.licenses.get(doctor)! : null,
      });
      return { id, item, funding, prescriptionId, isExternal: plan.dispense === 'external' };
    });
  }

  #pay(key: VisitKey, kind: 'charge' | 'deposit' | 'debt', amount: number, method: Method, date: string, minutes: number, refund: object = {}): void {
    this.#data.add('billing.payment', {
      ...key, visit_ref: key.visit_id, kind, amount: String(amount), method, paid_on: date, paid_time: clock(minutes), received_by: this.#codes.accounts.counter, ...refund,
    });
  }
}
