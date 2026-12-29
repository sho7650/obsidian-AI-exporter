# 実装計画: Gemini の新しい画面に対応する（#664）

- 要件: [REQ-664-gemini-react-page](../requirements/REQ-664-gemini-react-page.md)
- ブランチ: `fix/gemini-react-ui-664`（`main` の v2.15.5 から作成済み）

## 方針

新画面の読み取りを別のファイルに分け、`GeminiExtractor` が画面を見分けて使い分ける。旧画面のコードは変えない。

- **見分け方**: 新画面の質問か回答の `section` が 1 つでもあれば新画面とする。なければ旧画面の処理に進む。
- **集め方**: 長い会話の作りが分からないので、両方に対応できる `accumulateWhileScrolling`（ADR-017）を使う。画面ごとに発言を集めてキーで重複を除くので、発言が外れる作りでも、全部残る作りでも結果は同じになる。上端で待つ時間（`topSettleMs`）を ChatGPT と同じ 2 秒にし、古い発言が後から読み込まれる作りにも備える。
- **エンジンに指定を 1 つ足す**: 今のエンジンは、`topSettleMs` を渡しても次の 2 つの場合に待たずに終わる（2026-12-29 に既存の関数を動かして確かめた）。任意の指定 `settleAfterGrowth` を足し、Gemini の新画面だけが使う。指定しないときの動きは変えない。

  | 場合 | 今の動き | 指定したとき |
  |---|---|---|
  | 会話が画面内に収まっていて、1 秒後に古い発言が足される | 439ms で完了し、最新分だけを返す | すぐには終わらず、上端で 2 秒待って集め直す |
  | 上端にいるまま、古い発言が 1.8 秒おきに 3 回足される | 最初の 1 回分だけを取って完了する | 発言が増えるたびに、2 秒を数え直す |

- **キー**: 往復の `id` と、質問か回答かの組。順序は DOM の並びで決める。往復の `id` に大小の意味はないので、`order` は渡さない。
- **欠けの検出**: 集める間に見た往復ごとに、質問と回答がそろったかを記録し、終わったあとに調べる。
- **本文の掃除**: `sanitizeHtml` は `data-*` を消すので、その前に、写しに対して行う（#538 の Claude と同じ順）。

### セレクタの置き場所

`selectors/gemini-react.ts` を新しく作る。`selectors/gemini.ts` に足すと、E2E のアカウントでは 0 件なので、Gemini 全体の基準を更新できなくなる（#402、ADR-016）。

### 選ばなかった方法

| 方法 | 選ばなかった理由 |
|---|---|
| 旧画面の `SELECTORS` に新画面のセレクタを予備として足す | 上の理由で E2E の基準が書けない。質問の行、コード、番号の扱いも違い、予備だけでは直らない |
| 旧画面のスクロール（`ensureAllElementsLoaded`）を使う | 最後に 1 回だけ DOM を読むので、発言が外れる作りだと一部しか残らない |
| 新しいプラットフォームとして登録する | ホストも保存先も同じ。設定とノートの id が分かれてしまう |
| 指定を付けず、エンジンの動きを全プラットフォームで変える | 要件 10 に反する。`topSettleMs` を使う ChatGPT の短い会話も、保存に 2 秒ほど余分にかかるようになる |
| 掃除を Turndown の共通の規則に入れる | ほかのプラットフォームの出力に影響する |
| `aria-hidden="true"` をすべて消す | 数式の中身も消え、数式の規則が働かなくなる |
| 本文のハッシュをキーにする | 同じ質問が 2 回あると 1 件になる |
| 旧画面だけの対応とし、新画面は対応外と書く | 新画面を再現でき、試作で 8 往復すべてを読めた |

## 手順

### 1. テストを先に書く（TDD）

新しいファイル `test/extractors/gemini-react.test.ts` に書く。fixture は `test/fixtures/gemini-react.ts` に置き、REQ の構造を写して、文章は作り物にする。スクロールのテストは、`claude-autoscroll.test.ts` と同じく、`scrollTop` に応じて表示する往復が変わるものを使う。

