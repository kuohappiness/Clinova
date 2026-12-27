// 日期一律是 YYYY-MM-DD 的文字，時間一律帶台北的時區；用 UTC 計算，不受電腦的時區影響。
const DAY = 86_400_000;

export function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** 假資料不排在星期天，往前挪一天。 */
export function openDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? addDays(date, -1) : date;
}

export function ageOn(birth: string, date: string): number {
  const years = Number(date.slice(0, 4)) - Number(birth.slice(0, 4));
  return date.slice(5) < birth.slice(5) ? years - 1 : years;
}

/** 從半夜算起第幾分鐘 → HH:MM。 */
export function clock(minutes: number): string {
  if (minutes < 0 || minutes >= 1440) throw new Error('超過一天');
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export const timestamp = (date: string, minutes: number): string => `${date}T${clock(minutes)}:00+08:00`;
