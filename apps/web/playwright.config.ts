import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: 'e2e', forbidOnly: !!process.env.CI, reporter: 'list', use: { locale: 'zh-TW', timezoneId: 'Asia/Taipei' } });
