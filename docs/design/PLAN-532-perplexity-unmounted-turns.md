# 実装計画: Perplexity の画面外のターンを集める（#532）

- 要件: [REQ-532-perplexity-unmounted-turns](../requirements/REQ-532-perplexity-unmounted-turns.md)
- ブランチ: `fix/perplexity-unmounted-turns-532`（`main` から作成済み）

## 方針

Claude と ChatGPT が使っている、スクロールしながら集める仕組み（ADR-017）に Perplexity も載せる。エンジン（`accumulateWhileScrolling`）は変えない。

- **ターンの目印**: 枠の番号（並びの何番目の子か）を順序に使う。重複を除くキーは「枠の番号 + その枠の中で何番目の要素か」にする。実測では 1 つの枠に 1 要素だったが、1 つの回答が複数のブロックに分かれても、片方が消えないようにするため。
- **枠がないページではスクロールしない**: 枠が見つからない質問・回答が 1 つでもあれば、`getScrollConfig()` は `null` を返し、今と同じ 1 度だけの読み取りに戻す。確かな目印がないままエンジンに渡すと、キーの重なった発言が消えるため。
- **引き戻しの解除**: 集め始める前に、上向きの `WheelEvent` を 1 回だけ送る。`ScrollConfig` に任意の処理 `beforeScroll` を足し、Perplexity だけが指定する。
- **欠落の検出**: 空の枠の数を数える。`ScrollConfig` に任意の処理 `countUnmounted` を足し、スクロールしないで読んだときだけ使う。スクロールの後は上端にいて、下のターンが外れているのが正常なので使わない。
- **セレクタの置き場所**: スクロールする要素と枠の判定は、`perplexity.ts` の中に private に置く。`SELECTORS` に入れると、e2e の基準の更新を止める危険がある（#402）。

### 枠の見つけ方

質問か回答の要素から親をたどり、次を満たす最初の親を「並び」、その直下の子を「枠」とする。

- 子が 2 つ以上ある
- 子がすべて `w-full` のクラスを持ち、それぞれの子要素が 1 つ以下

実測では、21 スレッドすべてで並びが 1 つに決まり、子の数は「ターン数 × 2」だった。空の枠は「中の要素に子がない枠」とする。

### 選ばなかった方法

| 方法 | 選ばなかった理由 |
|---|---|
| サーバーの応答 `/rest/thread/:id` から読む | 公開されていない API に頼ることになる。DOM から読む今の方針（Vault の ADR-0002）とも違う |
| エンジンの中で `WheelEvent` を送る | Claude・ChatGPT・（将来の）ほかのサービスの動きも変わる。必要なのは Perplexity だけ |
| 引き戻されたことを検出して、エンジンの進捗の数え方を変える | ADR-024 で決めた数え方に影響する。引き戻しを止めれば要らない |
| `data-workflow-entry` をキーに使う | 質問の側にだけあり、回答の要素の祖先にはなかった（実測） |
| 本文のハッシュをキーに使う（枠がないときの予備としても） | 同じ文の質問が 2 回あると 1 件になる。順序も分からない |
| 枠の番号だけをキーに使う | 1 つの枠に 2 つの要素があると、後のものだけが残る |
| 自動スクロールの設定に関係なく、Perplexity では必ずスクロールする | 利用者が OFF にした設定を無視することになる。警告で知らせる |

## 手順

### 1. テストを先に書く（TDD）

新しいファイル `test/extractors/perplexity-autoscroll.test.ts` に書く。`claude-autoscroll.test.ts` と同じように、`scrollTop` に応じて表示するターンが変わる fixture を作る。REQ の DOM の構造を写し、文章は作り物にする。

fixture は引き戻しも再現する。上向きの `wheel` を受け取るまでは、`scrollTop` を減らしても最下部に戻す。

