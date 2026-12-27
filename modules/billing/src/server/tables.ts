// 由 apps/server/tests/schema.test.ts 照資料庫產生，不手改。改了 migrations/ 之後更新：pnpm test apps/server/tests/schema.test.ts -u
import type { CommonColumns, Day } from '@clinova/database';

export type BillingTables = {
  'billing.charge': CommonColumns & {
    visit_id: string;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    kind: 'nhi_points' | 'copay' | 'copay_government' | 'self' | 'discount' | null;
    category: string | null; // core.line
    code: string | null; // core.line
    name: string | null; // core.line
    order_item_id: string | null;
    execution_id: string | null;
    dispensing_id: string | null;
    unit_price: string | null; // core.amount
    quantity: string | null; // core.amount
    amount: string | null; // core.amount
  };
  'billing.payment': CommonColumns & {
    visit_ref: string;
    visit_id: string | null;
    patient_id: string;
    payer: 'nhi' | 'self';
    visit_date: Day; // core.day
    kind: 'charge' | 'deposit' | 'debt';
    amount: string | null; // core.amount
    method: 'cash' | 'card' | 'transfer' | 'other' | null;
    paid_on: Day | null; // core.day
    paid_time: string | null;
    received_by: string | null;
    refunded_on: Day | null; // core.day
    refunded_time: string | null;
    refund_method: 'cash' | 'card' | 'transfer' | 'other' | null;
    refunded_by: string | null;
  };
};
