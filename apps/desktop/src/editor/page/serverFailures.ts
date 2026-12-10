/**
 * A language server's request that failed, said once while it fails.
 *
 * Not Vim's to say: the person typed nothing wrong, a server (an extension's)
 * failed. So it goes to DevHub's notices, through the page's `raiseFailure`
 * (`EditorPagePorts.failed`), not the editor's message row. A request that
 * fails on every keystroke (completion, semantic tokens) is one notice until
 * that server answers that request again: level-triggered, as every standing
 * failure is.
 */

export class ServerFailures {
  readonly #failing = new Set<string>();

  constructor(private readonly say: (text: string) => void) {}

  /** Server `server`'s `what` request failed with `error`. */
  failed(server: string, what: string, error: unknown): void {
    const key = `${server}\n${what}`;
    if (this.#failing.has(key)) return;
    this.#failing.add(key);
    this.say(
      `${server}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** It answered `what` again: its next failure is news. */
  answered(server: string, what: string): void {
    this.#failing.delete(`${server}\n${what}`);
  }
}
