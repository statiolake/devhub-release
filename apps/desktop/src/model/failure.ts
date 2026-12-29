/**
 * What DevHub says of a failure: the named failure, and the wire every
 * failure is shown from (`AppError`), whoever met it. Main and every page
 * use this one module, so a failure reads the same wherever it began.
 *
 * Whose words a failure is, and what a reader is given of it:
 * `docs/window-and-pages.md`, "Whose words a failure is".
 */

import { STATE_FILE } from "./stateFile.js";
import { isRecord } from "./record.js";
import { cutTo } from "./cutText.js";
import { scrubCredentials, scrubSecrets } from "./secretShapes.js";
import type {
  AppErrorAction,
  AppErrorCode,
  AppErrorModule,
  AppError,
} from "./appError.js";
import {
  APP_ERROR_NOTICE,
  APP_ERROR_SUMMARY,
  STATE_NOT_SAVED,
} from "./failureCatalogue.js";
import { drawnLine, because, type Wording } from "./notice.js";
import { type Reason, Declined, Refusal } from "./refusal.js";
import { errnoSaid, type Errno } from "./errnoSaid.js";

/** A disk that gave no answer in time. */
export const DISK_UNANSWERED = "ディスクが時間内に応答しませんでした";

function defaultErrorModule(code: AppErrorCode): AppErrorModule {
  switch (code) {
    case "persistence_degraded":
    case "state_migrated":
      return "state";
    case "settings_refused":
      return "config";
    case "file_not_found":
      return "editor";
    case "agent_not_connected":
    case "agent_exited":
    case "api_billing_switched":
    case "agent_runtime_unavailable":
    case "agent_attach_timed_out":
    case "conversation_not_resumable":
    case "conversation_refused":
    case "conversation_stopped":
    case "sessions_unreadable":
    case "usage_unreadable":
      return "agent";
    case "workspace_sessions_left_running":
    case "tmux_command_failed":
    case "tmux_command_timed_out":
    case "tmux_session_conflict":
    case "terminal_socket_path_too_long":
    case "terminal_socket_unusable":
    case "terminal_launcher_unavailable":
      return "terminal";
    default:
      return "app";
  }
}

/** What a process that was not told DevHub's version says: a page, whose own errors the app never stamped. */
const VERSION_NOT_TOLD = "version not told";
let runtimeVersion = VERSION_NOT_TOLD;

/** Stamped once at startup so every error carries the same build identity. */
export function setRuntimeVersion(version: string): void {
  runtimeVersion = version.length > 0 ? version.slice(0, 64) : VERSION_NOT_TOLD;
}

export function errorWireAt(code: AppErrorCode, timestampMs = 0): AppError {
  // What is wrong is in DevHub's settings, which the person can open and
  // fix: only for the failures a setting is the cause of. Trying again is
  // not here: it is the caller's to offer, with what it asks again
  // (`main/shell/noticeBoard.ts`).
  const actions: AppErrorAction[] =
    code === "settings_refused" ? ["open_settings"] : [];
  return {
    code,
    summary: APP_ERROR_SUMMARY[code],
    module: defaultErrorModule(code),
    timestampMs: timestampMs === 0 ? Date.now() : timestampMs,
    runtimeVersion,
    actions,
  };
}

/** Whether a failure is one nobody named: DevHub's own fault, for its log. */
export function isUnexpected(wire: Pick<AppError, "code">): boolean {
  return wire.code === "unexpected_failure";
}

/**
 * What a failure says, short enough for a notice and its wire: a search list
 * is as long as the PATH, a program's complaint as long as it likes. Its
 * start is kept, and there is room for a sentence with the command that
 * mends it at its end.
 */
export function truncateDetail(detail: string): string {
  return cutTo(detail, 4096);
}

/**
 * `error` with why it happened. Whether that is the raiser's sentence for the
 * person or a program's own words is the code's to say (`APP_ERROR_NOTICE`,
 * `raw`), and what is drawn of either is `drawnFailure`'s. It is kept as it was
 * written: another's words come here read (`failureText`, `programSaid`).
 */
