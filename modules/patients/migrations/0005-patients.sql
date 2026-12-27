-- 病人、號碼、聯絡方式、過敏、特殊身分與合併（docs/tasks/database-tables.md〈病人資料〉）。
create schema patients;

create table patients.patient (
  id bigint generated always as identity primary key,
  name core.line,
  name_en core.line,
  birth_date core.day constraint patient_birth_date_not_future check (birth_date <= core.today()),
  sex text check (sex in ('male', 'female', 'other')),
  history core.note,
  memo core.note,
  registration_fee core.amount,
  merged_into bigint references patients.patient,
  merged_at timestamptz,
  constraint patient_not_merged_into_self check (merged_into <> id),
  constraint patient_merged_together check ((merged_into is null) = (merged_at is null))
);
create index patient_merged_into on patients.patient (merged_into);
comment on column patients.patient.name is '有字顯示不出來時照存，列在待確認';
comment on column patients.patient.registration_fee is '這位病人固定的掛號費，0 是免收；空白是照一般收費';
comment on column patients.patient.merged_into is '併到哪一位；空白是沒有合併。清掉就拆開，其他資料都不搬動';

create table patients.patient_number (
  id bigint generated always as identity primary key,
  patient_id bigint not null references patients.patient on delete cascade,
  kind text not null check (kind in ('chart', 'national_id', 'resident_id', 'passport', 'other')),
  value core.line not null,
  ended_on core.day,
  constraint patient_number_id_upper check (kind = 'chart' or value !~ '[a-z]')
);
create unique index patient_number_chart_once on patients.patient_number (value) where kind = 'chart';
create index patient_number_patient on patients.patient_number (patient_id);
create index patient_number_value on patients.patient_number (value);
comment on column patients.patient_number.kind is '病歷號、身分證號、居留證號、護照號、其他（看不出是哪一種的）';
comment on column patients.patient_number.value is '病歷號不能重複，換掉的也不能再給別人；證件號碼可以重複，一律大寫';
comment on column patients.patient_number.ended_on is '換掉的日期；空白是現在用的，有待確認的是不知道哪天換掉';

create table patients.contact (
  id bigint generated always as identity primary key,
  patient_id bigint not null references patients.patient on delete cascade,
  kind text not null check (kind in ('phone', 'address', 'email')),
  value core.line not null,
  zip core.line,
  label core.line,
  seq int not null constraint contact_seq_positive check (seq > 0),
  constraint contact_seq_once unique (patient_id, kind, seq) deferrable
);
comment on column patients.contact.label is '例如住家、家屬';
comment on column patients.contact.seq is '排第幾個，1 是主要的';

create table patients.allergy (
  id bigint generated always as identity primary key,
  patient_id bigint not null references patients.patient on delete cascade,
  substance core.note not null,
  code core.line,
  reaction core.note,
  noted_on core.day
);
create index allergy_patient on patients.allergy (patient_id);
comment on column patients.allergy.substance is '藥品或成分；轉入的整段原文放這裡，不自動拆';
comment on column patients.allergy.code is '對得到的健保藥品代碼或 ATC 代碼，之後開藥提醒用';

create table patients.special_status (
  id bigint generated always as identity primary key,
  patient_id bigint not null references patients.patient on delete cascade,
  kind core.line not null,
  code core.line not null,
  name core.line,
  note core.note,
  valid_from core.day,
  valid_to core.day,
  constraint special_status_end_after_start check (valid_to >= valid_from)
);
create index special_status_patient on patients.special_status (patient_id);
comment on column patients.special_status.kind is '哪一類身分，例如健保身分、院所優待；代碼相同、類別不同的是兩種';
comment on column patients.special_status.valid_to is '空白是沒有期限；有待確認的不能當成沒有期限';

create table patients.same_person_check (
  id bigint generated always as identity primary key,
  patient_a bigint not null references patients.patient on delete cascade,
  patient_b bigint not null references patients.patient on delete cascade,
  reason core.line not null,
  result text check (result in ('same', 'different')),
  decided_at timestamptz,
  decided_by bigint references accounts.account,
  constraint same_person_check_smaller_first check (patient_a < patient_b),
  constraint same_person_check_once unique (patient_a, patient_b),
  constraint same_person_check_decided_together check (num_nulls(result, decided_at, decided_by) in (0, 3))
);
create index same_person_check_patient_b on patients.same_person_check (patient_b);
comment on column patients.same_person_check.reason is '為什麼要核對，例如證號相同但姓名和生日都不同';
comment on column patients.same_person_check.result is '空白是還沒核對；不是同一人的不會再列出來，也不能合併';

