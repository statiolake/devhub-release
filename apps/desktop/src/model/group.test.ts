import { NOT_A_MEMBER } from "./group.js";
import { describe, expect, it } from "vitest";
import { anAgentId } from "./ids.testKit.js";
import {
  catchUp,
  emptyGroup,
  groupStep,
  GroupRefused,
  handleFor,
  headerRange,
  mentionBeingTyped,
  mentionsIn,
  type GroupEntry,
  type GroupFloor,
  type GroupInput,
  type GroupState,
  type GroupMember,
} from "./group.js";
import { seeded } from "./random.testKit.js";

/** A group driven step by step, every hand-out and its message recorded. */
class Drive {
  state: GroupState;
  /** Each turn handed out, in order, with the message it starts with. */
  readonly turns: { floor: GroupFloor; text: string }[] = [];
  readonly logged: GroupEntry[] = [];
  now = 1;
  /** The member whose turn was handed out and not yet said to be over. */
  flying: string | undefined;

  constructor(members: readonly string[], budget = 2) {
    this.state = emptyGroup(budget);
    for (const one of members)
      this.step({
        kind: "join",
        agentId: anAgentId(one),
        handle: one,
        cli: "claude",
      });
  }

  step(input: GroupInput): string | undefined {
    const step = groupStep(this.state, input, (this.now += 1));
    // The inputs that end a turn, said of the member that has it.
    if (
      ((input.kind === "answered" || input.kind === "failed") &&
        input.agentId === this.flying) ||
      input.kind === "skip" ||
      (input.kind === "leave" && input.agentId === this.flying)
    )
      this.flying = undefined;
    this.state = step.state;
    this.logged.push(...step.logged);
    if (step.deliver !== undefined) {
      // At most one turn in flight, ever: one is handed out only once the
      // last is over.
      expect(this.flying).toBeUndefined();
      this.flying = step.deliver.agentId;
      this.turns.push({
        floor: step.deliver,
        text: catchUp(this.state, step.deliver.agentId),
      });
    }
    return step.answer;
  }

  person(text: string, order: readonly string[], drawn = false): void {
    this.step({ kind: "person", text, order: order.map(anAgentId), drawn });
  }

  /** The floor's member answers: its message written, its asks made, its words logged. */
  answer(words: string, asks: readonly string[][] = []): string[] {
    const floor = this.state.floor!;
    this.step({
      kind: "written",
      agentId: floor.agentId,
      receipt: 1,
      context: "c1",
    });
    const answers = asks.map(
      (handles) => this.step({ kind: "ask", by: floor.agentId, handles })!,
    );
    this.step({ kind: "answered", agentId: floor.agentId, words });
    return answers;
  }

  /** Who held the floor, in order. */
  order(): string[] {
    return this.turns.map((turn) => turn.floor.agentId);
  }
}

/** The service's draw (Fisher–Yates), on a seeded source. */
function draw(ids: readonly string[], random: () => number): string[] {
  const order = [...ids];
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other]!, order[index]!];
  }
  return order;
}

