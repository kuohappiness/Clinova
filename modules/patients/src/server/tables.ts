// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns, Day } from '@clinova/database';

export type PatientsTables = {
  'patients.patient': CommonColumns & {
    name: string | null; // core.line
    name_en: string | null; // core.line
    birth_date: Day | null; // core.day
    sex: 'male' | 'female' | 'other' | null;
    history: string | null; // core.note
    memo: string | null; // core.note
    registration_fee: string | null; // core.amount
    merged_into: string | null;
    merged_at: Date | null;
  };
  'patients.patient_number': CommonColumns & {
    patient_id: string;
    kind: 'chart' | 'national_id' | 'resident_id' | 'passport' | 'other';
    value: string; // core.line
    ended_on: Day | null; // core.day
  };
  'patients.contact': CommonColumns & {
    patient_id: string;
    kind: 'phone' | 'address' | 'email';
    value: string; // core.line
    zip: string | null; // core.line
    label: string | null; // core.line
    seq: number;
  };
  'patients.allergy': CommonColumns & {
    patient_id: string;
    substance: string; // core.note
    code: string | null; // core.line
    reaction: string | null; // core.note
    noted_on: Day | null; // core.day
  };
  'patients.special_status': CommonColumns & {
    patient_id: string;
    kind: string; // core.line
    code: string; // core.line
    name: string | null; // core.line
    note: string | null; // core.note
    valid_from: Day | null; // core.day
    valid_to: Day | null; // core.day
  };
  'patients.same_person_check': CommonColumns & {
    patient_a: string;
    patient_b: string;
    reason: string; // core.line
    result: 'same' | 'different' | null;
    decided_at: Date | null;
    decided_by: string | null;
  };
};
