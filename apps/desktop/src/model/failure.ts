/**
 * What DevHub says of a failure, whoever met it, and what each reader is given
 * of it: `docs/window-and-pages.md`, "Whose words a failure is".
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
    case "closed_with_leftovers":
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

/** Said by a page, whose own errors the app never stamped. */
const VERSION_NOT_TOLD = "version not told";
let runtimeVersion = VERSION_NOT_TOLD;

/** Stamped once at startup so every error carries the same build identity. */
export function setRuntimeVersion(version: string): void {
  runtimeVersion = version.length > 0 ? version.slice(0, 64) : VERSION_NOT_TOLD;
}

export function errorWireAt(code: AppErrorCode, timestampMs = 0): AppError {
  // The person can open and fix them: only for the failures a setting is the
  // cause of.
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

export function isUnexpected(wire: Pick<AppError, "code">): boolean {
  return wire.code === "unexpected_failure";
}

/**
 * For a notice and its wire: a search list is as long as the PATH, a program's
 * complaint as long as it likes. Its start is kept, and there is room for a
 * sentence with the command that mends it at its end.
 */
export function truncateDetail(detail: string): string {
  return cutTo(detail, 4096);
}

/**
 * Why it happened. Whether that is the raiser's sentence for the person or a
 * program's own words is the code's to say (`APP_ERROR_NOTICE`, `raw`). It is
 * kept as it was written: another's words come here read (`failureText`,
 * `programSaid`).
 */
export function withDetail(error: AppError, detail: string): AppError {
  return detail.length === 0
    ? error
    : { ...error, detail: truncateDetail(detail) };
}

/**
 * Why it happened, for each of its two readers: whoever asked has its
 * `technical`, where that says more.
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

/** Every credential cut from its words; `wire` itself where there is none. */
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
 * (`withDetail`). Each domain names its kinds as subclasses fixing the code — a
 * conversation's refusals, a machine's failures, GitHub's.
 *
 * It is the only failure DevHub shows by name. What is thrown and never shown
 * is not one: a completion something newer settled (`StaleCompletion`), and
 * DevHub's own broken assumption (`InvariantViolation`), which crashes.
 *
 * Its message is that wire, serialised: Electron carries only a message across
 * the IPC boundary, so one thrown anywhere in main reaches the page as itself,
 * which the page unwraps (`shell/failure.ts`). Where it has to be read as text,
 * it is read with `failureText`, never by its message.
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

/** Whoever else hears of it draws no second one (`AppError.reported`). */
export const alreadyReported = (error: unknown): error is NamedFailure =>
  error instanceof NamedFailure && error.wire.reported === true;

/** A failure's words, to quote in another message. */
export function errorWords(error: unknown): string {
  return error instanceof NamedFailure
    ? (error.wire.detail ?? error.wire.summary)
    : failureText(error);
}

/**
 * The one place that decides which of a failure's words are the person's, and
 * how grave it is, on the desktop and on the phone alike.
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

/** The lines 「詳細をコピー」 has, as a notice carries them. */
export function technicalOf(lines: readonly (string | undefined)[]): {
  readonly technical?: string;
} {
  const said = lines.filter((one) => one !== undefined && one !== "");
  return said.length === 0 ? {} : { technical: said.join("\n") };
}

/** As the row of the setting it is about says it: the row is which setting. */
export function atItsRow(error: AppError): AppError {
  return error.atRow === undefined ? error : withDetail(error, error.atRow);
}

/** For a page that shows the failure in place. */
export function failureLine(error: AppError): string {
  return onOneLine(error, drawnFailure(error));
}

/**
 * Over a detail drawn under it: a refusal has its own sentence for a title.
 * Alone it says neither why nor what to do, so what has one line shows
 * `failureLine`.
 */
export function failureTitle(error: AppError): string {
  return isRefused(error.code) ? failureLine(error) : error.summary;
}

/** A refusal's sentence says all there is: its code's title only heads a notice. */
function isRefused(code: AppErrorCode): boolean {
  return code === "request_refused";
}

/** A refusal without its code's title. */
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
 * Any thrown value as text for a log, a kept record, a notice's `technical` or
 * a sentence that quotes it, with everything it holds. Never empty (a thrown
 * non-`Error` is said as what it was). The one function that reads a failure as
 * text; the person is given `failureLine`.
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

export function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

/** `depth`: how many causes led to it. */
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
 * For the log: where it was thrown, with what it was caused by, scrubbed as
 * `failureText` is, and its text where it has no stack.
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
 * One that crossed to another process is an `Error` with Electron's own words
 * before the wire: unwrapped here, once.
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

/** Whether it was made to be read. Any other is one DevHub did not expect. */
export function saysItself(
  failure: unknown,
): failure is Refusal | NamedFailure {
  return failure instanceof Refusal || failure instanceof NamedFailure;
}

/**
 * As whoever ran a command reads it: `devhub` and `devhub --tell`, whose reader
 * (a person in a terminal, an Agent) has the answer and nothing else, no
 * 「詳細をコピー」 and no log. What DevHub did not expect is the same sentence
 * a page draws, with the program's words after it, which the reader can report.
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
 * As it is written down where it is kept, for each of its readers. It logs
 * nothing: what is kept has the rest in `message`.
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
 * What some of several things done ended in, each whatever became of the
 * others.
 */
export function throwFailures(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new Refusal(
      failures.map(failureText).join("; "),
      [...new Set(failures.map((one) => reasonOf(one).shown))].join("\n"),
    );
}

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
 * Said as every unhandled failure of the program is: for one met where nothing
 * is left to refuse.
 */
export function throwUnhandled(failure: unknown): void {
  queueMicrotask(() => {
    throw failure;
  });
}

export const UNKNOWN_REASON = "理由は分かりません";

/**
 * What a file system answers most (a shell's `Permission denied`, Node's
 * `EACCES: …`) in plain Japanese, and what was `said` otherwise.
 */
export function plainReason(said: string | undefined): string {
  if (said === undefined) return UNKNOWN_REASON;
  const errno = errnoSaid(said);
  return errno === undefined ? said : FILE_SYSTEM_WORDS[errno];
}

/** Where a file was wanted: the end of a sentence. */
export const IS_A_FOLDER = "フォルダです";

export const notAFolder = (named: string): string =>
  `${named} はフォルダではありません`;

const NOT_PERMITTED = "権限がありません";

const TOO_MANY_OPEN = "開けるファイルの数の上限に達しています";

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
  EMFILE: TOO_MANY_OPEN,
  ENFILE: TOO_MANY_OPEN,
  EIO: "ディスクの読み書きに失敗しました",
  ETIMEDOUT: `${DISK_UNANSWERED}。ネットワークドライブならその接続を、アクセスの許可を求めるダイアログが出ていればその返事を済ませてから、もう一度試してください`,
};