select core.add_common_columns('patients.patient');
select core.add_common_columns('patients.patient_number');
select core.add_common_columns('patients.contact');
select core.add_common_columns('patients.allergy');
select core.add_common_columns('patients.special_status');
select core.add_common_columns('patients.same_person_check');
alter table patients.patient
  add constraint patient_name_required check (name is not null or core.may_be_missing(imported, review, 'name')),
  add constraint patient_birth_date_required check (birth_date is not null or core.may_be_missing(imported, review, 'birth_date')),
  add constraint patient_sex_required check (sex is not null or core.may_be_missing(imported, review, 'sex'));
-- 不知道哪天換掉的（標待確認）不算現在用的。
create unique index patient_number_one_current_chart on patients.patient_number (patient_id) where kind = 'chart' and ended_on is null and not core.may_be_missing(imported, review, 'ended_on');

-- 這一份，和併到它底下的每一份（一層一層往下）。
create function patients.merged_from(patient bigint) returns setof bigint language sql stable as $$
  with recursive down (id) as (
    select merged_from.patient union select p.id from patients.patient p join down on p.merged_into = down.id
  ) select id from down
$$;

-- 同一個人的每一份病歷：用哪一份來查，結果都一樣。查一個人的就診、處方、費用時用它。
create function patients.same_person_ids(patient bigint) returns setof bigint language sql stable as $$
  with recursive up (id, merged_into) as (
    select p.id, p.merged_into from patients.patient p where p.id = same_person_ids.patient
    union select p.id, p.merged_into from patients.patient p join up on p.id = up.merged_into
  ) select patients.merged_from(id) from up where merged_into is null
$$;

-- 合併：不能繞成一圈；核對過不是同一人的不能併在一起，要先把核對的結果改掉。
create function patients.check_merge() returns trigger language plpgsql as $$
declare
  mine bigint[];
  theirs bigint[];
begin
  -- 一次只合併一份：兩邊同時互相合併時，後到的等前一個存完，才看得到繞成一圈。
  perform pg_advisory_xact_lock(hashtextextended('patients.merge', 0));
  if new.merged_into is null or new.merged_into = new.id then return new; end if;
  mine := array(select patients.merged_from(new.id));
  if new.merged_into = any (mine) then
    raise exception '合併繞成一圈' using errcode = 'check_violation', schema = 'patients', table = 'patient', constraint = 'patient_merge_no_cycle';
  end if;
  theirs := array(select patients.same_person_ids(new.merged_into));
  if exists (select from patients.same_person_check where result = 'different'
    and ((patient_a = any (mine) and patient_b = any (theirs)) or (patient_a = any (theirs) and patient_b = any (mine)))) then
    raise exception '核對過不是同一人，不能合併' using errcode = 'check_violation', schema = 'patients', table = 'patient', constraint = 'patient_merge_not_different';
  end if;
  return new;
end $$;
create trigger check_merge before update of merged_into on patients.patient for each row
  when (new.merged_into is distinct from old.merged_into) execute function patients.check_merge();

-- 拆開：兩邊有相同證號的，記下「不是同一人」，之後照證號合併時才不會又併回去。
create function patients.remember_split() returns trigger language plpgsql as $$
begin
  if new.id in (select patients.same_person_ids(old.merged_into)) then return null; end if;
  insert into patients.same_person_check (patient_a, patient_b, reason, result, decided_at, decided_by)
    select distinct least(a.patient_id, b.patient_id), greatest(a.patient_id, b.patient_id), '合併後又拆開', 'different', now(), current_setting('clinova.account')::bigint
    from patients.patient_number a join patients.patient_number b on b.value = a.value
    where a.kind <> 'chart' and b.kind <> 'chart'
      and a.patient_id in (select patients.merged_from(new.id)) and b.patient_id in (select patients.same_person_ids(old.merged_into))
  on conflict (patient_a, patient_b) do update set result = excluded.result, decided_at = excluded.decided_at, decided_by = excluded.decided_by
    where same_person_check.result is distinct from excluded.result;
  return null;
end $$;
create trigger remember_split after update of merged_into on patients.patient for each row
  when (old.merged_into is not null and new.merged_into is distinct from old.merged_into) execute function patients.remember_split();
