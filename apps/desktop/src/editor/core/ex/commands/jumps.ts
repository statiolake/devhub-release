/**
 * `:jumps` and `:changes` (`:help :jumps`, `:help :changes`): the lists as
 * their output buffer shows them. `:jumps` also tidies the list, as Vim does, so an
 * entry on a line a later one is on is gone; `:clearjumps` empties it.
 */

import {
  changeList,
  emptyJumps,
  cleanJumps,
  formatChanges,
  formatJumps,
  jumpList,
  describePlace,
} from "../../jumps";
import { defineEx } from "../../registry";

export const jumps = defineEx({
  name: "jumps",
  title: "ジャンプリストの一覧",
  english: "List the jump list",
  abbreviation: "ju",
  args: "none",
  run(ctx) {
    const list = cleanJumps(ctx.get(jumpList));
    ctx.set(jumpList, list);
    ctx.output(
      formatJumps(list, (entry) => describePlace(ctx, entry)),
      ":jumps",
    );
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
    const list = ctx.get(changeList);
    ctx.output(
      formatChanges(list, (pos) =>
        describePlace(ctx, { buffer: ctx.buffer.id, pos }),
      ),
      ":changes",
    );
  },
});
