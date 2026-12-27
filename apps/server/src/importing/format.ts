// 讀來源的程式一行送一則 JSON：開始、一包一包、結束。這裡只認得「來源的哪張表、哪個編號」，不知道來源是什麼系統。
// 說明：docs/tasks/import-rows.md〈送進來的格式〉。
import { IMPORT_TABLES as ACCOUNTS } from '@clinova/accounts/server';
import { IMPORT_TABLES as BILLING } from '@clinova/billing/server';
import { IMPORT_TABLES as CODES } from '@clinova/codes/server';
import { IMPORT_TABLES as ORDERS } from '@clinova/orders/server';
import { IMPORT_TABLES as PATIENTS, MERGE_COLUMNS, PATIENT } from '@clinova/patients/server';
import { IMPORT_TABLES as REGISTRATIONS } from '@clinova/registration/server';
import { FROM_REGISTRATION, IMPORT_TABLES as VISITS, VISIT } from '@clinova/visits/server';
import { z } from 'zod';

/** 收的表，和從就診抄過來、不用送的欄位。不在這裡的不寫。 */
export const TARGETS: Record<string, readonly string[]> = { ...ACCOUNTS, ...CODES, ...PATIENTS, ...REGISTRATIONS, ...VISITS, ...ORDERS, ...BILLING };

/** 比「這邊有沒有改過」時不看的欄位：共同的、從就診抄過來的、合併時由程式寫的。 */
export const skippedOf = (table: string): string[] => [...OWN, ...TARGETS[table]!, ...(SKIPPED[table] ?? [])];
const SKIPPED: Record<string, string[]> = { [PATIENT]: MERGE_COLUMNS, [VISIT]: FROM_REGISTRATION };

const Text = z.string().min(1);
const Target = z.string().refine((table) => Object.hasOwn(TARGETS, table), '不收這張表');
/** 欄名不能用 # 開頭（自己記帳用的），也不能送共同的欄位與編號。 */
const OWN = new Set(['id', 'version', 'imported', 'review', 'created_at', 'created_by', 'created_host', 'updated_at', 'updated_by', 'updated_host']);
const Column = z.string().regex(/^[a-z][a-z0-9_]*$/).refine((name) => !OWN.has(name), '這一欄不能送');
const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const Counts = z.record(Text, z.int().nonnegative());

/** 連到別筆：row 是同一包的第幾列（從 0 開始），不然寫來源的表與編號。missing 是對不到時怎麼辦。 */
const Ref = z.strictObject({
  row: z.int().nonnegative().optional(),
  table: Text.optional(),
  key: Text.optional(),
  target: Target,
  part: z.string().default(''),
  missing: z.enum(['pending', 'review', 'blank']).default('pending'),
}).refine(({ row, table, key }) => (row === undefined) === (table !== undefined && key !== undefined), '要嘛寫 row，要嘛寫 table 與 key');

const Piece = z.strictObject({
  table: Target,
  part: z.string().default(''),
  values: z.record(Column, Scalar),
  refs: z.record(Column, Ref).default({}),
  review: z.record(Column, z.strictObject({ raw: z.unknown(), reason: Text })).default({}),
  /** 整組一起換的是哪一組；只能放在掛號那一列。 */
  set: Text.optional(),
  /** seq 由這邊排，接在最後。 */
  auto_seq: z.boolean().default(false),
  /** 位置可能已經被人加的占住：占住就不建立、列出來。 */
  slot: z.boolean().default(false),
  /** 這幾欄同時變了，就是同一個編號換了人。 */
  identity: z.array(Column).default([]),
}).refine(({ table, identity }) => table === PATIENT || identity.length === 0, '只有病人能寫 identity');

const Row = z.strictObject({
  table: Text,
  key: Text,
  /** 編號可能重複：由這邊配對，加上 #第幾個。 */
  group: z.boolean().default(false),
  /** 只表示順序的欄位：配對時先比整列，再去掉這幾欄比一次。 */
  ordering: z.array(z.string()).default([]),
  raw: z.record(z.string(), z.unknown()),
  state: z.enum(['linked', 'pending', 'later', 'skipped']),
  reason: Text.nullable().default(null),
  unresolved: z.record(Text, Text).default({}),
  pieces: z.array(Piece).default([]),
}).refine(({ state, reason, pieces }) => (state === 'linked' ? pieces.length > 0 : reason !== null && pieces.length === 0), '轉好的要有內容，其他的要有原因');

export const Message = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('start'), source: Text, tables: Counts }),
  /** visit：第一列是掛號，底下的都是同一次就診。 */
  z.strictObject({ type: z.literal('pack'), visit: z.boolean().default(false), rows: z.array(Row).min(1) }),
  z.strictObject({ type: z.literal('end') }),
]);
export type Message = z.infer<typeof Message>;
export type Pack = Extract<Message, { type: 'pack' }>;
export type SourceRow = z.infer<typeof Row>;
export type Piece = z.infer<typeof Piece>;
export type Ref = z.infer<typeof Ref>;
