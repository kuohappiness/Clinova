// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns, Day } from '@clinova/database';

export type OrdersTables = {
  'orders.prescription': CommonColumns & {
    visit_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    kind: 'general' | 'chronic';
    times: number;
    total_days: number | null;
    valid_to: Day | null; // core.day
  };
  'orders.course': CommonColumns & {
    visit_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    max_times: number | null;
    note: string | null; // core.note
  };
  'orders.order_item': CommonColumns & {
    visit_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    seq: number;
    kind: 'drug' | 'procedure' | 'material' | 'other' | null;
    funding: 'nhi' | 'self' | null;
    local_item_id: string | null;
    nhi_code: string | null; // core.line
    name: string | null; // core.line
    unit: string | null; // core.line
    dose: string | null; // core.amount
    frequency_code: string | null; // core.line
    days: number | null;
    total: string | null; // core.amount
    route_code: string | null; // core.line
    body_site: string | null; // core.line
    note: string | null; // core.note
    dispense_by: 'own' | 'external' | null;
    prescription_id: string | null;
    course_id: string | null;
    prescriber_id: string | null;
    controlled_level: number | null;
    prescriber_license: string | null; // core.line
  };
  'orders.execution': CommonColumns & {
    order_item_id: string;
    visit_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    staff_id: string | null;
    started_at: Date | null;
    ended_at: Date | null;
    procedure_code: string | null; // core.line
    note: string | null; // core.note
  };
  'orders.dispensing': CommonColumns & {
    visit_ref: string;
    visit_id: string | null;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    order_item_id: string | null;
    prescription_id: string | null;
    nth: number;
    drug_code: string | null; // core.line
    drug_name: string | null; // core.line
    quantity: string | null; // core.amount
    controlled_level: number | null;
    days: number | null;
    dispensed_on: Day | null; // core.day
    dispensed_time: string | null;
    pharmacist_id: string | null;
  };
  'orders.item_set': CommonColumns & {
    name: string; // core.line
    owner_id: string | null;
    disabled_at: Date | null;
  };
  'orders.item_set_line': CommonColumns & {
    set_id: string;
    seq: number;
    local_item_id: string;
    dose: string | null; // core.amount
    frequency_code: string | null; // core.line
    days: number | null;
    total: string | null; // core.amount
    route_code: string | null; // core.line
    body_site: string | null; // core.line
    note: string | null; // core.note
  };
};
