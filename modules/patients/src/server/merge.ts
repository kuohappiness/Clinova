// 合併證號相同的病歷（docs/tasks/import-rows.md〈合併證號相同的病歷〉）。只寫併到哪一位，不搬動資料；清掉就拆開。
import { type DatabaseTransaction, updateRow } from '@clinova/database';
import type { PatientsTables } from './tables.ts';

export interface MergeReport {
  /** 這次併進別份的有幾份。 */
  merged: number;
  /** 有人要核對、整組沒有合併的有幾組。 */
  unclear: number;
  /** 併在一起、證號卻已經都不相同的有幾份：不自動拆。 */
  apart: number;
}

/** lastVisits：每份病歷最近一次看診的日期；掛號在後面的模組，所以由主程式給。 */
export async function mergeSamePerson(trx: DatabaseTransaction, lastVisits: (patientIds: string[]) => Promise<Map<string, string>>): Promise<MergeReport> {
  const db = trx.withTables<PatientsTables>();
  const patients = new Map((await db.selectFrom('patients.patient').select(['id', 'version', 'name', 'birth_date', 'merged_into']).execute()).map((row) => [row.id, row]));
  const numbers = await db.selectFrom('patients.patient_number').select(['patient_id', 'kind', 'value']).execute();
  const checks = new Map((await db.selectFrom('patients.same_person_check').select(['patient_a', 'patient_b', 'result']).execute()).map((row) => [pairOf(row.patient_a, row.patient_b), row.result]));
  const rootOf = (id: string): string => {
    const { merged_into } = patients.get(id)!;
    return merged_into === null ? id : rootOf(merged_into);
  };
  const ids = numbers.filter(({ kind }) => kind === 'national_id' || kind === 'resident_id');
  const sharing = [...Map.groupBy(ids, ({ value }) => value).values()].map((rows) => [...new Set(rows.map(({ patient_id }) => patient_id))]).filter((group) => group.length > 1);
  const visited = await lastVisits([...new Set(sharing.flat())]);
  const chartOf = new Map(numbers.filter(({ kind }) => kind === 'chart').map(({ patient_id, value }) => [patient_id, value]));
  const report: MergeReport = { merged: 0, unclear: 0, apart: 0 };

  for (const group of sharing) {
    const roots = new Set(group.map(rootOf));
    if (roots.size === 1) continue;
    // 併進去的是整個人，所以連同已經併在一起的每一份都要比。
    const members = [...patients.keys()].filter((id) => roots.has(rootOf(id)));
    const doubts: { pair: [string, string]; reason: string }[] = [];
    let isStopped = false;
    for (const [at, a] of members.entries()) {
      for (const b of members.slice(at + 1)) {
        const result = checks.get(pairOf(a, b));
        if (rootOf(a) === rootOf(b) || result === 'same') continue;
        if (result === 'different') isStopped = true;
        const reason = result === 'different' ? undefined : doubtOf(patients.get(a)!, patients.get(b)!, group.includes(a) && group.includes(b) ? '證號相同' : '合併後會是同一人');
        if (reason) doubts.push({ pair: smallerFirst(a, b), reason });
      }
    }
    if (isStopped || doubts.length) {
      report.unclear += 1;
      const missing = doubts.filter(({ pair }) => !checks.has(pairOf(...pair)));
      if (missing.length) await db.insertInto('patients.same_person_check').values(missing.map(({ pair: [patient_a, patient_b], reason }) => ({ patient_a, patient_b, reason }))).execute();
      for (const { pair } of missing) checks.set(pairOf(...pair), null);
      continue;
    }
    // 已經有人併進去的，之後不換方向；不然併到最近來過的，一樣就選病歷號大的。
    const candidates = [...roots].map((id) => {
      const mine = members.filter((member) => rootOf(member) === id);
      return { id, isKept: mine.length > 1, last: mine.map((member) => visited.get(member) ?? '').sort().at(-1)!, chart: chartOf.get(id) ?? '' };
    }).sort((a, b) => Number(b.isKept) - Number(a.isKept) || compare(b.last, a.last) || b.chart.localeCompare(a.chart, 'en', { numeric: true }) || Number(BigInt(b.id) - BigInt(a.id)));
    const [target, ...others] = candidates as [typeof candidates[number], ...typeof candidates];
    for (const { id } of others) {
      const patient = patients.get(id)!;
      patient.version = await updateRow(db, 'patients.patient', patient, { merged_into: target.id, merged_at: new Date() });
      patient.merged_into = target.id;
      report.merged += 1;
    }
  }

  const valuesOf = Map.groupBy(ids, ({ patient_id }) => patient_id);
  for (const [id, { merged_into }] of patients) {
    if (merged_into === null) continue;
    const mine = new Set(valuesOf.get(id)?.map(({ value }) => value));
    if (!ids.some(({ patient_id, value }) => mine.has(value) && patient_id !== id && rootOf(patient_id) === rootOf(id))) report.apart += 1;
  }
  return report;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const smallerFirst = (a: string, b: string): [string, string] => (BigInt(a) < BigInt(b) ? [a, b] : [b, a]);
const pairOf = (a: string, b: string) => smallerFirst(a, b).join(' ');

/** 有解不開的字（U+FFFD）就和空白一樣比不出來：兩個不同的壞字看起來會一樣。 */
export const isClear = (value: unknown): value is string => typeof value === 'string' && !value.includes('\ufffd');

/** 姓名和生日要看得出至少一樣相同；看不出來的由人核對。 */
function doubtOf(a: { name: string | null; birth_date: string | null }, b: { name: string | null; birth_date: string | null }, why: string): string | undefined {
  if (![a.name, b.name, a.birth_date, b.birth_date].every(isClear)) return `${why}，但姓名或生日有空白或解不開的字，比不出來`;
  return a.name !== b.name && a.birth_date !== b.birth_date ? `${why}，但姓名和生日都不同` : undefined;
}
