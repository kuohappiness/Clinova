-- 今天是哪一天：一律用台北時間，不跟著主機或連線的時區變（docs/tasks/database-tables.md〈型別與寫法〉）。
create function core.today(moment timestamptz default now()) returns date language sql stable as $$ select (moment at time zone 'Asia/Taipei')::date $$;
