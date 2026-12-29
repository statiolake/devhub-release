/**
 * How a program is ended with everything it started, at once: nothing of its
 * process group is left running. DevHub ends its own with this too, through
 * the symlink `apps/desktop/src/main/terminal/groupEnd.ts`
 * (`endsWithOwner.ts` `endGroup`), so it imports nothing and uses no Node or
 * DOM types.
 */

/** How long a killed group is given to go before it is signalled again. */
export const AGAIN_MS = 100;
/** How often: what is still there then does not go by a signal (a zombie nobody reaps). */
export const TIMES = 50;

/**
 * Kill the group `leader` leads, and again until nothing of it is left: one
 * signal is not known to reach a process that is being started at that moment
 * (on macOS, which lists the group's before it signals them). One it missed
 * would live on, and hold the pipes for as long as it runs.
 */
export function killGroup(
  leader: number,
  by: {
    readonly kill: (pid: number, signal: "SIGKILL") => unknown;
    readonly later: (act: () => void, ms: number) => unknown;
    /** The first signal was refused, other than for there being no such group: the leader is the caller's to end. */
    readonly refused: (error: unknown) => void;
  },
): void {
  const signal = (time: number): void => {
    try {
      by.kill(-leader, "SIGKILL");
    } catch (error: unknown) {
      // The group is already gone, which is what this asks for.
      if ((error as { readonly code?: unknown }).code === "ESRCH") return;
      // Anything else is macOS's EPERM for a group of zombies only: once the
      // group was signalled, what is expected of it.
      if (time === 1) by.refused(error);
    }
    if (time < TIMES) by.later(() => signal(time + 1), AGAIN_MS);
  };
  signal(1);
}
