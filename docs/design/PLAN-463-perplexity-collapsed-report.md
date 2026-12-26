# 実装計画: 畳まれた Deep Research のレポートを知らせる（#463）

- 要件: [REQ-463-perplexity-collapsed-report](../requirements/REQ-463-perplexity-collapsed-report.md)
- ブランチ: `fix/perplexity-collapsed-report-463`（#532 の修正がマージされた後の `main` から作る）
- 前提: [PLAN-532](PLAN-532-perplexity-unmounted-turns.md) が先に入っている。どちらも `perplexity.ts` を変えるので、並べずに順に出す。

## 方針

ChatGPT の #283 と同じ考え方にする。取れないレポートを見つけて警告し、残りは保存する。ChatGPT と違い、開けば取れるので、警告にはその方法を書く。

- **カードの見分け方**: 次の条件をすべて満たすものをカードとし、そのボタンを返す。
  1. 会話のスクロールする要素（質問か回答を含む `div.scrollable-container`）の中にある。サイドバーに並ぶ会話の題名を拾わないため。
  2. 子要素がなく、文字が「Deep research report」と完全に一致する。
  3. `.prose` と質問の吹き出しの外にある。
  4. 1 の要素に達するまでの祖先に、直下に `button[aria-label]` を持つ要素がある。
- **判定は 1 つの関数にまとめる**: 上の 4 条件を `findReportCardButtons` に書き、抽出器と e2e の両方がこの関数を呼ぶ。e2e に条件を書き写さない。
- **畳まれているかの判定**: 「見つけたカードの数 − 開いているレポートの数」が 1 以上なら、その数だけ畳まれているとみなす。開いてもカードは残るため、カードの数だけでは判定できない。
- **スクロール中の数え方**: ターンを読むたびに、枠の番号ごとに、見つけたカードの数を覚える。記録は `onExtractStart()` で空にする。枠が見つからないページはスクロールせずに 1 度だけ読むので（PLAN-532）、そのとき DOM にあるカードの数を使う。

### 選ばなかった方法

| 方法 | 選ばなかった理由 |
|---|---|
| カードを自動で開く | REQ の範囲外に書いたとおり |
| アイコン `#pplx-icon-file-text` で見分ける | ほかの種類の文書と区別できるか分からない。誤った警告になる危険がある |
| 重なったボタンのクラス名（`interactable-alt` など）で見分ける | 見た目のためのクラスで、変わりやすい |
| サーバーの応答の `display_model` で見分ける | 公開されていない API に頼ることになる |

## 手順

### 1. テストを先に書く（TDD）

`test/extractors/perplexity.test.ts` の `Deep Research Report` の近くに足す。スクロールの 1 件は `perplexity-autoscroll.test.ts` に足す。

| # | テスト | 要件 | 直す前 |
|---|---|---|---|
| 1 | 畳まれたカードが 1 つあると、会話の 4 件が返り、開き方を書いた警告が付く | 1 | 失敗 |
| 2 | レポートが開いていると、5 件が返り、警告がない（カードは残っている） | 2 | 通る |
| 3 | カードがないと、警告がない | 3 | 通る |
| 4 | 回答の文章と質問に「Deep research report」と書いてあっても、警告がない | 4 | 通る |
| 5 | 自動スクロール ON で、カードのあるターンが最後に DOM から外れていても、警告が付く | 5 | 失敗 |
| 6 | 抽出の間、カードのボタンが押されない | 6 | 通る |
| 7 | サイドバーの会話の題名が「Deep research report」で、隣に `button[aria-label]` があっても、警告がない | 4 | 通る |
| 8 | 会話の中に同じ文字があっても、ボタンを持つ祖先がなければ、警告がない | 4 | 通る |

1 と 5 が失敗することを確かめる。

### 2. 直す

**`src/content/extractors/selectors/perplexity.ts`**

- `DEEP_RESEARCH_SELECTORS` を新しいグループとして足す。中身は、今 `perplexity.ts` にある `DEEP_RESEARCH_PROSE` の 2 つを `reportProse` という名前で移す。別のグループなので、会話の基準の更新は止めない。どちらも、開いた状態で 1 件ずつ一致することを実測した。

**`src/content/extractors/perplexity-report-card.ts`（新規）**

- `findReportCardButtons(query)` を置く。`query` は、カードの文字と、条件 1・3 のセレクタを持つ値。同じファイルの定数 `REPORT_CARD_QUERY` として公開する。
- e2e では Playwright がこの関数をページの中で実行する。そのため、関数の外の変数や import を参照しない。必要な値はすべて `query` で受け取り、`document` だけを使う。この制約と理由をコメントに書く。

**`src/content/extractors/perplexity.ts`**

