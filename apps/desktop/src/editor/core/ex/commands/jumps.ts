/**
 * `:jumps` and `:changes` (`:help :jumps`, `:help :changes`): the lists as
 * their output buffer shows them. `:jumps` also tidies the list, as Vim does, so an
 * entry on a line a later one is on is gone; `:clearjumps` empties it.
 */

import { bufferName, bufferOf } from "../../../session/model";
import type { Pos } from "../../types";
import {
  changeList,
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
  title: "ジャンプリストの一覧",
  english: "List the jump list",
  abbreviation: "ju",
  args: "none",
  run(ctx) {
    const list = cleanJumps(ctx.get(jumpList));
    ctx.set(jumpList, list);
    const describe = (entry: JumpEntry): string => {
      if (entry.buffer === ctx.buffer.id) {
        const last = ctx.buffer.getLineCount();
        return text(
          ctx.buffer.getLineContent(Math.min(entry.pos.lineNumber, last)),
        );
      }
      const { state } = ctx.session;
      return bufferName(state, bufferOf(state, entry.buffer));
    };
    ctx.output(formatJumps(list, describe), ":jumps");
  },
});

export const clearjumps = defineEx({
  name: "clearjumps",
  title: "ジャンプリストを空にする",
  english: "Clear the jump list",
  abbreviation: "cle",
  args: "none",
  run(ctx) {
    ctx.set(jumpList, emptyJumps);
  },
});

export const changes = defineEx({
  name: "changes",
  title: "変更リストの一覧",
  english: "List the change list",
  args: "none",
  run(ctx) {
    const describe = (pos: Pos) =>
      text(
        ctx.buffer.getLineContent(
          Math.min(pos.lineNumber, ctx.buffer.getLineCount()),
        ),
      );
    const list = ctx.get(changeList);
    ctx.output(formatChanges(list, describe), ":changes");
  },
});