| # | テスト | 要件 | 直す前 |
|---|---|---|---|
| 1 | 自動スクロール ON、4 ターンで、8 件が会話の順で返り、警告も `truncated` もない | 1 | 失敗 |
| 2 | 同じ文の質問が 2 回あっても、両方が残る | 1 | 失敗 |
| 3 | `wheel` で引き戻しが止まらない fixture では、上限で打ち切られ、警告と `truncated` が付く | 2 | 失敗 |
| 4 | 自動スクロール OFF、空の枠ありで、取れた 5 件が返り、警告と `truncated` が付く。`scrollTop` は変わらず、`wheel` も送らない | 3 | 失敗 |
| 5 | 自動スクロール OFF、空の枠なしで、全件が返り、警告も `truncated` もない | 4 | 通る |
| 6 | 自動スクロール ON、レポートが開いていると、レポートが最後に 1 件だけ返る | 5 | 失敗 |
| 7 | 自動スクロール ON、2 つの回答に出典があると、脚注のラベルが重ならない | 6 | 失敗 |
| 8 | 枠のない古い構造で、スクロールする要素があり、同じ文の質問が 2 回ある。自動スクロール ON でも OFF でも、両方を含むすべての内容が今と同じ順で返る。`scrollTop` は変わらず、`wheel` も送らない | 7 | 通る |
| 9 | 自動スクロール ON、1 つの枠に出典付きの回答のブロックが 2 つあると、両方が順に返り、脚注のラベルが重ならない | 1、6 | 失敗 |

3 のテストは偽のタイマーを使い、期限には短い値を渡す。

テストを実行し、「失敗」とした 1〜4、6、7、9 が失敗することを確かめる。

### 2. 直す

**`src/content/extractors/base.ts`**

1. `ScrollConfig` に任意の処理を 2 つ足す。

   ```ts
   /** Runs once before the pass, e.g. to release a page's stick-to-bottom. */
   beforeScroll?(container: HTMLElement): void;
   /**
    * How many messages the page holds back from the DOM right now. Asked only
    * when the DOM is read once: after a pass, evicted turns are normal.
    */
   countUnmounted?(): number;
   ```

2. `collectMessages()` を直す。
   - 1 度だけ読む 2 つの経路（自動スクロール OFF、スクロールする要素がない）を、private メソッド `readOnce(config)` にまとめる。`countUnmounted` が 1 以上なら、警告と `truncated: true` を付ける。
   - `accumulateWhileScrolling` を呼ぶ直前に `config.beforeScroll?.(container)` を呼ぶ。

   警告の文: `N messages are not loaded on the page and were not exported. Turn on Auto-scroll in Settings and sync again.`（1 件のときは単数形）。自動スクロールが ON なのにスクロールする要素が見つからない場合は、設定の案内を付けない。

**`src/content/extractors/perplexity.ts`**

1. private な定数を足す: スクロールする要素 `div.scrollable-container:has(…質問か回答…)`。クラス名だけでは、ほかの要素を拾う危険がある（#499）ので、ターンを含むことを条件にする。
2. private メソッドを足す。
   - `findSlot(element)`: 上の「枠の見つけ方」で、枠と番号と並びを返す。なければ `null`。
   - `countUnmounted()`: 最初の質問か回答の並びで、空の枠を数える。並びがなければ 0。
   - `harvestWindow()`: `collectTaggedElements()` の結果を文書の順に並べ、キーと順序を付けて返す。

     | 要素 | キー | 順序 | 脚注に渡す番号 |
     |---|---|---|---|
     | 枠の中の 1 つ目の質問・回答 | `slot-<枠の番号>-0` | 枠の番号 | 枠の番号 |
     | 同じ枠の n 番目（n は 1 以上） | `slot-<枠の番号>-<n>` | 枠の番号 | 10000 × n + 枠の番号 |
     | レポート（並びの外） | `report-<何番目か>` | 枠の総数 + 何番目か | 同じ値 |

     - 枠の総数はスクロール中に変わらないので、レポートの順序は一定で、必ず最後になる。
     - 同じ枠の要素は順序の値が同じになる。`resolveOrder` の並べ替えは同じ値の前後を保つので、DOM の順のまま残る。
     - 脚注の番号は、同じ会話を取り直しても変わらない値にする。普通のスレッドでは、今の番号（メッセージの番号）と同じになる。
     - スクロールの途中で、枠の外に質問・回答が現れた場合は、要素そのものに紐づけた番号（`WeakMap`）をキーにする。別の要素が 1 つにまとまって消えることはない。同じ発言が 2 回入ることはありうるが、消えるよりよい。
   - `getScrollConfig()`: 表示中の質問・回答がすべて同じ並びの枠に入っているときだけ、設定を返す。そうでなければ `null` を返す（1 度だけの読み取りになる）。設定には、上の 2 つの処理と、スクロールする要素、`beforeScroll`（上向きの `WheelEvent` を 1 回、`bubbles` と `cancelable` を付けて送る）を返す。
