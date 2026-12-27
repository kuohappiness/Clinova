-- 人員與帳號（docs/tasks/database-tables.md〈帳號〉）。
create schema accounts;

create table accounts.staff (
  id bigint generated always as identity primary key,
  name core.line,
  national_id core.line,
  controlled_license core.line,
  role text check (role in ('doctor', 'pharmacist', 'nurse', 'therapist', 'other')),
  start_date core.day,
  end_date core.day,
  constraint staff_end_after_start check (end_date >= start_date)
);
comment on column accounts.staff.national_id is '身分證號或居留證號，申報要用';
comment on column accounts.staff.controlled_license is '管制藥品使用執照號碼';
comment on column accounts.staff.role is '醫師、藥師（含藥劑生）、護理、治療師、其他';
comment on column accounts.staff.end_date is '空白是在職；有待確認的不能當成在職';

-- 密碼做登入時再加。
create table accounts.account (
  id bigint generated always as identity primary key,
  login_name core.line not null,
  staff_id bigint references accounts.staff,
  is_system boolean not null default false,
  disabled_at timestamptz
);
create unique index account_login_name_once on accounts.account (lower(login_name));
comment on column accounts.account.staff_id is '是哪一位人員；櫃台共用的帳號可以空白';
comment on column accounts.account.is_system is '系統自己用的（例如轉入資料時），不能登入';
comment on column accounts.account.disabled_at is '空白是使用中';

select core.add_common_columns('accounts.staff');
select core.add_common_columns('accounts.account');
alter table accounts.staff
  add constraint staff_name_required check (name is not null or core.may_be_missing(imported, review, 'name')),
  add constraint staff_role_required check (role is not null or core.may_be_missing(imported, review, 'role'));

-- 編號一定是 1（packages/database 的 SYSTEM_ACCOUNT_ID），建立它的就是它自己。
insert into accounts.account (login_name, is_system) values ('system', true);
