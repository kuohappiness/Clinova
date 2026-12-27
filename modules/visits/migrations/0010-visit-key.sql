-- 處方、費用、收付款連到就診的這四欄（docs/tasks/database-tables.md〈模組的先後〉）：更正病人、日期、健保或純自費時，資料庫一路改到底。
alter table visits.visit add constraint visit_for_children unique (id, patient_id, payer, visit_date);
