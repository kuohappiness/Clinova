// 每張表有哪些欄位，照 docs/tasks/database-tables.md〈每張表的欄位〉；和規格不一樣時測試會失敗。
// 表的順序是寫進資料庫的順序：後面的只連到前面的（imports.link 的 target_id 不是資料庫的外鍵，不受限）。
export const COLUMNS = {
  'accounts.staff': [
    'name', 'national_id', 'controlled_license', 'role', 'start_date', 'end_date',
  ],
  'accounts.account': [
    'login_name', 'staff_id', 'is_system', 'disabled_at',
  ],
  'codes.file': [
    'kind', 'title', 'file_date', 'sha256', 'row_count',
  ],
  'codes.diagnosis': [
    'file_id', 'kind', 'code', 'name_zh', 'name_en', 'usable', 'valid_from', 'valid_to',
  ],
  'codes.nhi_item': [
    'file_id', 'kind', 'code', 'name_zh', 'name_en', 'price', 'ingredient', 'strength', 'dosage_form', 'atc_code', 'rule_section', 'note', 'details',
    'valid_from', 'valid_to',
  ],
  'codes.institution': [
    'file_id', 'code', 'name', 'level', 'phone', 'address', 'valid_from', 'valid_to',
  ],
  'codes.term': [
    'file_id', 'kind', 'code', 'name', 'times_per_day', 'valid_from', 'valid_to',
  ],
  'codes.local_item': [
    'kind', 'short_code', 'name', 'unit', 'controlled_level', 'nhi_code', 'self_price', 'default_dose', 'default_frequency', 'default_route',
    'default_body_site', 'default_days', 'indication', 'caution', 'disabled_at',
  ],
  'imports.run': [
    'source', 'finished_at', 'counts',
  ],
  'imports.source_row': [
    'source', 'source_table', 'source_key', 'raw', 'state', 'reason', 'unresolved', 'last_run_id', 'missing_since',
  ],
  'imports.link': [
    'source_row_id', 'target_table', 'part', 'target_id', 'origin', 'base', 'state',
  ],
  'patients.patient': [
    'name', 'name_en', 'birth_date', 'sex', 'history', 'memo', 'registration_fee', 'merged_into', 'merged_at',
  ],
  'patients.patient_number': [
    'patient_id', 'kind', 'value', 'ended_on',
  ],
  'patients.contact': [
    'patient_id', 'kind', 'value', 'zip', 'label', 'seq',
  ],
  'patients.allergy': [
    'patient_id', 'substance', 'code', 'reaction', 'noted_on',
  ],
  'patients.special_status': [
    'patient_id', 'kind', 'code', 'name', 'note', 'valid_from', 'valid_to',
  ],
  'patients.same_person_check': [
    'patient_a', 'patient_b', 'reason', 'result', 'decided_at', 'decided_by',
  ],
  'registration.status': [
    'code', 'name', 'seq', 'enabled',
  ],
  'registration.registration': [
    'patient_id', 'payer', 'visit_date', 'session', 'room', 'doctor_id', 'queue_no', 'first_visit', 'status', 'registered_at',
  ],
  'visits.visit': [
    'registration_id', 'patient_id', 'payer', 'visit_date', 'doctor_id', 'chief_complaint', 'examination', 'treatment_note', 'weight_kg', 'height_cm',
    'temperature_c', 'systolic', 'diastolic', 'pulse', 'started_at', 'completed_at', 'department_code', 'identity_code', 'copay_code', 'benefit_code',
    'referred_from', 'referred_to',
  ],
  'visits.diagnosis': [
    'visit_id', 'seq', 'code_kind', 'code', 'name',
  ],
  'orders.course': [
    'visit_id', 'patient_id', 'payer', 'visit_date', 'max_times', 'note',
  ],
  'orders.prescription': [
    'visit_id', 'patient_id', 'payer', 'visit_date', 'kind', 'times', 'total_days', 'valid_to',
  ],
  'orders.order_item': [
    'visit_id', 'patient_id', 'payer', 'visit_date', 'seq', 'kind', 'funding', 'local_item_id', 'nhi_code', 'name', 'unit', 'dose', 'frequency_code',
    'days', 'total', 'route_code', 'body_site', 'note', 'dispense_by', 'prescription_id', 'course_id', 'prescriber_id', 'controlled_level',
    'prescriber_license',
  ],
  'orders.execution': [
    'order_item_id', 'visit_id', 'patient_id', 'payer', 'visit_date', 'staff_id', 'started_at', 'ended_at', 'procedure_code', 'note',
  ],
  'orders.dispensing': [
    'visit_ref', 'visit_id', 'patient_id', 'payer', 'visit_date', 'order_item_id', 'prescription_id', 'nth', 'drug_code', 'drug_name', 'quantity',
    'controlled_level', 'days', 'dispensed_on', 'dispensed_time', 'pharmacist_id',
  ],
  'orders.item_set': [
    'name', 'owner_id', 'disabled_at',
  ],
  'orders.item_set_line': [
    'set_id', 'seq', 'local_item_id', 'dose', 'frequency_code', 'days', 'total', 'route_code', 'body_site', 'note',
  ],
  'billing.charge': [
    'visit_id', 'patient_id', 'payer', 'visit_date', 'kind', 'category', 'code', 'name', 'order_item_id', 'execution_id', 'dispensing_id',
    'unit_price', 'quantity', 'amount',
  ],
  'billing.payment': [
    'visit_ref', 'visit_id', 'patient_id', 'payer', 'visit_date', 'kind', 'amount', 'method', 'paid_on', 'paid_time', 'received_by', 'refunded_on',
    'refunded_time', 'refund_method', 'refunded_by',
  ],
} as const;

export type TableName = keyof typeof COLUMNS;
export type ColumnName<T extends TableName> = (typeof COLUMNS)[T][number];
export const TABLE_NAMES = Object.keys(COLUMNS) as TableName[];
