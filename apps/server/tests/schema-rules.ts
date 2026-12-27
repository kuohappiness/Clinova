// 照真的資料庫檢查每個模組的表（docs/tasks/database-tables.md〈共同的欄位〉〈型別與寫法〉〈模組的先後〉），並產生程式用的型別。
import type { CommonColumns } from '@clinova/database';
import type { Client } from 'pg';

/** 外鍵只能連到前面的模組。轉入（imports）只連帳號，誰都不連它。新的模組先排進來。 */
const ORDER = ['accounts', 'codes', 'patients', 'registration', 'visits', 'orders', 'billing'];
const canReference = (from: string, to: string) => (from === 'imports' ? to === 'accounts' : ORDER.includes(from) && ORDER.includes(to) && ORDER.indexOf(to) < ORDER.indexOf(from));

/** 每張表都要一模一樣的欄位；少列一個，型別檢查就會失敗。 */
const COMMON = {
  id: 'bigint not null always',
  created_at: 'timestamp with time zone not null',
  created_by: 'bigint not null',
  created_host: 'core.line not null',
  updated_at: 'timestamp with time zone not null',
  updated_by: 'bigint not null',
  updated_host: 'core.line not null',
  version: 'integer not null',
  imported: 'boolean not null default false',
  review: 'jsonb',
} satisfies Record<keyof CommonColumns, string>;

/** 規格明講只有列出來的欄位的表：沒有共同的欄位，也沒有 touch。種類由升級檔增加，不是使用者輸入的資料。 */
const WITHOUT_COMMON = new Set(['registration.status']);

/** 資料庫的型別對到程式的型別；沒列的不准用：numeric 與 date 沒有範圍，浮點數有誤差，沒有時區的時間說不清是幾點。 */
const TYPES: Record<string, string> = {
  bigint: 'string', integer: 'number', boolean: 'boolean', text: 'string', jsonb: 'Record<string, unknown>',
  'timestamp with time zone': 'Date', 'core.line': 'string', 'core.note': 'string', 'core.amount': 'string', 'core.day': 'Day',
  // 幾點幾分：日期在另一欄，兩欄都是台北的。
  'time without time zone': 'string',
};

interface Column { schema: string; table: string; name: string; type: string; notNull: boolean; default: string | null; identity: boolean; choices: string[] | null }

