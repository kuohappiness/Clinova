import { asDay, type Day } from '@clinova/database';
import type { CodesTables } from './tables.ts';

/** 這一列不收，其他列照常；訊息就是原因。 */
export class RowProblem extends Error {
  override name = 'RowProblem';
}

export type CodeTable = 'codes.diagnosis' | 'codes.nhi_item' | 'codes.institution';
type Value = string | boolean | null | Record<string, string>;

/** 一個代碼的一段期間；兩天都算在內，空白是不知道從哪天、還有效。values 是資料表裡其他的欄位。 */
export interface Segment {
  code: string;
  valid_from: Day | null;
  valid_to: Day | null;
  values: Record<string, Value>;
}

export interface Source {
  /** 檔案的名稱，記在 codes.file。 */
  title: string;
  /** 在哪裡下載（頁面）。 */
  page: string;
  fileKind: CodesTables['codes.file']['kind'];
  table: CodeTable;
  /** 第一列的標題，要一模一樣：少一欄、改名或換版本都先停下來看。 */
  header: readonly string[];
  codeColumn: string;
  /** 檔裡寫的代碼 → 資料表裡存的。 */
  codeOf: (text: string) => string;
  /** 官方的檔平常有幾列（2026-12-27），第一次匯入時拿來看檔案完不完整。 */
  usualRows: number;
  /** 檔裡是不是含以前的每一段。是的話，匯入過的一段不見了就是官方改了它。 */
  complete: boolean;
  /** 資料表裡的哪幾筆是這個檔管的：檔裡沒有的才算「消失」。 */
  owns: Record<string, string>;
  read: (field: (name: string) => string) => Segment;
}

/** 一行文字：官方的名稱有的夾著換行，換成一格空白。 */
const line = (text: string) => text.replace(/\s*[\n\v\f\r\u0085\u2028\u2029]\s*/g, ' ').trim() || null;
const note = (text: string) => (text.trim() ? text : null);

/** 官方用很遠的日期表示沒有期限（民國 999 年、西元 2910 年）。 */
const FAR = '2900';

function day(name: string, text: string, pattern: RegExp, offset: number): Day | null {
  if (!text.trim()) return null;
  const [, year, month, date] = pattern.exec(text.trim()) ?? [];
  const iso = year && `${String(Number(year) + offset).padStart(4, '0')}-${month}-${date}`;
  // 2 月 30 日這種：Date 會自己進位到 3 月，換回來就不一樣。
  const real = iso && !Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso);
  if (!real) throw new RowProblem(`${name}看不懂：${text}`);
  try {
    return asDay(iso);
  } catch {
    throw new RowProblem(`${name}太早或太晚：${text}`);
  }
}
const rocDay = (name: string, text: string) => day(name, text, /^(\d{2,3})(\d{2})(\d{2})$/, 1911);
const westernDay = (name: string, text: string) => day(name, text, /^(\d{4})(\d{2})(\d{2})$/, 0);

function period(from: Day | null, to: Day | null): Pick<Segment, 'valid_from' | 'valid_to'> {
  const valid_to = to && to >= FAR ? null : to;
  if (from && from >= FAR) throw new RowProblem(`起日太晚：${from}`);
  if (from && valid_to && valid_to < from) throw new RowProblem(`迄日早於起日：${from}～${valid_to}`);
  return { valid_from: from, valid_to };
}

function code(text: string, pattern: RegExp): string {
  if (!pattern.test(text)) throw new RowProblem(`代碼的寫法不對：${text || '空白'}`);
  return text;
}

function price(text: string): string | null {
  if (!text.trim()) return null;
  const [, digits] = /^0*(\d+(?:\.\d{1,8})?)$/.exec(text.trim()) ?? [];
  if (!digits) throw new RowProblem(`價格看不懂：${text}`);
  return digits;
}

function names(zh: string, en: string) {
  const found = { name_zh: line(zh), name_en: line(en) };
  if (!found.name_zh && !found.name_en) throw new RowProblem('中英文名稱都空白');
  return found;
}

/** 沒有自己欄位的，原樣留著；空白的不留。 */
const others = (field: (name: string) => string, columns: readonly string[]) => Object.fromEntries(columns.map((name) => [name, field(name)]).filter(([, text]) => text!.trim()));

const asIs = (text: string) => text;
const withoutDot = (text: string) => text.replace('.', '');

const DRUG_OTHERS = ['單複方', '藥商', '製造廠名稱', '藥品分類', '分類分組名稱', '藥品代碼超連結', '給付規定章節連結'] as const;

const diagnosis = (kind: 'icd10cm' | 'icd10pcs', name: string, usualRows: number, pattern: RegExp): Source => ({
  title: `2023 年版 ${name}`,
  page: 'https://data.gov.tw/dataset/177507',
  fileKind: 'diagnosis',
  table: 'codes.diagnosis',
  header: ['2023年版ICD-10-CM/PCS', 'USE', 'ICD-10-CM/PCS英文名稱', 'ICD-10-CM/PCS中文名稱', '狀態', '修訂日期'],
  codeColumn: '2023年版ICD-10-CM/PCS',
  codeOf: withoutDot,
  usualRows,
  complete: false,
  owns: { kind },
  read: (field) => {
    const use = field('USE');
    if (use !== '0' && use !== '1') throw new RowProblem(`USE 不是 0 或 1：${use || '空白'}`);
    return {
      code: withoutDot(code(field('2023年版ICD-10-CM/PCS'), pattern)),
      // 檔裡沒有有效期間。
      valid_from: null,
      valid_to: null,
      values: { kind, ...names(field('ICD-10-CM/PCS中文名稱'), field('ICD-10-CM/PCS英文名稱')), usable: use === '1' },
    };
  },
});

