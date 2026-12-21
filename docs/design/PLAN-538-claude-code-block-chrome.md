# 実装計画: Claude のコードブロックのコピーボタンと言語名の見出しを取り除く（#538）

- 要件: [REQ-538-claude-code-block-chrome](../requirements/REQ-538-claude-code-block-chrome.md)
- ブランチ: `fix/claude-code-block-chrome-538`（`main` から作成済み）

## 方針

sanitize する前に、回答の要素の複製を作る。その複製から、コードブロックの部品であるコピーボタンと言語名の見出しを取り除いてから、sanitize と Markdown 変換に回す。

- sanitize の後では `data-*` 属性が消え、部品を見分けられない。そのため、取り除くのは sanitize の前、抽出する側にする。
- 取り除く対象は、実際の DOM で確かめた 2 つの属性に限る。
  - コピーボタン: `[data-testid="code-block-copy"]`
  - 言語名の見出し: `[data-chrome]`
- セレクタは、抽出器の中に private な定数として置く。`SELECTORS` には入れない。取り除くだけの要素を `SELECTORS` に置くと、e2e の基準に載る。そうなると、要素がなくなったときに Claude 全体の基準の更新が止まる（#402）。既存の `ANSWER_CHROME_SELECTOR` と同じ扱いにする。
- 元の DOM（ページ）は変えない。必ず複製に対して取り除く。

### 選ばなかった方法

| 方法 | 選ばなかった理由 |
|---|---|
| Markdown にした後で、私用領域の文字と言語名の行を消す | 症状を隠すだけになる。コードの中身や本文の正しい文字まで消すおそれがある |
| Turndown の規則で、`pre` の外にある見出しを消す | sanitize の後では属性がなく、見出しを本文の短い段落と見分けられない |
| 「`pre` を含まない部品は全部消す」という構造で判定する | 属性が変わっても効くが、消しすぎの危険がある。今回は、確かめた属性に限る |
| `ANSWER_CHROME_SELECTOR` に足すだけにする | この定数は予備の経路でしか使われていない。主な経路の `collectResponseMarkdown` には効かない |

## 手順

### 1. テストを先に書く（TDD）

`test/extractors/claude.test.ts` の、コードブロックのテスト（1325 行目付近の `Show me JavaScript`）の近くに `describe('code block chrome (issue #538)')` を足す。

fixture は、REQ に載せた実際の DOM の構造を写す。コードの中身は作り物にし、実際の会話の内容は入れない。コピーボタンのアイコンには U+E056 を入れる。

テストは次のとおり。期待値は REQ の要件 1〜5 から決める。

1. 回答の本文に U+E056 が含まれない（要件 1）
2. 言語名だけの行（`bash`）が本文にない（要件 2）
3. 本文に ```` ```bash ```` とコードの中身がそのまま出る（要件 3）
4. コードブロックの前の文章と後の文章が出る（要件 4）
5. `.standard-markdown` がない回答（予備の経路）でも 1〜4 を満たす（要件 5）。この fixture にも、コードブロックの前と後に文章を置く。主な経路と予備の経路は別の処理なので、テスト 4 では代わりにならない
6. 取り出したあとも、ページ側の DOM にコピーボタンと見出しが残っている（元の DOM を変えない）

テストを実行し、1・2・5 が失敗することを確かめる（RED）。3・4・6 は今でも通る見込みで、回帰を防ぐためのテストとして残す。

### 2. 直す

`src/content/extractors/claude.ts` を次のように直す。

1. `ANSWER_CHROME_SELECTOR` の近くに定数を足す。

   ```ts
   /**
    * A code block's page chrome: the Copy button (its icon is the private-use
    * glyph U+E056, which leaked into notes) and the language label above the
    * code. The language already reaches the fence from `code.language-*`, so
    * the label only repeats it (issue #538). Private, like ANSWER_CHROME_SELECTOR.
    */
   const CODE_BLOCK_CHROME_SELECTOR = '[data-testid="code-block-copy"], [data-chrome]';
   ```

2. 複製を作り、部品を取り除いてから sanitize する、小さな private メソッドを足す。

   ```ts
   private sanitizeWithoutChrome(element: Element, chromeSelector: string): string {
     const copy = element.cloneNode(true) as Element;
     copy.querySelectorAll(chromeSelector).forEach(chrome => chrome.remove());
     return sanitizeHtml(copy.innerHTML);
   }
   ```

3. `collectResponseMarkdown` の `sanitizeHtml(section.innerHTML)`（380 行目）を、`this.sanitizeWithoutChrome(section, CODE_BLOCK_CHROME_SELECTOR)` に変える。
4. `extractAssistantContent` の予備の経路（353〜356 行目）を、`this.sanitizeWithoutChrome(element, `${ANSWER_CHROME_SELECTOR}, ${CODE_BLOCK_CHROME_SELECTOR}`)` に変える。今の挙動（`ANSWER_CHROME_SELECTOR` を取り除く）は変えない。

テストが通ることを確かめる（GREEN）。

### 3. 確かめる

1. CI と同じ順で 4 段階を流す: `nix run .#lint` → `nix run .#format-check` → `nix run .#test-coverage` → `nix run .#build`
2. 今回取得した実際の回答の HTML（作業用の一時ファイル。リポジトリには入れない）を、直した後の処理に通す。U+E056 と言語名だけの行が出ないことを見る。

## 変更の規模

| ファイル | 変更 |
|---|---|
| `src/content/extractors/claude.ts` | 定数 1 つ、private メソッド 1 つ、呼び出し 2 か所。20〜30 行 |
| `test/extractors/claude.test.ts` | テスト 6 件と fixture。80〜120 行 |
| `docs/requirements/REQ-538-…`、`docs/design/PLAN-538-…` | この 2 つの文書 |

## 危険と対処

| 危険 | 対処 |
|---|---|
| Claude が `data-chrome` を、コードブロック以外の本文の部品にも使っている | 取得した回答 1 件では、`data-chrome` は 6 か所あり、`pre` 6 か所、コピーボタン 6 か所と同数で、すべてコードブロックの見出しだった。ほかの回答や部品は調べていない。ほかで使われていても、`data-chrome` は「ページの飾り」を示す属性名で、本文ではない見込みが高い。テストで、前後の文章が残ることは確かめる |
| 属性が変わり、見出しがまた出るようになる | 静かに壊れる種類の変化で、e2e の基準では検知できない（#402 の方針で `SELECTORS` に入れないため）。受け入れる。再発したら同じ場所を直す |
| ユーザーの発言、Artifact、Deep Research にも同じ部品がある | 範囲外。必要なら別の作業にする |
