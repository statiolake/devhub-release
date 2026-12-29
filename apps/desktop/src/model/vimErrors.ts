/**
 * Vim's errors, as DevHub words them: each number with its words, once, for
 * every command that gives it. An error only one place gives is worded there.
 */

const nothingDone = new Set<string>();
/**
 * An error that is none to the person: a key that cannot do anything does
 * nothing (`n` with no match, a mark not set, the end of the change list).
 */
function nothing(code: `E${number}`, words: string): string {
  nothingDone.add(code);
  return `${code}: ${words}`;
}
/** `nothing`, its words made from what it is about. */
function nothingOf<A>(code: `E${number}`, words: (about: A) => string) {
  nothingDone.add(code);
  return (about: A): string => `${code}: ${words(about)}`;
}

export const vimError = {
  lineRange: "E14: 行の指定が正しくありません",
  markNotSet: nothing("E20", "マークが設定されていません"),
  /** A change to a buffer that is not modifiable (`ChangeContext.modifiable`); `file`: asked from outside its window. */
  notModifiable: (file?: string) =>
    `E21: 読み取り専用のため変更できません${file === undefined ? "" : `: ${file}`}`,
  noAlternateFile: nothing("E23", "直前のファイルがありません"),
  noLastCommand: nothing("E30", "繰り返すコマンドがありません"),
  noPreviousSubstitute: nothing("E33", "以前の置換がありません"),
  noPreviousShellCommand: nothing("E34", "以前のシェルコマンドがありません"),
  noFileName: "E32: ファイル名がありません",
  noPreviousPattern: nothing("E35", "以前の検索パターンがありません"),
  readOnly: "E45: 読み取り専用です (! を付けると上書きします)",
  notAMark: nothing("E78", "そのマークはありません"),
  noBuffer: nothing("E85", "バッファがありません"),
  noBufferNumbered: nothingOf(
    "E86",
    (n: number) => `バッファ ${String(n)} はありません`,
  ),
  /** None to close: `:bw` (`wipe`) or `:bd`. */
  noBufferToClose: (wipe: boolean) =>
    wipe
      ? "E517: 破棄するバッファがありません"
      : "E516: 削除するバッファがありません",
  noMatchingBuffer: (name: string) =>
    `E94: ${name} に当たるバッファはありません`,
  noStringUnderCursor: nothing("E348", "カーソルの位置に文字列がありません"),
  noIdentifierUnderCursor: nothing(
    "E349",
    "カーソルの位置には識別子がありません",
  ),
  /** `name`: the register typed; none is the unnamed one. */
  nothingInRegister: (name = '"') =>
    `E353: レジスタ ${name} には何もありません`,
  registerName: (name: string) =>
    `E354: レジスタ名が正しくありません: '${name}'`,
  pattern: (pattern: string, why: string) =>
    `E383: 検索パターンが正しくありません: ${pattern} (${why})`,
  /** Not found up to the end the search went to, with no going round. */
  notFoundToTheStart: nothingOf(
    "E384",
    (pattern: string) => `先頭まで検索しましたが見つかりません: ${pattern}`,
  ),
  notFoundToTheEnd: nothingOf(
    "E385",
    (pattern: string) => `末尾まで検索しましたが見つかりません: ${pattern}`,
  ),
  openInAnother: "E139: 同じファイルがすでに別のバッファで開かれています",
  argumentRequired: "E471: 引数が必要です",
  argument: (what?: string) =>
    `E474: 引数が正しくありません${what === undefined ? "" : `: ${what}`}`,
  noRange: "E481: このコマンドには範囲を付けられません",
  notFound: nothingOf(
    "E486",
    (pattern: string) => `見つかりません: ${pattern}`,
  ),
  noFold: nothing("E490", "折りたたみがありません"),
  changesStart: nothing("E662", "変更リストの先頭"),
  changesEnd: nothing("E663", "変更リストの末尾"),
  noChanges: nothing("E664", "変更リストが空です"),
  trailing: (text?: string) =>
    `E488: 余分な文字があります${text === undefined ? "" : `: ${text}`}`,
  namelessFile:
    "E499: 名前のないファイルでは '%' や '#' を :p:h なしで使えません",
  noLastRegister: nothing("E748", "前に実行したレジスタがありません"),
  noRecordedRegister: nothing("E748", "記録したレジスタがありません"),
  emptyRegister: nothingOf(
    "E748",
    (name: string) => `レジスタ ${name} は空です`,
  ),
  /** A line that names no command; `words` say which (`noSuchCommand`, `commandNameRefusal`). */
  notACommand: (words: string) => `E492: ${words}`,
  /** The person stopped a command that waited: they know. Vim gives it no number. */
  interrupted: "割込まれました",
  count: "E939: 回数には正の数を指定してください",
} as const;

/** The error's Vim code (`E486`), if it has one with a number. */
export function vimErrorCode(text: string): string | undefined {
  return /^(E\d+):/u.exec(text)?.[1];
}

/** Whether the error `text` is none to the person (`nothing`). */
export function isNothingDone(text: string): boolean {
  return nothingDone.has(vimErrorCode(text) ?? "");
}