const institution = (level: string, number: string, dataset: number, usualRows: number): Source => ({
  title: `特約醫事機構：${level}`,
  page: `https://data.gov.tw/dataset/${dataset}`,
  fileKind: 'institution',
  table: 'codes.institution',
  header: ['醫事機構代碼', '醫事機構名稱', '醫事機構種類', '電話', '地址', '分區業務組', '特約類別', '服務項目', '診療科別', '終止合約或歇業日期', '固定看診時段', '備註', '縣市別代碼', '合約起日'],
  codeColumn: '醫事機構代碼',
  codeOf: asIs,
  usualRows,
  complete: false,
  owns: { level },
  read: (field) => {
    if (field('特約類別') !== number) throw new RowProblem(`特約類別不是${level}：${field('特約類別') || '空白'}`);
    const name = line(field('醫事機構名稱'));
    if (!name) throw new RowProblem('名稱空白');
    return {
      code: code(field('醫事機構代碼'), /^[0-9A-Z]{10}$/),
      ...period(westernDay('合約起日', field('合約起日')), westernDay('終止合約或歇業日期', field('終止合約或歇業日期'))),
      values: { name, level, phone: line(field('電話')), address: line(field('地址')) },
    };
  },
});

export const SOURCES = {
  drug: {
    title: '健保用藥品項',
    page: 'https://data.gov.tw/dataset/23715',
    fileKind: 'drug',
    table: 'codes.nhi_item',
    header: ['異動', '藥品代號', '藥品英文名稱', '藥品中文名稱', '成分', '規格量', '規格單位', '單複方', '支付價', '有效起日', '有效迄日', '藥商', '製造廠名稱', '劑型', '藥品分類', '分類分組名稱', 'ATC代碼', '給付規定章節', '藥品代碼超連結', '給付規定章節連結'],
    codeColumn: '藥品代號',
    codeOf: asIs,
    usualRows: 225_000,
    complete: true,
    owns: { kind: 'drug' },
    read: (field) => ({
      code: code(field('藥品代號'), /^[0-9A-Z]{10}$/),
      ...period(rocDay('有效起日', field('有效起日')), rocDay('有效迄日', field('有效迄日'))),
      values: {
        kind: 'drug',
        ...names(field('藥品中文名稱'), field('藥品英文名稱')),
        // 藥品有的寫「-」：不是數字，也不是 0。
        price: field('支付價').trim() === '-' ? null : price(field('支付價')),
        ingredient: note(field('成分')),
        strength: line(`${field('規格量').trim()} ${field('規格單位').trim()}`),
        dosage_form: line(field('劑型')),
        atc_code: line(field('ATC代碼')),
        rule_section: note(field('給付規定章節')),
        note: null,
        // 「異動」不留：它標的是最近改過的那一段，不是這一段的內容，留著會讓資料每個月白白變動。
        details: others(field, DRUG_OTHERS),
      },
    }),
  },
  fee: {
    title: '醫療服務給付項目及支付標準',
    page: 'https://data.gov.tw/dataset/174450',
    fileKind: 'fee',
    table: 'codes.nhi_item',
    header: ['診療項目代碼', '健保支付點數', '生效起日', '生效迄日', '英文項目名稱', '中文項目名稱', '備註'],
    codeColumn: '診療項目代碼',
    codeOf: asIs,
    usualRows: 6_300,
    complete: false,
    owns: { kind: 'fee' },
    read: (field) => ({
      code: code(field('診療項目代碼'), /^[^\sa-z]+$/),
      ...period(westernDay('生效起日', field('生效起日')), westernDay('生效迄日', field('生效迄日'))),
      values: {
        kind: 'fee',
        ...names(field('中文項目名稱'), field('英文項目名稱')),
        price: price(field('健保支付點數')),
        ingredient: null, strength: null, dosage_form: null, atc_code: null, rule_section: null,
        note: note(field('備註')),
        details: {},
      },
    }),
  },
  icd10cm: diagnosis('icd10cm', 'ICD-10-CM', 96_800, /^[A-Z]\d[0-9A-Z](?:\.[0-9A-Z]{1,4})?$/),
  icd10pcs: diagnosis('icd10pcs', 'ICD-10-PCS', 78_500, /^[0-9A-Z]{7}$/),
  'medical-center': institution('醫學中心', '1', 39280, 29),
  'regional-hospital': institution('區域醫院', '2', 39281, 86),
  'district-hospital': institution('地區醫院', '3', 39282, 375),
  clinic: institution('診所', '4', 39283, 24_900),
  pharmacy: institution('藥局', '5', 39284, 10_300),
} satisfies Record<string, Source>;

export type SourceName = keyof typeof SOURCES;
