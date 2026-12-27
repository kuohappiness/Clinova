// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns } from '@clinova/database';
import type { Generated } from 'kysely';

export type CodesTables = {
  'codes.file': CommonColumns & {
    kind: 'diagnosis' | 'drug' | 'fee' | 'institution' | 'term' | 'legacy';
    title: string; // core.line
    file_date: string | null; // core.day
    sha256: string;
    row_count: number;
  };
  'codes.diagnosis': CommonColumns & {
    file_id: string;
    kind: 'icd10cm' | 'icd10pcs' | 'icd9cm' | 'icd9pcs';
    code: string; // core.line
    name_zh: string | null; // core.line
    name_en: string | null; // core.line
    usable: boolean | null;
    valid_from: string | null; // core.day
    valid_to: string | null; // core.day
  };
  'codes.nhi_item': CommonColumns & {
    file_id: string;
    kind: 'drug' | 'fee' | 'material';
    code: string; // core.line
    name_zh: string | null; // core.line
    name_en: string | null; // core.line
    price: string | null; // core.amount
    ingredient: string | null; // core.note
    strength: string | null; // core.line
    dosage_form: string | null; // core.line
    atc_code: string | null; // core.line
    rule_section: string | null; // core.note
    note: string | null; // core.note
    details: Generated<Record<string, unknown>>;
    valid_from: string | null; // core.day
    valid_to: string | null; // core.day
  };
  'codes.institution': CommonColumns & {
    file_id: string;
    code: string; // core.line
    name: string; // core.line
    level: string | null; // core.line
    phone: string | null; // core.line
    address: string | null; // core.line
    valid_from: string | null; // core.day
    valid_to: string | null; // core.day
  };
  'codes.term': CommonColumns & {
    file_id: string;
    kind: 'frequency' | 'route' | 'department' | 'copay' | 'benefit' | 'identity';
    code: string; // core.line
    name: string; // core.line
    times_per_day: string | null; // core.amount
    valid_from: string | null; // core.day
    valid_to: string | null; // core.day
  };
  'codes.local_item': CommonColumns & {
    kind: 'drug' | 'procedure' | 'material' | 'other';
    short_code: string | null; // core.line
    name: string | null; // core.line
    unit: string | null; // core.line
    controlled_level: number | null;
    nhi_code: string | null; // core.line
    self_price: string | null; // core.amount
    default_dose: string | null; // core.amount
    default_frequency: string | null; // core.line
    default_route: string | null; // core.line
    default_body_site: string | null; // core.line
    default_days: number | null;
    indication: string | null; // core.note
    caution: string | null; // core.note
    disabled_at: Date | null;
  };
};
