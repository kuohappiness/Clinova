-- 病人狀態與掛號（docs/tasks/database-tables.md〈掛號〉）。
create schema registration;

-- 只有這幾欄，沒有共同的欄位：種類由升級檔增加，不是使用者輸入的資料。
create table registration.status (
  code text primary key constraint status_code_format check (code ~ '^[a-z]+(_[a-z]+)*$'),
  name core.line not null,
  seq int not null constraint status_seq_once unique deferrable,
  enabled boolean not null default true
);
insert into registration.status (code, name, seq) values ('waiting', '候診', 1), ('in_progress', '看診', 2), ('done', '完診', 3);
comment on column registration.status.name is '畫面上顯示的名稱';
comment on column registration.status.enabled is '有沒有打開';

create table registration.registration (
  id bigint generated always as identity primary key,
  patient_id bigint not null references patients.patient,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  session text check (session in ('morning', 'afternoon', 'evening')),
  room core.line,
  doctor_id bigint references accounts.staff,
  queue_no int constraint registration_queue_no_positive check (queue_no > 0),
  first_visit boolean,
  status text not null references registration.status,
  registered_at timestamptz,
  -- 就診連到這四欄：更正病人、日期、健保或純自費時，資料庫一路改到底。
  constraint registration_for_visit unique (id, patient_id, payer, visit_date)
);
create index registration_patient on registration.registration (patient_id, visit_date);
comment on column registration.registration.patient_id is '掛在哪一份病歷底下；合併之後也不改，拆開時才分得回去';
comment on column registration.registration.payer is '健保或純自費';
comment on column registration.registration.visit_date is '可以是以後的日期，留給預約';
comment on column registration.registration.room is '診別';
comment on column registration.registration.queue_no is '可以跳號；看診中加開的純自費可以空白';
comment on column registration.registration.status is '是不是完診以這裡為準';

select core.add_common_columns('registration.registration');
alter table registration.registration
  add constraint registration_session_required check (session is not null or core.may_be_missing(imported, review, 'session')),
  add constraint registration_doctor_id_required check (doctor_id is not null or core.may_be_missing(imported, review, 'doctor_id')),
  add constraint registration_registered_at_required check (registered_at is not null or core.may_be_missing(imported, review, 'registered_at')),
  -- 沒有寫診別的算同一診。不用唯一索引：索引不能延後檢查，對調與順移會撞到。
  add constraint registration_queue_no_once exclude using btree (visit_date with =, session with =, (coalesce(room::text, '')) with =, queue_no with =) where (not imported) deferrable;
