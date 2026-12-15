/**
 * `:terminal` (`docs/keybindings.md`, "Three ways to open"): a new terminal
 * below this window, with the keyboard: the tree's `pane split down`, the
 * terminal kind's one creation rule (the pane's folder and host; in a
 * container Workspace, the container's shell). The same line anywhere else
 * runs the same words on the focused pane (`PANE_EX`). There is no terminal
 * inside the Editor (`docs/editor.md`, "The master's decisions").
 *
 * Vim's `:terminal {cmd}` is not supported: it takes no argument (E488).
 */

import { currentWindowId, ok, pane, paneOf } from "../../../session/model";
import { defineEx } from "../../registry";

export const terminal = defineEx({
  name: "terminal",
  title: "下に新しいターミナルを開く",
  english: "Open a new terminal below",
  abbrev: "ter",
  bar: true,
  args: "none",
  run(ctx) {
    const { state } = ctx.session;
    ctx.session.apply(
      ok(state, [
        pane(
          "split",
          "down",
          "--of",
          paneOf(currentWindowId(state)),
          "--focus",
        ),
      ]),
    );
  },
});