| # | テスト | 要件 | 直す前 |
|---|---|---|---|
| 1 | 3 往復で、6 件が会話の順で返り、警告も `truncated` もない | 1 | 失敗 |
| 2 | 同じ文の質問が 2 回あっても、両方が残る（自動スクロール ON と OFF） | 1 | 失敗 |
| 3 | 複数行の質問が改行で区切られ、`<b>` などの文字がそのまま残り、ボタンの文字が入らない | 2 | 失敗 |
| 4 | 番号付きリスト（`start` が 1 以外も）、入れ子の箇条書き、表を Markdown にすると、番号が重ならず、ボタンの文字が入らない | 3 | 失敗 |
| 5 | コードの中身が変わらず、言語が付く。`C++` は `cpp`、`C#` は `csharp`、記号や空白を含む知らない名前は指定なし | 3、4 | 失敗 |
| 6 | 数式（行内と独立）が正しく残る | 3 | 失敗 |
| 7 | Mermaid: コードがあれば `mermaid` のコードになる。なければ 1 行の文になり、`data:` が出ない | 5 | 失敗 |
| 8 | 発言が外れる fixture で、自動スクロール ON なら全件が順に返り、警告がない | 6 | 失敗 |
| 9 | 古い往復が後から足される fixture で、全件が返り、警告がない。(a) 上端に着いて 1 秒後、(b) 最初は画面内に収まっていて 1 秒後、(c) 上端にいるまま 1.8 秒おきに 3 回 | 6 | 失敗 |
| 10 | 上へ進めない fixture で、期限で打ち切られ、警告と `truncated` が付く | 6 | 失敗 |
| 11 | 途中の往復に質問がない、または回答がない（空も含む）と、警告と `truncated` が付き、取れた分は返る（自動スクロール ON と OFF） | 7 | 失敗 |
| 12 | 最後の往復に回答がない場合と、質問に文字がない場合は、警告も `truncated` もない | 7 | 失敗 |
| 13 | タイトルは `document.title` を使い、なければ最初の質問を使う | 8 | 予備の側が失敗 |
| 14 | 往復の `id` がなくても、すべての発言が残る | 1 | 失敗 |
| 15 | 抽出のあとも、ページの DOM は変わらない | 3 | 通る |

ほかの変更:

- `test/content/selectors-ready.test.ts`: 新画面の質問と回答で `CONVERSATION_CONTAINER_SELECTOR` が一致し、会話のない新画面では一致しないテストを足す（要件 9、直す前は前者が失敗）。**既存の 2 つのテストを変える必要がある。** Gemini の値が `GEMINI.conversationTurn[0]` と等しいことを求める部分と、各値をそのまま一覧に含むことを求める部分で、値が複数のセレクタになるため。ほかの 4 つのプラットフォームの期待値は変えない。
- `test/lib/scroll-accumulate.test.ts`: `settleAfterGrowth` を指定すると、上の表の 2 つの場合に全件が返るテストを足す（要件 6、直す前は失敗）。指定しなければ、画面内に収まる会話は今までどおりすぐ完了するテストも足す（要件 10、直す前も通る）。指定があっても、タブが隠れている間は完了とせず、進捗なしの期限で終わることも確かめる（要件 6。今の `topSettleMs` と同じ決まり）。
- 旧画面（要件 10）は、`test/extractors/gemini.test.ts` を変えずに通すことで確かめる。

9 と 10 のテスト、エンジンのテストは偽のタイマーを使う。10 は短い期限を渡す。テストを実行し、「失敗」としたものが失敗することを確かめてから直す。

### 2. 直す

**`src/lib/scroll-accumulate.ts`**: `AccumulateOptions` に `settleAfterGrowth?: boolean` を足す。

- `accumulateWhileScrolling`: 指定があれば、`seedAtBottom()` が「スクロール範囲なし」と答えても終わらず、`scrollUpUntilStable` に進む。上端にいるので、そこで待ちながら集め直し、範囲ができれば上へ進む。
- `scrollUpUntilStable`: 指定があれば、発言が増えたときに上端に着いた時刻を今に更新する。

**`src/content/extractors/base.ts`**: `ScrollConfig` に同じ名前の任意の項目を足し、エンジンへ渡す。

**`src/content/extractors/selectors/gemini-react.ts`（新規）**: `GEMINI_REACT_SELECTORS` に、REQ の構造のセレクタをまとめる。E2E の基準に入れない理由をコメントに書く。

**`src/content/extractors/gemini-react-page.ts`（新規）**: DOM を読む関数だけを置く。

- `isReactPage()`: 質問か回答の `section` があるか。
- `readTurns()`: `section` を文書の順に読み、`{ key, exchange, role, section, isLatest }` を返す。`exchange` は往復の `id`。なければ回答の `r_` の後ろ、それもなければ要素に紐づけた番号（`WeakMap`）を使う。
- `hasStableIds()`: 表示中のすべての発言に、ページが付けた番号があるか。**実装中に追加した。** 要素に紐づけた番号は、画面外から戻った要素では変わるので、スクロールすると同じ発言が増え続ける（テスト 14 で見つかった）。番号がないページでは `getScrollConfig()` が `null` を返し、1 回だけ読む（ADR-053 と同じ）。
- `readPrompt(section)`: `user-prompt-content` の直下の子ごとに文字を取り、`<br>` は改行にし、空の行を除いて改行でつなぐ（旧画面の `.query-text-line` と同じ決まり）。
- `cleanReply(section)`: 本文の写しを作り、次の順に直して HTML を返す。本文の要素がなければ `section` から操作欄を除いたものを使う。
  1. Mermaid を、コードか 1 行の文 `Mermaid diagram (source not available on the page)` に置き換える。
  2. コードの枠を `<pre><code class="language-…">` に置き換える。
  3. 残った `button` と `[data-hide-from-message-actions]` を消す。
