/**
 * How a program ended: the exit code it gave, or the signal that ended it,
 * the other `null`. Every answer about a program that ended is one of these
 * with what else is known of it.
 */
export interface ProgramEnded {
  readonly code: number | null;
  readonly signal: string | null;
}

/** For the person: `終了コード 1`, `シグナル SIGTERM`. */
export function endedWords(ended: ProgramEnded): string {
  return ended.signal === null
    ? `終了コード ${String(ended.code)}`
    : `シグナル ${ended.signal}`;
}

/** For a log line and an Agent: `exit code 1`, `SIGTERM`. */
export function endedAs(ended: ProgramEnded): string {
  return ended.signal ?? `exit code ${String(ended.code)}`;
}
