import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout } from 'node:timers/promises';
import { startTestDatabase, type TestDatabase } from '@clinova/testing';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { type Database, openDatabase } from '../src/database.ts';

const webRoot = mkdtempSync(join(tmpdir(), 'clinova-web-'));
writeFileSync(join(webRoot, 'index.html'), '<title>測試的畫面</title>');
let database: TestDatabase;
let db: Database;
let app: FastifyInstance;

beforeAll(async () => {
  database = await startTestDatabase();
  db = openDatabase(database.url, () => {});
  app = await buildApp({ db, webRoot });
});
afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await database?.stop();
  rmSync(webRoot, { recursive: true });
});

test('資料庫連得上：回 200', async () => {
  const response = await app.inject('/api/health');
  expect([response.statusCode, response.json()]).toEqual([200, { database: 'ok' }]);
});

test('資料庫連不上：回 503，程式不會停掉，也不把錯誤內容送出去', async () => {
  const broken = openDatabase('postgres://nobody@127.0.0.1:1/none', () => {});
  const down = await buildApp({ db: broken, webRoot });
  const response = await down.inject('/api/health');
  expect([response.statusCode, response.json()]).toEqual([503, { database: 'down' }]);
  await down.close();
  await broken.destroy();
});

test('打開首頁拿得到畫面；不存在的 API 回 404', async () => {
  expect((await app.inject('/')).body).toContain('測試的畫面');
  expect((await app.inject('/api/none')).statusCode).toBe(404);
});

test('網址與錯誤的原文不進 log、不送到畫面；log 留得下代碼與位置', async () => {
  const lines: string[] = [];
  const logged = await buildApp({ db, webRoot, log: { write: (line) => { lines.push(line); } } });
  logged.get('/api/patients/:id', async (request) => {
    const { id } = request.params as { id: string };
    await sql`select ${id}::int`.execute(db);
  });
  // 常見的失誤：送出之後又再送一次、送出之後才出錯、直接把錯誤交給 log。
  logged.get('/api/twice/:id', async (_request, reply) => { reply.send('1'); reply.send('2'); return reply; });
  logged.get('/api/raw/:id', async (_request, reply) => { reply.raw.writeHead(200); reply.raw.write('1'); setImmediate(() => reply.raw.end()); return '2'; });
  logged.get('/api/late/:id', async (_request, reply) => { reply.send('1'); throw new Error('late find-me'); });
  logged.get('/api/logs/:id', async (request) => { request.log.error(new Error('logs find-me')); request.log.error({ err: new Error('logs find-me') }); return '1'; });

  const failed = await logged.inject('/api/patients/find-me');
  expect([failed.statusCode, failed.json()]).toEqual([500, { message: '主機出錯了' }]);
  for (const path of ['health', 'none/find-me', 'twice/find-me', 'raw/find-me', 'late/find-me', 'logs/find-me']) await logged.inject(`/api/${path}?q=find-me`).catch(() => {}); // raw 那條連假的回應也會出錯
  await logged.close();

  const all = lines.join('');
  expect(all).not.toContain('find-me');
  const { err, route, msg } = JSON.parse(lines[0]!);
  expect({ code: err.code, route, msg }).toEqual({ code: '22P02', route: '/api/patients/:id', msg: '處理請求時出錯' });
  expect(err.stack).toMatch(/^ {4}at /);
  expect(all).toContain('/api/raw/:id');
  expect(lines.length).toBeGreaterThanOrEqual(6);
});

test('錯誤不管怎麼交給 log 都不留原文；一般的 log 照舊', async () => {
  const lines: string[] = [];
  const logged = await buildApp({ db, webRoot, log: { write: (line) => { lines.push(line); } } });
  const error = Object.assign(new Error('find-me'), { detail: 'Key (id)=(find-me) already exists.', code: '23505' });
  logged.log.error({ error }, '存不進去');
  logged.log.error('存不進去 %s', error);
  logged.log.error({ err: null });
  logged.log.info({ count: 3 });
  logged.log.info('有 %d 筆', 3);
  expect(lines.join('')).not.toContain('find-me');
  expect(lines.map((line) => JSON.parse(line)).map(({ msg, error: field, err, count }) => [msg, field?.code ?? err ?? count])).toEqual([
    ['存不進去', '23505'], ['存不進去 Error', undefined], [undefined, undefined], [undefined, 3], ['有 3 筆', undefined],
  ]);
  await logged.close();
});

test.each([
  ['帶 4xx 的錯誤：說明送到畫面', () => { throw Object.assign(new Error('號碼太長'), { statusCode: 400 }); }, 400, '號碼太長', 0],
  ['只設了 4xx：留住代碼，不送原文', (reply: FastifyReply) => { reply.code(409); throw new Error('find-me'); }, 409, '這個請求沒辦法完成', 1],
  ['把錯誤直接送出去', (reply: FastifyReply) => reply.code(404).send(new Error('find-me')), 404, '這個請求沒辦法完成', 1],
  ['代碼不是錯誤的代碼', () => { throw Object.assign(new Error('find-me'), { statusCode: 200 }); }, 500, '主機出錯了', 1],
  ['丟出 undefined', () => { throw undefined; }, 500, '主機出錯了', 1],
])('錯誤的回應：%s', async (_name, handler, status, message, logged) => {
  const lines: string[] = [];
  const failing = await buildApp({ db, webRoot, log: { write: (line) => { lines.push(line); } } });
  failing.get('/api/fail', async (_request, reply) => handler(reply));
  const response = await failing.inject('/api/fail');
  expect([response.statusCode, response.json().message, lines.length]).toEqual([status, message, logged]);
  await failing.close();
});

test('讀不懂的請求：照樣說明哪裡不對', async () => {
  const picky = await buildApp({ db, webRoot });
  picky.post('/api/echo', async (request) => request.body);
  const bad = await picky.inject({ method: 'POST', url: '/api/echo', headers: { 'content-type': 'application/json' }, payload: '{' });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().message).not.toBe('主機出錯了');
  await picky.close();
});

test('資料庫連不上：log 只在改變時記一次，有錯誤代碼', async () => {
  const lines: string[] = [];
  const broken = openDatabase('postgres://nobody@127.0.0.1:1/none', () => {});
  const down = await buildApp({ db: broken, webRoot, log: { write: (line) => { lines.push(line); } } });
  await down.inject('/api/health');
  await down.inject('/api/health');
  expect(lines.map((line) => JSON.parse(line)).map(({ msg, err }) => [msg, err.code])).toEqual([['資料庫連不上', 'ECONNREFUSED']]);
  await down.close();
  await broken.destroy();
});

test('處理到一半關閉：等它做完，但不等瀏覽器留著的閒置連線', async () => {
  const closing = await buildApp({ db, webRoot });
  let started = () => {};
  const arrived = new Promise<void>((resolve) => { started = resolve; });
  closing.get('/api/slow', async () => { started(); await setTimeout(300); return '做完了'; });
  const url = await closing.listen({ host: '127.0.0.1', port: 0 });
  const agent = new Agent({ keepAlive: true });
  const answer = new Promise<string>((resolve, reject) => {
    get(`${url}/api/slow`, { agent }, (response) => { text(response).then(resolve, reject); }).on('error', reject);
  });
  await arrived;
  const from = performance.now();
  await closing.close();
  expect(await answer).toBe('做完了');
  expect(performance.now() - from).toBeLessThan(3_000);
  agent.destroy();
}, 90_000);
