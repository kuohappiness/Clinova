import { execFileSync } from 'node:child_process';

/** 用 root 跑時（雲端），換成安裝 PostgreSQL 時建好的使用者；其他情況就用自己。 */
export const postgresUser = () => (process.getuid?.() === 0 ? { uid: idOf('-u'), gid: idOf('-g') } : undefined);
const idOf = (flag: '-u' | '-g'): number => Number(execFileSync('id', [flag, 'postgres'], { encoding: 'utf8' }));