export function withDetail(error: AppError, detail: string): AppError {
  return detail.length === 0
    ? error
    : { ...error, detail: truncateDetail(detail) };
}

/**
 * `error` with why it happened for each of its two readers: the person's
 * words are its detail, and what whoever asked was told is its `technical`
 * where that says more.
 */
export function withReason(
  error: AppError,
  reason: Reason | undefined,
): AppError {
  if (reason === undefined) return error;
  const { detail = "", technical } = because(error.summary, reason);
  const told = withDetail(error, detail);
  return technical === undefined
    ? told
    : { ...told, technical: truncateDetail(technical) };
}

export function withSummary(error: AppError, summary: string): AppError {
  const { titled: _titled, ...untitled } = error;
  return summary.length === 0
    ? { ...untitled, summary: APP_ERROR_SUMMARY[error.code] }
    : { ...untitled, summary, titled: true };
}

/** `wire` with what can be nothing but a credential cut from its words; itself where there is none. */
function withoutCredentials(wire: AppError): AppError {
  const cut = { ...wire };
  let any = false;
  for (const words of ["summary", "detail", "technical", "atRow"] as const) {
    const said = wire[words];
    if (typeof said !== "string") continue;
    const kept = scrubCredentials(said);
    if (kept === said) continue;
    cut[words] = kept;
    any = true;
  }
  return any ? cut : wire;
}

/**
 * A failure DevHub knows by name, in the words it is shown in.
 *
 * Its whole state is the wire it is drawn as: a code, whose sentence is its
 * title unless the raiser gave it a sharper one (`withSummary` — git's own
 * reason, an ssh refusal), and the raiser's own sentence as the detail
 * (`withDetail`). Each domain names its kinds as subclasses fixing the code —
 * a conversation's refusals, a machine's failures, GitHub's — and the model's
 * coordinator refuses a request with one too (`domainRefusal`,
 * `agentRefusal`), so a refusal written for a person reaches the page under
 * its own title, and the app shell's catch-all is kept for what DevHub did
 * not expect (`errorWire`).
 *
 * It is the only failure DevHub shows by name. What is thrown and never shown
 * is not one: a completion something newer settled (`StaleCompletion`), and
 * DevHub's own broken assumption (`InvariantViolation`), which crashes.
 *
 * Its message is that wire, serialised. Electron carries only a message
 * across the IPC boundary, so a named failure thrown anywhere in main reaches
 * the page as itself, which the page unwraps (`shell/failure.ts`), and one
 * converted again on its way out is still itself. Where a failure has to be
 * read as text — the `devhub` command, a log, a row's diagnostic, a sentence
 * that quotes it — it is read with `failureText`, never by its message.
 */
export class NamedFailure extends Error {
  readonly wire: AppError;
  constructor(wire: AppError, options?: ErrorOptions) {
    const shown = withoutCredentials(wire);
    super(JSON.stringify(shown), options);
    this.wire = shown;
    this.name = "NamedFailure";
  }
}

/** A failure's words, to quote in another message: its own detail, else its summary or message. */
export function errorWords(error: unknown): string {
  return error instanceof NamedFailure
    ? (error.wire.detail ?? error.wire.summary)
    : failureText(error);
}

/**
 * What the person is given of a failure, wherever it is drawn: the one place
 * that decides which of its words are theirs, and how grave it is. A notice draws these, a page
 * that shows a failure in place draws them on one line (`failureLine`), on
 * the desktop and on the phone alike; nothing that draws reads a wire's
 * `detail` itself.
 */
export function drawnFailure(wire: AppError): Wording {
  const error = withoutCredentials(wire);
  const how = APP_ERROR_NOTICE[error.code] ?? {};
  const own = error.detail ?? "";
  const raw = how.raw === true;
  const detail = [raw ? "" : own, how.advice ?? ""].filter((one) => one !== "");
  return {
    summary: error.summary,
    ...(detail.length === 0 ? {} : { detail: detail.join("\n") }),
    ...technicalOf([raw ? own : "", error.technical]),
    ...(how.level === undefined ? {} : { level: how.level }),
  };
}

