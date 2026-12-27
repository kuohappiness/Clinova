-- 每個模組都用得到的地基：欄位的型別、共同的欄位、存檔時的規矩（docs/tasks/database-tables.md〈共同的欄位〉〈型別與寫法〉）。
-- core 這個 schema 在跑升級之前就建好了，用來記跑過哪些檔。

-- 有效期間不能重疊，要靠它才能把代碼和期間放在同一條規則裡。
create extension btree_gist with schema core;

-- 空白的種類逐一列出來，不用 \s：它包含哪些字會跟著資料庫的語系變。和程式裡 trim() 去掉的一樣，包括全形空白。
-- 一行文字：不能是空的、不能換行、前後不留空白。
create domain core.line as text
  constraint line_not_blank check (value <> '')
  constraint line_one_line check (value !~ '[\n\v\f\r\u0085\u2028\u2029]')
  constraint line_trimmed check (value !~ '^[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]|[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]$');

-- 多行文字：不能只有空白。
create domain core.note as text
  constraint note_not_blank check (value ~ '[^ \t\n\v\f\r\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]');

-- 金額與數量。不寫成 numeric(p, 8)：那樣超過的小數會默默四捨五入。NaN 在排序上比無限大還大，一起擋掉。
create domain core.amount as numeric
  constraint amount_not_negative check (value >= 0)
  constraint amount_finite check (value < 'Infinity')
  constraint amount_scale check (scale(trim_scale(value)) <= 8);

create domain core.day as date
  constraint day_range check (value between '1850-01-01' and '2999-12-31');

-- 待確認的寫法對不對：{"欄位": {"raw": 原本的內容, "reason": "原因", "resolved_at": "處理完的時間，可以沒有"}}。
create function core.valid_review(review jsonb) returns boolean language plpgsql immutable strict as $$
declare
  item jsonb;
begin
  if jsonb_typeof(review) <> 'object' or review = '{}' then return false; end if;
  for item in select value from jsonb_each(review) loop
    if jsonb_typeof(item) <> 'object' or not item ? 'raw' or item - array['raw', 'reason', 'resolved_at'] <> '{}' then return false; end if;
    if jsonb_typeof(item -> 'reason') is distinct from 'string' or not pg_input_is_valid(item ->> 'reason', 'core.note') then return false; end if;
    -- 一定要寫時區，結果才不會跟著連線的設定變。
    if item ? 'resolved_at' and (jsonb_typeof(item -> 'resolved_at') <> 'string'
      or item ->> 'resolved_at' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
      or not pg_input_is_valid(item ->> 'resolved_at', 'timestamptz')) then return false; end if;
  end loop;
  return true;
end $$;

-- 這一欄可不可以先空著：轉入的，而且標了待確認、還沒處理完。「只有轉入可以空白」的欄位都用它擋：
--   constraint name_required check (name is not null or core.may_be_missing(imported, review, 'name'))
create function core.may_be_missing(imported boolean, review jsonb, column_name text) returns boolean language sql immutable as $$
  select imported and coalesce(review ? column_name and not review -> column_name ? 'resolved_at', false)
$$;

-- 每次新增、修改：由資料庫填時間、帳號、電腦與版本。帳號與電腦由主程式在交易開頭設定（packages/database 的 saveAs）。
create function core.touch() returns trigger language plpgsql as $$
declare
  account text := current_setting('clinova.account', true);
  host text := current_setting('clinova.host', true);
begin
  -- 設定過的連線，交易結束後會變成空字串，不是沒有值。
  if coalesce(account, '') = '' or coalesce(host, '') = '' then
    raise exception '沒有說是哪個帳號、哪台電腦在存檔' using errcode = 'V0002';
  end if;
  if exists (select from jsonb_object_keys(case when jsonb_typeof(new.review) = 'object' then new.review else '{}' end) as key where not to_jsonb(new) ? key) then
    raise exception '待確認寫了這張表沒有的欄位' using errcode = 'check_violation', schema = tg_table_schema, table = tg_table_name, column = 'review';
  end if;

  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := now();
    new.created_by := account;
    new.created_host := host;
  else
    if new.version is distinct from old.version then
      raise exception '讀了之後有人先改過' using errcode = 'V0001';
    end if;
    if new.imported is distinct from old.imported then
      raise exception '是不是轉入的，存進去就不能改' using errcode = 'check_violation', schema = tg_table_schema, table = tg_table_name, column = 'imported';
    end if;
    -- 處理完也不刪，才查得到原本是什麼；重新轉入時原本的內容可以換成新的。
    if exists (select from jsonb_object_keys(coalesce(old.review, '{}')) as key where not coalesce(new.review, '{}') ? key) then
      raise exception '待確認的項目不能拿掉，處理完寫上時間' using errcode = 'check_violation', schema = tg_table_schema, table = tg_table_name, column = 'review';
    end if;
    new.version := old.version + 1;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.created_host := old.created_host;
  end if;
  new.updated_at := now();
  new.updated_by := account;
  new.updated_host := host;
  return new;
end $$;

-- 新的表建好之後呼叫一次，加上共同的欄位（id 由建表的那一句自己寫）。漏了的話 apps/server/tests/schema.test.ts 會失敗。
create function core.add_common_columns(target regclass) returns void language plpgsql as $$
begin
  execute format($sql$
    alter table %s
      add created_at timestamptz not null,
      add created_by bigint not null references accounts.account,
      add created_host core.line not null,
      add updated_at timestamptz not null,
      add updated_by bigint not null references accounts.account,
      add updated_host core.line not null,
      add version int not null,
      add imported boolean not null default false,
      add review jsonb constraint review_valid check (core.valid_review(review))
  $sql$, target);
  execute format('create trigger touch before insert or update on %s for each row execute function core.touch()', target);
end $$;
