-- 費用明細與收付款（docs/tasks/database-tables.md〈批價〉）。
create schema billing;

create table billing.charge (
  id bigint generated always as identity primary key,
  visit_id bigint not null,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  kind text check (kind in ('nhi_points', 'copay', 'copay_government', 'self', 'discount')),
  category core.line,
  code core.line,
  name core.line,
  order_item_id bigint,
  execution_id bigint,
  dispensing_id bigint,
  unit_price core.amount,
  quantity core.amount,
  amount core.amount,
  constraint charge_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint charge_same_visit_order_item foreign key (order_item_id, visit_id) references orders.order_item (id, visit_id),
  constraint charge_same_visit_execution foreign key (execution_id, visit_id) references orders.execution (id, visit_id),
  constraint charge_same_visit_dispensing foreign key (dispensing_id, visit_id) references orders.dispensing (id, visit_id),
  constraint charge_self_paid_only check (payer = 'nhi' or kind in ('self', 'discount')),
  constraint charge_one_link check (num_nonnulls(order_item_id, execution_id, dispensing_id) <= 1)
);
create index charge_visit on billing.charge (visit_id);
create index charge_patient on billing.charge (patient_id, visit_date);
create index charge_order_item on billing.charge (order_item_id);
create index charge_execution on billing.charge (execution_id);
create index charge_dispensing on billing.charge (dispensing_id);
comment on column billing.charge.kind is '健保點數、部分負擔、政府代付的部分負擔、自費、減免；純自費那一筆只能是自費或減免';
comment on column billing.charge.order_item_id is '在開立的那次就診算的連處方；掛號費這類三欄都空白';
comment on column billing.charge.execution_id is '療程之後幾次才算的，連那次的執行';
comment on column billing.charge.dispensing_id is '連續處方之後幾次才算的，連那次的調劑';
comment on column billing.charge.amount is '點數或金額，照原本的小數；減免也存正數，算的時候才減';

create table billing.payment (
  id bigint generated always as identity primary key,
  visit_ref bigint not null,
  visit_id bigint,
  patient_id bigint not null references patients.patient,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  kind text not null check (kind in ('charge', 'deposit', 'debt')),
  amount core.amount,
  method text check (method in ('cash', 'card', 'transfer', 'other')),
  paid_on core.day,
  paid_time time,
  received_by bigint references accounts.account,
  refunded_on core.day,
  refunded_time time,
  refund_method text check (refund_method in ('cash', 'card', 'transfer', 'other')),
  refunded_by bigint references accounts.account,
  constraint payment_same_as_visit foreign key (visit_id, patient_id, payer, visit_date)
    references visits.visit (id, patient_id, payer, visit_date) on update cascade,
  constraint payment_visit_ref_same check (visit_id = visit_ref),
  constraint payment_refund_deposit_only check (kind = 'deposit' or num_nonnulls(refunded_on, refunded_time, refund_method, refunded_by) = 0),
  constraint payment_refund_needs_day check (refunded_on is not null or num_nonnulls(refunded_time, refund_method, refunded_by) = 0),
  constraint payment_refund_after_paid check (refunded_on > paid_on or (refunded_on = paid_on and (refunded_time >= paid_time or refunded_time is null or paid_time is null)))
);
create index payment_visit on billing.payment (visit_id);
create index payment_patient on billing.payment (patient_id, visit_date);
create index payment_paid_on on billing.payment (paid_on);
create index payment_refunded_on on billing.payment (refunded_on);
comment on column billing.payment.visit_ref is '哪一次就診的；就診刪掉後編號還在，這一列自己記得是誰的';
comment on column billing.payment.visit_id is '就診刪掉時清成空白，之後列成待處理';
comment on column billing.payment.kind is '收費、押金、還欠款';
comment on column billing.payment.refunded_on is '押金退還的日期；空白是還沒退，有待確認的不能當成還沒退';

select core.add_common_columns('billing.charge');
select core.add_common_columns('billing.payment');
alter table billing.charge
  add constraint charge_kind_required check (kind is not null or core.may_be_missing(imported, review, 'kind')),
  add constraint charge_category_required check (category is not null or core.may_be_missing(imported, review, 'category')),
  add constraint charge_name_required check (name is not null or core.may_be_missing(imported, review, 'name')),
  add constraint charge_amount_required check (amount is not null or core.may_be_missing(imported, review, 'amount'));
alter table billing.payment
  add constraint payment_amount_required check (amount is not null or core.may_be_missing(imported, review, 'amount')),
  add constraint payment_method_required check (method is not null or core.may_be_missing(imported, review, 'method')),
  add constraint payment_paid_on_required check (paid_on is not null or core.may_be_missing(imported, review, 'paid_on')),
  add constraint payment_paid_time_required check (paid_time is not null or core.may_be_missing(imported, review, 'paid_time')),
  add constraint payment_received_by_required check (received_by is not null or core.may_be_missing(imported, review, 'received_by'));
