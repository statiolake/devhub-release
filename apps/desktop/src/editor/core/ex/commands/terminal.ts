/**
 * `:terminal` (`docs/keybindings.md`, "Three ways to open"). The same line
 * anywhere else runs the same words on the focused pane (`PANE_EX`). Vim's
 * `:terminal {cmd}` is not supported.
 */

import { PANE_EX } from "../../../../model/paneCommands";
import { currentWindowId, ok, pane, paneOf } from "../../../session/model";
import { defineEx } from "../../registry";

export const terminal = defineEx({
  name: "terminal",
  title: "下に新しいターミナルを開く",
  english: "Open a new terminal below",
  abbreviation: "ter",
  apart: true,
  bar: true,
  args: "none",
  run(ctx) {
    const { state } = ctx.session;
    ctx.session.apply(
      ok(state, [
        pane(...PANE_EX.terminal.words, "--of", paneOf(currentWindowId(state))),
      ]),
    );
  },
});
