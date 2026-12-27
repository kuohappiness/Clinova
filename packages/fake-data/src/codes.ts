// 人員、帳號與代碼檔。只有診斷碼、手術碼、部分負擔代號與用藥頻率是真的（官方公開或通用的寫法），其他代碼都是編的，以 FK 開頭。
import { createHash } from 'node:crypto';
import { addDays } from './dates.ts';
import type { Dataset, Row, Values } from './dataset.ts';

type ItemKind = 'drug' | 'procedure' | 'material' | 'other';

interface ItemDefinition {
  kind: ItemKind;
  name: string;
  unit: string;
  /** 健保價；沒有就是只能自費。 */
  nhiPrice?: string;
  selfPrice?: number;
  dose?: string;
  frequency?: string;
  route?: string;
  days?: number;
  /** 總量。 */
  total: string;
  controlledLevel?: number;
  procedureCode?: string;
  /** 處置由誰做；沒寫就是看診的醫師。 */
  performer?: 'nurse' | 'therapist';
  disabled?: boolean;
}

/** 院所的品項。用量固定，所以每一種組合的藥費都算得出來（寫在 visit-plans.ts）。 */
const ITEM_DEFINITIONS = {
  fever: { kind: 'drug', name: '虛構退燒錠', unit: '顆', nhiPrice: '1.5', dose: '1', frequency: 'TID', route: 'PO', days: 3, total: '9' },
  cough: { kind: 'drug', name: '虛構止咳錠', unit: '顆', nhiPrice: '2.2', dose: '1', frequency: 'TID', route: 'PO', days: 3, total: '9' },
  syrup: { kind: 'drug', name: '虛構兒童糖漿', unit: '毫升', nhiPrice: '0.35', dose: '2.5', frequency: 'TID', route: 'PO', days: 3, total: '22.5' },
  hundred: { kind: 'drug', name: '虛構腸胃錠', unit: '顆', nhiPrice: '10', dose: '1', frequency: 'BID', route: 'PO', days: 5, total: '10' },
  hundredOne: { kind: 'drug', name: '虛構止瀉錠', unit: '顆', nhiPrice: '10.1', dose: '1', frequency: 'BID', route: 'PO', days: 5, total: '10' },
  allergy: { kind: 'drug', name: '虛構止癢錠', unit: '顆', nhiPrice: '9.5', dose: '1', frequency: 'QD', route: 'PO', days: 7, total: '7' },
  ointment: { kind: 'drug', name: '虛構藥膏', unit: '條', nhiPrice: '68', dose: '1', frequency: 'BID', route: 'EXT', days: 7, total: '1' },
  costly: { kind: 'drug', name: '虛構高價膠囊', unit: '顆', nhiPrice: '62.25', dose: '1', frequency: 'BID', route: 'PO', days: 14, total: '28' },
  pressure: { kind: 'drug', name: '虛構降壓錠', unit: '顆', nhiPrice: '3.65', dose: '1', frequency: 'QD', route: 'PO', days: 28, total: '28' },
  sugar: { kind: 'drug', name: '虛構降糖錠', unit: '顆', nhiPrice: '2.1', dose: '1', frequency: 'BID', route: 'PO', days: 28, total: '56' },
  sleep: { kind: 'drug', name: '虛構助眠錠', unit: '顆', nhiPrice: '2.5', dose: '1', frequency: 'HS', route: 'PO', days: 7, total: '7', controlledLevel: 4 },
  pain: { kind: 'drug', name: '虛構強效止痛錠', unit: '顆', nhiPrice: '12.4', dose: '1', frequency: 'PRN', route: 'PO', days: 3, total: '6', controlledLevel: 3 },
  vitamin: { kind: 'drug', name: '虛構綜合維他命', unit: '顆', selfPrice: 10, dose: '1', frequency: 'QD', route: 'PO', days: 30, total: '30' },
  retired: { kind: 'drug', name: '虛構停用錠', unit: '顆', nhiPrice: '5', dose: '1', frequency: 'QD', route: 'PO', days: 7, total: '7', disabled: true },
  dressing: { kind: 'procedure', name: '虛構傷口換藥', unit: '次', nhiPrice: '55', total: '1', performer: 'nurse' },
  physio: { kind: 'procedure', name: '虛構物理治療', unit: '次', nhiPrice: '200', total: '1', performer: 'therapist' },
  excision: { kind: 'procedure', name: '虛構皮膚小手術', unit: '次', nhiPrice: '1200', total: '1', procedureCode: '0HBGXZZ' },
  suture: { kind: 'material', name: '虛構縫線', unit: '包', nhiPrice: '80.5', total: '1' },
  laser: { kind: 'procedure', name: '虛構雷射', unit: '次', selfPrice: 3000, total: '1' },
  patch: { kind: 'material', name: '虛構敷料', unit: '片', selfPrice: 150, total: '2' },
  certificate: { kind: 'other', name: '虛構診斷證明書', unit: '份', selfPrice: 100, total: '1' },
} as const satisfies Record<string, ItemDefinition>;

