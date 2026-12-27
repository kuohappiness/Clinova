import { expect, test } from 'vitest';
import { generate, TABLE_NAMES } from '../src/index.ts';
import type { TableName } from '../src/index.ts';
import { serialize } from '../src/serialize.ts';
import { problemsIn, REFERENCES } from './rules.ts';
import { SPEC } from './spec.ts';

const data = generate();
type AnyRow = Record<string, unknown> & { imported: boolean; review: Record<string, unknown> | null };
const rowsOf = (table: string) => data.tables[table as TableName] as unknown as AnyRow[];

test('讀得到規格：30 張表，值與必填都有', () => {
  expect(Object.keys(SPEC)).toHaveLength(30);
  expect(SPEC['patients.patient']!.slice(0, 4)).toEqual([
    { column: 'name', type: '一行文字', blank: '只有轉入', values: [] },
    { column: 'name_en', type: '一行文字', blank: '可以', values: [] },
    { column: 'birth_date', type: '日期', blank: '只有轉入', values: [] },
    { column: 'sex', type: '文字', blank: '只有轉入', values: ['male', 'female', 'other'] },
  ]);
  const ids = Object.values(SPEC).flat().filter((field) => field.type === '編號').map((field) => field.column);
  expect(ids.filter((column) => !(column in REFERENCES))).toEqual([]);
});

test('每一列都合規格，也沒有違反規則', () => {
  expect(problemsIn(data.tables, data.options.asOf)).toEqual([]);
});

test.each([
  { seed: 0 }, { patients: 52 }, { seed: 7, patients: 300 }, { seed: 4294967295 }, { patients: 1000 }, { patients: 1000, seed: 5 },
  // 星期天、星期一、閏日、跨年
  { asOf: '2026-12-27' }, { asOf: '2026-12-28' }, { asOf: '2028-02-29' }, { asOf: '2027-01-01', seed: 5 },
])('別的設定也合規格：%o', (options) => {
  const other = generate(options);
  expect(problemsIn(other.tables, other.options.asOf)).toEqual([]);
  if (options.patients) expect(other.tables['patients.patient']).toHaveLength(options.patients);
});

test('同樣的設定結果一樣，換種子就不同', () => {
  expect(serialize(generate())).toBe(serialize(data));
  expect(serialize(generate({ seed: 2 }))).not.toBe(serialize(data));
});

test('規格的每一欄至少有一筆有值，列出來的值每一種都有', () => {
  const missing = Object.entries(SPEC).flatMap(([table, fields]) => fields.flatMap(({ column, values }) => {
    const found = new Set(rowsOf(table).map((row) => row[column]).filter((value) => value !== null));
    return [...(found.size ? [] : [`${table}.${column}`]), ...values.filter((value) => !found.has(value)).map((value) => `${table}.${column} = ${value}`)];
  }));
  expect(missing).toEqual([]);
});

test('只有轉入可以空白的欄位，每一欄都有一筆是空白並標待確認', () => {
  const missing = Object.entries(SPEC).flatMap(([table, fields]) => fields.filter((field) => field.blank === '只有轉入')
    .filter(({ column }) => !rowsOf(table).some((row) => row.imported && row[column] === null && row.review?.[column])).map(({ column }) => `${table}.${column}`));
  expect(missing).toEqual([]);
});

test('表的順序就是寫進資料庫的順序：只連到前面的表，或同一張表前面的列', () => {
  for (const [at, table] of TABLE_NAMES.entries()) {
    for (const { column, type } of SPEC[table]!) {
      const target = type === '編號' ? REFERENCES[column] : '';
      if (!target) continue;
      expect(TABLE_NAMES.indexOf(target), `${table}.${column}`).toBeLessThanOrEqual(at);
      if (target === table) for (const row of rowsOf(table)) expect(Number(row[column] ?? 0)).toBeLessThan(row.id as number);
    }
  }
});

