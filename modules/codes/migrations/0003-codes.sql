-- 代碼檔：官方的代碼與院所自訂的品項（docs/tasks/database-tables.md〈代碼檔〉）。
-- 官方的代碼一段有效期間一列。起日空白是不知道從哪天，迄日空白是還有效；兩天都算在內，期間不能重疊，
-- 所以用就診那天去查最多只有一列。
create schema codes;

create table codes.file (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('diagnosis', 'drug', 'fee', 'institution', 'term', 'legacy')),
  title core.line not null,
  file_date core.day,
  sha256 text not null constraint file_sha256_format check (sha256 ~ '^[0-9a-f]{64}$'),
  row_count int not null constraint file_row_count_not_negative check (row_count >= 0),
  constraint file_once unique (kind, sha256)
);
comment on column codes.file.kind is '診斷碼、藥品、支付標準、院所名冊、其他小代碼、從舊系統補的';
comment on column codes.file.title is '檔案的名稱與版本';
comment on column codes.file.file_date is '官方標示的日期';
comment on column codes.file.sha256 is '檔案的指紋，同一個檔不重複匯入';
comment on column codes.file.row_count is '檔裡有幾列，拿來核對';

create table codes.diagnosis (
  id bigint generated always as identity primary key,
  file_id bigint not null references codes.file,
  kind text not null check (kind in ('icd10cm', 'icd10pcs', 'icd9cm', 'icd9pcs')),
  code core.line not null constraint diagnosis_code_format check (code !~ '[a-z. \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]'),
  name_zh core.line,
  name_en core.line,
  usable boolean,
  valid_from core.day,
  valid_to core.day,
  constraint diagnosis_named check (num_nonnulls(name_zh, name_en) > 0),
  constraint diagnosis_end_after_start check (valid_to >= valid_from),
  constraint diagnosis_no_overlap exclude using gist (kind with =, code with =, daterange(valid_from, valid_to, '[]') with &&)
);
comment on column codes.diagnosis.kind is '診斷碼（cm）或手術處置碼（pcs），ICD-10 或 ICD-9';
comment on column codes.diagnosis.code is '不含小數點';
comment on column codes.diagnosis.usable is '可不可以拿來申報（分類的標題不行）；空白是不知道';

create table codes.nhi_item (
  id bigint generated always as identity primary key,
  file_id bigint not null references codes.file,
  kind text not null check (kind in ('drug', 'fee', 'material')),
  code core.line not null constraint nhi_item_code_upper check (code !~ '[a-z]'),
  name_zh core.line,
  name_en core.line,
  price core.amount,
  ingredient core.note,
  strength core.line,
  dosage_form core.line,
  atc_code core.line,
  rule_section core.note,
  note core.note,
  details jsonb not null default '{}' constraint nhi_item_details_object check (jsonb_typeof(details) = 'object'),
  valid_from core.day,
  valid_to core.day,
  constraint nhi_item_named check (num_nonnulls(name_zh, name_en) > 0),
  constraint nhi_item_end_after_start check (valid_to >= valid_from),
  constraint nhi_item_no_overlap exclude using gist (code with =, daterange(valid_from, valid_to, '[]') with &&)
);
comment on column codes.nhi_item.kind is '藥品、支付標準（診療項目）、特材';
comment on column codes.nhi_item.price is '這段期間的支付價或點數；空白是官方沒寫，不當成 0';
comment on column codes.nhi_item.strength is '規格量與單位';
comment on column codes.nhi_item.atc_code is '之後查重複用藥要用';
comment on column codes.nhi_item.rule_section is '給付規定的章節';
comment on column codes.nhi_item.note is '官方的備註';
comment on column codes.nhi_item.details is '官方檔裡其他的欄位，原樣留著';

create table codes.institution (
  id bigint generated always as identity primary key,
  file_id bigint not null references codes.file,
  code core.line not null,
  name core.line not null,
  level core.line,
  phone core.line,
  address core.line,
  valid_from core.day,
  valid_to core.day,
  constraint institution_end_after_start check (valid_to >= valid_from),
  constraint institution_no_overlap exclude using gist (code with =, daterange(valid_from, valid_to, '[]') with &&)
);
comment on column codes.institution.level is '特約類別：醫學中心、區域醫院、地區醫院、診所、藥局等';

create table codes.term (
  id bigint generated always as identity primary key,
  file_id bigint not null references codes.file,
  kind text not null check (kind in ('frequency', 'route', 'department', 'copay', 'benefit', 'identity')),
  code core.line not null,
  name core.line not null,
  times_per_day core.amount,
  valid_from core.day,
  valid_to core.day,
  constraint term_times_only_for_frequency check (times_per_day is null or kind = 'frequency'),
  constraint term_end_after_start check (valid_to >= valid_from),
  constraint term_no_overlap exclude using gist (kind with =, code with =, daterange(valid_from, valid_to, '[]') with &&)
);
comment on column codes.term.kind is '用藥頻率、途徑或部位、就醫科別、部分負擔代號、給付類別、病人身分';
comment on column codes.term.code is '大小寫不同算不同的代碼';
comment on column codes.term.times_per_day is '算總量用；算不出來的（例如需要時使用）空白';

create table codes.local_item (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('drug', 'procedure', 'material', 'other')),
  short_code core.line,
  name core.line,
  unit core.line,
  controlled_level int constraint local_item_controlled_level_range check (controlled_level between 1 and 4),
  nhi_code core.line,
  self_price core.amount,
  default_dose core.amount,
  default_frequency core.line,
  default_route core.line,
  default_body_site core.line,
  default_days int constraint local_item_default_days_positive check (default_days > 0),
  indication core.note,
  caution core.note,
  disabled_at timestamptz
);
comment on column codes.local_item.short_code is '院所自己的簡稱；使用中的不能重複，轉入的不檢查、由人整理';
comment on column codes.local_item.controlled_level is '管制藥品第幾級；空白是沒有標，不代表不是';
comment on column codes.local_item.nhi_code is '對應的健保代碼；查價格時用就診那天有效的那一段';
comment on column codes.local_item.disabled_at is '停用的還查得到，以前的處方不受影響';

select core.add_common_columns('codes.file');
select core.add_common_columns('codes.diagnosis');
select core.add_common_columns('codes.nhi_item');
select core.add_common_columns('codes.institution');
select core.add_common_columns('codes.term');
select core.add_common_columns('codes.local_item');
alter table codes.local_item
  add constraint local_item_short_code_required check (short_code is not null or core.may_be_missing(imported, review, 'short_code')),
  add constraint local_item_name_required check (name is not null or core.may_be_missing(imported, review, 'name'));
create unique index local_item_short_code_once on codes.local_item (short_code) where disabled_at is null and not imported;
