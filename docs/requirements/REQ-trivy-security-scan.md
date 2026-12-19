# REQ-trivy: npm audit と Trivy による依存の脆弱性スキャン（ローカルと CI）

## 経緯

- 起点: ユーザーがローカルに Trivy（0.76.1、mise で導入）を入れ、使う価値があるか尋ねた（2026-10-30）
- Issue: #548（CI に本番依存の npm audit を加える）。この作業で閉じる
- Scope: 依存パッケージの脆弱性スキャンと秘密情報スキャンを、ローカルのコマンドと CI ジョブとして足す。`src/` は変えない。nixpkgs の lock の更新（`flake.lock`）も同じ PR に含める
- 計画: [tasks/trivy-security-scan-plan.md](../../tasks/trivy-security-scan-plan.md)（ローカルのみ。`tasks/` は gitignore されている）

## ユーザーの要求（発言順）

1. 「local に trivy を install して使えるようにしました。local でのテストで実行する価値はありそうですか？」
2. 「CI で登録すると、github actions ではどうなりますか？ 実行できるならそれはそれで構いません。そのあたりのチェックも含めて計画を立ててみて下さい。」
3. 「わたしの要求とこの計画をドキュメントに残して」（このドキュメント）
4. 「package-lock と Trivy を含めて commit。ただし Trivy は見直す」「npm audit 含める。そして閉じる」（2026-12-19。lock は `flake.lock` を指すと解釈した。#548 をこの作業で閉じる）

## 事実（2026-10-30 確認）

### ローカルでの試行

| 項目 | 結果 | 根拠 |
|---|---|---|
| 実行コマンド | `trivy fs --scanners vuln,secret,misconfig --skip-dirs node_modules --skip-dirs dist --skip-dirs e2e/auth --skip-dirs coverage .` | 手元で実行 |
| 所要時間 | 約15秒（DB 取得済みの状態） | `time` の出力 |
| 依存の脆弱性（`package-lock.json`） | 0件 | Trivy の Report Summary |
| 秘密情報 | CRITICAL 1件: `.mcp.json:8` の OpenAI API キー | 同上 |
| `.mcp.json` の追跡状況 | 追跡されていない。`.gitignore:2` で除外、履歴にも一度も入っていない | `git ls-files` / `git check-ignore -v` / `git log --all -- .mcp.json` |
| misconfig | 対象ファイルなし（Dockerfile・Terraform などがない。GitHub Actions のワークフローは Trivy の対象外） | Report Summary に misconfig の対象が出ない |
| `e2e/auth` を除外しないとき | E2E 用 Chrome プロファイルのキャッシュでタイムアウトして FATAL | `semaphore acquire: context deadline exceeded` |
| サンドボックス内での実行 | DB の取得が証明書検証で失敗（`x509: OSStatus -26276`）。サンドボックス外では成功 | Claude Code での実行結果 |

#### 2026-12-19 の再確認

| 項目 | 値 | 根拠 |
|---|---|---|
| 手元の Trivy | 0.77.0（mise で更新済み） | `trivy --version` |
| Trivy の最新版 | v0.77.0（2026-12-01 公開、github-actions[bot]） | `gh release view v0.77.0 -R aquasecurity/trivy` |
| 0.77.0 のチェックサムファイルの署名 | `Verified OK`（OIDC 発行者 `token.actions.githubusercontent.com`、`aquasecurity/trivy` のワークフローの `refs/tags/v0.77.0`） | `cosign verify-blob --bundle trivy_0.77.0_checksums.txt.sigstore.json` |
| 0.77.0 の Linux 64bit 版の sha256 | `c9504e6ff8184b91e8e7266c84ad8538f76347f1e5488e07cb083855883cd9a6` | `trivy_0.77.0_checksums.txt` |
| Trivy 本体の advisory | GHSA-69fq（==0.69.4）、GHSA-mcj4（<0.71.1）、GHSA-q3fv（<0.71.0）、GHSA-8rc5（<0.72.0）。0.77.0 と 0.72.0 はどれにも当たらない | `gh api repos/aquasecurity/trivy/security-advisories` |
| nixpkgs の Trivy（`flake.lock` 更新後） | 0.72.0 のまま | `nix eval --inputs-from . nixpkgs#trivy.version` |
| `npm audit --omit=dev --audit-level=high` | 0件 | 手元で実行 |
| main のブランチ保護 | なし（必須のチェックはない） | `gh api …/branches/main/protection` が 404 |
| ADR の番号 | 045〜047 は使用済み（045 は Perplexity）。次は 048 | `ls docs/adr` |

## CI と GitHub 側の現状

| 項目 | 値 | 根拠 |
|---|---|---|
| CI のセキュリティチェック | なし（`npm audit` もない。2026-12-19 も同じ） | `.github/workflows/ci.yml` |
| CI の実行方式 | Nix ではなく `npm ci` → `npm run …` | 同上 |
| 既存 action の指定 | タグ指定（`actions/checkout@v4` など）、SHA 固定ではない | 同上 |
| リポジトリ | `sho7650/obsidian-AI-exporter`、public | `gh repo view` |
| secret scanning / push protection | 両方 enabled | `gh api repos/{owner}/{repo}` の `security_and_analysis` |
| Dependabot security updates | enabled | 同上 |
| nixpkgs（flake の固定版）の Trivy | 0.72.0 | `nix eval --inputs-from . nixpkgs#trivy.version` |
| 直近の脆弱性対応 | #558 で audit の指摘を手作業で更新した | `git log` |

