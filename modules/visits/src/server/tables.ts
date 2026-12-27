// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns, Day } from '@clinova/database';

export type VisitsTables = {
  'visits.visit': CommonColumns & {
    registration_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    doctor_id: string | null;
    chief_complaint: string | null; // core.note
    examination: string | null; // core.note
    treatment_note: string | null; // core.note
    weight_kg: string | null; // core.amount
    height_cm: string | null; // core.amount
    temperature_c: string | null; // core.amount
    systolic: number | null;
    diastolic: number | null;
    pulse: number | null;
    started_at: Date | null;
    completed_at: Date | null;
    department_code: string | null; // core.line
    identity_code: string | null; // core.line
    copay_code: string | null; // core.line
    benefit_code: string | null; // core.line
    referred_from: string | null; // core.line
    referred_to: string | null; // core.line
  };
  'visits.diagnosis': CommonColumns & {
    visit_id: string;
    seq: number;
    code_kind: 'icd10cm' | 'icd9cm' | null;
    code: string | null; // core.line
    name: string | null; // core.line
  };
};
