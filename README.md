# pg-git

Playgrounds **Git 客戶端** SAM（[DEC-051](https://github.com/sampot/playgrounds/blob/main/docs/PG-API-SCOPES-SPEC.md) §8）。

瀏覽器內用 [isomorphic-git](https://isomorphic-git.org/) 做 clone／status／commit／push／pull／log；**`.git` 寫進目標沙盒 OPFS 樹**（非 side-store）。不需當總管——靠 scopes 準入＋ grant。

## 宣告

```html
<meta
  name="sam:capabilities"
  content="sandbox:create, sandbox:edit, secrets:get"
/>
```

| Scope | 用途 |
| --- | --- |
| `sandbox:create` | clone → `HOST.createProject`（建立即自動 grant） |
| `sandbox:edit` | 列舉／讀寫工作區與 `.git` |
| `secrets:get` | `GITHUB_PAT`／`GITLAB_PAT` 等 |

## 開法

型錄或：

```text
https://play.samkuo.me/?open=sampot/pg-git
```

準入同意後即可用。納管**既有**沙盒：對口執行 `HOST.grantSandboxAccess({ targetSandboxId, granteeSandboxId })`，或將本 SAM 掛成 Tool（grant 整樹）。

## 邊界

- GitHub／GitLab + PAT；Smart HTTP；預設 shallow／single-branch 可選
- **不做**站內 git proxy；CORS 失敗時頁內說明
- **不做** LFS／hooks／submodule／signing
- 場殼 Files／search／checkpoint／`.sam`／畫布預設排除 `.git/**`（場殼義務）

## 開發

純靜態 SAM（無 build）。畫布經 importmap 載入 `isomorphic-git`（esm.sh）；`functions.js` 只橋接 `env.HOST`／`env.secrets`。

```bash
# 本機：在 Playgrounds 匯入此目錄，或 push 後 ?open=sampot/pg-git
```

## License

MIT
