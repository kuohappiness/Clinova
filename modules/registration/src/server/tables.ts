// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns, Day } from '@clinova/database';
import type { Generated } from 'kysely';

export type RegistrationTables = {
  'registration.status': {
    code: string;
    name: string; // core.line
    seq: number;
    enabled: Generated<boolean>;
  };
  'registration.registration': CommonColumns & {
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    session: 'morning' | 'afternoon' | 'evening' | null;
    room: string | null; // core.line
    doctor_id: string | null;
    queue_no: number | null;
    first_visit: boolean | null;
    status: string;
    registered_at: Date | null;
  };
};