/** The lines 「詳細をコピー」 has, as a notice carries them: nothing where there are none. */
export function technicalOf(lines: readonly (string | undefined)[]): {
  readonly technical?: string;
} {
  const said = lines.filter((one) => one !== undefined && one !== "");
  return said.length === 0 ? {} : { technical: said.join("\n") };
}

/** `error` as the row of the setting it is about says it: the row is which setting. */
export function atItsRow(error: AppError): AppError {
  return error.atRow === undefined ? error : withDetail(error, error.atRow);
}

/**
 * The person's words of a failure on one line, where a page shows it in
 * place.
 */
export function failureLine(error: AppError): string {
  return onOneLine(error, drawnFailure(error));
}

/**
 * What heads a failure whose detail is drawn under it: the title, or a
 * refusal's own sentence. Alone it says neither why nor what to do, so what
 * has one line shows `failureLine`.
 */
export function failureTitle(error: AppError): string {
  return isRefused(error.code) ? failureLine(error) : error.summary;
}

/** Whether it is a refusal, whose sentence says all there is: its code's title only heads a notice. */
function isRefused(code: AppErrorCode): boolean {
  return code === "request_refused";
}

/** `said` of `error` on one line: a refusal without its code's title. */
function onOneLine(
  error: Pick<AppError, "code" | "titled">,
  said: Wording,
): string {
  return said.detail !== undefined &&
    isRefused(error.code) &&
    error.titled !== true
    ? said.detail
    : drawnLine(said);
}

/**
 * Any thrown value as text for a log, a kept record, a notice's `technical`
 * or a sentence that quotes it, with everything it holds: a named failure as
 * its title and its detail, with the program's words where it carries some,
 * and anything else as its message and what caused it. Never empty (a thrown
 * non-`Error` is said as what it was). The one function that reads a failure
 * as text; the person is given `failureLine`.
 *
 * What DevHub wrote (a named failure, a `Refusal`) is said as it was written:
 * another's words were scrubbed as they were put into it (`programSaid`), and
 * what follows a key's name in its own is no value. Only what can be nothing
 * but a credential is cut from it. Everything else, a cause of one of those
 * too, is without what is shaped as a secret.
 */
export function failureText(failure: unknown): string {
  return scrubCredentials(textOf(failure, 0));
}

/** Anything thrown as the `Error` a promise is refused with or a crash is kept as. */
export function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/** `failureText` of `value`, which `depth` causes led to. */
function textOf(value: unknown, depth: number): string {
  const wire = wireIn(value);
  if (wire !== undefined) {
    const said = onOneLine(wire, {
      summary: wire.summary,
      detail: wire.detail ?? undefined,
    });
    return wire.technical === undefined ? said : `${said} (${wire.technical})`;
  }
  if (value instanceof Error) {
    const message =
      value.message.trim().length > 0
        ? value.message.trim()
        : `${value.name || "Error"} with no message`;
    const own = value instanceof Refusal ? message : scrubSecrets(message);
    const parts = [own];
    if (value instanceof AggregateError && depth < 3) {
      for (const inner of value.errors.slice(0, 5))
        parts.push(textOf(inner, depth + 1));
    }
    const cause: unknown = (value as { cause?: unknown }).cause;
    if (cause !== undefined && depth < 3) {
      const said = textOf(cause, depth + 1);
      if (!own.includes(said)) parts.push(`caused by: ${said}`);
    }
    return parts.join("; ");
  }
  if (typeof value === "string")
    return value.trim().length > 0
      ? scrubSecrets(value.trim())
      : "an empty message";
  if (value === undefined || value === null)
    return `no reason was given (${String(value)} was thrown)`;
  if (typeof value === "object") {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0)
      return scrubSecrets(message.trim());
    try {
      const json = JSON.stringify(value);
      if (json !== undefined && json !== "{}") return scrubSecrets(json);
    } catch {
      // A cycle: fall through to its tag.
    }
    return `a value with no message (${Object.prototype.toString.call(value)})`;
  }
  return scrubSecrets(String(value));
}

/**
 * A failure DevHub did not expect as the log has it: where it was thrown,
 * with what it was caused by, scrubbed as `failureText` is, and its text
 * where it has no stack.
 */
