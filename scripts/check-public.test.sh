#!/bin/sh
# 測試 check-public.sh 與 hooks。在暫存資料夾建立測試用 repo，不會動到目前的 repo。
# 用法：sh scripts/check-public.test.sh
set -eu

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0

# expect <pass|block> <說明> <指令...>
expect() {
  want="$1" name="$2"
  shift 2
  if "$@" > "$work/out" 2>&1; then got=pass; else got=block; fi
  # 被擋下時必須是檢查命中，而不是指令本身出錯。
  if [ "$got" = block ] && ! grep -q '✗' "$work/out"; then got=error; fi
  if [ "$got" = "$want" ]; then
    echo "ok    $name"
  else
    echo "FAIL  $name（預期 $want，實際 $got）"
    sed 's/^/      /' "$work/out"
    failures=$((failures + 1))
  fi
}

# expect_file <pass|block> <說明> <檔名> <內容>：把檔案加入 commit，再還原。
expect_file() {
  printf '%s\n' "$4" > "$3"
  git add -f -- "$3"
  expect "$1" "$2" git commit -qm "測試"
  git reset -q --hard "$base"
}

git init -q --bare "$work/remote.git"
git init -q "$work/repo"
cd "$work/repo"
git symbolic-ref HEAD refs/heads/main
git config user.name test
git config user.email test@example.com
git config core.autocrlf false
git remote add origin "$work/remote.git"
mkdir scripts
cp "$root/scripts/check-public.sh" "$root/scripts/setup.sh" scripts/
cp -R "$root/.githooks" .githooks

git add -A
if git -c core.hooksPath=.githooks commit -qm "測試" > /dev/null 2>&1; then
  echo "FAIL  沒有清單時應該擋下"
  failures=$((failures + 1))
else
  echo "ok    沒有清單時擋下"
fi

printf '# 註解\r\n\r\n禁用詞甲\r\nSecretCo\r\nX:\\Dir\\\r\n' > "$work/list.txt"
sh scripts/setup.sh "$work/list.txt" > /dev/null
expect pass "乾淨的 commit" git commit -qm "初始"
expect pass "乾淨的 push" git push -q origin main
base="$(git rev-parse HEAD)"

# 測試用的號碼與金鑰標頭在執行時組成，避免這個檔案自己被擋下。
valid_id="A12345678""9"
invalid_id="A12345678""8"
key_header="-----BEGIN RSA PRIVATE"" KEY-----"

expect_file block "內容含禁用字" a.md "前禁用詞甲後"
expect_file block "內容含禁用字，大小寫不同" a.md "x secretco x"
expect_file block "內容含有反斜線的禁用字" a.md 'x:\dir\file'
expect_file block "中文檔名的內容" "中 文.md" "禁用詞甲"
expect_file block "檔名含禁用字" "禁用詞甲.md" "ok"
expect_file block "檔名含禁用字，大小寫不同" "SECRETCO.md" "ok"
expect_file block "資料庫檔" a.DBF "ok"
expect_file block ".env" .env "ok"
expect_file block ".env.local" .env.local "ok"
expect_file pass ".env.example" .env.example "ok"
expect_file block "檢查碼正確的身分證號" a.md "號碼 $valid_id。"
expect_file pass "檢查碼錯誤的身分證號" a.md "號碼 $invalid_id。"
expect_file pass "較長代碼中的片段" a.md "X$valid_id"
expect_file block "私密金鑰" a.md "$key_header"

expect block "commit 訊息含禁用字" git commit -q --allow-empty -m "提到禁用詞甲"
expect block "commit 訊息含禁用字，大小寫不同" git commit -q --allow-empty -m "about SECRETCO"
expect block "commit 訊息含身分證號" git commit -q --allow-empty -m "$valid_id"

echo "禁用詞甲" > a.md
git add a.md
git commit -q --no-verify -m "加入"
git rm -q a.md
git commit -qm "移除"
expect block "push 的中間 commit 含禁用字" git push -q origin main
git reset -q --hard "$base"

git commit -q --no-verify --allow-empty -m "提到禁用詞甲"
expect block "push 的 commit 訊息含禁用字" git push -q origin main
git reset -q --hard "$base"

git -c user.name=SecretCo commit -q --allow-empty -m "作者"
expect block "push 的作者含禁用字" git push -q origin main
git reset -q --hard "$base"

expect block "分支名稱含禁用字" git push -q origin "main:refs/heads/x-禁用詞甲"
expect pass "建立乾淨的分支" git push -q origin main:refs/heads/ok
expect pass "刪除分支" git push -q origin :refs/heads/ok

if [ "$failures" -ne 0 ]; then
  echo "$failures 項失敗"
  exit 1
fi
echo "全部通過"
