// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns } from '@clinova/database';
import type { Generated } from 'kysely';

export type AccountsTables = {
  'accounts.staff': CommonColumns & {
    name: string | null; // core.line
    national_id: string | null; // core.line
    controlled_license: string | null; // core.line
    role: 'doctor' | 'pharmacist' | 'nurse' | 'therapist' | 'other' | null;
    start_date: string | null; // core.day
    end_date: string | null; // core.day
  };
  'accounts.account': CommonColumns & {
    login_name: string; // core.line
    staff_id: string | null;
    is_system: Generated<boolean>;
    disabled_at: Date | null;
  };
};
