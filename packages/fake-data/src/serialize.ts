import type { FakeData } from './generate.ts';

/** 檔案的開頭：看得出是這個程式產生的，小的檔也可以直接當測試資料（寫法見 tools/leak-scan.mjs 的 FIXTURE_HEADER）。 */
export const START = '{"fixture": {"generator": "packages/fake-data/src/cli.ts"';

/** 一列資料一行，兩批才比得出差在哪裡。 */
export function serialize({ options, scenarios, tables }: FakeData): string {
  const { seed, ...params } = options;
  const lists = Object.entries(tables).map(([name, rows]) => `${JSON.stringify(name)}: [\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]`);
  return `${START}, "seed": ${seed}, "params": ${JSON.stringify(params)}},\n"scenarios": ${JSON.stringify(scenarios)},\n"tables": {\n${lists.join(',\n')}\n}}\n`;
}
