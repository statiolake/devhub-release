/** How a process ended, as Node's `ChildProcess` keeps it: both null until it has. */
interface Ending {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}

export function stillRuns(child: Ending): boolean {
  return child.exitCode === null && child.signalCode === null;
}
