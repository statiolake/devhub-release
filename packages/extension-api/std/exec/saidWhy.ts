/**
 * Why a program failed, in its own words: the one line of its output that
 * says so, for a sentence that quotes one line. It imports nothing and uses
 * no Node or DOM types, so `std/exec` reads with it in any part and DevHub
 * reads with it too, through the symlink `apps/desktop/src/model/saidWhy.ts`
 * (as `std/docker`'s `parse.ts` is read).
 *
 * Programs put that line in two places:
 *
 * - **Marked, and first**: `fatal: …`, `error: …`, `TypeError: …`. What
 *   comes after is what followed from it, or what to do (git, docker, Node).
 * - **Unmarked, and last**: ssh, tmux and a shell's tools say what they were
 *   at, and end with what stopped them.
 *
 * So it is the first marked line, else the last one. Lines that never say why
 * (`ASIDE`) are left out while there is any other.
 */

/**
 * `fatal:`, `ERROR:`, `docker: Error response from daemon:`,
 * `ModuleNotFoundError:`, `npm error`, and the ref git names before it says
 * that some were not updated (`! [rejected] main -> main (fetch first)`).
 * Not a line of code that names one (`Error.captureStackTrace(…)`).
 */
const MARKED =
  /^(?:(?:\S+: |npm )?(?:fatal|error|panic|\w+(?:Error|Exception))(?=[:\s[])|npm ERR!|! \[(?:remote )?rejected\])/iu;

/** What a program says beside the reason: advice, a warning, how far it got, that it is closing. */
const ASIDE: readonly RegExp[] = [
  /^(?:\S+ )?(?:warning|hint|note|help|info):/iu,
  /^Cloning into '.*'\.\.\.$/u,
  // tar's, after the line that says which file and why.
  /^\S+: (?:Exiting with failure status due to previous errors|Error is not recoverable: exiting now|Error exit delayed from previous errors\.?)$/u,
  // ssh's, after a ProxyJump's own ssh said why it did not get there.
  /^Connection closed by UNKNOWN port \d+$/u,
  /^Node\.js v\d\S*$/u,
];

/** git, of the ssh it ran: why is what that ssh said before it. */
const RELAYED =
  /^fatal: (?:Could not read from remote repository\.|the remote end hung up unexpectedly)$/u;

/** From here on it is how to call the program. */
const USAGE = /^usage:/iu;

/** The line of `output` that says why; `""` when it says nothing. */
export function saidWhy(output: string): string {
  const lines = output
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return (
    pick(lines.filter((line) => !ASIDE.some((aside) => aside.test(line)))) ??
    lines[lines.length - 1] ??
    ""
  );
}

function pick(lines: readonly string[]): string | undefined {
  const marked = lines.findIndex((line) => MARKED.test(line));
  const first = lines[marked];
  if (first === undefined) return last(lines);
  if (RELAYED.test(first)) return last(lines.slice(0, marked)) ?? first;
  // `error: … would be overwritten by checkout:`, and then which file.
  const next = lines[marked + 1];
  return first.endsWith(":") && next !== undefined ? `${first} ${next}` : first;
}

/** The last line before the usage; a usage line before everything is passed over. */
function last(lines: readonly string[]): string | undefined {
  const usage = lines.findIndex((line) => USAGE.test(line));
  const said = usage > 0 ? lines.slice(0, usage) : lines.slice(usage + 1);
  return said[said.length - 1];
}
