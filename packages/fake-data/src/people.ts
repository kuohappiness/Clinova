import { IDENTITY, IDENTITY_NAMES } from './codes.ts';
import type { IdentityKey } from './codes.ts';
import { addDays } from './dates.ts';
import type { Dataset, Values } from './dataset.ts';
import type { Random } from './random.ts';

export type Sex = 'male' | 'female';

export interface Person {
  id: number;
  birth: string;
  identity: IdentityKey;
  /** 固定的掛號費；沒有就照一般收費。 */
  registrationFee: number | undefined;
}

/** 字母對應的兩位數從 10 起，依序排。 */
const ID_LETTERS = 'ABCDEFGHJKLMNPQRSTUVXYWZIO';

/**
 * 發虛構的身分證號（性別碼 1、2）與居留證號（8、9）：流水號不重複，檢查碼一律錯。
 * 先算出正確的檢查碼再加 1～9，所以不可能剛好對。
 */
export class IdNumbers {
  #random: Random;
  #serial = 0;

  constructor(random: Random) {
    this.#random = random;
  }

  next(sex: Sex, foreign = false): string {
    this.#serial += 1;
    const letter = this.#random.int(0, ID_LETTERS.length - 1);
    const body = `${(foreign ? 8 : 1) + (sex === 'female' ? 1 : 0)}${String(this.#serial).padStart(7, '0')}`;
    const digits = [Math.floor(letter / 10) + 1, letter % 10, ...[...body].map(Number)];
    const total = digits.reduce((sum, digit, at) => sum + digit * [1, 9, 8, 7, 6, 5, 4, 3, 2, 1][at]!, 0);
    const wrong = (10 - (total % 10) + this.#random.int(1, 9)) % 10;
    return `${ID_LETTERS[letter]}${body}${wrong}`;
  }
}

const NAME_FIRST = [...'甲乙丙丁戊己庚辛壬癸'];
const NAME_LAST = [...'子丑寅卯辰巳午未申酉戌亥'];

export interface PersonOptions {
  name?: string;
  sex?: Sex;
  /** 資料的今天幾歲。 */
  age?: number;
  identity?: IdentityKey;
  registrationFee?: number;
  foreign?: boolean;
  /** 不另外產生身分證號。 */
  withoutId?: boolean;
  more?: Values<'patients.patient'>;
}

export class People {
  #data: Dataset;
  #random: Random;
  #ids: IdNumbers;
  #asOf: string;
  #chart = 1000;

  constructor(data: Dataset, random: Random, ids: IdNumbers, asOf: string) {
    this.#data = data;
    this.#random = random;
    this.#ids = ids;
    this.#asOf = asOf;
  }

  nextChart(): string {
    this.#chart += 1;
    return String(this.#chart);
  }

  add(options: PersonOptions = {}): Person {
    const random = this.#random;
    const sex = options.sex ?? random.pick(['male', 'female'] as const);
    const age = options.age ?? random.int(5, 90);
    // 剛過生日到快要過下一次生日之間，整批資料的那一天剛好是這個歲數。
    const year = Number(this.#asOf.slice(0, 4)) - age;
    const birth = addDays(`${year}-${this.#asOf.slice(5) === '02-29' ? '02-28' : this.#asOf.slice(5)}`, -random.int(0, 360));
    const identity = options.identity ?? 'normal';
    const { id } = this.#data.add('patients.patient', {
      name: options.name ?? `虛構${random.pick(NAME_FIRST)}${random.pick(NAME_LAST)}`,
      birth_date: birth, sex, registration_fee: options.registrationFee === undefined ? null : String(options.registrationFee), ...options.more,
    });
    this.#data.add('patients.patient_number', { patient_id: id, kind: 'chart', value: this.nextChart() });
    if (!options.withoutId) {
      this.#data.add('patients.patient_number', { patient_id: id, kind: options.foreign ? 'resident_id' : 'national_id', value: this.#ids.next(sex, options.foreign) });
    }
    this.#data.add('patients.contact', { patient_id: id, kind: 'phone', value: `00-0000-${String(id).padStart(4, '0')}`, seq: 1 });
    this.#data.add('patients.contact', { patient_id: id, kind: 'address', value: `虛構市範例路 ${random.int(1, 300)} 號`, zip: '000', seq: 1 });
    if (identity !== 'normal') {
      this.#data.add('patients.special_status', {
        patient_id: id, kind: '健保身分', code: IDENTITY[identity], name: IDENTITY_NAMES[identity], valid_from: addDays(this.#asOf, -400), valid_to: addDays(this.#asOf, 330),
      });
    }
    return { id, birth, identity, registrationFee: options.registrationFee };
  }
}