describe("a group chat's rounds", () => {
  it("(1) runs exactly the person's addressees when no turn asks anyone, then nothing", () => {
    const g = new Drive(["a", "b", "c"]);
    g.person("hello", ["b", "a"]);
    g.answer("b says");
    g.answer("a says");
    expect(g.order()).toEqual(["b", "a"]);
    expect(g.state.floor).toBeUndefined();
    expect(g.state.queue).toEqual([]);
  });

  it("(2) never runs more than the addressees plus the budget in a round, and empties its queue", () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = seeded(seed);
      const size = 2 + Math.floor(random() * 4);
      const members = Array.from({ length: size }, (_, at) => `m${String(at)}`);
      const budget = Math.floor(random() * 4);
      const g = new Drive(members, budget);
      const addressees = members.filter(() => random() < 0.6);
      const to = addressees.length === 0 ? [members[0]!] : addressees;
      g.person("go", to);
      let turns = 0;
      while (g.state.floor !== undefined) {
        turns += 1;
        expect(turns).toBeLessThanOrEqual(to.length + budget);
        const self = g.state.floor.agentId;
        const asks = Array.from({ length: Math.floor(random() * 3) }, () =>
          members.filter((one) => one !== self && random() < 0.5).slice(0, 3),
        ).filter((one) => one.length > 0);
        g.answer(`turn ${String(turns)}`, asks);
      }
      expect(turns).toBeLessThanOrEqual(to.length + budget);
      expect(g.state.queue).toEqual([]);
    }
  });

  it("(3) ends a ping-pong after the budget: the next ask is held and shown to the person", () => {
    const g = new Drive(["a", "b"], 2);
    g.person("discuss", ["a"]);
    expect(g.answer("a1", [["b"]])).toEqual([
      "予約: b はあなたの番のあとに発言します (ラウンドの予算の残り 1)。",
    ]);
    expect(g.answer("b1", [["a"]])).toEqual([
      "予約: a はあなたの番のあとに発言します (ラウンドの予算の残り 0)。",
    ]);
    expect(g.answer("a2", [["b"]])).toEqual([
      "保留: このラウンドの予算を使い切りました。b が発言するかはマスターが決めます。",
    ]);
    expect(g.order()).toEqual(["a", "b", "a"]);
    expect(g.state.floor).toBeUndefined();
    expect(g.state.held).toEqual([
      { agentId: anAgentId("b"), by: anAgentId("a") },
    ]);
    expect(g.logged.at(-1)).toMatchObject({ kind: "note" });
    expect((g.logged.at(-1) as { text: string }).text).toMatch(/保留/u);
  });

  it("(3) continues by +N, queuing what was held, and stops what is held", () => {
    const g = new Drive(["a", "b"], 0);
    g.person("discuss", ["a"]);
    g.answer("a1", [["b"]]);
    expect(g.state.held).toHaveLength(1);
    g.step({ kind: "continue", by: 1 });
    expect(g.state.floor?.agentId).toBe("b");
    expect(g.state.floor?.why).toEqual({ kind: "ask", by: anAgentId("a") });
    g.answer("b1", [["a"]]);
    expect(g.state.held).toEqual([
      { agentId: anAgentId("a"), by: anAgentId("b") },
    ]);
    g.step({ kind: "stop" });
    expect(g.state.held).toEqual([]);
    expect(g.state.floor).toBeUndefined();
    expect(g.order()).toEqual(["a", "b"]);
  });

  it("(4) hands out one turn at a time, queues a member once, and an ask for a queued member costs nothing", () => {
    const g = new Drive(["a", "b", "c"], 2);
    g.person("all", ["a", "b", "c"]);
    expect(g.state.floor?.agentId).toBe("a");
    expect(g.state.queue.map((one) => one.agentId)).toEqual(["b", "c"]);
    expect(g.answer("a", [["b", "c"]])).toEqual([
      "b の番は、このラウンドにもうあります。あなたの発言はその番に届きます。\nc の番は、このラウンドにもうあります。あなたの発言はその番に届きます。",
    ]);
    expect(g.state.round.left).toBe(2);
    expect(g.state.floor?.agentId).toBe("b");
    expect(g.state.queue.map((one) => one.agentId)).toEqual(["c"]);
  });

  it("(4a) answers in mention order, a repeated mention at its first place, a 指名 after the last", () => {
    const members: GroupMember[] = [
      { agentId: anAgentId("A"), handle: "a", kind: "claude", cursor: 1 },
      { agentId: anAgentId("B"), handle: "b", kind: "claude", cursor: 1 },
      { agentId: anAgentId("C"), handle: "c", kind: "codex", cursor: 1 },
    ];
    expect(mentionBeingTyped("@c と @a", 7)).toEqual({
      start: 5,
      end: 7,
      typed: "a",
    });
    expect(mentionBeingTyped("@alice", 3)).toBeUndefined();
    expect(mentionBeingTyped("@c と @a", 3)).toBeUndefined();
    expect(mentionBeingTyped("a@c", 3)).toBeUndefined();
    expect(mentionsIn("@c @a, then @b and @c again", members)).toEqual({
      agentIds: ["C", "A", "B"],
      everyone: false,
      unknown: [],
    });
    const g = new Drive(["c", "a", "b"]);
    g.person("@c @a @b", ["c", "a", "b"]);
    g.answer("c1", [["a"]]);
    g.answer("a1", [["c"]]);
    g.answer("b1");
    g.answer("c2");
    expect(g.order()).toEqual(["c", "a", "b", "c"]);
  });

  it("reads a mention up to the punctuation after the handle, and @全員 as everyone, which no handle is", () => {
    const members: GroupMember[] = [
      { agentId: anAgentId("A"), handle: "a", kind: "claude", cursor: 1 },
      {
        agentId: anAgentId("V"),
        handle: "api-(v2)",
        kind: "claude",
        cursor: 1,
      },
    ];
    expect(mentionsIn("@a、どう思う？ @api-(v2) も", members)).toEqual({
      agentIds: ["A", "V"],
      everyone: false,
      unknown: [],
    });
    expect(mentionsIn("@全員、どう？ @ab", members)).toEqual({
      agentIds: [],
      everyone: true,
      unknown: ["ab"],
    });
    expect(handleFor("全員", [])).toBe("全員-2");
    const g = new Drive(["a"]);
    expect(() =>
      g.step({ kind: "rename", agentId: anAgentId("a"), handle: "全員" }),
    ).toThrow(/全員を指す名前/u);
  });

  it("gives nobody a turn for a message that mentions nobody: it goes on what is going on, and is read with the next turn", () => {
    const g = new Drive(["a", "b"]);
    g.person("ひとりごと", []);
    expect(g.turns).toEqual([]);
    expect(g.state.round.id).toBe(0);
    g.person("@a q", ["a"]);
    expect(g.turns[0]!.text).toContain("マスター (宛先なし)");
    expect(g.turns[0]!.text).toContain("ひとりごと");
    // Said while a answers: a's 指名 is of the round still.
    g.person("もうひとこと", []);
    g.answer("a says", [["b"]]);
    expect(g.order()).toEqual(["a", "b"]);
    expect(g.turns[1]!.text).toContain("もうひとこと");
  });

  it("gives whom a 発言 mentions the next turn, as group ask does: once, within the budget, never itself", () => {
    const g = new Drive(["a", "b", "c"]);
    g.person("@a q", ["a"]);
    g.answer("@b と @a と @types/node、どう？", [["b"]]);
    expect(g.order()).toEqual(["a", "b"]);
    expect(g.logged.at(-1)).toMatchObject({ kind: "said", asked: ["b"] });
    expect(g.state.round.left).toBe(1);
    // Everyone: the budget's one is given, the rest is held for the person.
    g.answer("@全員 確認して");
    expect(g.order()).toEqual(["a", "b", "a"]);
    expect(g.state.held).toEqual([
      { agentId: anAgentId("c"), by: anAgentId("b") },
    ]);
  });

  it("(4b) takes a drawn order as given, records it with the message, and every member comes first for some seed", () => {
    const members = ["a", "b", "c", "d"];
    const firsts = new Set<string>();
    for (let seed = 1; seed <= 40; seed += 1) {
      const order = draw(members, seeded(seed));
      expect([...order].sort()).toEqual(members);
      firsts.add(order[0]!);
      const g = new Drive(members);
      g.person("anyone?", order, true);
      const message = g.logged.find((entry) => entry.kind === "person");
      expect(message).toMatchObject({ to: order, drawn: true });
      // A restart reads the recorded order back: the queue it left is the
      // order, nothing drawn again.
      const restarted = JSON.parse(JSON.stringify(g.state)) as GroupState;
      expect([
        restarted.floor!.agentId,
        ...restarted.queue.map((one) => one.agentId),
      ]).toEqual(order);
    }
    expect([...firsts].sort()).toEqual(members);
  });

  it("(4c) carries the earlier replies to the same message, whole and once, to each later member", () => {
    for (const drawn of [false, true]) {
      const g = new Drive(["a", "b", "c"]);
      const long = "x".repeat(10_000);
      g.person("question", ["a", "b", "c"], drawn);
      g.answer(`a's answer ${long}`);
      g.answer("b's answer");
      g.answer("c's answer");
      const [, toB, toC] = g.turns.map((turn) => turn.text);
      expect(toB).toContain("question");
      expect(toB!.split(`a's answer ${long}`)).toHaveLength(2);
      expect(toC!.split(`a's answer ${long}`)).toHaveLength(2);
      expect(toC!.split("b's answer")).toHaveLength(2);
    }
  });

  it("(4d) never hands b out before a's turn has ended, failed or been skipped", () => {
    for (const end of ["answered", "failed", "skip"] as const) {
      const g = new Drive(["a", "b"]);
      g.person("q", ["a", "b"]);
      expect(g.turns).toHaveLength(1);
      if (end !== "skip")
        g.step({
          kind: "written",
          agentId: anAgentId("a"),
          receipt: 1,
          context: "c",
        });
      expect(g.turns).toHaveLength(1);
      if (end === "answered")
        g.step({ kind: "answered", agentId: anAgentId("a"), words: "w" });
      else if (end === "failed")
        g.step({ kind: "failed", agentId: anAgentId("a"), reason: "boom" });
      else g.step({ kind: "skip" });
      expect(g.order()).toEqual(["a", "b"]);
    }
  });
});

