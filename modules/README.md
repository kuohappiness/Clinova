# 模組

掛號、看診、批價、列印這類功能，一個功能一個資料夾（[D-003](../docs/decisions/D-003.md) 第 4 點）。現在還沒有任何模組；第一個模組開工時照這裡放。

## 一個模組的樣子

```text
modules/<名稱>/
  package.json     名稱是 @clinova/<名稱>；用到的套件都要列出來
  src/index.ts     正門：別的模組只能用這裡給的
  src/server/      主機的部分，由 apps/server 接上
  src/web/         畫面的部分，由 apps/web 接上
  tests/           這個模組自己的測試；用到瀏覽器型別的取名 .test.tsx
```

`package.json` 一定要寫 `exports`，只能開三個入口：`.`（正門）、`./server`、`./web`；沒有的就不列。套件寫確切的版本，自己的套件寫 `workspace:*`。

## 界線

`pnpm boundary` 會擋（CI 也跑），規則寫在 [`tools/boundary.mjs`](../tools/boundary.mjs) 開頭：

- 別的模組只能從正門用，不能直接引用它裡面的檔。
- 只給測試的套件寫在 `devDependencies`，只有 `tests/` 裡的檔能用。
- 模組可以用 `packages/` 與別的模組，不能反過來用 `apps/`；彼此不能繞成一圈。

**資料也一樣**：每個模組只讀寫自己的資料表，要別人的資料就用對方的正門。這一條現在沒有程式擋，記在[技術債](../docs/backlog.md#技術債)。