- `hasContent(html)`: 文字か画像があるか。

**`src/content/extractors/gemini.ts`**

- `getScrollConfig()`: 新画面なら、スクロールする要素 `[data-chat-scrollport]`、`topSettleMs`、`settleAfterGrowth: true`、`harvest` を返す。旧画面なら `null`。
- `collectMessages()`: 新画面なら `super.collectMessages()` を呼び、欠けの検出の結果を足して返す。旧画面は今のまま。エンジンの警告もある場合は、2 つの文をつなぐ。
- `extractMessages()`: 新画面なら、`harvest` と同じ関数の結果を返す。
- `onExtractStart()`: 往復の記録を空にする。
- `getTitle()`: 新画面なら、予備に `user-prompt-content` の最初の要素を使う。

警告の文: `N exchanges are missing a question or an answer, so part of the conversation may not be exported.`（1 件のときは単数形）。自動スクロールが OFF なら、`Turn on Auto-scroll in Settings and sync again.` を足す。

**`src/content/extractors/selectors/ready.ts`**: Gemini の値を、旧画面の往復、新画面の質問、新画面の回答の 3 つにする。

### 3. 文書

- `docs/adr/055-gemini-react-page.md`: 2 つの画面を並べて持つこと、セレクタを E2E の契約から外す理由、集め方（`settleAfterGrowth` を含む）と欠けの検出。
- `README.md` と `README.ja.md`: Gemini の節に、新画面に対応したことと、新画面では長い会話、生成画像、Deep Research を確かめていないことを書く。

### 4. 確かめる

1. `nix run .#lint` → `nix run .#format-check` → `nix run .#test-coverage` → `nix run .#build`
2. 保存した新画面 3 件に、直した抽出を当てる。8 往復 16 件の順序と本文を見る。HTML はリポジトリに入れない。
3. CDP デーモンで新画面をもう一度出し、ビルドした抽出コードを実際のページで動かす。自動スクロール ON で、上端まで進み、全件が返ることを見る。
4. `nix run .#e2e-selectors` で旧画面を確かめる。
5. 利用者に、ビルドした拡張機能で旧画面の会話を保存してもらう。

3 で新画面が出なければ、その旨を PR に書く。

## 変更の規模

| ファイル | 見込み |
|---|---|
| `src/content/extractors/gemini-react-page.ts` | 170 行（新規） |
| `src/content/extractors/selectors/gemini-react.ts` | 45 行（新規） |
| `src/content/extractors/gemini.ts` | 70 行 |
| `src/content/extractors/selectors/ready.ts` | 8 行 |
| `src/lib/scroll-accumulate.ts` | 20 行 |
| `src/content/extractors/base.ts` | 8 行 |
| `test/extractors/gemini-react.test.ts` | 330 行（新規） |
| `test/fixtures/gemini-react.ts` | 130 行（新規） |
| `test/content/selectors-ready.test.ts` | 25 行 |
| `test/lib/scroll-accumulate.test.ts` | 80 行 |
| `docs/adr/055-gemini-react-page.md`、README 2 件 | 90 行 |
| REQ と PLAN | この 2 つの文書 |

15 ファイル、コードとテストで約 890 行。目安の 10 ファイル、300 行を超えるので、実装の承認のときに利用者に確かめる。

## 危険と対処

| 危険 | 対処 |
|---|---|
| 長い会話で、自動スクロール OFF のときに往復が丸ごと欠けても分からない | 受け入れる。README に書き、報告者に長い会話で試してもらう |
| 自動スクロール ON のとき、新画面では短い会話の保存にも 2 秒ほど余分にかかる | 受け入れる。欠けたまま保存するよりよい |
| 古い発言が 2 秒より遅く届くと、取りこぼす | 新画面での読み込みの速さは測れていない。ChatGPT の実測から決めた値を使う。受け入れ、手順 4-3 と報告者の確認で見る |
| 新画面が、スクリプトからのスクロールを最下部へ引き戻す | 手順 4-3 で確かめる。引き戻されても上限の時間（既定 300 秒）で終わり、警告が付く |
| 質問のない回答がふつうにある会話で、毎回警告が出る | 取れた分は保存される。上書きを拒むのは、既存のノートのほうが件数が多いときだけ。受け入れる |
| 新画面は配布の途中で、構造がまた変わる | クラス名を使わず、`data-*` の目印だけを使う。変わったときは読み取りの失敗として知らせる（要件 9） |
| 生成画像が、期限のあるリンクのまま本文に入る | 構造を確かめていないので、今回は直さない。README に書く |
| 自動 E2E では、新画面の故障が見つからない | 受け入れる。E2E のアカウントに新画面が出れば、旧画面の要素が見つからず E2E が失敗するので、切り替わりには気付ける |