export type ItemKey = keyof typeof ITEM_DEFINITIONS;

export interface Item extends ItemDefinition {
  id: number;
  nhiCode: string | null;
  selfCode: string;
}

/** 降壓錠在這一天調價：之前 3.9，之後 3.65。 */
export const PRICE_CHANGE_DAYS_AGO = 60;
const OLD_PRICE = '3.9';

const DIAGNOSES = {
  cold: ['J069', '急性上呼吸道感染', 'Acute upper respiratory infection, unspecified'],
  gastritis: ['K529', '非感染性胃腸炎', 'Noninfective gastroenteritis and colitis, unspecified'],
  dermatitis: ['L309', '皮膚炎', 'Dermatitis, unspecified'],
  hypertension: ['I10', '原發性高血壓', 'Essential (primary) hypertension'],
  diabetes: ['E119', '第二型糖尿病，無併發症', 'Type 2 diabetes mellitus without complications'],
  insomnia: ['G4700', '失眠症', 'Insomnia, unspecified'],
  backPain: ['M5450', '下背痛', 'Low back pain, unspecified'],
  wound: ['L089', '皮膚局部感染', 'Local infection of the skin and subcutaneous tissue, unspecified'],
  severe: ['C50919', '乳房惡性腫瘤', 'Malignant neoplasm of unspecified site of unspecified female breast'],
} as const;
export type DiagnosisKey = keyof typeof DIAGNOSES;

/** 就醫科別、身分、給付類別的代碼是編的。 */
export const DEPARTMENT = { general: 'FK01', rehab: 'FK02' } as const;
export const IDENTITY = { normal: 'FK10', lowIncome: 'FK11', nearPoor: 'FK12', disabled: 'FK13', severe: 'FK14' } as const;
export type IdentityKey = keyof typeof IDENTITY;
export const IDENTITY_NAMES: Record<IdentityKey, string> = { normal: '一般', lowIncome: '低收入戶', nearPoor: '中低收入戶', disabled: '身心障礙', severe: '重大傷病' };
export const BENEFIT = 'FK20';
export const HOSPITAL = 'FK90000001';
export const FEES = {
  consult: { code: 'FKF001', name: '虛構診察費', price: '360' },
  dispense: { code: 'FKF002', name: '虛構藥事服務費', price: '35' },
} as const;

const COPAY_NAMES: Record<string, string> = {
  '001': '重大傷病',
  '003': '合於社會救助法規定之低收入戶之保險對象',
  '009': '其他規定免部分負擔者',
  '902': '三歲以下兒童就醫',
  D00: '基層院所；急診',
  D12: '基層院所；一般門診',
  D20: '基層院所；一般門診加復健',
  D24: '基層院所；一般門診加藥品或復健',
  D30: '基層院所；轉診、藥品或復健',
  D31: '基層院所；轉診就醫一個月內未逾四次之回診',
};

const FILE_KINDS = ['diagnosis', 'drug', 'fee', 'institution', 'term', 'legacy'] as const;
type FileKind = (typeof FILE_KINDS)[number];

export interface Codes {
  staff: { doctors: number[]; pharmacist: number; nurse: number; therapist: number };
  accounts: { system: number; counter: number };
  licenses: Map<number, string>;
  items: Record<ItemKey, Item>;
  diagnoses: Record<DiagnosisKey, { code: string; name: string }>;
  /** 某一天有效的健保價。 */
  nhiPrice: (item: Item, date: string) => string;
}

