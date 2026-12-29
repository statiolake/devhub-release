/** How a process ended, as Node's `ChildProcess` keeps it: both null until it has. */
interface Ending {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}

/** Whether a process DevHub started has not ended yet. */
export function stillRuns(child: Ending): boolean {
  return child.exitCode === null && child.signalCode === null;
}