- `DEEP_RESEARCH_PROSE` を消し、`DEEP_RESEARCH_SELECTORS.reportProse` を使う。コメントの「`?preview=1`」は、今回の実測では URL が変わらなかったので直す。
- `findReportCardButtons(REPORT_CARD_QUERY)` でカードを探し、枠の番号ごとの数を記録する処理と、記録の初期化を足す。
- `buildConversationResult()` を上書きし、`super` の結果が成功なら警告を足す。`chatgpt.ts` の同じ名前のメソッドと同じ形にする。

  警告の文: `1 Deep Research report in this conversation is collapsed and was not exported. Open it, then sync again. The rest of the conversation was saved.`（複数のときは複数形）

**e2e**

- `e2e/selectors/smoke-test.spec.ts`
  - `READY_SELECTORS` に `perplexity_dr: '.prose[data-renderer="lm"]'` を足す。
  - `runPlatformValidation` に、任意の引数 `prepare(page)` を足す。ページの準備ができた後、件数が落ち着くのを待つ前に呼ぶ。ほかのテストは渡さないので、動きは変わらない。準備ができていないまま検証に進む場合は呼ばない。
  - Perplexity に `deep research selectors` のテストを足す。URL は `process.env.PERPLEXITY_DR_URL`、グループは `DEEP_RESEARCH_SELECTORS`。
  - `prepare` は、`page.evaluateHandle(findReportCardButtons, REPORT_CARD_QUERY)` で、抽出器と同じ関数をページの中で実行する。見つからなければ「カードが見つからない。文字か構造が変わった可能性がある」と失敗させる。見つかれば、返ってきた 1 つ目のボタンを押し、`reportProse` の 1 つ目が現れるまで待つ。
- `e2e/selectors/baseline.ts`: `CONTENT_REQUIRED` に `DEEP_RESEARCH_SELECTORS` の `reportProse` を足す。中身が空のまま基準に載るのを防ぐ。
- `e2e/selectors/__tests__/baseline.test.ts`: 空の `reportProse` で基準の更新が拒まれるテストを、先に書く。

`PERPLEXITY_DR_URL` が未設定なら、ほかの URL と同じく、テストは「URL not configured」で失敗する。

### 3. 文書

- `CLAUDE.md` の「Test-data requirements」: `PERPLEXITY_DR_URL` は、Deep Research のレポートを含む会話を指すこと。
- `README.md` と `README.ja.md`: Perplexity の Deep Research は、開いてから同期すること。
- `docs/adr/035-…`: 今回の実測（URL が変わらない、開くとカードが残る）と、警告を足したことを追記する。

### 4. 確かめる

1. 利用者が `e2e/.env.local` に `PERPLEXITY_DR_URL` を足す。`e2e/.env.local.example` にも、値のない行を足してもらう。どちらも、エージェントは読み書きを禁じられている。
2. `nix run .#lint` → `nix run .#format-check` → `nix run .#test-coverage` → `nix run .#build`
3. 直した抽出コードを、CDP デーモンで実際のスレッドに対して動かし、畳まれた状態と開いた状態の両方を見る。
4. `nix run .#e2e-baseline-update` → `nix run .#e2e-selectors`。基準の更新で、ほかのグループの数字が変わっていないことも見る。

## 変更の規模

| ファイル | 見込み |
|---|---|
| `src/content/extractors/selectors/perplexity.ts` | 20 行 |
| `src/content/extractors/perplexity.ts` | 50 行 |
| `src/content/extractors/perplexity-report-card.ts` | 40 行（新規） |
| `test/extractors/perplexity.test.ts`、`perplexity-autoscroll.test.ts` | 150 行 |
| `e2e/selectors/smoke-test.spec.ts`、`baseline.ts`、`__tests__/baseline.test.ts` | 60 行 |
| `CLAUDE.md`、README 2 件、ADR-035 | 30 行 |
| REQ と PLAN | この 2 つの文書 |

14 ファイル。目安の 10 ファイルを超える見込み。コードとテストは約 320 行で、目安の 300 行も超える。

## 危険と対処

| 危険 | 対処 |
|---|---|
| Perplexity の表示が英語以外だと、カードが見つからない | 今と同じで、警告が出ないだけ。誤った警告にはならない。README に英語表示が前提と書く |
| カードの文字が変わる | e2e の `prepare` が失敗して分かる |
| e2e でカードを開くと、その会話の状態が変わる | 開いた状態はページの中だけのものとみているが、確かめていない。手順 4-3 で、開いた後に読み込み直して、畳まれた状態に戻ることを見る。戻らなければ、`prepare` は「既に開いていれば押さない」形にする |
| 複数のレポートがあるとき、開いている数と合わない | 差が 1 以上なら警告する。実例がないので、PR に未確認と書く |
