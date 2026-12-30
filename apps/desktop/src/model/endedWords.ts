import { joined } from "./japaneseSpacing.js";

/**
 * How a program ended: the exit code it gave, or the signal that ended it, the
 * other `null`.
 */
export interface ProgramEnded {
  readonly code: number | null;
  readonly signal: string | null;
}

export interface ProgramBytes extends ProgramEnded {
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

export interface ProgramRan extends ProgramEnded {
  readonly stdout: string;
  readonly stderr: string;
}

export type ProgramSaid = Omit<ProgramRan, "signal">;

/**
 * A program whose other codes are answers (`rg`'s 1: nothing found) is asked
 * for those by its caller.
 */
export function succeeded({ code }: Pick<ProgramEnded, "code">): boolean {
  return code === 0;
}

/** For the person, where only a code is known. */
export function exitCodeWords(code: number | null | undefined): string {
  return code === null || code === undefined
    ? "終了コードなし"
    : `終了コード ${String(code)}`;
}

type Ending = Pick<ProgramEnded, "code"> & Partial<ProgramEnded>;

/** For the person: `終了コード 1`, `シグナル SIGTERM`. */
export function endedWords({ code, signal }: Ending): string {
  return signal === null || signal === undefined
    ? exitCodeWords(code)
    : `シグナル ${signal}`;
}

/** `rg が終了コード 2 で終わりました`. */
export function programEnded(program: string, ending: Ending): string {
  return `${joined(program, "が")}${endedWords(ending)} で終わりました`;
}

/** For a log line and an Agent: `exit code 1`, `SIGTERM`. */
export function endedAs({ code, signal }: Ending): string {
  return signal ?? (code === null ? "a signal" : `exit code ${String(code)}`);
}