describe("group ask", () => {
  it("(5) is refused for an unknown handle, the caller itself, a non-member and outside the caller's group turn", () => {
    const g = new Drive(["a", "b"]);
    g.person("q", ["a"]);
    // a's message is not written yet: not its group turn.
    expect(() =>
      g.step({ kind: "ask", by: anAgentId("a"), handles: ["b"] }),
    ).toThrow(/自分のグループの番の中でだけ使えます/u);
    g.step({
      kind: "written",
      agentId: anAgentId("a"),
      receipt: 1,
      context: "c",
    });
    expect(() =>
      g.step({ kind: "ask", by: anAgentId("a"), handles: ["zed"] }),
    ).toThrow(/zed はこのグループのメンバーではありません/u);
    expect(() =>
      g.step({ kind: "ask", by: anAgentId("a"), handles: ["a"] }),
    ).toThrow(/自分は指名できません/u);
    expect(() =>
      g.step({ kind: "ask", by: anAgentId("x"), handles: ["b"] }),
    ).toThrow(NOT_A_MEMBER);
    expect(() =>
      g.step({ kind: "ask", by: anAgentId("b"), handles: ["a"] }),
    ).toThrow(GroupRefused);
    expect(() =>
      g.step({ kind: "ask", by: undefined, handles: ["a"] }),
    ).toThrow(GroupRefused);
  });

  it("(5) drops a failed turn's 指名, logs it, and gives the budget back", () => {
    const g = new Drive(["a", "b"], 2);
    g.person("q", ["a"]);
    g.step({
      kind: "written",
      agentId: anAgentId("a"),
      receipt: 1,
      context: "c",
    });
    g.step({ kind: "ask", by: anAgentId("a"), handles: ["b"] });
    expect(g.state.round.left).toBe(1);
    g.step({ kind: "failed", agentId: anAgentId("a"), reason: "interrupted" });
    expect(g.state.round.left).toBe(2);
    expect(g.state.floor).toBeUndefined();
    expect(g.state.queue).toEqual([]);
    expect(g.logged.at(-1)).toMatchObject({
      kind: "note",
      text: "a の番は失敗しました: interrupted (指名 b は取り消し)",
    });
  });
});

