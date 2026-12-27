-- 處方箋、療程、處方與處置、執行、調劑、常用組合（docs/tasks/database-tables.md〈處方與處置〉）。
create schema orders;

create table orders.prescription (
  id bigint generated always as identity primary key,
  visit_id bigint not null,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  kind text not null check (kind in ('general', 'chronic')),
  times int not null constraint prescription_times_positive check (times > 0),
  total_days int constraint prescription_total_days_positive check (total_days > 0),
  valid_to core.day,
  constraint prescription_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint prescription_general_once check (kind = 'chronic' or times = 1),
  constraint prescription_valid_after_visit check (valid_to >= visit_date),
  -- 處方項目連到這兩欄：處方箋要是同一次就診開的。
  constraint prescription_for_item unique (id, visit_id)
);
create index prescription_visit on orders.prescription (visit_id);
comment on column orders.prescription.kind is '一般或慢性病連續';
comment on column orders.prescription.times is '可調劑幾次；一般的只能 1 次';

create table orders.course (
  id bigint generated always as identity primary key,
  visit_id bigint not null,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  max_times int constraint course_max_times_positive check (max_times > 0),
  note core.note,
  constraint course_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade
);
create index course_visit on orders.course (visit_id);
comment on column orders.course.visit_id is '開這個療程的那次就診，也是第一次；做了哪幾次看執行紀錄';

create table orders.order_item (
  id bigint generated always as identity primary key,
  visit_id bigint not null,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  seq int not null constraint order_item_seq_positive check (seq > 0),
  kind text check (kind in ('drug', 'procedure', 'material', 'other')),
  funding text check (funding in ('nhi', 'self')),
  local_item_id bigint references codes.local_item,
  nhi_code core.line,
  name core.line,
  unit core.line,
  dose core.amount,
  frequency_code core.line,
  days int constraint order_item_days_range check (days between 1 and 999),
  total core.amount,
  route_code core.line,
  body_site core.line,
  note core.note,
  dispense_by text check (dispense_by in ('own', 'external')),
  prescription_id bigint,
  course_id bigint references orders.course,
  prescriber_id bigint references accounts.staff,
  controlled_level int constraint order_item_controlled_level_range check (controlled_level between 1 and 4),
  prescriber_license core.line,
  constraint order_item_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint order_item_same_visit_prescription foreign key (prescription_id, visit_id) references orders.prescription (id, visit_id),
  constraint order_item_self_paid_only check (payer = 'nhi' or funding = 'self'),
  constraint order_item_seq_once unique (visit_id, seq) deferrable,
  -- 費用連到這兩欄：只能連同一次就診開的。
  constraint order_item_for_charge unique (id, visit_id)
);
create index order_item_patient on orders.order_item (patient_id, visit_date);
create index order_item_prescription on orders.order_item (prescription_id);
create index order_item_course on orders.order_item (course_id);
comment on column orders.order_item.funding is '這一項是健保還是自費；純自費那一筆只能是自費';
comment on column orders.order_item.nhi_code is '當時的健保代碼；名稱、單位、管制級別、執照號碼也都是當時的';
comment on column orders.order_item.dispense_by is '自己調劑或交付；只有藥品才有，交付的一定要有處方箋';
comment on column orders.order_item.prescription_id is '交付的，和自己調劑的連續處方；要是同一次就診開的';

create table orders.execution (
  id bigint generated always as identity primary key,
  order_item_id bigint not null references orders.order_item,
  visit_id bigint not null,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  staff_id bigint references accounts.staff,
  started_at timestamptz,
  ended_at timestamptz,
  procedure_code core.line,
  note core.note,
  constraint execution_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint execution_ended_after_started check (ended_at >= started_at),
  constraint execution_for_charge unique (id, visit_id)
);
create index execution_order_item on orders.execution (order_item_id);
create index execution_visit on orders.execution (visit_id);
comment on column orders.execution.visit_id is '在哪一次就診做的，可以和開立的那次不同；病人、健保或純自費、日期跟著這一次';
comment on column orders.execution.procedure_code is '手術碼';