/**
 * Nothing where the reason leaves the person nothing to do. `where`: the file
 * and its folder, as the sentence names them.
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

/** For a boundary that has to hand it on whole. */
export function namedFailure(failure: unknown, what?: string): NamedFailure {
  const wire = errorWire(failure, what);
  return failure instanceof NamedFailure && failure.wire === wire
    ? failure
    : new NamedFailure(wire, { cause: failure });
}

const failedAt = (what: string) => `${what}に失敗しました。`;

/**
 * `what` is what was being done, when the caller says: a noun that names an
 * operation in the person's terms ("GitHub の項目の更新", never a thing alone
 * or an internal name). It titles the failure, in place of its code's title.
 *
 * With no `what`, a `Refusal` answers what the person just asked for; with one,
 * an operation of DevHub's did not come about.
 */
export function errorWire(error: unknown, what?: string): AppError {
  // For whoever is reading the log, and only there. On screen the stack is
  // noise that displaces the sentence a reader could act on.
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
 * With the raiser's sentence as its detail: every `NamedFailure` that does not
 * need a sharper title.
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

/** `summary`, its title: what happened, in the raiser's own words. */
export function failureSaying(
  code: AppErrorCode,
  summary: string,
): NamedFailure {
  return new NamedFailure(withSummary(errorWireAt(code), summary));
}

/** A file a link named that is not there to open. `detail`: why. */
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

export function folderNotFile(path: string): NamedFailure {
  return fileNotFound(
    path,
    `${path} はフォルダです。開けるファイルではありません。`,
  );
}

export function cancelledFailure(summary: string): NamedFailure {
  return failureSaying("operation_cancelled", summary);
}

/**
 * Whoever asked, or DevHub, stopped the operation: no fault, so nothing logs it
 * as one or tells the person of it.
 */
export function isCancellation(failure: unknown): failure is NamedFailure {
  return (
    failure instanceof NamedFailure &&
    failure.wire.code === "operation_cancelled"
  );
}

/**
 * "That folder already exists", "Repository not found", "fatal: 'x' is already
 * checked out" — the whole value of these failing is that a person can act on
 * each one. Thrown as a plain `Error` they arrive at the page as the catch-all,
 * with the real sentence only in its detail.
 */
export function workspaceFailure(
  summary: string,
  /** What the system said, where `summary` says it in plain words. */
  technical?: string,
): NamedFailure {
  const wire = withSummary(errorWireAt("workspace_unavailable"), summary);
  return new NamedFailure(
    technical === undefined ? wire : { ...wire, technical },
  );
}
