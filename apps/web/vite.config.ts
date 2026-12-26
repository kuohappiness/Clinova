import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // pnpm --filter @clinova/web dev：畫面由 Vite 送，/api 轉給另外開著的主程式。
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
});