export function addCodes(data: Dataset, asOf: string, nationalId: (sex: 'male' | 'female') => string): Codes {
  const staff = (name: string, role: string, sex: 'male' | 'female', more: Values<'accounts.staff'> = {}) =>
    data.add('accounts.staff', { name, role, national_id: nationalId(sex), start_date: '2020-01-01', ...more }).id;
  const doctors = [
    staff('虛構醫師甲', 'doctor', 'male', { controlled_license: 'FK-LICENSE-01' }),
    staff('虛構醫師乙', 'doctor', 'female', { controlled_license: 'FK-LICENSE-02' }),
  ];
  const people = {
    doctors,
    pharmacist: staff('虛構藥師丙', 'pharmacist', 'female'),
    nurse: staff('虛構護理師丁', 'nurse', 'female'),
    therapist: staff('虛構治療師戊', 'therapist', 'male'),
  };
  staff('虛構櫃台己', 'other', 'female', { end_date: addDays(asOf, -200) });

  const account = (login_name: string, more: Values<'accounts.account'> = {}) => data.add('accounts.account', { login_name, is_system: false, ...more }).id;
  const system = account('fake-import', { is_system: true });
  doctors.forEach((staff_id, index) => account(`fake-doctor-${index + 1}`, { staff_id }));
  const counter = account('fake-counter');
  account('fake-left', { disabled_at: `${addDays(asOf, -200)}T18:00:00+08:00` });

  const files = Object.fromEntries(FILE_KINDS.map((kind) => {
    const title = `虛構代碼檔 ${kind}`;
    return [kind, data.add('codes.file', { kind, title, file_date: '2024-01-01', sha256: createHash('sha256').update(title).digest('hex'), row_count: 0 })];
  })) as unknown as Record<FileKind, Row<'codes.file'>>;
  const file = (kind: FileKind) => {
    files[kind].row_count = (files[kind].row_count as number) + 1;
    return { file_id: files[kind].id };
  };

  const diagnosis = (kind: string, code: string, name_zh: string | null, name_en: string | null, more: Values<'codes.diagnosis'> = {}) =>
    data.add('codes.diagnosis', { ...file('diagnosis'), kind, code, name_zh, name_en, usable: true, valid_from: '2023-01-01', ...more });
  for (const [code, zh, en] of Object.values(DIAGNOSES)) diagnosis('icd10cm', code, zh, en);
  diagnosis('icd10cm', 'J06', '急性上呼吸道感染（分類）', null, { usable: false });
  diagnosis('icd10pcs', ITEM_DEFINITIONS.excision.procedureCode, null, 'Excision of Left Hand Skin, External Approach');
  diagnosis('icd9cm', '4019', '原發性高血壓', 'Unspecified essential hypertension', { valid_from: null, valid_to: '2015-12-31' });
  diagnosis('icd9pcs', '863', null, 'Other local excision or destruction of lesion or tissue of skin', { usable: null, valid_from: null, valid_to: '2015-12-31' });

  const nhiCodes = {} as Record<ItemKey, string | null>;
  Object.entries(ITEM_DEFINITIONS as Record<string, ItemDefinition>).forEach(([key, item], index) => {
    const number = String(index + 1).padStart(3, '0');
    const kind = item.kind === 'procedure' ? 'fee' : item.kind;
    const code = item.nhiPrice ? `FK${kind[0]!.toUpperCase()}${number}` : null;
    nhiCodes[key as ItemKey] = code;
    if (!code || !item.nhiPrice) return;
    const drug = item.kind === 'drug'
      ? { ingredient: `虛構成分 ${number}`, strength: `100 毫克／${item.unit}`, dosage_form: '虛構劑型', atc_code: `FK${number}`, rule_section: '虛構章節 1.1' }
      : {};
    const base = { kind, code, name_zh: item.name, name_en: `Fake item ${number}`, details: { 虛構欄位: number }, ...drug };
    const source = item.kind === 'procedure' ? 'fee' : 'drug';
    if (key === 'pressure') {
      const changed = addDays(asOf, -PRICE_CHANGE_DAYS_AGO);
      data.add('codes.nhi_item', { ...file('legacy'), ...base, price: OLD_PRICE, note: '虛構備註：調價前', valid_from: '2020-01-01', valid_to: addDays(changed, -1) });
      data.add('codes.nhi_item', { ...file(source), ...base, price: item.nhiPrice, valid_from: changed });
    } else {
      data.add('codes.nhi_item', { ...file(source), ...base, price: item.nhiPrice, valid_from: '2020-01-01' });
    }
  });
  for (const { code, name, price } of Object.values(FEES)) data.add('codes.nhi_item', { ...file('fee'), kind: 'fee', code, name_zh: name, price, details: {}, valid_from: '2020-01-01' });

  const institution = (code: string, name: string, level: string, more: Values<'codes.institution'> = {}) =>
    data.add('codes.institution', { ...file('institution'), code, name, level, phone: '00-0000-0000', address: '虛構市範例路 1 號', valid_from: '2020-01-01', ...more });
  institution(HOSPITAL, '虛構地區醫院', '地區醫院');
  institution('FK90000002', '虛構藥局', '藥局');
  institution('FK90000003', '虛構歇業診所', '診所', { valid_to: '2023-12-31' });

  const term = (kind: string, code: string, name: string, more: Values<'codes.term'> = {}) => data.add('codes.term', { ...file('term'), kind, code, name, valid_from: '2020-01-01', ...more });
  for (const [code, name, times] of [['QD', '每天一次', '1'], ['BID', '每天兩次', '2'], ['TID', '每天三次', '3'], ['HS', '睡前', '1'], ['PRN', '需要時', null]] as const) {
    term('frequency', code, name, { times_per_day: times });
  }
  term('route', 'PO', '口服');
  term('route', 'EXT', '外用');
  term('route', 'FKOLD', '虛構停用途徑', { valid_to: '2023-12-31' });
  term('department', DEPARTMENT.general, '虛構一般科');
  term('department', DEPARTMENT.rehab, '虛構復健科');
  for (const [code, name] of Object.entries(COPAY_NAMES)) term('copay', code, name);
  term('benefit', BENEFIT, '虛構給付類別');
  for (const key of Object.keys(IDENTITY) as IdentityKey[]) term('identity', IDENTITY[key], IDENTITY_NAMES[key]);

  const items = Object.fromEntries(Object.entries(ITEM_DEFINITIONS as Record<string, ItemDefinition>).map(([key, item], index) => {
    const selfCode = `FK-${String(index + 1).padStart(2, '0')}`;
    const nhiCode = nhiCodes[key as ItemKey];
    const { id } = data.add('codes.local_item', {
      kind: item.kind, short_code: selfCode, name: item.name, unit: item.unit, controlled_level: item.controlledLevel ?? null, nhi_code: nhiCode,
      self_price: item.selfPrice === undefined ? null : String(item.selfPrice), default_dose: item.dose ?? null, default_frequency: item.frequency ?? null,
      default_route: item.route ?? null, default_body_site: key === 'ointment' ? '手臂' : null, default_days: item.days ?? null,
      indication: item.kind === 'drug' ? '虛構適應症' : null, caution: item.kind === 'drug' ? '虛構注意事項\n第二行' : null,
      disabled_at: item.disabled ? `${addDays(asOf, -300)}T12:00:00+08:00` : null,
    });
    return [key, { ...item, id, nhiCode, selfCode }];
  })) as unknown as Record<ItemKey, Item>;

  const prices = data.tables['codes.nhi_item'];
  return {
    staff: people,
    accounts: { system, counter },
    licenses: new Map([[doctors[0]!, 'FK-LICENSE-01'], [doctors[1]!, 'FK-LICENSE-02']]),
    items,
    diagnoses: Object.fromEntries(Object.entries(DIAGNOSES).map(([key, [code, name]]) => [key, { code, name }])) as Codes['diagnoses'],
    nhiPrice: (item, date) => {
      const row = prices.find((price) => price.code === item.nhiCode && (price.valid_from as string) <= date && (price.valid_to === null || date <= (price.valid_to as string)));
      if (!row) throw new Error(`${item.name} 在 ${date} 沒有健保價`);
      return row.price as string;
    },
  };
}
