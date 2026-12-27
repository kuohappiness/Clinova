// pnpm fake-data [--seed 1] [--patients 100] [--as-of 2026-12-25] [--out data/fake-data.json]
// 說明：docs/tasks/fake-data.md。畫面只印筆數。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULTS, generate } from './generate.ts';
import { serialize, START } from './serialize.ts';

function main(): void {
  const { values } = parseArgs({
    options: {
      seed: { type: 'string', default: String(DEFAULTS.seed) },
      patients: { type: 'string', default: String(DEFAULTS.patients) },
      'as-of': { type: 'string', default: DEFAULTS.asOf },
      out: { type: 'string', default: 'data/fake-data.json' },
    },
  });
  const data = generate({ seed: wholeNumber('seed', values.seed), patients: wholeNumber('patients', values.patients), asOf: values['as-of'] });
  const out = resolve(values.out);
  if (existsSync(out) && !readFileSync(out, 'utf8').startsWith(START)) throw new Error(`${values.out} 已經有別的檔，不覆蓋；換一個 --out`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, serialize(data));
  const count = (table: keyof typeof data.tables) => data.tables[table].length;
  console.log(`已存到 ${values.out}：病人 ${count('patients.patient')} 位、就診 ${count('visits.visit')} 次、處方與處置 ${count('orders.order_item')} 項、費用 ${count('billing.charge')} 筆、收付款 ${count('billing.payment')} 筆`);
}

function wholeNumber(name: string, text: string): number {
  if (!/^\d+$/.test(text)) throw new Error(`--${name} 要是整數`);
  return Number(text);
}

try {
  main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
