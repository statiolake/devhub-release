/**
 * Vim's errors, as DevHub words them: each number with its words, once, for
 * every command that gives it. An error only one place gives is worded there.
 */

export const vimError = {
  lineRange: "E14: 行の指定が正しくありません",
  markNotSet: "E20: マークが設定されていません",
  noAlternateFile: "E23: 直前のファイルがありません",
  noLastCommand: "E30: 繰り返すコマンドがありません",
  noPreviousSubstitute: "E33: 以前の置換がありません",
  noFileName: "E32: ファイル名がありません",
  noPreviousPattern: "E35: 以前の検索パターンがありません",
  readOnly: "E45: 読み取り専用です (! を付けると上書きします)",
  notAMark: "E78: そのマークはありません",
  noBuffer: "E85: バッファがありません",
  noBufferNumbered: (n: number) => `E86: バッファ ${String(n)} はありません`,
  noMatchingBuffer: (name: string) =>
    `E94: ${name} に当たるバッファはありません`,
  noStringUnderCursor: "E348: カーソルの位置に文字列がありません",
  nothingInRegister: (name: string) =>
    `E353: レジスタ ${name} には何もありません`,
  registerName: (name: string) =>
    `E354: レジスタ名が正しくありません: '${name}'`,
  pattern: (pattern: string, why: string) =>
    `E383: 検索パターンが正しくありません: ${pattern} (${why})`,
  /** Not found up to the end the search went to, with no going round. */
  notFoundToTheEnd: (pattern: string, backwards: boolean) =>
    backwards
      ? `E384: 先頭まで検索しましたが見つかりません: ${pattern}`
      : `E385: 末尾まで検索しましたが見つかりません: ${pattern}`,
  openInAnother: "E139: 同じファイルがすでに別のバッファで開かれています",
  argumentRequired: "E471: 引数が必要です",
  argument: (what?: string) =>
    `E474: 引数が正しくありません${what === undefined ? "" : `: ${what}`}`,
  noRange: "E481: このコマンドには範囲を付けられません",
  notFound: (pattern: string) => `E486: 見つかりません: ${pattern}`,
  trailing: (text?: string) =>
    `E488: 余分な文字があります${text === undefined ? "" : `: ${text}`}`,
  namelessFile:
    "E499: 名前のないファイルでは '%' や '#' を :p:h なしで使えません",
  noLastRegister: "E748: 前に実行したレジスタがありません",
  emptyRegister: (name: string) => `E748: レジスタ ${name} は空です`,
  /** A line that names no command; `words` say which (`noSuchCommand`, `commandNameRefusal`). */
  notACommand: (words: string) => `E492: ${words}`,
  count: "E939: 回数には正の数を指定してください",
} as const;
