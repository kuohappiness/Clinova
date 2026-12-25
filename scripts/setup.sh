#!/bin/sh
# 啟用 commit 與 push 前的檢查。每個 clone 執行一次；清單更新後再執行一次（docs/install.md）。
# 用法：sh scripts/setup.sh <禁用字清單的路徑>
# 做三件事：把清單複製到 git 資料夾（不在工作樹裡，不會被提交）、啟用 .githooks、
# 在 Claude 的雲端再把 .claude/settings.json 的 hook 接到這台機器的使用者設定。
set -eu

if [ $# -ne 1 ] || [ ! -s "$1" ]; then
  echo "用法：sh scripts/setup.sh <禁用字清單的路徑>（檔案必須存在且不是空的）" >&2
  exit 1
fi
list="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/.."

target="$(git rev-parse --git-common-dir)/blocklist.txt"
# 去掉 Windows 換行、空行與註解。先寫暫存檔、確認能用才換上，清單有問題時不動到原本的。
tr -d '\r' < "$list" | sed -e '/^[[:space:]]*$/d' -e '/^[[:space:]]*#/d' > "$target.new"
if [ ! -s "$target.new" ]; then
  rm -f "$target.new"
  echo "清單裡沒有任何詞。" >&2
  exit 1
fi
if command -v node > /dev/null 2>&1 && ! node tools/leak-scan.mjs --check-list "$target.new"; then
  rm -f "$target.new"
  echo "這份清單不能用，沒有換上；原本的設定不變。" >&2
  exit 1
fi
mv -f "$target.new" "$target"
git config core.hooksPath .githooks

if ! command -v node > /dev/null 2>&1; then
  echo "這台電腦沒有 Node.js：檢查已啟用，但在裝好 Node.js 22 以上之前，commit 和 push 都會被擋下。" >&2
  exit 1
fi
node tools/leak-scan.mjs --words-status

if [ "${CLAUDE_CODE_REMOTE:-}" = true ]; then
  CLAUDE_PROJECT_DIR="$PWD" node .claude/hooks/cloud-setup.mjs --setup-script
fi
echo "已啟用 commit 與 push 前的檢查。"
