// 規格的規則：docs/tasks/database-tables.md〈型別與寫法〉、每張表的「資料庫另外擋」和第 2、3 段的「程式另外擋」。
// 只看資料，不用產生程式的任何東西；回傳違反的地方。
import type { Row, TableName, Tables } from '../src/index.ts';
import { SPEC } from './spec.ts';

type AnyRow = Record<string, unknown> & { id: number; imported: boolean; review: Record<string, { raw?: unknown; reason?: string; resolved_at?: string }> | null };

const LINE = (value: unknown) => typeof value === 'string' && /^[^\s\u3000](?:[^\n\r]*[^\s\u3000])?$/u.test(value);
const isRealDate = (value: string) => new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const DATE = (value: unknown) => typeof value === 'string' && /^(?:1[89]|2\d)\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(value) && value >= '1850-01-01' && isRealDate(value);
const TYPES: Record<string, (value: unknown) => boolean> = {
  一行文字: LINE,
  多行文字: (value) => typeof value === 'string' && value.trim() !== '',
  文字: (value) => typeof value === 'string',
  數字: (value) => typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.\d{0,7}[1-9])?$/.test(value),
  整數: (value) => Number.isSafeInteger(value) && (value as number) >= 0,
  編號: (value) => Number.isSafeInteger(value) && (value as number) > 0,
  '是／否': (value) => typeof value === 'boolean',
  日期: DATE,
  時間: (value) => typeof value === 'string' && DATE(value.slice(0, 10)) && /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\+08:00$/.test(value.slice(10)),
  時刻: (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value),
  JSON: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
};

/** 編號的欄位連到哪一張表。空字串是刻意不檢查的：就診刪掉後還在的編號，和對照表裡另外檢查的。 */
export const REFERENCES: Record<string, TableName | ''> = {
  staff_id: 'accounts.staff', doctor_id: 'accounts.staff', prescriber_id: 'accounts.staff', pharmacist_id: 'accounts.staff', owner_id: 'accounts.staff',
  decided_by: 'accounts.account', received_by: 'accounts.account', refunded_by: 'accounts.account',
  file_id: 'codes.file', local_item_id: 'codes.local_item', source_row_id: 'imports.source_row', last_run_id: 'imports.run', target_id: '',
  patient_id: 'patients.patient', merged_into: 'patients.patient', patient_a: 'patients.patient', patient_b: 'patients.patient',
  registration_id: 'registration.registration', visit_id: 'visits.visit', visit_ref: '',
  course_id: 'orders.course', prescription_id: 'orders.prescription', order_item_id: 'orders.order_item', set_id: 'orders.item_set',
  execution_id: 'orders.execution', dispensing_id: 'orders.dispensing',
};

