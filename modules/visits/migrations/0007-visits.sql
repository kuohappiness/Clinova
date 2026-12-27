-- 就診與診斷（docs/tasks/database-tables.md〈看診〉）。
create schema visits;

create table visits.visit (
  id bigint generated always as identity primary key,
  registration_id bigint not null constraint visit_registration_once unique,
  patient_id bigint not null,
  payer text not null check (payer in ('nhi', 'self')),
  visit_date core.day not null,
  doctor_id bigint references accounts.staff,
  chief_complaint core.note,
  examination core.note,
  treatment_note core.note,
  weight_kg core.amount constraint visit_weight_range check (weight_kg > 0 and weight_kg <= 700),
  height_cm core.amount constraint visit_height_range check (height_cm > 0 and height_cm <= 300),
  temperature_c core.amount constraint visit_temperature_range check (temperature_c between 20 and 50),
  systolic int constraint visit_systolic_range check (systolic between 1 and 400),
  diastolic int constraint visit_diastolic_range check (diastolic between 1 and 400),
  pulse int constraint visit_pulse_range check (pulse between 1 and 400),
  started_at timestamptz,
  completed_at timestamptz,
  department_code core.line,
  identity_code core.line,
  copay_code core.line,
  benefit_code core.line,
  referred_from core.line,
  referred_to core.line,
  constraint visit_same_as_registration foreign key (registration_id, patient_id, payer, visit_date)
    references registration.registration (id, patient_id, payer, visit_date) on update cascade,
  constraint visit_completed_after_started check (completed_at >= started_at),
  constraint visit_nhi_only check (payer = 'nhi' or num_nonnulls(department_code, identity_code, copay_code, benefit_code) = 0)
);
create index visit_patient on visits.visit (patient_id, visit_date);
comment on column visits.visit.patient_id is '這一欄和健保或純自費、日期都跟著掛號，要更正就改掛號';
comment on column visits.visit.doctor_id is '實際看診的醫師；還沒開始看的時候空白';
comment on column visits.visit.completed_at is '跟著掛號的狀態記下或清掉；是不是完診看掛號的狀態';
comment on column visits.visit.department_code is '當時的科別；純自費的不能填，身分、部分負擔代號、給付類別也是';
comment on column visits.visit.referred_from is '由哪家院所轉來（代碼）';
comment on column visits.visit.referred_to is '轉到哪家院所（代碼）';

create table visits.diagnosis (
  id bigint generated always as identity primary key,
  visit_id bigint not null references visits.visit on delete cascade,
  seq int not null constraint diagnosis_seq_positive check (seq > 0),
  code_kind text check (code_kind in ('icd10cm', 'icd9cm')),
  code core.line,
  name core.line,
  constraint diagnosis_seq_once unique (visit_id, seq) deferrable
);
comment on column visits.diagnosis.seq is '1 是主診斷';
comment on column visits.diagnosis.name is '當時的名稱';

select core.add_common_columns('visits.visit');
select core.add_common_columns('visits.diagnosis');
alter table visits.visit
  add constraint visit_doctor_id_required check (doctor_id is not null or num_nonnulls(started_at, completed_at) = 0 or core.may_be_missing(imported, review, 'doctor_id'));
alter table visits.diagnosis
  add constraint diagnosis_code_required check (code is not null or core.may_be_missing(imported, review, 'code')),
  add constraint diagnosis_name_required check (name is not null or core.may_be_missing(imported, review, 'name')),
  add constraint diagnosis_code_kind_required check (code_kind is not null or code is null or core.may_be_missing(imported, review, 'code_kind'));