export function failureStack(failure: unknown): string {
  return scrubCredentials(stackOf(failure, 0));
}

function stackOf(failure: unknown, depth: number): string {
  if (!(failure instanceof Error) || failure.stack === undefined)
    return textOf(failure, depth);
  const stack =
    failure instanceof Refusal || wireIn(failure) !== undefined
      ? failure.stack
      : scrubSecrets(failure.stack);
  return failure.cause === undefined || depth >= 3
    ? stack
    : `${stack}\ncaused by: ${stackOf(failure.cause, depth + 1)}`;
}

/** Whether `value` is a failure's wire: what an answer that failed carries. */
export function isAppError(value: unknown): value is AppError {
  if (!isRecord(value)) return false;
  const candidate = value as Partial<AppError>;
  return (
    typeof candidate.code === "string" &&
    typeof candidate.summary === "string" &&
    typeof candidate.module === "string" &&
    Array.isArray(candidate.actions)
  );
}

/**
 * The wire a failure is or carries, or nothing. One that crossed to another
 * process is an `Error` whose message is the wire serialised
 * (`NamedFailure`), with Electron's own words before it: unwrapped here, once.
 */
export function wireIn(error: unknown): AppError | undefined {
  if (error instanceof NamedFailure) return error.wire;
  if (isAppError(error)) return error;
  if (!(error instanceof Error)) return undefined;
  const start = error.message.indexOf("{");
  if (start < 0) return undefined;
  try {
    const decoded: unknown = JSON.parse(error.message.slice(start));
    return isAppError(decoded) ? decoded : undefined;
  } catch {
    // Not a wire: the message is what it says it is.
    return undefined;
  }
}

/** Whether `failure` was made to be read: DevHub's refusal, or a failure of a name. Any other is one it did not expect. */
export function saysItself(
  failure: unknown,
): failure is Refusal | NamedFailure {
  return failure instanceof Refusal || failure instanceof NamedFailure;
}

/**
 * Any failure as whoever ran a command reads it: `devhub` and
 * `devhub --tell`, whose reader (a person in a terminal, an Agent) has the
 * answer and nothing else, no 「詳細をコピー」 and no log. A refusal is its
 * words to the asker (`Refusal.message`); what DevHub did not expect is the
 * same sentence a page draws, with the program's words after it, which the
 * reader can report.
 */
export function failureAnswer(failure: unknown): string {
  return saysItself(failure)
    ? failureText(failure)
    : drawnLine({
        summary: APP_ERROR_SUMMARY.unexpected_failure,
        detail: failureText(failure),
      });
}

/**
 * Any failure as it is written down where it is kept: all of it for whoever
 * asked, and for the person their words of it on one line (`failureLine`),
 * what a file system said in plain ones. It logs nothing: what is kept has
 * the rest in `message`.
 */
export function reasonOf(failure: unknown): Reason {
  const wire = wireOf(failure);
  const message = failureText(failure);
  const plain = plainReason(message);
  return {
    message,
    shown: isUnexpected(wire) && plain !== message ? plain : failureLine(wire),
  };
}

/**
 * Several things were done, each whatever became of the others, and `failures`
 * is what some of them ended in: thrown as it is when it is one, said together
 * when there are more, and nothing when none failed.
 */
export function throwFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new Refusal(
      failures.map(failureText).join("; "),
      [...new Set(failures.map((one) => reasonOf(one).shown))].join("\n"),
    );
}

/** `throwFailures` of those of `settled` (`Promise.allSettled`) that failed. */
export function throwRejected(
  settled: readonly PromiseSettledResult<unknown>[],
): void {
  throwFailures(
    settled.flatMap((one) =>
      one.status === "rejected" ? [one.reason as unknown] : [],
    ),
  );
}

/**
 * Thrown outside any handler, so it is said as every unhandled failure of the
 * program is: for one met where nothing is left to refuse.
 */
export function throwUnhandled(failure: unknown): void {
  queueMicrotask(() => {
    throw failure;
  });
}