async function readColumns(client: Client): Promise<Column[]> {
  const { rows } = await client.query(`
    select n.nspname as schema, c.relname as table, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as "notNull",
      pg_get_expr(d.adbin, d.adrelid) as default, a.attidentity = 'a' as identity,
      (select pg_get_constraintdef(k.oid) from pg_constraint k where k.conrelid = c.oid and k.contype = 'c' and k.conkey = array[a.attnum]
        and pg_get_constraintdef(k.oid) ~ '^CHECK \\(\\(\\w+ = ANY \\(ARRAY\\[[^\\]]*\\]\\)\\)\\)$' limit 1) as choices
    from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where c.relkind in ('r', 'p') and ${IN_MODULE}
    order by n.nspname, c.oid, a.attnum`);
  return rows.map((row) => ({ ...row, choices: row.choices && [...row.choices.matchAll(/'((?:[^']|'')*)'::text/g)].map(([, value]: string[]) => value!) }));
}
const IN_MODULE = "n.nspname not in ('core', 'information_schema') and n.nspname not like 'pg\\_%'";

/** 不照規矩的地方，一項一句；沒有問題就是空的。 */
export async function schemaProblems(client: Client): Promise<string[]> {
  const problems: string[] = [];
  const tables = Map.groupBy(await readColumns(client), ({ schema, table }) => `${schema}.${table}`);
  for (const [table, columns] of tables) {
    for (const [name, expected] of WITHOUT_COMMON.has(table) ? [] : Object.entries(COMMON)) {
      const column = columns.find((candidate) => candidate.name === name);
      const actual = column && [column.type, column.notNull && 'not null', column.identity && 'always', column.default && `default ${column.default}`].filter(Boolean).join(' ');
      if (actual !== expected) problems.push(`${table}.${name} 要是 ${expected}，現在是 ${actual ?? '沒有這一欄'}`);
    }
    for (const { name, type, choices } of columns) {
      if (!(type in TYPES)) problems.push(`${table}.${name} 不能用 ${type}`);
      // 沒有限制的文字會收下空字串；有自己規則的（例如指紋）至少要有一條檢查，或整欄連到別張表（例如狀態）。
      if (type === 'text' && !choices && !(await hasOwnCheck(client, table, name))) problems.push(`${table}.${name} 是文字，要用 core.line、core.note，或列出可以填的值`);
    }
  }
  const { rows: triggers } = await client.query(`
    select n.nspname || '.' || c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and ${IN_MODULE} and not exists (
      select from pg_trigger t where t.tgrelid = c.oid and t.tgfoid = 'core.touch()'::regprocedure and t.tgenabled = 'O'
        and pg_get_triggerdef(t.oid) like '% BEFORE INSERT OR UPDATE ON %FOR EACH ROW EXECUTE FUNCTION core.touch()')`);
  for (const { table } of triggers) if (!WITHOUT_COMMON.has(table)) problems.push(`${table} 沒有自動填時間、帳號與版本的 touch`);

  const { rows: reviews } = await client.query(`
    select n.nspname || '.' || c.relname as table from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and ${IN_MODULE} and not exists (
      select from pg_constraint k where k.conrelid = c.oid and k.convalidated and pg_get_constraintdef(k.oid) = 'CHECK (core.valid_review(review))')`);
  for (const { table } of reviews) if (!WITHOUT_COMMON.has(table)) problems.push(`${table} 沒有檢查待確認的寫法`);

  // 抄來抄去容易忘了改引號裡的欄名：那樣標了待確認也存不進去，或拿別欄的待確認放行。中間可以多寫一種不用填的情況，例如還沒開始看就不用有醫師；那一種不能拿轉入或待確認來放行。
  const { rows: missing } = await client.query(`
    select n.nspname || '.' || c.relname as table, k.conname as name, pg_get_constraintdef(k.oid) as rule
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
    where k.contype = 'c' and ${IN_MODULE} and pg_get_constraintdef(k.oid) ~ 'may_be_missing'`);
  for (const { table, name, rule } of missing) {
    if (!/^CHECK \(\(\((\w+) IS NOT NULL\) OR (?:\((?:(?!review|imported).)+\) OR )?core\.may_be_missing\(imported, review, '\1'::text\)\)\)$/.test(rule)) problems.push(`${table} 的 ${name} 前後要是同一欄：check (欄位 is not null or core.may_be_missing(imported, review, '欄位'))`);
  }

  const { rows: keys } = await client.query(`
    select n.nspname as schema, c.relname as table, fn.nspname as "toSchema", f.relname as "toTable", k.confdeltype as "onDelete",
      (select string_agg(a.attname, ',') from pg_attribute a where a.attrelid = c.oid and a.attnum = any (k.conkey)) as columns
    from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
      join pg_class f on f.oid = k.confrelid join pg_namespace fn on fn.oid = f.relnamespace
    where k.contype = 'f' and ${IN_MODULE}`);
  for (const { schema, table, toSchema, toTable, onDelete } of keys) {
    if (schema === toSchema) continue;
    if (!canReference(schema, toSchema)) problems.push(`${schema}.${table} 不能連到 ${toSchema}.${toTable}：照模組的先後，只能連到前面的`);
    if (onDelete !== 'a' && onDelete !== 'r') problems.push(`${schema}.${table} 連到 ${toSchema}.${toTable}：跨模組不能自動連帶刪除`);
  }
  for (const table of tables.keys()) {
    if (WITHOUT_COMMON.has(table)) continue;
    for (const column of ['created_by', 'updated_by']) {
      if (!keys.some((key) => `${key.schema}.${key.table}` === table && key.columns === column && `${key.toSchema}.${key.toTable}` === 'accounts.account')) problems.push(`${table}.${column} 要連到 accounts.account`);
    }
  }
  return problems;
}

/** 有自己的檢查，或單獨這一欄連到別張表。好幾欄合起來連的不算：其中一欄空白，資料庫就不檢查其他欄。 */
async function hasOwnCheck(client: Client, table: string, column: string): Promise<boolean> {
  const { rowCount } = await client.query(`
    select from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
    where (k.contype = 'c' or (k.contype = 'f' and cardinality(k.conkey) = 1)) and k.conrelid = $1::regclass and a.attname = $2`, [table, column]);
  return rowCount! > 0;
}

const pascal = (schema: string) => schema.split('_').map((word) => word[0]!.toUpperCase() + word.slice(1)).join('');

/** 每個模組的 src/server/tables.ts 該有的內容。 */
export async function tableTypes(client: Client): Promise<Map<string, string>> {
  const schemas = Map.groupBy(await readColumns(client), ({ schema }) => schema);
  return new Map([...schemas].map(([schema, columns]) => {
    const tables = [...Map.groupBy(columns, ({ table }) => table)].map(([table, all]) => {
      const lines = all.filter(({ name }) => !(name in COMMON)).map((column) => `    ${column.name}: ${typeOf(column)};${column.type.startsWith('core.') ? ` // ${column.type}` : ''}\n`);
      return `  '${schema}.${table}': ${WITHOUT_COMMON.has(`${schema}.${table}`) ? '' : 'CommonColumns & '}{\n${lines.join('')}  };\n`;
    });
    const body = `export type ${pascal(schema)}Tables = {\n${tables.join('')}};\n`;
    return [schema, [
      '// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u\n',
      `import type { CommonColumns${/: (?:Generated<)?Day/.test(body) ? ', Day' : ''} } from '@clinova/database';\n`,
      body.includes('Generated<') ? "import type { Generated } from 'kysely';\n" : '',
      `\n${body}`,
    ].join('')] as const;
  }));
}

function typeOf({ type, choices, notNull, default: preset }: Column): string {
  const base = choices ? choices.map((choice) => `'${choice}'`).join(' | ') : TYPES[type] ?? 'unknown';
  const value = notNull ? base : `${base} | null`;
  return preset === null ? value : `Generated<${value}>`;
}
