import { type Kysely, sql, type Transaction, type UpdateObject } from 'kysely';

/** 系統自己用的帳號（升級、轉入資料時），不能登入；由 accounts 的第一個升級檔建立。 */
export const SYSTEM_ACCOUNT_ID = '1';

/** 誰、在哪台電腦上存檔。 */
export interface Actor {
  account: string;
  host: string;
}

/** 在一次交易裡存檔：全部成功或全部退回。資料庫照 actor 填建立與修改的帳號、電腦；不經過這裡就存檔會被擋。 */
export function saveAs<Tables, Result>(db: Kysely<Tables>, { account, host }: Actor, work: (trx: Transaction<Tables>) => Promise<Result>): Promise<Result> {
  const saved = db.transaction().execute(async (trx) => {
    // 第三個參數 true：只在這次交易有效，連線還回去給別人用時不會留著。
    await sql`select set_config('clinova.account', ${account}, true), set_config('clinova.host', ${host}, true)`.execute(trx);
    return work(trx);
  });
  // 兩邊互相等對方時，資料庫會取消其中一邊、整個退回：和有人先改過一樣，重新讀取再存就好。
  return saved.catch((error: unknown) => { throw (error as { code?: unknown } | null)?.code === DEADLOCK ? new ChangedError({ cause: error }) : error; });
}

/** 交易裡的一段：失敗只退回這一段，前面存的還在；錯誤照樣丟出去。 */
export async function savePart<Tables, Result>(trx: Transaction<Tables>, work: () => Promise<Result>): Promise<Result> {
  await sql`savepoint part`.execute(trx);
  try {
    const result = await work();
    await sql`release savepoint part`.execute(trx);
    return result;
  } catch (error) {
    await sql`rollback to savepoint part`.execute(trx);
    await sql`release savepoint part`.execute(trx);
    throw error;
  }
}

/** 讀了之後有人先改過或刪掉。帶著 409，主程式會把說明送到畫面。 */
export class ChangedError extends Error {
  override name = 'ChangedError';
  statusCode = 409;
  constructor(options?: ErrorOptions) {
    super('剛才有人改過，請重新讀取後再存', options);
  }
}

/** 資料庫發現兩邊互相等對方時的代碼。 */
const DEADLOCK = '40P01';
/** core.touch() 發現版本不對時的代碼。 */
const CHANGED = 'V0001';

/** 改一筆：帶著讀到的版本，不一樣就丟 ChangedError；回傳新的版本。 */
export async function updateRow<Tables, Table extends keyof Tables & string>(
  trx: Transaction<Tables>, table: Table, row: { id: string; version: number }, changes: UpdateObject<Tables, Table>,
): Promise<number> {
  try {
    const saved = await anyTable(trx, row).updateTable(table as 'any_table').set({ ...changes, version: row.version }).where('id', '=', row.id).returning('version').executeTakeFirst(); // version-ok: 就是這裡帶上版本
    if (saved) return saved.version;
  } catch (error) {
    if ((error as { code?: unknown }).code !== CHANGED) throw error;
  }
  throw new ChangedError();
}

/** 刪一筆：帶著讀到的版本，有人先改過或刪掉就丟 ChangedError，不會刪掉沒看過的內容。 */
export async function deleteRow<Tables, Table extends keyof Tables & string>(
  trx: Transaction<Tables>, table: Table, row: { id: string; version: number },
): Promise<void> {
  const deleted = await anyTable(trx, row).deleteFrom(table as 'any_table').where('id', '=', row.id).where('version', '=', row.version).returning('id').executeTakeFirst(); // version-ok: 就是這裡核對版本
  if (!deleted) throw new ChangedError();
}

/** 每張表都有 id 與 version，但從泛型的 Tables 看不出來：借一張假想的表 any_table 的型別，實際跑的是傳進來的表名。 */
function anyTable<Tables>(trx: Transaction<Tables>, { version }: { version: number }) {
  // Kysely 會略過 undefined 的欄位，資料庫就看不出沒帶版本，會蓋掉別人先存的。
  if (!Number.isInteger(version)) throw new TypeError('修改或刪除要帶著讀到的版本');
  return trx as unknown as Kysely<{ any_table: { id: string; version: number } }>;
}
