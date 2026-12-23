/**
 * `@devhub/api/std/log`: levelled logging into the extension's log buffer
 * (the command line's `extension_log:<owner/repo>`), over `ctx.log` (`docs/extensions.md`, "The
 * standard library"). Every role's: it needs no capability and no Node.
 *
 * - **Levels** `debug`, `info`, `warn`, `error`. A line below the logger's
 *   level (`info` unless given) is not written. `debug` and `info` are
 *   `ctx.log.info`'s, `warn` and `error` `ctx.log.error`'s, so the buffer's
 *   own two kinds still sort them.
 * - **A line** is `<level> [<scope>] <text>`, then each detail: an `Error`
 *   as its name, message, stack and causes, anything else as JSON.
 * - **Redaction is the broker's**: a secret DevHub handed out is taken out
 *   of the line on its way to the buffer, whatever wrote it.
 */

import type { ExtensionContext } from "../../devhub.js";

export type Level = "debug" | "info" | "warn" | "error";

const RANK: Readonly<Record<Level, number>> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export interface LoggerOptions {
  /** The lowest level written; `info` when absent. */
  readonly level?: Level;
  /** Named in every line (`[docker]`); a child's is joined to it (`docker/logs`). */
  readonly scope?: string;
}

export interface Logger {
  readonly level: Level;
  debug(text: string, ...details: readonly unknown[]): void;
  info(text: string, ...details: readonly unknown[]): void;
  warn(text: string, ...details: readonly unknown[]): void;
  error(text: string, ...details: readonly unknown[]): void;
  /** A logger at the same level whose scope is this one's and `scope`. */
  child(scope: string): Logger;
}

/** A logger writing into `ctx`'s extension log buffer. */
export function logger(
  ctx: Pick<ExtensionContext, "log">,
  options: LoggerOptions = {},
): Logger {
  const level = options.level ?? "info";
  const scope = options.scope;
  const write = (at: Level, text: string, details: readonly unknown[]) => {
    if (RANK[at] < RANK[level]) return;
    const line = [
      `${at}${scope === undefined ? "" : ` [${scope}]`} ${text}`,
      ...details.map(detail),
    ].join(" ");
    if (RANK[at] >= RANK.warn) ctx.log.error(line);
    else ctx.log.info(line);
  };
  return {
    level,
    debug: (text, ...details) => write("debug", text, details),
    info: (text, ...details) => write("info", text, details),
    warn: (text, ...details) => write("warn", text, details),
    error: (text, ...details) => write("error", text, details),
    child: (name) =>
      logger(ctx, {
        level,
        scope: scope === undefined ? name : `${scope}/${name}`,
      }),
  };
}

/** One detail as text: an `Error` whole, with its causes; anything else as JSON. */
function detail(value: unknown): string {
  if (value instanceof Error) return describeError(value, 0);
  if (typeof value === "string") return value;
  try {
    const json = JSON.stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    // Not a swallow: a value JSON cannot write (a cycle, a BigInt) is still
    // written, as JavaScript would.
    return String(value);
  }
}

function describeError(error: Error, depth: number): string {
  const head = `${error.name}: ${error.message}`;
  const stack =
    typeof error.stack === "string" && error.stack.startsWith(head)
      ? error.stack
      : `${head}${typeof error.stack === "string" ? `\n${error.stack}` : ""}`;
  const cause = (error as { readonly cause?: unknown }).cause;
  if (cause === undefined || depth >= 8) return stack;
  return `${stack}\ncaused by: ${cause instanceof Error ? describeError(cause, depth + 1) : detail(cause)}`;
}
