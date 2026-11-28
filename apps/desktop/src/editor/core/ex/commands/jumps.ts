/**
 * `:jumps` and `:changes` (`:help :jumps`, `:help :changes`): the lists as
 * the pager shows them. `:jumps` also tidies the list, as Vim does, so an
 * entry on a line a later one is on is gone; `:clearjumps` empties it.
 */

import { bufferName, bufferOf } from "../../../session/model";
import {
  changeList,
  emptyJumps,
  cleanJumps,
  formatChanges,
  formatJumps,
  jumpList,
} from "../../jumps";
import { defineEx } from "../../registry";

/** The text of a line without its leading blanks, as the lists show it. */
function text(line: string): string {
  return line.replace(/^\s+/u, "");
}

export const jumps = defineEx({
  name: "jumps",
  abbrev: "ju",
  args: "none",
  run(ctx) {
    const list = cleanJumps(ctx.get(jumpList));
    ctx.set(jumpList, list);
    ctx.message(
      formatJumps(list, (entry) => {
        if (entry.buffer === ctx.buffer.id) {
          const last = ctx.buffer.getLineCount();
          return text(
            ctx.buffer.getLineContent(Math.min(entry.pos.lineNumber, last)),
          );
        }
        const { state } = ctx.session;
        return bufferName(state, bufferOf(state, entry.buffer));
      }),
    );
  },
});

export const clearjumps = defineEx({
  name: "clearjumps",
  abbrev: "cle",
  args: "none",
  run(ctx) {
    ctx.set(jumpList, emptyJumps);
  },
});

export const changes = defineEx({
  name: "changes",
  args: "none",
  run(ctx) {
    ctx.message(
      formatChanges(ctx.get(changeList), (pos) =>
        text(
          ctx.buffer.getLineContent(
            Math.min(pos.lineNumber, ctx.buffer.getLineCount()),
          ),
        ),
      ),
    );
  },
});