test('代碼都查得到，價格是就診那天有效的那一段', () => {
  const { tables } = data;
  const terms = new Set(tables['codes.term'].map((term) => `${term.kind} ${term.code}`));
  for (const visit of tables['visits.visit'].filter((row) => !row.imported)) {
    for (const [kind, code] of [['department', visit.department_code], ['identity', visit.identity_code], ['copay', visit.copay_code], ['benefit', visit.benefit_code]]) {
      if (code !== null) expect(terms).toContain(`${kind} ${code}`);
    }
  }
  for (const order of tables['orders.order_item']) {
    if (order.frequency_code !== null) expect(terms).toContain(`frequency ${order.frequency_code}`);
    if (order.route_code !== null) expect(terms).toContain(`route ${order.route_code}`);
  }
  // 舊資料也一樣：填得出代碼的，那天要有效。
  const isValid = (row: { valid_from: unknown; valid_to: unknown }, date: unknown) => (row.valid_from === null || row.valid_from! <= date!) && (row.valid_to === null || date! <= row.valid_to!);
  for (const visit of tables['visits.visit']) if (visit.copay_code) expect(tables['codes.term'].some((row) => row.kind === 'copay' && row.code === visit.copay_code && isValid(row, visit.visit_date))).toBe(true);
  for (const order of tables['orders.order_item']) if (order.nhi_code) expect(tables['codes.nhi_item'].some((row) => row.code === order.nhi_code && isValid(row, order.visit_date))).toBe(true);
  for (const { visit_id, code, code_kind } of tables['visits.diagnosis']) {
    const date = tables['visits.visit'].find((row) => row.id === visit_id)!.visit_date;
    if (code_kind) expect(tables['codes.diagnosis'].some((row) => row.kind === code_kind && row.code === code && isValid(row, date))).toBe(true);
  }
  const points = tables['billing.charge'].filter((row) => row.kind === 'nhi_points' && !row.imported);
  expect(points.length).toBeGreaterThan(100);
  for (const charge of points) {
    const date = charge.visit_date as string;
    const price = tables['codes.nhi_item'].filter((row) => row.code === charge.code && (row.valid_from as string) <= date && (row.valid_to === null || date <= (row.valid_to as string)));
    expect(price.map((row) => row.price)).toEqual([charge.unit_price]);
  }
  const usedCodes = tables['visits.diagnosis'].filter((row) => !row.imported).map((row) => row.code);
  const known = tables['codes.diagnosis'].filter((row) => row.kind === 'icd10cm' && row.usable).map((row) => row.code);
  expect(usedCodes.filter((code) => !known.includes(code))).toEqual([]);
});

test('代碼檔的列數對得上', () => {
  const rows = (['codes.diagnosis', 'codes.nhi_item', 'codes.institution', 'codes.term'] as const).flatMap((table) => data.tables[table].map((row) => row.file_id));
  for (const file of data.tables['codes.file']) expect(file.row_count).toBe(rows.filter((id) => id === file.id).length);
});

test('轉入的筆數加得起來', () => {
  const [stopped, finished] = data.tables['imports.run'];
  expect(stopped!.finished_at).toBeNull();
  const counts = Object.values(finished!.counts as Record<string, Record<'read' | 'linked' | 'pending' | 'later' | 'skipped' | 'missing', number>>);
  for (const count of counts) expect(count.linked + count.pending + count.later + count.skipped).toBe(count.read);
  const rows = data.tables['imports.source_row'];
  const total = (key: 'read' | 'missing') => counts.reduce((sum, count) => sum + count[key], 0);
  expect([total('read'), total('missing')]).toEqual([rows.length - 1, 1]);
});

/** 身分證字號的檢查碼，照字母對照表算；和產生程式各寫各的。 */
function hasValidChecksum(id: string): boolean {
  const letters: Record<string, number> = {
    A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34, J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25, S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33,
  };
  const letter = letters[id[0]!]!;
  const total = [...id.slice(1, 9)].reduce((sum, digit, at) => sum + Number(digit) * (8 - at), Math.floor(letter / 10) + (letter % 10) * 9 + Number(id[9]));
  return total % 10 === 0;
}

test('沒有任何一個通過檢查碼的證號', () => {
  // 先確認檢查得出來：任何開頭，最後一碼試十個，剛好一個會對。
  for (const start of ['A1', 'I2', 'O8', 'W9']) expect([...'0123456789'].filter((last) => hasValidChecksum(`${start}0000000${last}`))).toHaveLength(1);
  const text = serialize(generate({ patients: 1000 }));
  const ids = [...text.matchAll(/(?=([A-Z][1289]\d{8}))/g)].map((match) => match[1]!);
  expect(ids.length).toBeGreaterThan(900);
  expect(ids.filter(hasValidChecksum)).toHaveLength(0);
});

test('證號不會剛好重複，只有刻意安排的那兩位一樣', () => {
  const values = generate({ patients: 1000 }).tables['patients.patient_number'].filter((row) => row.kind === 'national_id' || row.kind === 'resident_id').map((row) => row.value);
  expect(values.length - new Set(values).size).toBe(1);
});

test('看得出是虛構的', () => {
  for (const row of [...data.tables['patients.patient'], ...data.tables['accounts.staff']]) if (row.name !== null) expect(row.name).toMatch(/^虛構/);
  for (const row of data.tables['patients.contact']) expect(row.value).toMatch({ phone: /^00-/, address: /^虛構市/, email: /@example\.com$/ }[row.kind as 'phone' | 'address' | 'email']);
});

test.each([
  [{ patients: 10 }, '最少'], [{ patients: 1001 }, '最多'], [{ patients: 60.5 }, '整數'], [{ seed: -1 }, 'seed'], [{ seed: 1.5 }, 'seed'],
  [{ asOf: '2026-02-30' }, 'as-of'], [{ asOf: '2024-12-31' }, 'as-of'], [{ asOf: '今天' }, 'as-of'],
])('設定不對就報錯：%o', (options, message) => {
  expect(() => generate(options)).toThrow(message);
});