3. 質問・回答・レポートの本文を取り出す処理は、`messageFor()` と共有する。`extractMessages()` の結果（id と番号）は変えない。

同期バッジへの影響: `result.maxOrder` が付くので、`messageWatermark` に値が入る。Perplexity の `getMessageWatermark()` は `null` のままなので、`startNewMessageWatcher` は何もしない（`src/content/message-watcher.ts`）。動きは変わらない。

### 3. 文書

- `docs/adr/053-perplexity-slot-accumulation.md`: 枠の番号を使うこと、`WheelEvent` が要る理由、スクロールしないときの警告。番号 051 と 052 は、開いている PR #687 が使っているので空ける。
- `README.md` と `README.ja.md`: 自動スクロールの説明に Perplexity を足す。

### 4. 確かめる

1. `nix run .#lint` → `nix run .#format-check` → `nix run .#test-coverage` → `nix run .#build`
2. 直した抽出コードを、CDP デーモンで実際の 4 ターンのスレッドに対して動かし、8 件が正しい順で返ることを見る。1 ターン、2 ターン、Deep Research のスレッドでも、件数が合うことを見る。
3. `nix run .#e2e-selectors`
4. 利用者に、ビルドした拡張機能での保存を確かめてもらう。`WheelEvent` がコンテンツスクリプトからでも効くかは、ここで分かる。効かなければ、マージせずに方法を考え直す。

## 変更の規模

| ファイル | 見込み |
|---|---|
| `src/content/extractors/base.ts` | 35 行 |
| `src/content/extractors/perplexity.ts` | 120 行 |
| `test/extractors/perplexity-autoscroll.test.ts` | 250 行（新規） |
| `docs/adr/053-…`、README 2 件 | 70 行 |
| REQ と PLAN | この 2 つの文書 |

7 ファイル。コードとテストで約 400 行になり、目安の 300 行を超える見込み。

## 危険と対処

| 危険 | 対処 |
|---|---|
| コンテンツスクリプトからの `WheelEvent` では、引き戻しが止まらない | 手順 4-4 で確かめてから出荷する。止まらなくても、上限の時間で終わり、警告と `truncated` が付く（テスト 3） |
| Perplexity が枠の構造を変える | 並びが見つからず、スクロールしない今の動きに戻る（要件 7、テスト 8）。欠落の警告も出なくなる。e2e の基準では検知できない。受け入れる |
| 引き戻しで「進捗あり」と数えられ、上限（既定 300 秒）まで待つ | `WheelEvent` が効けば起きない。効かなくなった場合は上限まで待つが、警告が出る。受け入れる |
| 実測した長いスレッドが 1 件だけ | 出荷の前に、もっと長いスレッドがあれば同じ確認をする。なければ、PR に 1 件だけと書く |
| 今まで警告なしで保存できていた会話で、警告が出るようになる | 実際に欠けているときだけ出る。実測では、欠けていない 20 スレッドに空の枠はなかった |
| 開いている PR #687 も `base.ts` を変えている | 変える場所は別（import と `buildConversationResult`）。先にマージされたほうを取り込む |
