-- 從舊系統轉入的紀錄、來源的每一列、對到這裡的哪一筆（docs/tasks/database-tables.md〈轉入〉）。
create schema imports;

create table imports.run (
  id bigint generated always as identity primary key,
  source core.line not null,
  finished_at timestamptz,
  counts jsonb not null default '{}' constraint run_counts_object check (jsonb_typeof(counts) = 'object')
);
comment on column imports.run.source is '從哪個系統轉的（代號）';
comment on column imports.run.finished_at is '空白是還沒做完或中途停掉';
comment on column imports.run.counts is '每一種資料讀到幾筆、轉好幾筆、待處理幾筆';

-- 還沒轉完的欄位寫得對不對：{"欄名": "原因"}。
create function imports.valid_unresolved(unresolved jsonb) returns boolean language plpgsql immutable strict as $$
begin
  if jsonb_typeof(unresolved) <> 'object' or unresolved = '{}' then return false; end if;
  return not exists (select from jsonb_each(unresolved) where jsonb_typeof(value) <> 'string' or not pg_input_is_valid(value #>> '{}', 'core.note'));
end $$;

create table imports.source_row (
  id bigint generated always as identity primary key,
  source core.line not null,
  source_table core.line not null,
  source_key text not null constraint source_row_key_not_empty check (source_key <> ''),
  raw jsonb not null constraint source_row_raw_object check (jsonb_typeof(raw) = 'object'),
  state text not null check (state in ('linked', 'pending', 'later', 'skipped')),
  reason core.line,
  unresolved jsonb constraint source_row_unresolved_valid check (imports.valid_unresolved(unresolved)),
  last_run_id bigint not null references imports.run,
  missing_since timestamptz,
  constraint source_row_once unique (source, source_table, source_key),
  constraint source_row_reason_required check (state = 'linked' or reason is not null)
);
comment on column imports.source_row.source_key is '來源的編號，分大小寫，空白也算';
comment on column imports.source_row.raw is '上次讀到的整列；還沒有表可以放的欄位也在這裡。密碼與金鑰不放，只記欄名';
comment on column imports.source_row.state is '轉好了、待處理、等之後的階段建表、決定不轉';
comment on column imports.source_row.unresolved is '轉好的那一列裡，還有哪些欄位沒地方放或對不上，和各自的原因';
comment on column imports.source_row.missing_since is '來源從什麼時候起找不到這一列';

create table imports.link (
  id bigint generated always as identity primary key,
  source_row_id bigint not null references imports.source_row,
  target_table text not null constraint link_target_table_format check (target_table ~ '^[a-z_]+\.[a-z_]+$'),
  part text not null default '' constraint link_part_format check (part = '' or pg_input_is_valid(part, 'core.line')),
  target_id bigint not null,
  origin text not null check (origin in ('created', 'paired')),
  base jsonb constraint link_base_object check (jsonb_typeof(base) = 'object'),
  state text not null default 'ok' check (state in ('ok', 'conflict', 'deleted_here', 'deleted_here_changed')),
  constraint link_part_once unique (source_row_id, target_table, part)
);
create index link_target on imports.link (target_table, target_id);
comment on column imports.link.part is '那一列的哪一部分，例如哪個欄位、第幾個診斷；整列只有一筆就是空字串';
-- 不設外鍵：轉入不依賴別的模組，而且那一筆刪掉後編號要留著，重轉才認得出是這邊刪的。
comment on column imports.link.target_id is '那張表的哪一筆；刪掉後編號還留著，編號也不會重複使用';
comment on column imports.link.origin is '轉入時建立的，或兩邊各輸入一次、後來配成一對的';
comment on column imports.link.base is '兩邊上次一致時的內容，用來分辨是哪一邊改過';
comment on column imports.link.state is '正常、兩邊都改過等人決定、這邊刪掉了、這邊刪掉後來源又改過';

select core.add_common_columns('imports.run');
select core.add_common_columns('imports.source_row');
select core.add_common_columns('imports.link');
