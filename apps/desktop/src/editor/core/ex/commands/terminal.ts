/**
 * `:terminal` (`docs/container-workspaces.md`, "Both shells"): a window of
 * the Workspace's terminal running a shell in its container, the same as
 * `DevHub: Open Container Terminal`. It asks the host (`ExContext.terminal`;
 * main's `openContainerTerminal`) and waits for the answer as a command
 * waits for a server (`awaitResult`): the keys typed meanwhile are held, and
 * a Workspace without a container is an error in the host's words, nothing
 * opened. There is no terminal inside the Editor (`docs/editor.md`,
 * "The master's decisions"): the window is the terminal's own, beside the Editor.
 *
 * Vim's `:terminal {cmd}` is not supported: it takes no argument (E488).
 */

import type { ExContext } from "../../context";
import { DEADLINE_MS, type Pending } from "../../pending";
import { defineEx } from "../../registry";

/**
 * The host's answer as something to wait for. The host is asked when the
 * engine first reads `settled` (it does so only once it agrees to wait), so
 * a `:terminal` that cannot wait (under `:g`, `:normal`, a macro) opens
 * nothing.
 */
function opening(ctx: ExContext): Pending<void> {
  let asked: Promise<void> | undefined;
  return {
    server: "DevHub",
    what: "terminal",
    get settled() {
      asked ??= ctx.terminal.openInContainer();
      return asked;
    },
    cancel: () => undefined,
  };
}

export const terminal = defineEx({
  name: "terminal",
  title: "コンテナのシェルをターミナルで開く",
  abbrev: "ter",
  bar: true,
  args: "none",
  run(ctx) {
    ctx.awaitResult(opening(ctx), () => undefined, {
      deadlineMs: DEADLINE_MS.long,
    });
  },
});
