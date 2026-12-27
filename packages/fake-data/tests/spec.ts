// 從 docs/tasks/database-tables.md 讀出每張表的欄位，測試才不會跟著產生程式一起錯。
import { readFileSync } from 'node:fs';

export interface Field {
  column: string;
  type: string;
  blank: '不行' | '只有轉入' | '可以';
  /** 規格列出來的值；沒有列就是空的。 */
  values: string[];
}

const TEXT = readFileSync(new URL('../../../docs/tasks/database-tables.md', import.meta.url), 'utf8');
/** 說明裡沒有把值列完的欄位：費用的種類只列了純自費能用的兩種，另外三種照中文說明取名。 */
const UNLISTED: Record<string, string[]> = { 'billing.charge.kind': ['nhi_points', 'copay', 'copay_government', 'self', 'discount'] };

export const SPEC: Record<string, Field[]> = {};
for (const [, table, rows] of TEXT.slice(TEXT.indexOf('## 每張表的欄位')).matchAll(/^\*\*.+?\*\* `([a-z]+\.[a-z_]+)`[^\n]*\n\n((?:\|.*\n)+)/gm)) {
  SPEC[table!] = rows!.trim().split('\n').slice(2).map((line) => {
    const [column, type, blank, description] = line.slice(1, -1).split(' | ').map((cell) => cell.trim()) as [string, string, Field['blank'], string];
    const name = column.replaceAll('`', '');
    const listed = /（((?:`[a-z0-9_]+`、?)+)）/.exec(description)?.[1]?.match(/[a-z0-9_]+/g) ?? [];
    return { column: name, type, blank, values: UNLISTED[`${table}.${name}`] ?? listed };
  });
}
