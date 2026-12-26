// 三層接得起來：真的打包好的畫面、真的主程式、真的資料庫。先跑 pnpm build。
import { fileURLToPath } from 'node:url';
import { startServer } from '@clinova/server';
import { startTestDatabase } from '@clinova/testing';
import { expect, test } from '@playwright/test';

test('打開首頁看得到主機與資料庫的狀態；資料庫停掉後看得出來', async ({ page }) => {
  const database = await startTestDatabase();
  const webRoot = fileURLToPath(new URL('../dist', import.meta.url));
  const server = await startServer({ databaseUrl: database.url, host: '127.0.0.1', port: 0, webRoot });
  try {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(server.url);
    await expect(page.getByRole('status')).toHaveText('主機與資料庫都正常');
    expect(errors).toEqual([]);
    await database.stop();
    await page.reload();
    await expect(page.getByRole('status')).toHaveText('主機正常，資料庫連不上');
  } finally {
    await server.close();
    await database.stop();
  }
});