describe("what each member is told", () => {
  it("(6) says every entry to each member exactly once, whole and in order, but its own 発言; the addressee now, the others at their next turn", () => {
    const g = new Drive(["a", "b", "c"], 3);
    const random = seeded(7);
    for (let round = 0; round < 6; round += 1) {
      const to = ["a", "b", "c"].filter(() => random() < 0.5);
      g.person(`p${String(round)}`, to.length === 0 ? ["c"] : to);
      while (g.state.floor !== undefined) {
        const self = g.state.floor.agentId;
        const other = ["a", "b", "c"].find((one) => one !== self)!;
        g.answer(`${self} r${String(round)}`, random() < 0.4 ? [[other]] : []);
      }
    }
    // Each member's messages, joined: every entry up to its last turn, once.
    for (const member of ["a", "b", "c"]) {
      const mine = g.turns.filter((turn) => turn.floor.agentId === member);
      const told = mine.flatMap((turn) =>
        [...turn.text.matchAll(/── #(\d+) /gu)].map((match) =>
          Number(match[1]),
        ),
      );
      const lastUpTo = mine.at(-1)?.floor.upTo ?? 0;
      const expected = g.state.log
        .filter(
          (entry) =>
            entry.n <= lastUpTo &&
            !(entry.kind === "said" && entry.agentId === member),
        )
        .map((entry) => entry.n);
      expect(told).toEqual(expected);
    }
    // A member addressed alone hears now; the others only at their next turn.
    const h = new Drive(["a", "b"]);
    h.person("for a", ["a"]);
    h.answer("a answers");
    expect(h.turns).toHaveLength(1);
    h.person("for b", ["b"]);
    expect(h.turns[1]!.text).toContain("for a");
    expect(h.turns[1]!.text).toContain("a answers");
    expect(h.turns[1]!.text).toContain("for b");
  });

  it("(7) gives a member that joins later the whole log on its first turn", () => {
    const g = new Drive(["a", "b"]);
    g.person("first", ["a", "b"]);
    g.answer("a1");
    g.answer("b1");
    g.step({
      kind: "join",
      agentId: anAgentId("c"),
      handle: "c",
      cli: "codex",
    });
    g.person("@c hi", ["c"]);
    const toC = g.turns.at(-1)!;
    expect(toC.floor.agentId).toBe("c");
    expect(headerRange(toC.text)).toEqual({ from: 1, to: g.state.log.length });
    for (const words of ["first", "a1", "b1", "@c hi"])
      expect(toC.text).toContain(words);
  });

  it("gives the rules at the head of the first message in a context, and names who asked", () => {
    const g = new Drive(["a", "b"]);
    g.person("q", ["a"]);
    const text = catchUp(g.state, anAgentId("a"), { workspace: "app" });
    expect(text).toMatch(
      /^あなたはグループ「app」のメンバー a です \(メンバー: a \(claude\), b \(claude\)\)。/u,
    );
    expect(text).toMatch(/\n\[グループ #1–#3\] /u);
    expect(text.endsWith("あなたの番です。")).toBe(true);
    g.answer("over to b", [["b"]]);
    expect(
      g.turns
        .at(-1)!
        .text.endsWith("a があなたを指名しました。あなたの番です。"),
    ).toBe(true);
  });
});

describe("a new round", () => {
  it("(8) holds the old round's queued and held 指名, does not interrupt the running turn, and holds its ask", () => {
    const g = new Drive(["a", "b", "c"], 1);
    g.person("q", ["a"]);
    g.answer("a1", [["b"]]);
    g.step({
      kind: "written",
      agentId: anAgentId("b"),
      receipt: 1,
      context: "c",
    });
    g.step({ kind: "ask", by: anAgentId("b"), handles: ["c"] }); // queued: budget 1→0
    g.person("new topic", ["c"]);
    // b still answers: nothing interrupted it.
    expect(g.state.floor?.agentId).toBe("b");
    expect(g.step({ kind: "ask", by: anAgentId("b"), handles: ["a"] })).toMatch(
      /^保留: あなたの番が始まったあとに、マスターが/u,
    );
    g.step({ kind: "answered", agentId: anAgentId("b"), words: "b1" });
    expect(g.state.held.map((one) => one.agentId).sort()).toEqual(["a", "c"]);
    expect(g.state.floor?.agentId).toBe("c");
    expect(g.state.floor?.why.kind).toBe("person");
  });
});

describe("failures", () => {
  it("(9) logs a failed turn, hands over nothing, leaves its cursor and moves the floor on", () => {
    const g = new Drive(["a", "b"]);
    g.person("q", ["a", "b"]);
    const before = g.state.members.find((one) => one.agentId === "a")!.cursor;
    g.step({
      kind: "failed",
      agentId: anAgentId("a"),
      reason: "its CLI dropped the message",
    });
    expect(g.state.members.find((one) => one.agentId === "a")!.cursor).toBe(
      before,
    );
    expect(g.state.floor?.agentId).toBe("b");
    expect(g.logged.at(-1)).toMatchObject({ kind: "note" });
    // Its next turn still carries what it missed.
    g.answer("b1");
    g.person("again", ["a"]);
    expect(g.turns.at(-1)!.text).toContain("q");
  });

  it("takes the floor back when its member leaves, and the queue goes on", () => {
    const g = new Drive(["a", "b"]);
    g.person("q", ["a", "b"]);
    const step = groupStep(
      g.state,
      { kind: "leave", agentId: anAgentId("a"), reason: "gone" },
      9,
    );
    expect(step.withdraw?.agentId).toBe("a");
    expect(step.deliver?.agentId).toBe("b");
    expect(step.state.members.map((one) => one.handle)).toEqual(["b"]);
  });

  it("asks nobody who left while the floor's turn went on", () => {
    const g = new Drive(["a", "b", "c"]);
    g.person("q", ["a"]);
    g.step({
      kind: "written",
      agentId: anAgentId("a"),
      receipt: 1,
      context: "c1",
    });
    g.step({ kind: "ask", by: anAgentId("a"), handles: ["b", "c"] });
    g.step({ kind: "leave", agentId: anAgentId("b"), reason: "gone" });
    g.step({ kind: "answered", agentId: anAgentId("a"), words: "a1" });
    expect(g.state.floor?.agentId).toBe("c");
    expect(g.logged.findLast((one) => one.kind === "said")).toMatchObject({
      asked: ["c"],
    });
  });

  it("calls who asked by its new handle, in the turn handed out too", () => {
    const g = new Drive(["a", "b"]);
    g.person("q", ["a"]);
    g.answer("a1", [["b"]]);
    g.step({ kind: "rename", agentId: anAgentId("a"), handle: "first" });
    expect(g.state.floor?.why).toEqual({ kind: "ask", by: "first" });
  });
});

describe("handles", () => {
  it("defaults to the agent's name, with -2 on a clash, and refuses a space or a taken one", () => {
    expect(handleFor("Claude Code", [])).toBe("Claude-Code");
    expect(handleFor("claude", ["claude"])).toBe("claude-2");
    expect(handleFor("claude", ["claude", "claude-2"])).toBe("claude-3");
    const g = new Drive(["a", "b"]);
    expect(() =>
      g.step({ kind: "rename", agentId: anAgentId("a"), handle: "b" }),
    ).toThrow(/使っています/u);
    expect(() =>
      g.step({ kind: "rename", agentId: anAgentId("a"), handle: "x y" }),
    ).toThrow(/空白/u);
  });
});
