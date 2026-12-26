import { Health } from '@clinova/shared';
import { useEffect, useState } from 'react';

type Status = 'checking' | 'ok' | 'database-down' | 'host-down';
const TEXT: Record<Status, string> = {
  checking: '連線中…',
  ok: '主機與資料庫都正常',
  'database-down': '主機正常，資料庫連不上',
  'host-down': '連不到主機',
};

async function checkHealth(): Promise<Status> {
  try {
    const { database } = Health.parse(await (await fetch('/api/health')).json());
    return database === 'ok' ? 'ok' : 'database-down';
  } catch {
    return 'host-down';
  }
}

/** 骨架的首頁：只確認畫面、主機與資料庫三層接得起來。 */
export function App() {
  const [status, setStatus] = useState<Status>('checking');
  useEffect(() => { void checkHealth().then(setStatus); }, []);
  return (
    <main className="grid min-h-screen place-content-center gap-2 text-center">
      <h1 className="text-3xl font-semibold">Clinova</h1>
      <p role="status">{TEXT[status]}</p>
      <p className="text-sm text-neutral-500">開發中，還不能用於實際看診</p>
    </main>
  );
}