### `aquasecurity/trivy-action` のサプライチェーン侵害

- 2026-03-19、`trivy-action` のバージョンタグ 77本中76本と `setup-trivy` の全タグが、認証情報を盗むマルウェアに force-push で差し替えられた。Trivy 本体 v0.69.4 も悪性版が公開された
- CVE-2026-33634（GHSA-69fq-xp46-6x23）、CISA の KEV に掲載
- 出典: [Barracuda](https://trust.barracuda.com/security/information/trivy-supply-chain-compromise)、[stack.watch](https://stack.watch/vuln/CVE-2026-33634/)、[Cyber Security News](https://cybersecuritynews.com/trivy-scanner-compromised/amp/)
- 手元の 0.76.1・0.77.0 は影響範囲外

## 判断

- D1（ユーザー決定）: CI では `trivy-action` / `setup-trivy` を使わない。Trivy 本体をバージョン固定でダウンロードし、sha256 を検証してから実行する。他の候補は `actions/dependency-review-action`、両方の併用、CI に入れずローカルのみ、だった
- D2（ユーザー決定）: CI で HIGH/CRITICAL を検出しても、ジョブは失敗させず警告のみとする。新しい advisory が出ると、コードを変えていない PR や release-please の PR まで止まるため
- D3: CI では秘密情報をスキャンしない。GitHub の secret scanning と push protection がすでに有効で、重複になるため。ローカルでは秘密情報もスキャンする
- D4: misconfig スキャンは使わない（対象がない）
- D5: 既存 action の SHA 固定は同種のリスクだが、この作業のスコープ外とし、別 PR で扱う
- D6（ユーザー決定、2026-10-31。2026-12-19 に CI の版を改訂）: ローカル（nixpkgs の 0.72.0）と CI（0.77.0 に固定）で Trivy のバージョンが異なることを許容する。脆弱性 DB は毎回最新を取得するため、検出結果への影響は小さい見込み。差が出ないことは検証で確かめる。他の候補は、CI を 0.72.0 にそろえる案と、`flake.nix` で上書きする案だった
- D7（ユーザー決定、2026-12-19）: CI で固定する Trivy は 0.77.0 とする（当初は 0.76.1）。手元の版が 0.77.0 に上がり、0.77.0 は署名の検証が通り、既知の advisory の範囲外だったため
- D8（ユーザー決定、2026-12-19）: #548 の `npm audit --omit=dev --audit-level=high` も CI に入れ、#548 はこの作業で閉じる。npm audit は製品に入る依存（`dependencies`）だけを見て HIGH 以上で失敗させる。Trivy は lockfile 全体（開発用の依存を含む）を見て警告だけにする（D2）。対象が違うので、失敗させるかどうかを分ける

## 要求

- RTV-1: ローカルで `nix run .#security`（互換として `npm run security`）を実行すると、依存の脆弱性と秘密情報をスキャンできること。Trivy は Nix から供給する（ADR-011）
- RTV-2: 除外設定（`node_modules`、`dist`、`coverage`、`e2e/auth`、`.mcp.json`）は1つの設定ファイル（`trivy.yaml`）に置き、ローカルと CI で共有すること。Trivy は既定で npm の devDependencies を報告しないので、同じ設定ファイルで `pkg.include-dev-deps: true` にすること（2026-12-19、実行して確認）
- RTV-3: CI に `security` ジョブを足し、依存の脆弱性（HIGH/CRITICAL）をスキャンすること。結果は Job Summary と `::warning` 注釈に出し、ジョブは成功のままとすること（D2）
- RTV-4: CI の Trivy はバージョンを固定し、ワークフローに書いた sha256 と一致しなければ失敗すること。sha256 の取得元をコメントに残すこと（D1）
- RTV-5: `security` ジョブの権限は `contents: read` のみとし、secrets を渡さないこと
- RTV-6: 判断の理由（D1〜D3、D6〜D8）を ADR-048 に記録し、CLAUDE.md の Commands に `security` を追記すること
- RTV-7: 既存の CI 一式（lint → format:check → test:coverage → build）がそのまま通ること
- RTV-8: CI の `ci` ジョブで `npm audit --omit=dev --audit-level=high` を実行し、製品に入る依存に HIGH 以上の advisory があれば失敗させること（D8、#548）

## 受け入れ条件

- ローカルの `nix run .#security` が完走し、`.mcp.json` の検出が出ないこと
- PR 上で `security` ジョブが緑になり、Job Summary に結果が出ること
- 確認用のコミットで既知の脆弱なバージョンを入れたとき、警告が出てもジョブが緑のままであること（確認後に revert し、マージしない）
- ローカル（0.72.0）と CI（0.77.0）の検出結果に差がないこと（D6）
- PR 上で `ci` ジョブの npm audit が通ること（今は 0件）
