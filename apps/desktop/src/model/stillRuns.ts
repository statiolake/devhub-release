/** Whether a process DevHub started has not ended yet, by what Node keeps of it. */
export function stillRuns(child: {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
}): boolean {
  return child.exitCode === null && child.signalCode === null;
}
