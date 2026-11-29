/** `:b :bn :bp :bN :bf :br :bl :ls :files :buffers :bd :bw` through the command line. */

import { describe, expect, it } from "vitest";
import { SessionStore } from "../../../session/host";
import { setModified } from "../../../session/buffers";
import {
  currentWindow,
  emptySession,
  ok,
  type Session,
  type Step,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { vim as harness } from "../../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Buffers 1 "a", 2 "b", 3 "c" listed, the window on 1 (alternate: none). */
function three() {
  let s = must(openPath(must(emptySession("/work")), { path: "a" }));
  s = must(openPath(s, { path: "b", tab: true }));
  s = must(openPath(s, { path: "c", tab: true }));
  const store = new SessionStore({ session: s, effects: [] });
  const v = harness("a‖bc", { session: store });
  v.keys(":tabc<CR>:tabc<CR>");
  return { s: store, v };
}

const here = (s: SessionStore) => currentWindow(s.state).buffer;
const text = (v: ReturnType<typeof three>["v"]) =>
  JSON.stringify(v.engine.message);

describe(":b", () => {
  it("goes to a buffer by number, name, % and #", () => {
    const { s, v } = three();
    v.keys(":b 3<CR>");
    expect(here(s)).toBe(3);
    v.keys(":b b<CR>");
    expect(here(s)).toBe(2);
    v.keys(":b #<CR>");
    expect(here(s)).toBe(3);
    v.keys(":b %<CR>");
    expect(here(s)).toBe(3);
    v.keys(":b<CR>");
    expect(here(s)).toBe(3);
  });

  it("fails with E86 and E94", () => {
    const { s, v } = three();
    v.keys(":b 9<CR>");
    expect(v.engine.message).toEqual({
      text: "E86: Buffer 9 does not exist",
      error: true,
    });
    v.keys(":b zzz<CR>");
    expect(text(v)).toContain("E94");
    expect(here(s)).toBe(1);
  });

  it("a modified buffer does not stop it", () => {
    const { s, v } = three();
    s.apply(ok(setModified(s.state, 1, true)));
    v.keys(":b 2<CR>");
    expect(here(s)).toBe(2);
    expect(s.state.buffers.get(1)?.loaded).toBe(true);
  });

  it("run once with N cursors", () => {
    const { s } = three();
    const v = harness("|a|b|c", { session: s });
    v.keys(":b 2<CR>");
    expect(here(s)).toBe(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe(":bn :bp :bN :bf :br :bl", () => {
  it("step through the listed buffers, round the ends, with a count", () => {
    const { s, v } = three();
    v.keys(":bn<CR>");
    expect(here(s)).toBe(2);
    v.keys(":bn 2<CR>");
    expect(here(s)).toBe(1);
    v.keys(":bp<CR>");
    expect(here(s)).toBe(3);
    v.keys(":bN<CR>");
    expect(here(s)).toBe(2);
    v.keys(":bl<CR>");
    expect(here(s)).toBe(3);
    v.keys(":bf<CR>");
    expect(here(s)).toBe(1);
    v.keys(":br<CR>");
    expect(here(s)).toBe(1);
  });

  it("a bad count fails", () => {
    const { s, v } = three();
    v.keys(":bn x<CR>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":bn 0<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(here(s)).toBe(1);
  });

  it("run once with N cursors", () => {
    const { s } = three();
    harness("|a|b|c", { session: s }).keys(":bn<CR>");
    expect(here(s)).toBe(2);
  });
});

describe(":ls", () => {
  it("lists the buffers with their flags", () => {
    const { v } = three();
    v.keys(":ls<CR>");
    const t = text(v);
    expect(t).toContain('1 %a   \\"a\\"');
    expect(t).toContain('2  h   \\"b\\"');
    expect(t).toContain('3  h   \\"c\\"');
  });

  it("is a table: number, name, state in words, line; the current buffer marked", () => {
    const { v } = three();
    v.keys(":ls<CR>");
    const table = v.engine.message?.table;
    expect(table?.columns.map((c) => c.label)).toEqual([
      "No.",
      "Name",
      "State",
      "Line",
    ]);
    expect(table?.rows[0]).toEqual({
      cells: ["1", "a", { text: "current, shown", dim: true }, "1"],
      current: true,
    });
    expect(table?.rows[1].cells.slice(0, 3)).toEqual([
      "2",
      "b",
      { text: "hidden", dim: true },
    ]);
  });

  it("takes flags and !, and has the names :files and :buffers", () => {
    const { s, v } = three();
    s.apply(ok(setModified(s.state, 2, true)));
    v.keys(":ls +<CR>");
    expect(text(v)).toContain('\\"b\\"');
    expect(text(v)).not.toContain('\\"c\\"');
    v.keys(":files<CR>");
    expect(text(v)).toContain('\\"c\\"');
    v.keys(":buffers a<CR>");
    expect(text(v)).not.toContain('\\"b\\"');
    v.keys(":bd 3<CR>:ls<CR>");
    expect(text(v)).not.toContain('\\"c\\"');
    v.keys(":ls!<CR>");
    expect(text(v)).toContain('\\"c\\"');
  });

  it("run once with N cursors", () => {
    const { s } = three();
    const v = harness("|a|b|c", { session: s });
    v.keys(":ls<CR>");
    expect(text(v).match(/\\"a\\"/gu)).toHaveLength(1);
  });
});

describe(":bd :bw", () => {
  it(":bd of the current buffer shows another and unlists it", () => {
    const { s, v } = three();
    v.keys(":bd<CR>");
    expect(here(s)).toBe(2);
    expect(s.state.buffers.get(1)).toMatchObject({
      listed: false,
      loaded: false,
    });
  });

  it(":bd takes several buffers, by number and name", () => {
    const { s, v } = three();
    v.keys(":bd 2 c<CR>");
    expect(s.state.buffers.get(2)?.listed).toBe(false);
    expect(s.state.buffers.get(3)?.listed).toBe(false);
    expect(here(s)).toBe(1);
  });

  it(":bd of a modified buffer is E89, :bd! drops it", () => {
    const { s, v } = three();
    s.apply(ok(setModified(s.state, 2, true)));
    v.keys(":bd 2<CR>");
    expect(text(v)).toContain("E89");
    expect(s.state.buffers.get(2)?.listed).toBe(true);
    v.keys(":bd! 2<CR>");
    expect(s.state.buffers.get(2)?.listed).toBe(false);
  });

  it(":bw forgets the buffer", () => {
    const { s, v } = three();
    v.keys(":bw 3<CR>");
    expect(s.state.buffers.has(3)).toBe(false);
    expect(s.effects).toContainEqual({ type: "wipeBuffer", buffer: 3 });
    v.keys(":bw 3<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("stops at the first that fails, the ones before stay deleted", () => {
    const { s, v } = three();
    v.keys(":bd 2 9 3<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(s.state.buffers.get(2)?.listed).toBe(false);
    expect(s.state.buffers.get(3)?.listed).toBe(true);
  });

  it("run once with N cursors", () => {
    const { s } = three();
    harness("|a|b|c", { session: s }).keys(":bd 2<CR>");
    expect(s.state.buffers.get(2)?.listed).toBe(false);
  });
});

describe("a number before the name", () => {
  it(":3b goes to buffer 3, :$b to the last", () => {
    const { s, v } = three();
    v.keys(":3b<CR>");
    expect(here(s)).toBe(3);
    v.keys(":1buffer<CR>");
    expect(here(s)).toBe(1);
    v.keys(":$b<CR>");
    expect(here(s)).toBe(3);
    v.keys(":9b<CR>");
    expect(v.engine.message).toEqual({
      text: "E86: Buffer 9 does not exist",
      error: true,
    });
    v.keys(":2b c<CR>");
    expect(text(v)).toContain("E488");
  });

  it(":2bd :2,3bd :%bd delete the buffers there are", () => {
    const { s, v } = three();
    v.keys(":2bd<CR>");
    expect(s.state.buffers.get(2)?.listed).toBe(false);
    v.keys(":2,3bd<CR>");
    expect(s.state.buffers.get(3)?.listed).toBe(false);
    expect(s.state.buffers.get(1)?.listed).toBe(true);
    v.keys(":5,9bd<CR>");
    expect(v.engine.message).toEqual({
      text: "E516: No buffers were deleted",
      error: true,
    });
    v.keys(":%bw<CR>");
    expect([...s.state.buffers.keys()].filter((n) => n <= 3)).toEqual([]);
  });

  it("run once with N cursors", () => {
    const { s } = three();
    const v = harness("|a|b|c", { session: s });
    v.keys(":2bd<CR>");
    expect(s.state.buffers.get(2)?.listed).toBe(false);
  });
});
