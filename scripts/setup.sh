#!/bin/sh
# 啟用 commit 與 push 前的公開內容檢查。每個 clone 執行一次；清單更新後再執行一次。
# 用法：sh scripts/setup.sh <禁用字清單的路徑>
set -eu

if [ $# -ne 1 ] || [ ! -s "$1" ]; then
  echo "用法：sh scripts/setup.sh <禁用字清單的路徑>（檔案必須存在且不是空的）" >&2
  exit 1
fi

target="$(git rev-parse --git-common-dir)/blocklist.txt"
# 去掉 Windows 換行、空行與註解。空行留著會比對到所有內容。
tr -d '\r' < "$1" | sed -e '/^[[:space:]]*$/d' -e '/^#/d' > "$target"
if [ ! -s "$target" ]; then
  echo "清單裡沒有任何詞。" >&2
  exit 1
fi

git config core.hooksPath .githooks
echo "已啟用檢查，清單共 $(wc -l < "$target" | tr -d ' ') 個詞。"
