import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.ts';

test('預設只聽這台電腦', () => {
  expect(loadConfig({ DATABASE_URL: 'postgres://localhost/x' })).toEqual({ DATABASE_URL: 'postgres://localhost/x', HOST: '127.0.0.1', PORT: 8080 });
});

test('缺了或寫錯：說是哪一個，不印出內容', () => {
  expect(() => loadConfig({ PORT: 'secret-text' })).toThrow(/^環境變數沒設或寫錯：DATABASE_URL、PORT$/);
});

test('留空的不當成沒設：HOST 空字串會對所有網路開放', () => {
  expect(() => loadConfig({ DATABASE_URL: '', HOST: '', PORT: '' })).toThrow(/^環境變數沒設或寫錯：DATABASE_URL、HOST、PORT$/);
});

test('PORT 收數字', () => {
  expect(loadConfig({ DATABASE_URL: 'x', PORT: '0' }).PORT).toBe(0);
  expect(() => loadConfig({ DATABASE_URL: 'x', PORT: '65536' })).toThrow('PORT');
});