/** What is said where nobody said why. */
export const UNKNOWN_REASON = "理由は分かりません";

/**
 * What a file system answers most (a shell's `Permission denied`, Node's
 * `EACCES: …`) in plain Japanese, and what was `said` otherwise; nothing
 * said is a reason nobody knows.
 */
export function plainReason(said: string | undefined): string {
  if (said === undefined) return UNKNOWN_REASON;
  const errno = errnoSaid(said);
  return errno === undefined ? said : FILE_SYSTEM_WORDS[errno];
}

/** What a path that is a folder is, where a file was wanted: the end of a sentence. */
export const IS_A_FOLDER = "フォルダです";

/** `named` is no folder, where one was wanted: a sentence without its stop. */
export const notAFolder = (named: string): string =>
  `${named} はフォルダではありません`;

const NOT_PERMITTED = "権限がありません";

/** Each errno in plain Japanese. */
const FILE_SYSTEM_WORDS: Readonly<Record<Errno, string>> = {
  EACCES: NOT_PERMITTED,
  EPERM: NOT_PERMITTED,
  ENOSPC: "ディスクに空きがありません",
  EROFS: "読み取り専用のファイルシステムです",
  EISDIR: IS_A_FOLDER,
  ENOTDIR: "途中のパスがフォルダではありません",
  ENOENT: "ファイルかフォルダがありません",
  EEXIST: "すでにあります",
  EDQUOT: "使えるディスクの量（quota）を超えます",
  EFBIG: "この場所に置けるファイルの大きさを超えます",
  ETXTBSY: "実行中のプログラムのファイルです",
  ENOTEMPTY: "フォルダが空ではありません",
  ENAMETOOLONG: "パスか名前が長すぎます",
  ELOOP: "シンボリックリンクが循環しています",
  EMFILE: "開けるファイルの数の上限に達しています",
  ENFILE: "開けるファイルの数の上限に達しています",
  EIO: "ディスクの読み書きに失敗しました",
  ETIMEDOUT: `${DISK_UNANSWERED}。ネットワークドライブならその接続を、アクセスの許可を求めるダイアログが出ていればその返事を済ませてから、もう一度試してください`,
};

/**
 * What to do about a file that could not be written, by why it was not:
 * nothing where the reason leaves the person nothing to do. `where`: the
 * file and its folder, as the sentence names them.
 */
export function writeAdvice(said: string, where: string): string {
  switch (errnoSaid(said)) {
    case "ENOSPC":
    case "EDQUOT":
      return "ディスクの空きを増やしてください。";
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return `${where}に書き込めるようにしてください。`;
    default:
      return "";
  }
}

/** `state.json` was not saved, for `reason` (which names the file). */
export function stateNotSaved(reason: string): AppError {
  const plain = plainReason(reason);
  return {
    ...withDetail(
      plain === reason
        ? errorWireAt("persistence_degraded")
        : withSummary(
            errorWireAt("persistence_degraded"),
            `${STATE_NOT_SAVED}（${plain}）。`,
          ),
      `${writeAdvice(reason, `DevHub のデータの ${STATE_FILE} とそのフォルダ`)}保存できないまま終了すると、最後に保存したあとの変更は失われます。`,
    ),
    technical: truncateDetail(reason),
  };
}

/**
 * Any failure as a named one, for a boundary that has to hand it on whole:
 * itself when it is one, and the app shell's catch-all around it when it is
 * not.
 */
export function namedFailure(failure: unknown, what?: string): NamedFailure {
  const wire = errorWire(failure, what);
  return failure instanceof NamedFailure && failure.wire === wire
    ? failure
    : new NamedFailure(wire, { cause: failure });
}

const failedAt = (what: string) => `${what}に失敗しました。`;

