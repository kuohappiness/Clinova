-- 簡稱與舊系統補的代碼（docs/tasks/database-tables.md〈代碼檔〉）。

-- 從舊系統補的不是一個檔，沒有指紋與筆數；官方的檔照樣要有。
alter table codes.file
  alter sha256 drop not null,
  alter row_count drop not null,
  add constraint file_official_complete check (kind = 'legacy' or num_nulls(sha256, row_count) = 0);
comment on column codes.file.sha256 is '檔案的指紋，同一個檔不重複匯入；從舊系統補的沒有檔，空白';
comment on column codes.file.row_count is '檔裡有幾列，拿來核對；從舊系統補的沒有檔，空白';

-- 新輸入的簡稱不能和任何使用中的重複，包括轉入的；只有轉入的彼此可以。
-- 做法：新輸入的佔住全部的範圍，轉入的只佔自己編號那一點，所以只有兩筆都是轉入的時候不會碰到。
drop index codes.local_item_short_code_once;
alter table codes.local_item add constraint local_item_short_code_once exclude using gist (
  short_code with =,
  int8range(case when imported then id end, case when imported then id end, '[]') with &&
) where (disabled_at is null);
comment on column codes.local_item.short_code is '院所自己的簡稱；使用中的不能重複，只有轉入的彼此可以、由人整理';
