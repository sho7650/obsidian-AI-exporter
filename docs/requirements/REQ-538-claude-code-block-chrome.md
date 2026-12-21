# REQ: Claude のコードブロックの前に余計な行が出る（#538）

## 背景

- 報告: [#538](https://github.com/sho7650/obsidian-AI-exporter/issues/538)（v2.14.8）
- 内容: Claude の会話を保存すると、コードブロックの前に毎回次の行が入る。

  ```
  >
  >
  > python
  >
  > ```python
  ```

- 報告者の追加調査: 余計な行の中に `EE 81 96`（U+E056、私用領域の文字）が入っている。報告者は、コピーボタンが本文として取り込まれていると見ている。
- Priority: High（Claude で保存する人なら誰でも、コードを含む会話で毎回起きる）
- Scope: Claude の回答（アシスタントのメッセージ）だけ

## 調査結果（2026-12-21 実測。CDP デーモンの Chrome で計測）

### 今の Claude のコードブロックの DOM

コードを含む実際の会話の、回答の要素を取得した。コードブロック 1 つの構造は次のとおり（属性は必要なものだけ載せている）。

```html
<div data-not-prose="">
  <div role="group" aria-label="bash code" class="_4650p group/copy">
    <div class="_4650b1">
      <button data-testid="code-block-copy" aria-label="Copy to clipboard" data-cds="Button">
        <span data-cds="Icon" data-cds-copy="" aria-hidden="true">&#xE056;</span>
      </button>
      <span role="status" class="sr-only"></span>
    </div>
    <div class="_4650p8" data-chrome="">bash</div>
    <div class="_46504q">
      <pre class="code-block__code _4650d">
        <span data-copy-unwrap="" style="display: contents;">
          <code class="language-bash">…</code>
        </span>
      </pre>
    </div>
  </div>
</div>
```

| 部品 | 要素 | 中身 |
|---|---|---|
| コピーボタン | `button[data-testid="code-block-copy"]` | アイコン `span[data-cds="Icon"]` の中身は文字 U+E056（コードポイントを計測して確認） |
| 言語名の見出し | `div[data-chrome]` | `bash` |
| コード本体 | `pre > span > code.language-bash` | コード |

### 今の main（v2.14.26）での出力

取得した回答の HTML を、拡張の実際の処理（`ClaudeExtractor` の `extractAssistantContent` → `htmlToMarkdown`）に通した。結果は次のとおり。

```
…です。\n\n\n\n\uE056\n\nbash\n\n```bash\ngrep -n …
```

引用ブロック（callout）の中では `> ` の行が 3 つと `> bash` の行になり、報告と一致する。

### 原因

- `collectResponseMarkdown`（`src/content/extractors/claude.ts:370`）は、回答の各部分の `innerHTML` をそのまま `sanitizeHtml` に渡す。コピーボタンと言語名の見出しも含まれたままになる。
- `sanitizeHtml`（DOMPurify）は、許可したもの以外の `data-*` 属性を消す。sanitize の後では、ボタンや見出しを属性で見分けられない。
- Turndown のコードブロックの規則（`src/content/markdown-rules.ts:239`）は `pre` だけを変換する。外側にある見出しとボタンのアイコンは、本文の文字としてそのまま出る。
- 言語名は `code` の `language-bash` からコードの囲みに付く（```` ```bash ````）。見出しの行は重複にすぎない。
- 既存のテストの入力は素の `<pre><code>` だけで、この包みを含まない。そのため、テストでは気づけなかった。

## 要件

1. Claude の回答のコードブロックを保存したとき、コピーボタンの中身（U+E056 など）が本文に出ない。
2. 言語名の見出しが、独立した行として本文に出ない。
3. コードブロック自体は、今までどおり言語名付きのコードの囲み（```` ```bash ````）として出る。コードの中身は変わらない。
4. コードブロックの前後の文章は、今までどおり出る。
5. 回答の全体を使う予備の経路（`.standard-markdown` が 1 つもない場合）でも、1〜4 を満たす。

## 範囲外

- ユーザーの発言の中のコードブロック（調べていない）
- Artifact と Deep Research の中のコードブロック（調べていない）
- ほかの AI サービス
- 既に保存済みのノートの修正

## 受け入れ条件

- 上の DOM の構造を写した fixture で、1〜5 を確かめるテストが通る。
- 今回取得した実際の回答の HTML を修正後の処理に通すと、U+E056 と言語名だけの行が出ない。
- CI と同じ順の 4 段階（lint → format-check → test-coverage → build）がすべて通る。
