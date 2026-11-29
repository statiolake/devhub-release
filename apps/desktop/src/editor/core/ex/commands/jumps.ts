/**
 * `:jumps` and `:changes` (`:help :jumps`, `:help :changes`): the lists as
 * the pager shows them. `:jumps` also tidies the list, as Vim does, so an
 * entry on a line a later one is on is gone; `:clearjumps` empties it.
 */

import { bufferName, bufferOf } from "../../../session/model";
import type { TableCell } from "../../table";
import type { Pos } from "../../types";
import {
  changeList,
  changesTable,
  jumpsTable,
  type JumpEntry,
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
    const describe = (entry: JumpEntry): TableCell => {
      if (entry.buffer === ctx.buffer.id) {
        const last = ctx.buffer.getLineCount();
        return {
          text: text(
            ctx.buffer.getLineContent(Math.min(entry.pos.lineNumber, last)),
          ),
          mono: true,
        };
      }
      const { state } = ctx.session;
      return {
        text: bufferName(state, bufferOf(state, entry.buffer)),
        dim: true,
      };
    };
    ctx.table(
      jumpsTable(list, describe),
      formatJumps(list, (entry) => describe(entry).text),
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
    const describe = (pos: Pos) =>
      text(
        ctx.buffer.getLineContent(
          Math.min(pos.lineNumber, ctx.buffer.getLineCount()),
        ),
      );
    const list = ctx.get(changeList);
    ctx.table(changesTable(list, describe), formatChanges(list, describe));
  },
});