export function problemsIn(tables: Tables, asOf: string): string[] {
  const problems: string[] = [];
  const rowsOf = (table: string) => tables[table as TableName] as unknown as AnyRow[];
  const report = (table: string, row: { id: number }, what: string) => problems.push(`${table} 第 ${row.id} 筆：${what}`);
  /** 每一列都要成立。 */
  const every = <T extends TableName>(table: T, what: string, holds: (row: Row<T>) => boolean) => {
    for (const row of tables[table] as Row<T>[]) if (!holds(row)) report(table, row, what);
  };
  /** key 相同的不能有兩列；回傳 null 的不算。 */
  const unique = <T extends TableName>(table: T, what: string, key: (row: Row<T>) => unknown[] | null) => {
    const seen = new Set<string>();
    every(table, what, (row) => {
      const parts = key(row);
      if (!parts) return true;
      const text = JSON.stringify(parts);
      return !seen.has(text) && Boolean(seen.add(text));
    });
  };
  const inOrder = (from: unknown, to: unknown) => from === null || to === null || (from as string) <= (to as string);
  const marked = (row: AnyRow, column: string) => row.imported && Boolean(row.review?.[column]) && !row.review![column]!.resolved_at;
  const byId = Object.fromEntries(Object.keys(SPEC).map((table) => [table, new Map(rowsOf(table).map((row) => [row.id, row]))])) as Record<string, Map<number, AnyRow>>;
  const find = (table: TableName, id: unknown) => byId[table]!.get(id as number);

  // 欄位、型別、必填、列出來的值、連結
  if (JSON.stringify(Object.keys(tables).sort()) !== JSON.stringify(Object.keys(SPEC).sort())) problems.push('表的名稱和規格不一樣');
  for (const [table, fields] of Object.entries(SPEC)) {
    const columns = ['id', 'imported', 'review', ...fields.map((field) => field.column)].sort().join();
    unique(table as TableName, '編號重複', (row) => [row.id]);
    for (const row of rowsOf(table)) {
      if (Object.keys(row).sort().join() !== columns) report(table, row, '欄位和規格不一樣');
      for (const { column, type, blank, values } of fields) {
        const value = row[column];
        if (value === null) {
          if (blank === '不行' || (blank === '只有轉入' && !marked(row, column))) report(table, row, `缺了必填的 ${column}`);
          continue;
        }
        if (!TYPES[type]?.(value)) report(table, row, `${column} 不合「${type}」`);
        if (values.length && !values.includes(value as string)) report(table, row, `${column} 不是規格列的值`);
        const target = type === '編號' ? REFERENCES[column] : '';
        if (target && !byId[target]!.has(value as number)) report(table, row, `${column} 找不到對象`);
      }
      for (const [column, mark] of Object.entries(row.review ?? {})) {
        if (!fields.some((field) => field.column === column) || mark.raw === undefined || !mark.reason) report(table, row, `待確認寫得不對：${column}`);
      }
    }
  }
  if (problems.length) return problems; // 欄位都不對了，下面的規則沒有意義。

  // 每張表都一樣的四欄：病人、健保或純自費、日期和那次就診一樣
  for (const [table, fields] of Object.entries(SPEC)) {
    if (!fields.some((field) => field.column === 'visit_id') || !fields.some((field) => field.column === 'payer')) continue;
    for (const row of rowsOf(table)) {
      const visit = find('visits.visit', row.visit_id);
      if (visit && ['patient_id', 'payer', 'visit_date'].some((column) => row[column] !== visit[column])) report(table, row, '和那次就診的病人、健保或純自費、日期不一樣');
      if ('visit_ref' in row && row.visit_id !== null && row.visit_ref !== row.visit_id) report(table, row, 'visit_ref 和 visit_id 不一樣');
    }
  }

  // 帳號
  every('accounts.staff', '離職早於到職', (row) => inOrder(row.start_date, row.end_date));
  unique('accounts.account', '登入名稱重複', (row) => [String(row.login_name).toLowerCase()]);

  // 代碼檔
  unique('codes.file', '同一種、同一個指紋的檔', (row) => [row.kind, row.sha256]);
  every('codes.file', '指紋的格式不對', (row) => /^[0-9a-f]{64}$/.test(row.sha256 as string));
  const periods = <T extends 'codes.diagnosis' | 'codes.nhi_item' | 'codes.institution' | 'codes.term'>(table: T, key: (row: Row<T>) => unknown[]) => {
    type Period = Row<T> & { valid_from: string | null; valid_to: string | null };
    const rows = tables[table] as unknown as Period[];
    every(table, '結束早於開始', (row) => inOrder((row as Period).valid_from, (row as Period).valid_to));
    rows.forEach((row, index) => {
      const overlaps = rows.slice(0, index).some((other) => JSON.stringify(key(other)) === JSON.stringify(key(row))
        && (row.valid_from ?? '') <= (other.valid_to ?? '9') && (other.valid_from ?? '') <= (row.valid_to ?? '9'));
      if (overlaps) report(table, row, '有效期間重疊');
    });
  };
  periods('codes.diagnosis', (row) => [row.kind, row.code]);
  periods('codes.nhi_item', (row) => [row.code]);
  periods('codes.institution', (row) => [row.code]);
  periods('codes.term', (row) => [row.kind, row.code]);
  every('codes.diagnosis', '代碼有小寫、空格或小數點', (row) => !/[a-z .]/.test(row.code as string));
  every('codes.diagnosis', '中英文名稱都沒有', (row) => row.name_zh !== null || row.name_en !== null);
  every('codes.nhi_item', '中英文名稱都沒有', (row) => row.name_zh !== null || row.name_en !== null);
  every('codes.nhi_item', '健保代碼要大寫', (row) => row.code === String(row.code).toUpperCase());
  every('codes.term', '不是頻率卻有一天幾次', (row) => row.kind === 'frequency' || row.times_per_day === null);
  unique('codes.local_item', '使用中的簡稱重複', (row) => (row.imported || row.disabled_at !== null ? null : [row.short_code]));
  every('codes.local_item', '管制級別不是 1 到 4', (row) => row.controlled_level === null || [1, 2, 3, 4].includes(row.controlled_level as number));
  every('codes.local_item', '天數是 0', (row) => row.default_days !== 0);

  // 病人
  every('patients.patient', '生日在未來', (row) => inOrder(row.birth_date, asOf));
  every('patients.patient', '合併的對象與時間只有一個', (row) => (row.merged_into === null) === (row.merged_at === null));
  every('patients.patient', '合併繞成一圈', (row) => {
    let next = row.merged_into;
    for (let steps = 0; next !== null; steps++) {
      if (next === row.id || steps > 100) return false;
      next = find('patients.patient', next)!.merged_into as number | null;
    }
    return true;
  });
  unique('patients.patient_number', '病歷號重複', (row) => (row.kind === 'chart' ? [row.value] : null));
  unique('patients.patient_number', '兩個現在用的病歷號', (row) => (row.kind === 'chart' && row.ended_on === null ? [row.patient_id] : null));
  every('patients.patient_number', '證件號碼有小寫', (row) => row.kind === 'chart' || row.value === String(row.value).toUpperCase());
  unique('patients.contact', '聯絡方式的順序重複', (row) => [row.patient_id, row.kind, row.seq]);
  every('patients.special_status', '結束早於開始', (row) => inOrder(row.valid_from, row.valid_to));
  unique('patients.same_person_check', '同一對列兩次', (row) => [row.patient_a, row.patient_b]);
  every('patients.same_person_check', '編號小的要放第一位', (row) => (row.patient_a as number) < (row.patient_b as number));
  every('patients.same_person_check', '結果、時間、帳號沒有一起填', (row) => new Set([row.result, row.decided_at, row.decided_by].map((value) => value === null)).size === 1);

  // 轉入
  unique('imports.source_row', '同一列來源列兩次', (row) => [row.source, row.source_table, row.source_key]);
  every('imports.source_row', '沒有轉好卻沒寫原因', (row) => row.state === 'linked' || row.reason !== null);
  unique('imports.link', '來源的同一部分對到兩筆', (row) => [row.source_row_id, row.target_table, row.part]);
  const links = tables['imports.link'];
  every('imports.source_row', '轉好了卻沒有對照，或沒轉好卻有', (row) => (row.state === 'linked') === links.some((link) => link.source_row_id === row.id));
  every('imports.link', '對照的那一筆在不在，和狀態不合', (row) => Boolean(byId[row.target_table as string]?.has(row.target_id as number)) === ['ok', 'conflict'].includes(row.state as string));
  for (const link of links) {
    const row = byId[link.target_table as string]?.get(link.target_id as number);
    const source = find('imports.source_row', link.source_row_id)!;
    const raw = source.raw as Record<string, unknown>;
    const rawOf = (column: string) => raw[link.part ? `${link.part}.${column}` : column];
    if (!link.base) report('imports.link', link, '沒有上次轉入的內容');
    if (!row || !link.base) continue;
    for (const [column, mark] of Object.entries(row.review ?? {})) {
      if (rawOf(column) !== mark.raw) report('imports.link', link, `待確認的原文和來源不一樣：${column}`);
      if ((link.base as Record<string, unknown>)[column] === row[column] && mark.resolved_at) report('imports.link', link, `補正過的 ${column} 和上次轉入的一樣`);
    }
    const changed = SPEC[link.target_table as string]!.map((field) => field.column)
      .filter((column) => ((link.base as Record<string, unknown>)[column] ?? null) !== row[column] && !row.review?.[column]?.resolved_at);
    if ((link.state === 'conflict') !== changed.length > 0) report('imports.link', link, '兩邊都改過的標記，和內容對不上');
    if (link.state === 'conflict' && changed.some((column) => rawOf(column) === (link.base as Record<string, unknown>)[column])) report('imports.link', link, '標了兩邊都改過，來源卻沒有改');
  }
  every('patients.patient', '補正的時間早於轉入', (row) => {
    const source = links.find((link) => link.target_table === 'patients.patient' && link.target_id === row.id)?.source_row_id;
    const finished = source ? (find('imports.run', find('imports.source_row', source)!.last_run_id)!.finished_at as string | null) : null;
    return !finished || Object.values(row.review ?? {}).every((mark) => !mark.resolved_at || mark.resolved_at > finished);
  });
  every('imports.source_row', '還有沒轉完的欄位，原始內容裡卻沒有', (row) => Object.keys(row.unresolved ?? {}).every((column) => column in (row.raw as object)));
  every('imports.source_row', '最後讀到的那一輪不對', (row) => (find('imports.run', row.last_run_id)!.finished_at === null) === (row.missing_since !== null));
  const linkedTo = new Set(links.map((link) => `${link.target_table} ${link.target_id}`));
  for (const table of Object.keys(SPEC)) for (const row of rowsOf(table)) if (row.imported !== linkedTo.has(`${table} ${row.id}`)) report(table, row, '轉入的沒有對照，或不是轉入的卻有');

  // 掛號與就診
  unique('registration.status', '病人狀態重複', (row) => [row.code]);
  every('registration.registration', '沒有這種病人狀態', (row) => tables['registration.status'].some((status) => status.code === row.status));
  unique('registration.registration', '同一診的序號重複', (row) => (row.imported || row.queue_no === null ? null : [row.visit_date, row.session, row.room, row.queue_no]));
  unique('visits.visit', '同一次掛號有兩筆就診', (row) => [row.registration_id]);
  const visitOf = new Set(tables['visits.visit'].map((visit) => visit.registration_id));
  every('registration.registration', '掛號沒有就診', (row) => visitOf.has(row.id));
  const registrationOf = (row: Row<'visits.visit'>) => find('registration.registration', row.registration_id)!;
  every('visits.visit', '和掛號的病人、健保或純自費、日期不一樣', (row) => (['patient_id', 'payer', 'visit_date'] as const).every((column) => row[column] === registrationOf(row)[column]));
  every('visits.visit', '完診早於開始', (row) => inOrder(row.started_at, row.completed_at));
  every('visits.visit', '開始看了卻沒有醫師', (row) => row.doctor_id !== null || (row.started_at === null && row.completed_at === null) || marked(row as unknown as AnyRow, 'doctor_id'));
  every('visits.visit', '完診時間和掛號的狀態不合', (row) => (row.completed_at !== null) === (registrationOf(row).status === 'done'));
  every('visits.visit', '時間和看診日期不是同一天', (row) => [row.started_at, row.completed_at].every((time) => time === null || String(time).startsWith(row.visit_date as string)));
  every('visits.visit', '看診早於出生', (row) => inOrder(find('patients.patient', row.patient_id)!.birth_date, row.visit_date));
  every('visits.visit', '看過的就診在未來', (row) => row.started_at === null || inOrder(row.visit_date, asOf));
  every('visits.visit', '純自費卻有健保的欄位', (row) => row.payer === 'nhi' || [row.department_code, row.identity_code, row.copay_code, row.benefit_code].every((value) => value === null));
  for (const [column, min, max] of [['weight_kg', 0, 700], ['height_cm', 0, 300], ['temperature_c', 20, 50], ['systolic', 1, 400], ['diastolic', 1, 400], ['pulse', 1, 400]] as const) {
    every('visits.visit', `${column} 超出範圍`, (row) => row[column] === null || (Number(row[column]) >= min && Number(row[column]) <= max));
  }
  unique('visits.diagnosis', '診斷的順序重複', (row) => [row.visit_id, row.seq]);
  every('visits.diagnosis', '有代碼卻沒寫哪一種', (row) => row.code === null || row.code_kind !== null || row.imported);

  // 處方與處置
  every('orders.order_item', '純自費放了健保項目', (row) => row.payer === 'nhi' || row.funding !== 'nhi');
  every('orders.order_item', '不是藥品卻有調劑方式', (row) => row.kind === 'drug' || row.dispense_by === null || row.imported);
  every('orders.order_item', '交付卻沒有處方箋', (row) => row.dispense_by !== 'external' || row.prescription_id !== null || row.imported);
  every('orders.order_item', '處方箋不是同一次就診開的', (row) => row.prescription_id === null || find('orders.prescription', row.prescription_id)!.visit_id === row.visit_id);
  every('orders.order_item', '療程是別的病人的，或開在這一項之後', (row) => {
    const course = find('orders.course', row.course_id);
    return !course || (course.patient_id === row.patient_id && inOrder(course.visit_date, row.visit_date));
  });
  every('orders.order_item', '天數不是 1 到 999', (row) => row.days === null || ((row.days as number) >= 1 && (row.days as number) <= 999));
  every('orders.order_item', '管制藥品沒有開立人的執照號碼', (row) => row.controlled_level === null || row.prescriber_license !== null);
  unique('orders.order_item', '處方的順序重複', (row) => [row.visit_id, row.seq]);
  every('orders.prescription', '一般處方箋可調劑超過 1 次', (row) => (row.times as number) >= 1 && (row.kind === 'chronic' || row.times === 1));
  every('orders.prescription', '有效期限早於開立日', (row) => inOrder(row.visit_date, row.valid_to));
  every('orders.execution', '結束早於開始', (row) => inOrder(row.started_at, row.ended_at));
  every('orders.execution', '做的處方是別的病人的', (row) => find('orders.order_item', row.order_item_id)!.patient_id === row.patient_id);
  every('orders.dispensing', '領的處方是別的病人的', (row) => row.order_item_id === null || find('orders.order_item', row.order_item_id)!.patient_id === row.patient_id);
  every('orders.dispensing', '處方箋和那項處方的不一樣', (row) => row.order_item_id === null || find('orders.order_item', row.order_item_id)!.prescription_id === row.prescription_id);
  every('orders.dispensing', '有時刻卻沒有日期', (row) => row.dispensed_time === null || row.dispensed_on !== null);
  every('orders.dispensing', '領的次數超過可調劑次數', (row) => (row.nth as number) >= 1 && (row.nth as number) <= ((find('orders.prescription', row.prescription_id)?.times as number | undefined) ?? 1));
  unique('orders.dispensing', '同一項的同一次領兩遍', (row) => (row.order_item_id === null ? null : [row.order_item_id, row.nth]));
  unique('orders.item_set_line', '組合的順序重複', (row) => [row.set_id, row.seq]);

  // 批價
  every('billing.charge', '純自費有點數或部分負擔', (row) => row.payer === 'nhi' || row.kind === null || row.kind === 'self' || row.kind === 'discount');
  every('billing.charge', '三個連結填了兩個以上', (row) => [row.order_item_id, row.execution_id, row.dispensing_id].filter((id) => id !== null).length <= 1);
  every('billing.charge', '連到別次就診的處方、執行或調劑', (row) => ([['orders.order_item', row.order_item_id], ['orders.execution', row.execution_id], ['orders.dispensing', row.dispensing_id]] as const)
    .every(([table, id]) => id === null || find(table, id)!.visit_id === row.visit_id));
  every('billing.charge', '健保點數和項目的健保或自費不合', (row) => {
    const item = row.order_item_id ?? find('orders.execution', row.execution_id)?.order_item_id ?? find('orders.dispensing', row.dispensing_id)?.order_item_id ?? null;
    return item === null || (row.kind === 'nhi_points') === (find('orders.order_item', item)!.funding === 'nhi');
  });
  every('billing.payment', '不是押金卻有退還的內容', (row) => row.kind === 'deposit' || [row.refunded_on, row.refunded_time, row.refund_method, row.refunded_by].every((value) => value === null));
  every('billing.payment', '沒有退還日期卻有其他退還的內容', (row) => row.refunded_on !== null || [row.refunded_time, row.refund_method, row.refunded_by].every((value) => value === null));
  every('billing.payment', '退還早於收款', (row) => inOrder(row.paid_on, row.refunded_on));

  // 資料庫不擋，但看起來要合理：舊資料本來就有缺漏，不看
  const everyNew: typeof every = (table, what, holds) => every(table, what, (row) => row.imported || holds(row));
  const minutes = (time: unknown) => Date.parse(time as string) / 60_000;
  const isStaff = (id: unknown, ...roles: string[]) => id === null || roles.includes(find('accounts.staff', id)!.role as string);
  const ageAt = (patient: unknown, date: unknown) => {
    const birth = find('patients.patient', patient)!.birth_date as string;
    return Number((date as string).slice(0, 4)) - Number(birth.slice(0, 4)) - ((date as string).slice(5) < birth.slice(5) ? 1 : 0);
  };
  everyNew('registration.registration', '掛號時間在未來或晚於看診日', (row) => String(row.registered_at).slice(0, 10) <= asOf && String(row.registered_at).slice(0, 10) <= (row.visit_date as string));
  everyNew('registration.registration', '初診的標記不對', (row) => row.first_visit === !tables['registration.registration'].some((other) => other.patient_id === row.patient_id && other.id < row.id));
  everyNew('registration.registration', '掛號的醫師不是醫師', (row) => isStaff(row.doctor_id, 'doctor'));
  everyNew('visits.visit', '看診的醫師不是醫師', (row) => isStaff(row.doctor_id, 'doctor'));
  everyNew('visits.visit', '開始看診早於掛號', (row) => row.started_at === null || minutes(registrationOf(row).registered_at) <= minutes(row.started_at));
  for (const who of ['patient_id', 'doctor_id'] as const) {
    const last = new Map<unknown, number>();
    const seen = tables['visits.visit'].filter((row) => !row.imported && row.started_at !== null).sort((a, b) => minutes(a.started_at) - minutes(b.started_at));
    for (const row of seen) {
      if (minutes(row.started_at) < (last.get(row[who]) ?? 0)) report('visits.visit', row, `${who} 同時有兩次看診`);
      last.set(row[who], row.completed_at === null ? Infinity : minutes(row.completed_at));
    }
  }
  everyNew('visits.visit', '身高體重和年齡不合', (row) => row.weight_kg === null || (ageAt(row.patient_id, row.visit_date) < 12 ? Number(row.weight_kg) < 45 && Number(row.height_cm) < 150 : Number(row.weight_kg) > 30));
  everyNew('visits.visit', '身分和病人的特殊身分不合', (row) => {
    if (row.identity_code === null) return true;
    const own = tables['patients.special_status'].filter((status) => status.patient_id === row.patient_id && status.kind === '健保身分').map((status) => status.code);
    return own.length ? own.includes(row.identity_code) : row.identity_code === tables['codes.term'].find((term) => term.kind === 'identity' && term.name === '一般')!.code;
  });
  everyNew('visits.visit', '復健的科別不對', (row) => row.department_code === null || (row.copay_code === 'D20') === (row.department_code === tables['codes.term'].find((term) => term.name === '虛構復健科')!.code));
  everyNew('orders.order_item', '年齡不適合這個品項', (row) => {
    const age = ageAt(row.patient_id, row.visit_date);
    return (age >= 18 || (row.controlled_level === null && !/雷射|維他命/.test(row.name as string))) && (age >= 3 || !['顆'].includes(row.unit as string));
  });
  everyNew('orders.prescription', '一般處方箋的期限不是 3 天', (row) => row.kind !== 'general' || Date.parse(row.valid_to as string) - Date.parse(row.visit_date as string) === 2 * 86_400_000);
  everyNew('orders.execution', '做的人和項目不合', (row) => {
    const name = find('orders.order_item', row.order_item_id)!.name as string;
    return isStaff(row.staff_id, name.includes('換藥') ? 'nurse' : name.includes('物理治療') ? 'therapist' : 'doctor');
  });
  everyNew('orders.execution', '做的時間不在那次就診當天，或早於看診', (row) => String(row.ended_at).startsWith(row.visit_date as string) && minutes(row.started_at) >= minutes(find('visits.visit', row.visit_id)!.started_at));
  everyNew('orders.dispensing', '發的量或天數和處方不一樣', (row) => {
    const order = find('orders.order_item', row.order_item_id);
    return !order || (order.total === row.quantity && order.days === row.days);
  });
  everyNew('orders.dispensing', '發藥的時間早於完診，或在未來', (row) => {
    if (row.dispensed_on === null || row.visit_id === null) return true;
    return minutes(`${row.dispensed_on}T${row.dispensed_time}:00+08:00`) >= minutes(find('visits.visit', row.visit_id)!.completed_at) && inOrder(row.dispensed_on, asOf);
  });
  everyNew('orders.dispensing', '調劑的人不是藥師', (row) => isStaff(row.pharmacist_id, 'pharmacist'));
  everyNew('billing.charge', '金額不是單價乘數量', (row) => Math.abs(Number(row.unit_price) * Number(row.quantity) - Number(row.amount)) < 1e-6);
  unique('billing.charge', '同一種部分負擔收了兩次', (row) => (row.imported || !String(row.kind).startsWith('copay') ? null : [row.visit_id, row.name]));
  everyNew('billing.payment', '結帳早於完診或發藥', (row) => {
    if (row.kind !== 'charge' || row.visit_id === null) return true;
    const paid = minutes(`${row.paid_on}T${row.paid_time}:00+08:00`);
    const given = tables['orders.dispensing'].filter((one) => one.visit_id === row.visit_id && one.dispensed_on !== null);
    return paid >= minutes(find('visits.visit', row.visit_id)!.completed_at) && given.every((one) => paid >= minutes(`${one.dispensed_on}T${one.dispensed_time}:00+08:00`));
  });
  everyNew('orders.execution', '護理或治療早於完診', (row) => isStaff(row.staff_id, 'doctor') || minutes(row.started_at) >= minutes(find('visits.visit', row.visit_id)!.completed_at));
  everyNew('billing.payment', '收款早於看診日，或收退款在未來', (row) => inOrder(row.visit_date, row.paid_on) && inOrder(row.paid_on, asOf) && inOrder(row.refunded_on, asOf));
  every('patients.patient_number', '證號的性別碼和性別不合', (row) => {
    const { sex } = find('patients.patient', row.patient_id)!;
    return !['national_id', 'resident_id'].includes(row.kind as string) || (sex === 'female' ? '29' : '18').includes(String(row.value)[1]!);
  });
  return problems;
}
