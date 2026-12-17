/**
 * What DevHub tells every GUI Agent about naming files: write each file it
 * mentions as a Markdown link to the local path, so the person can click it
 * open in the レビュー tab beside the Agent, at that line, with its changes
 * drawn in place (`docs/review.md`, "File links"; a file outside the
 * Workspace opens in the editor).
 *
 * A bare word is linked only when it names one file, and `a.ts` in a
 * Workspace with three of them names whichever the Agent's directory finds
 * first; a link to GitHub opens the browser, not the file the Agent edited. A
 * Markdown link to the path says which file, and the conversation opens it
 * (`ExternalLink` in `shell/conversation/Markdown.tsx`, read by `pathOfHref`
 * against the Agent's directory).
 *
 * The position is asked for as `#L12` / `#L12-L20` only: the transcript's
 * Markdown drops a target whose first `:` comes before any `/` as an unknown
 * scheme, so `[a.ts:12](a.ts:12)` for a file at the top of the Workspace —
 * and every `file:` URL — would be drawn as a link to nothing. `#L` survives
 * in every path.
 *
 * Only GUI Agents are told: their transcript renders Markdown links, and a
 * terminal's would only show the brackets. Claude gets it as
 * `--append-system-prompt` (`claude/argv.ts`), Codex in the thread's
 * `developerInstructions` (`devhubSkill.ts`, `codexGuiInstructions`). Both
 * are sent again every time the CLI starts or a thread is resumed, so a
 * resumed session is told too.
 */
export const FILE_LINK_INSTRUCTIONS = [
	"ファイルのリンク: この会話は DevHub に表示され、ローカルのファイルへの Markdown リンクは、あなたの隣のレビュー タブでそのファイルを変更を描いた形でその行に開く (ワークスペースの外のものはエディターで開く)。",
	"ファイルに触れるときはいつも、作業ディレクトリからの相対パス (その外のファイルだけ絶対パス) を行き先にした Markdown リンクで書く。",
	"行は #L42、範囲は #L42-L50。例: [src/app.ts:42](src/app.ts#L42)、[README.md](README.md)。",
	"空白を含む行き先は山かっこで囲む: [my file.ts](<docs/my file.ts#L3>)。",
	"このマシンにあるファイルを GitHub などリモートの URL でリンクしない。",
].join(" ");

/**
 * What every GUI Agent is told about rich output: the transcript draws a
 * closed block of each previewable kind (`shell/conversation/previewKinds.ts`)
 * as what it says — a picture, a deck, a change, a page, a chart — and embeds
 * a local file written as a Markdown image (`FileEmbed.tsx`), redrawn when
 * the file changes. So the Agent is told which fences and files those are,
 * and when to use which: a small or one-off picture inline, one that is being
 * revised as a file it embeds (so it is not written out again each time);
 * SVG for a figure, Vega-Lite for a chart, Marp for slides and HTML for a
 * document, a diff for a proposed change, and never ASCII art. Everything is
 * drawn as an image or in a frame that loads nothing, so it is asked to be
 * self-contained in order to draw at all.
 */
export const RICH_OUTPUT_INSTRUCTIONS = [
	"リッチな出力: DevHub は閉じた ```svg、```mermaid、```markdown、```marp (Marp のスライド。front matter に `marp: true`)、```diff、```html、```vega-lite (JSON の spec) のブロックを描き、![alt](path) で書いたローカルのファイル (パスはファイルのリンクと同じ) を埋め込む — PNG/JPEG (matplotlib の出力など)、.svg、.md (Marp も)、.mmd、.diff、.html、.vl.json。ファイルが変わると描き直す。",
	"どれも自己完結させる: スクリプトや外部のリソースは使わない (グラフのデータは values に入れる)。",
	"図: まずインラインの ```svg。直していくようになったら SVG をファイルに書いて埋め込む。",
	"グラフ: インラインの ```vega-lite か、スクリプトの出力 (PNG、spec のファイル) を埋め込む。",
	"スライド: Marp。.md ファイルを埋め込むのがよい。文書: HTML。ファイルを埋め込むのがよい。変更の提案: ```diff。",
	"アスキーアートは使わない: 絵になるものは SVG で。頼まれていなければ、文より絵のほうが伝わるところだけ、小さく描く。",
].join(" ");

/**
 * Everything DevHub appends to a GUI Agent's instructions, in this order:
 * Claude's `--append-system-prompt` and Codex's `developerInstructions`.
 * One line: it is a command-line argument, and an Agent host is handed its
 * CLI's arguments one per line (`hostLink.ts`).
 */
export const GUI_AGENT_INSTRUCTIONS = [
	FILE_LINK_INSTRUCTIONS,
	RICH_OUTPUT_INSTRUCTIONS,
].join(" ");
