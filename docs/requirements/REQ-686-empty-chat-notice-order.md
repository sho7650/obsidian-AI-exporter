# REQ: 空のチャットの案内が、設定や接続のエラーに隠れる（#686 の残り）

## 背景

- 報告: [#686](https://github.com/sho7650/obsidian-AI-exporter/issues/686) の「期待する動作」の最後の項目。「メッセージが表示される前に押したら、まだ保存するものがないと利用者の言語で伝え、書き出しをしない」。
- [PR #687](https://github.com/sho7650/obsidian-AI-exporter/pull/687) が案内を実装し、v2.15.0 で公開された。レビューで見つかった下の問題は、直さないままマージされた。
- Priority: Medium（表示だけの問題。ノートの内容には影響しない）
- Scope: Sync ボタンを押したときの処理（`src/content/bootstrap.ts`）

## 調査結果（2026-12-26、v2.15.0 の `main`）

### 再現

会話のないページ（`<main></main>`）で `handleSync()` を呼ぶ一時的なテストで確かめた。3 つとも、期待する案内（`error_noConversationYet`）が出なかった。

| 状態 | 出たメッセージ |
|---|---|
| Obsidian が出力先で、API キーが未設定 | `Please configure your Obsidian API key in the extension settings` |
| API キーはあるが、Obsidian に接続できない | 接続テストのエラー |
| 出力先が 1 つも選ばれていない | `Please select at least one output destination in settings` |

### 実際の空のチャット

CDP デーモンの Chrome で新しいチャットのページを開き、自動スクロール ON で抽出だけを動かした（読み取り専用）。

| ページ | 発言の要素の数 | 抽出の時間 | 結果 |
|---|---|---|---|
| Gemini `/app` | 0 | 1 ms | `No messages found in conversation` |
| Claude `/new` | 0 | 1 ms | 同上 |
| ChatGPT `/` | 0 | 2 ms | 同上 |
| Perplexity `/` | 0 | 1 ms | 同上 |

「発言の要素」は `CONVERSATION_CONTAINER_SELECTOR`（`src/content/extractors/selectors/ready.ts`）に合うもの。

### 原因

`handleSync()`（`src/content/bootstrap.ts:464`）は、出力先の検証 `validateOutputConfig()` を先に行い、エラーがあればそこで終わる。案内を決める `describeInvalidExtraction()` は、そのあとの抽出の中にあるので呼ばれない。

検証が先という順番は #687 の前からある。#687 は案内を足したが、順番は変えていない。#687 のテストは出力先の設定が正しい場合だけを確かめていたので、見つからなかった。

### 確かめていないこと

- Gemini Notebook の空のノートブック。実際のページでは測っていない。
- 発言が表示される直前の、読み込み途中のページでの抽出の時間。

## 要件

1. 画面に発言が 1 つもなく、抽出しても保存するものがないときは、出力先の設定や接続の状態に関係なく、「まだ保存できる会話がない」の案内を出す。
2. 1 のとき、何も保存しない。Obsidian への接続も試さない。
3. 画面に発言がなくても保存するもの（開いている Deep Research のパネルなど）があるときは、今と同じ動きをする。設定や接続に問題があればそのエラーを出し、なければ保存する。
4. 会話のないページ専用のメッセージ（Claude の `/artifact/{id}`）と、対象外のページのメッセージは、今と同じ条件で出る。
5. 画面に発言があるときは、今と同じ順番で処理する。設定や接続のエラーは、抽出（自動スクロールを含む）を始める前に出す。
6. 1 回の Sync で、抽出は多くても 1 回だけ行う。

## 範囲外

- 設定・接続のエラー文の翻訳
- 案内の文面の変更
- 発言のセレクタが壊れたときに、会話があるのに案内が出ること（ADR-052 で受け入れ済み）
- #687 のほかの機能（ボタンの表示設定、早い表示）

## 受け入れ条件

- 要件 1〜6 を確かめるテストが通る。既存のテストは変えずに通る。
- CI と同じ順の 4 段階（lint → format-check → test-coverage → build）が通る。
- ビルドした拡張機能で、Obsidian を止めたまま空のチャットの Sync を押すと案内が出る（利用者が確かめる）。
