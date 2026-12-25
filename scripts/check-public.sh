#!/bin/sh
# 檢查即將公開的內容。由 .githooks 呼叫。
#   check-public.sh staged           檢查這次 commit 的檔案
#   check-public.sh message <檔案>   檢查 commit 訊息
#   check-public.sh push             檢查這次 push 帶出的所有 commit（從 stdin 讀 ref）
set -eu

cd "$(git rev-parse --show-toplevel)"
blocklist="$(git rev-parse --git-common-dir)/blocklist.txt"
if [ ! -s "$blocklist" ]; then
  echo "尚未設定禁用字清單，請先執行 sh scripts/setup.sh <清單路徑>。" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
failed=0

# 有命中時列出內容並標記失敗。$1 是說明，命中的行在 $tmp/hit。
report_hits() {
  [ -s "$tmp/hit" ] || return 0
  echo "✗ $1" >&2
  sed 's/^/    /' "$tmp/hit" >&2
  failed=1
}

# 印出檔案 $1 裡含有禁用字的行，不分英文大小寫。
# 不用 grep -iF -f：Git for Windows 內附的 grep 3.0 會當掉。
find_terms() {
  awk '
    NR == FNR { terms[++n] = tolower($0); next }
    {
      line = tolower($0)
      for (i = 1; i <= n; i++) if (index(line, terms[i])) { print; next }
    }
  ' "$blocklist" "$1"
}

# 從 stdin 讀文字，印出含有正確檢查碼的身分證或居留證號的行。
find_ids() {
  awk '
    BEGIN {
      order = "ABCDEFGHJKLMNPQRSTUVXYWZIO"
      for (i = 1; i <= 26; i++) code[substr(order, i, 1)] = i + 9
    }
    function valid(id,   n, sum, i) {
      n = code[substr(id, 1, 1)]
      sum = int(n / 10) + (n % 10) * 9
      for (i = 2; i <= 9; i++) sum += substr(id, i, 1) * (10 - i)
      return (sum + substr(id, 10, 1)) % 10 == 0
    }
    {
      rest = toupper($0)
      prev = ""
      while (match(rest, /[A-Z][1289][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]/)) {
        before = RSTART > 1 ? substr(rest, RSTART - 1, 1) : prev
        id = substr(rest, RSTART, 10)
        after = substr(rest, RSTART + 10, 1)
        if (before !~ /[A-Z0-9]/ && after !~ /[A-Z0-9]/ && valid(id)) { print; next }
        prev = substr(rest, RSTART, 1)
        rest = substr(rest, RSTART + 1)
      }
    }'
}

# 在 $tmp/files 列出的檔案裡搜尋，結果放進 $tmp/hit。
# 沒有命中和執行錯誤的結束碼相同，所以改看有沒有錯誤訊息，避免檢查失敗卻放行。
search() {
  xargs -0 git -c core.quotePath=false --literal-pathspecs grep "$@" -- < "$tmp/files" > "$tmp/hit" 2> "$tmp/err" || true
  if [ -s "$tmp/err" ]; then
    cat "$tmp/err" >&2
    echo "檢查無法完成。" >&2
    exit 1
  fi
}

# 檢查 $tmp/files 列出的檔案（以 NUL 分隔）。$1 是內容來源：--cached 或某個 commit。
check_files() {
  [ -s "$tmp/files" ] || return 0
  tr '\0' '\n' < "$tmp/files" > "$tmp/names"

  awk '
    { name = tolower($0) }
    name ~ /\.(dbf|cdx|fpt|dat|mdb|accdb|sqlite|db|bak|dump|zip|7z|rar|xlsx?|csv|xml|pem|key|pfx|p12)$/ { print; next }
    name ~ /(^|\/)\.env(\.[^\/]*)?$/ && name !~ /(^|\/)\.env\.example$/
  ' "$tmp/names" > "$tmp/hit"
  report_hits "這類檔案不能放進公開 repo："

  find_terms "$tmp/names" > "$tmp/hit"
  report_hits "檔名含有禁用字："

  search -niF -f "$blocklist" "$1"
  report_hits "內容含有禁用字："

  search -nE -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' "$1"
  report_hits "內容含有私密金鑰："

  search -niE -e '[A-Z][1289][0-9]{8}' "$1"
  find_ids < "$tmp/hit" > "$tmp/ids"
  mv "$tmp/ids" "$tmp/hit"
  report_hits "內容含有檢查碼正確的身分證或居留證號："
}

# $1 是要檢查的文字檔，$2 是說明。
check_text() {
  find_terms "$1" > "$tmp/hit"
  report_hits "$2含有禁用字："
  find_ids < "$1" > "$tmp/hit"
  report_hits "$2含有檢查碼正確的身分證或居留證號："
}

case "${1:-}" in
  staged)
    git diff --cached --name-only --diff-filter=d -z > "$tmp/files"
    check_files --cached
    ;;
  message)
    check_text "$2" "commit 訊息"
    ;;
  push)
    while read -r local_ref local_sha remote_ref remote_sha; do
      case "$local_sha" in *[!0]*) ;; *) continue ;; esac # 刪除分支時沒有內容要檢查
      echo "$remote_ref" > "$tmp/text"
      check_text "$tmp/text" "分支名稱"
      git rev-list "$local_sha" --not --remotes > "$tmp/commits"
      while read -r commit; do
        git log -1 --format='%an <%ae>%n%cn <%ce>%n%B' "$commit" > "$tmp/text"
        check_text "$tmp/text" "commit $commit 的作者或訊息"
        git diff-tree --root --no-commit-id --name-only --diff-filter=d -r -m -z "$commit" > "$tmp/files"
        check_files "$commit"
      done < "$tmp/commits"
    done
    ;;
  *)
    echo "用法：check-public.sh staged | message <檔案> | push" >&2
    exit 2
    ;;
esac

if [ "$failed" -ne 0 ]; then
  echo "已停止，內容尚未送出。請移除上面列出的內容後再試一次。" >&2
  exit 1
fi