/**
 * Turn any failure into the stable algebra the App Shell renders.
 *
 * `what` is what was being done, when the caller says: a noun that names an
 * operation in the person's terms ("GitHub の項目の更新", never a thing alone
 * or an internal name). It titles the failure, in place of its code's title.
 *
 * - A `NamedFailure` is already in these words.
 * - A `Refusal` is its sentence for the person. With no `what` it answers
 *   what the person just asked for (`request_refused`); with one, an
 *   operation of DevHub's did not come about (`operation_failed`). What it
 *   says to whoever asked (a CLI form, an id) and what caused it are its
 *   `technical`, when they say more.
 * - Anything else is a failure DevHub did not expect
 *   (`unexpected_failure`): one sentence, and the cause's own words as the
 *   detail the person is not drawn (`drawnFailure`).
 */
export function errorWire(error: unknown, what?: string): AppError {
  // The stack is for whoever is reading the log, and only there. On screen
  // it is noise that displaces the sentence a reader could act on.
  if (error instanceof Error && !saysItself(error) && error.stack !== undefined)
    console.error(failureStack(error));
  return wireOf(error, what);
}

/** `errorWire`, with nothing written to the log. */
function wireOf(error: unknown, what?: string): AppError {
  if (error instanceof Refusal) {
    const wire = withReason(
      what === undefined
        ? errorWireAt("request_refused")
        : withSummary(
            errorWireAt("operation_failed"),
            `${what}はできませんでした。`,
          ),
      { message: failureText(error), shown: error.shown },
    );
    return {
      ...wire,
      ...(error.atRow === undefined
        ? {}
        : { atRow: truncateDetail(error.atRow) }),
      // The person's own no: they know.
      ...(error instanceof Declined ? { reported: true } : {}),
    };
  }
  if (error instanceof NamedFailure) {
    if (what === undefined || !isUnexpected(error.wire)) return error.wire;
    return withSummary(error.wire, failedAt(what));
  }
  const wire = withDetail(
    errorWireAt("unexpected_failure"),
    failureText(error),
  );
  return what === undefined ? wire : withSummary(wire, failedAt(what));
}

/**
 * A failure named by its code, with the raiser's sentence as its detail — the
 * shape of every `NamedFailure` that does not need a sharper title.
 */
export function namedFailureAt(
  code: AppErrorCode,
  detail?: string,
): NamedFailure {
  const wire = errorWireAt(code);
  return new NamedFailure(
    detail === undefined ? wire : withDetail(wire, detail),
  );
}

/** The same, `summary` its title: what happened, in the raiser's own words. */
export function failureSaying(
  code: AppErrorCode,
  summary: string,
): NamedFailure {
  return new NamedFailure(withSummary(errorWireAt(code), summary));
}

/**
 * A file a link named that is not there to open, said as itself: "File not
 * found: <path>", with why as the detail.
 */
export function fileNotFound(path: string, detail: string): NamedFailure {
  return new NamedFailure(
    withDetail(
      withSummary(
        errorWireAt("file_not_found"),
        `ファイルが見つかりません: ${path}`,
      ),
      detail,
    ),
  );
}

/** A folder, where a file was to be opened. */
export function folderNotFile(path: string): NamedFailure {
  return fileNotFound(
    path,
    `${path} はフォルダです。開けるファイルではありません。`,
  );
}

/** What was asked was cancelled by whoever asked it, in `summary`'s words. */
export function cancelledFailure(summary: string): NamedFailure {
  return failureSaying("operation_cancelled", summary);
}

/**
 * Whether `failure` is an operation's end because whoever asked, or DevHub,
 * stopped it: no fault, so nothing logs it as one or tells the person of it.
 */
export function isCancellation(failure: unknown): failure is NamedFailure {
  return (
    failure instanceof NamedFailure &&
    failure.wire.code === "operation_cancelled"
  );
}

/**
 * A refusal in the words it should be read in.
 *
 * "That folder already exists", "Repository not found", "fatal: 'x' is already
 * checked out" — the whole value of these failing is that a person can act on
 * each one. Thrown as a plain `Error` they arrive at the page as the catch-all,
 * with the real sentence only in its detail.
 */
export function workspaceFailure(
  summary: string,
  /** What the system said of it, where `summary` says it in plain words. */
  technical?: string,
): NamedFailure {
  const wire = withSummary(errorWireAt("workspace_unavailable"), summary);
  return new NamedFailure(
    technical === undefined ? wire : { ...wire, technical },
  );
}
