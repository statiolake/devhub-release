import { joined } from "./japaneseSpacing.js";

/**
 * How a program ended: the exit code it gave, or the signal that ended it,
 * the other `null`. Every answer about a program that ended is one of these
 * with what else is known of it.
 */
export interface ProgramEnded {
  readonly code: number | null;
  readonly signal: string | null;
}

/** How a program ended, and what it wrote, as the bytes it is. */
export interface ProgramBytes extends ProgramEnded {
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

/** How a program ended, and what it wrote, read as text. */
export interface ProgramRan extends ProgramEnded {
  readonly stdout: string;
  readonly stderr: string;
}

/** The same by its code alone. */
export type ProgramSaid = Omit<ProgramRan, "signal">;

/** For the person, where only a code is known: `終了コード 1`, or that there was none. */
export function exitCodeWords(code: number | null | undefined): string {
  return code === null || code === undefined
    ? "終了コードなし"
    : `終了コード ${String(code)}`;
}

/** An ending by its code, and its signal where that is known too. */
type Ending = Pick<ProgramEnded, "code"> & Partial<ProgramEnded>;

/** For the person: `終了コード 1`, `シグナル SIGTERM`. */
export function endedWords({ code, signal }: Ending): string {
  return signal === null || signal === undefined
    ? exitCodeWords(code)
    : `シグナル ${signal}`;
}

/** For the person: `program` ended, and how: `rg が終了コード 2 で終わりました`. */
export function programEnded(program: string, ending: Ending): string {
  return `${joined(program, "が")}${endedWords(ending)} で終わりました`;
}

/** For a log line and an Agent: `exit code 1`, `SIGTERM`. */
export function endedAs({ code, signal }: Ending): string {
  return signal ?? (code === null ? "a signal" : `exit code ${String(code)}`);
}
