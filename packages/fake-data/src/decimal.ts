// 帶小數的數字：內部用整數算（單位是小數第 8 位），對外寫成文字，不會有浮點數的誤差。
const PLACES = 8;
const ONE = 10n ** BigInt(PLACES);

export type Decimal = bigint;

export function decimal(text: string | number): Decimal {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(String(text));
  if (!match) throw new Error(`不是最多 ${PLACES} 位小數的正數：${text}`);
  return BigInt(match[1]!) * ONE + BigInt((match[2] ?? '').padEnd(PLACES, '0'));
}

/** 乘完超過 8 位小數就報錯，不默默四捨五入。 */
export function multiply(a: Decimal, b: Decimal): Decimal {
  const product = a * b;
  if (product % ONE !== 0n) throw new Error('乘出來超過 8 位小數');
  return product / ONE;
}

export const sum = (values: readonly Decimal[]): Decimal => values.reduce((total, value) => total + value, 0n);

export function format(value: Decimal): string {
  if (value < 0n) throw new Error('不能是負的');
  const fraction = (value % ONE).toString().padStart(PLACES, '0').replace(/0+$/, '');
  return `${value / ONE}${fraction && `.${fraction}`}`;
}