create table orders.dispensing (
  id bigint generated always as identity primary key,
  visit_ref bigint not null,
  visit_id bigint,
  patient_id bigint not null references patients.patient,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  order_item_id bigint references orders.order_item,
  prescription_id bigint references orders.prescription,
  nth int not null constraint dispensing_nth_positive check (nth > 0),
  drug_code core.line,
  drug_name core.line,
  quantity core.amount,
  controlled_level int constraint dispensing_controlled_level_range check (controlled_level between 1 and 4),
  days int constraint dispensing_days_positive check (days > 0),
  dispensed_on core.day,
  dispensed_time time,
  pharmacist_id bigint references accounts.staff,
  constraint dispensing_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint dispensing_visit_ref_same check (visit_id = visit_ref),
  constraint dispensing_nth_once unique (order_item_id, nth),
  constraint dispensing_time_needs_day check (dispensed_on is not null or dispensed_time is null),
  constraint dispensing_for_charge unique (id, visit_id)
);
create index dispensing_visit on orders.dispensing (visit_id);
create index dispensing_prescription on orders.dispensing (prescription_id);
create index dispensing_patient on orders.dispensing (patient_id, visit_date);
comment on column orders.dispensing.visit_ref is '在哪一次就診領的；就診刪掉後編號還在，這一列自己記得是誰的';
comment on column orders.dispensing.visit_id is '就診刪掉時清成空白';
comment on column orders.dispensing.order_item_id is '處方刪掉時清成空白，處方箋也是';
comment on column orders.dispensing.nth is '第幾次領';
comment on column orders.dispensing.dispensed_on is '空白是還沒領；有待確認的不能當成還沒領';

create table orders.item_set (
  id bigint generated always as identity primary key,
  name core.line not null,
  owner_id bigint references accounts.staff,
  disabled_at timestamptz
);
comment on column orders.item_set.owner_id is '哪一位醫師的；空白是大家共用';

create table orders.item_set_line (
  id bigint generated always as identity primary key,
  set_id bigint not null references orders.item_set on delete cascade,
  seq int not null constraint item_set_line_seq_positive check (seq > 0),
  local_item_id bigint not null references codes.local_item,
  dose core.amount,
  frequency_code core.line,
  days int constraint item_set_line_days_positive check (days > 0),
  total core.amount,
  route_code core.line,
  body_site core.line,
  note core.note,
  constraint item_set_line_seq_once unique (set_id, seq) deferrable
);
comment on column orders.item_set_line.dose is '空白就用品項的預設；頻率、天數、總量、途徑、部位、備註也是';

select core.add_common_columns('orders.prescription');
select core.add_common_columns('orders.course');
select core.add_common_columns('orders.order_item');
select core.add_common_columns('orders.execution');
select core.add_common_columns('orders.dispensing');
select core.add_common_columns('orders.item_set');
select core.add_common_columns('orders.item_set_line');
alter table orders.prescription
  add constraint prescription_total_days_required check (total_days is not null or core.may_be_missing(imported, review, 'total_days')),
  add constraint prescription_valid_to_required check (valid_to is not null or core.may_be_missing(imported, review, 'valid_to'));
alter table orders.course
  add constraint course_max_times_required check (max_times is not null or core.may_be_missing(imported, review, 'max_times'));
alter table orders.order_item
  add constraint order_item_kind_required check (kind is not null or core.may_be_missing(imported, review, 'kind')),
  add constraint order_item_funding_required check (funding is not null or core.may_be_missing(imported, review, 'funding')),
  add constraint order_item_name_required check (name is not null or core.may_be_missing(imported, review, 'name')),
  add constraint order_item_total_required check (total is not null or core.may_be_missing(imported, review, 'total')),
  add constraint order_item_prescriber_id_required check (prescriber_id is not null or core.may_be_missing(imported, review, 'prescriber_id')),
  add constraint order_item_dispense_drug_only check (kind = 'drug' or dispense_by is null or imported),
  add constraint order_item_external_needs_prescription check (dispense_by = 'own' or prescription_id is not null or dispense_by is null or imported);
alter table orders.execution
  add constraint execution_staff_id_required check (staff_id is not null or core.may_be_missing(imported, review, 'staff_id'));
alter table orders.dispensing
  add constraint dispensing_drug_name_required check (drug_name is not null or core.may_be_missing(imported, review, 'drug_name')),
  add constraint dispensing_quantity_required check (quantity is not null or core.may_be_missing(imported, review, 'quantity'));
