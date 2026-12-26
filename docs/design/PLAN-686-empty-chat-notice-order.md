# 実装計画: 空のチャットの案内を、設定や接続のエラーより先に出す（#686 の残り）

- 要件: [REQ-686-empty-chat-notice-order](../requirements/REQ-686-empty-chat-notice-order.md)
- ブランチ: `fix/empty-chat-notice-before-output-check`（`main` から作成済み）

## 方針

**画面に発言がないときだけ、抽出を出力先の検証より先に行う。** 結果が「保存するものがない」なら、案内を出して終わる。それ以外なら検証に進み、先に得た抽出の結果をそのまま使う。

「画面に発言がない」だけで案内を出さないのは、Deep Research のパネルのように、発言がなくても保存できるものがあるため。保存できるかどうかは、抽出に判断させる。

### 選ばなかった方法

| 方法 | 選ばなかった理由 |
|---|---|
| いつも抽出を先に行う | 長い会話では、自動スクロールで最大 300 秒（既定）待ったあとに、API キーの未設定を知ることになる |
| 画面に発言がなければ、抽出せずに案内を出す | 開いている Deep Research のレポートが保存できなくなる。Claude の `/artifact/{id}` の専用メッセージも出なくなる |
| 検証に失敗したときだけ、あとから抽出して案内を選ぶ | 空のチャットでも接続テストの結果を待つ（要件 2 に反する） |
| 抽出器に「保存するものがあるか」を答えるメソッドを足す | 5 つの抽出器とインターフェースが変わる。空のページの抽出は 1〜2 ms で終わるので、必要がない |

## 手順

### 1. テストを先に書く（TDD）

`test/content/index.test.ts` の `without a rendered conversation (ADR-052)` に足す。既存のテストは変えない。

| # | テスト | 要件 | 直す前 |
|---|---|---|---|
| 1 | 空のページで、API キー未設定・接続できない・出力先なしのどれでも、案内が出る。`testConnection` も `saveToOutputs` も送らない（`it.each` で 3 件） | 1、2 | 失敗 |
| 2 | 発言がなく、Gemini の Deep Research のパネルが開いていて、API キー未設定なら、API キーのエラーが出る | 3 | 通る |
| 3 | 2 と同じページで設定が正しければ、レポートが保存される。抽出は 1 回だけ | 3、6 | 通る |
| 4 | Claude の `/artifact/{id}` で、API キー未設定なら API キーのエラー、設定が正しければ専用のメッセージが出る | 4 | 通る |
| 5 | 発言があり、接続できないとき、抽出を始めずに接続のエラーが出る | 5 | 通る |

抽出の回数は、抽出器の `extract` を `vi.spyOn` で見て数える。対象外のページ（要件 4）は、既存の `shows an error on unsupported pages` が確かめている。

1 の 3 件が失敗し、2〜5 が通ることを確かめてから、直す。

### 2. 直す（`src/content/bootstrap.ts`）

1. `ConversationExtraction` の失敗側に `nothingToSave: boolean` を足す。
2. `describeInvalidExtraction()` は、文だけでなく `{ error, nothingToSave }` を返す。案内を選んだときだけ `true`。判定の条件は変えない。
3. 発言の有無の判定を `hasRenderedTurn()` にまとめ、`describeInvalidExtraction()` と `handleSync()` の両方で使う。
4. `handleSync()` の順番を変える。

   ```ts
   // With no turn on screen there is usually nothing to save, and an output
   // error would hide that. Otherwise the outputs are checked first, so a bad
   // setting is reported before a long auto-scroll (#686).
   const early = hasRenderedTurn() ? null : await extractConversation(settings);
   if (early && !early.ok && early.nothingToSave) {
     reportSyncFailure(early.error);
     return;
   }

   const configError = await validateOutputConfig(settings, enabledOutputs);
   // … as before …

   const extraction = early ?? (await extractConversation(settings));
   ```

`handleSync()` は、空行とコメントを除いて 50 行までという lint の上限に近い。超えたら、上の部分を関数に分ける。

### 3. 文書

- `docs/adr/052-inject-sync-button-immediately.md` の Decision に、この順番と理由を 1 項目足す。

README は変えない。案内の説明を載せていないため。

### 4. 確かめる

1. `nix run .#lint`、`nix run .#format-check`、`nix run .#test-coverage`、`nix run .#build`
2. 利用者に、ビルドした拡張機能で確かめてもらう。
   - Obsidian を止め、新しいチャットで Sync を押す → 案内が出る。
   - Obsidian を止め、会話のあるページで Sync を押す → 接続のエラーが出る。

セレクタは変えないので、`e2e-selectors` は動かさない。

## 変更の規模

| ファイル | 見込み |
|---|---|
| `src/content/bootstrap.ts` | 30 行 |
| `test/content/index.test.ts` | 90 行 |
| `docs/adr/052-…` | 5 行 |
| REQ と PLAN | この 2 つの文書 |

5 ファイル、コードとテストで約 120 行。目安（10 ファイル、300 行）に収まる。

## 危険と対処

| 危険 | 対処 |
|---|---|
| 発言の要素を見つけられない古い画面では、会話があっても抽出が先になり、設定のエラーが自動スクロールのあとに出る | 受け入れる。`CONVERSATION_CONTAINER_SELECTOR` は今の画面の要素だけを見るが、古い画面でも保存の結果は変わらない |
| 抽出の間に発言が表示される | 判定は抽出のあとにもう一度行うので、案内は出ない。設定が正しければ、今と同じ `No messages found in conversation` が出る。もう一度押せば保存できる |
| 案内の前に「Extracting conversation...」の表示が一瞬出る | 設定が正しいときの今の動きと同じ。受け入れる |
