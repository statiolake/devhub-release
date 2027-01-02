// @vitest-environment jsdom

import { bothRead } from "../../model/refusal";
import { aTaskId } from "../../model/ids.testKit.js";
import type { Fork, QueuedFork, WorkingFork } from "../../model/forkWait";
import { anAgentId } from "../../model/ids.testKit";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStanding } from "../../model/agentReading";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import {
  childAgent,
  childRow,
  deliveryRow,
  shownIn,
  useShownHere,
  type ShownAgent,
  type ShownWork,
} from "./childAgents";
import { aShownAgent } from "./agents.fixture";
import { shellBridgeOf } from "../bridge.testKit.js";
import { taskWire } from "./task.fixture.js";

afterEach(() => {
  delete window.devhub;
});

const LEADER = anAgentId("leader");

const DELIVERY = {
  key: "fork-1",
  label: "%7 の対応",
  taskIds: [aTaskId(7)],
  queuedAt: 1_000,
};
const queued = (over: Partial<QueuedFork> = {}): QueuedFork => ({
  ...DELIVERY,
  kind: "queued",
  held: { kind: "starting" },
  ...over,
});
const working = (over: Partial<WorkingFork> = {}): WorkingFork => ({
  ...DELIVERY,
  kind: "working",
  agentId: anAgentId("agent-2"),
  startedAt: 2_000,
  ...over,
});

const child = (of: ShownAgent) =>
  childAgent(of, () => null, { current: undefined });
/** What the pane has of an Agent before it is placed. */
const seen = (over: Partial<ShownAgent> = {}) => {
  const { failed: _failed, title: _title, ...rest } = aShownAgent(over);
  return rest;
};

describe("what is shown in a conversation", () => {
  const board = {
    ...EMPTY_BOARD,
    orchestratorAgentId: LEADER,
    tasks: [taskWire({ id: aTaskId(7), title: "Fix the parser" })],
    forks: [working({ activity: "Read a.ts" }), queued({ key: "fork-2" })],
  };

  it("is its Agents, each with the delivery it handles, and the deliveries none of them does", () => {
    const shown = shownIn(LEADER, [seen({ name: "%7 の対応" })], board)!;
    expect(shown.agents).toHaveLength(1);
    expect(shown.agents[0]).toMatchObject({
      agent: { title: "Fix the parser（%7）の対応", failed: false },
      fork: { key: "fork-1", activity: "Read a.ts" },
    });
    expect(shown.deliveries.map((one) => [one.key, one.label])).toEqual([
      ["fork-2", "Fix the parser（%7）の対応"],
    ]);
  });

  it("leaves the deliveries to the main leader's own, and is nothing where there is nothing", () => {
    expect(shownIn(anAgentId("another"), [seen()], board)).toEqual({
      agents: [{ agent: aShownAgent(), fork: undefined }],
      deliveries: [],
    });
    expect(shownIn(anAgentId("another"), [], board)).toBeUndefined();
    expect(shownIn(LEADER, [], undefined)).toBeUndefined();
  });
});

describe("an Agent as a subagent", () => {
  it("has not ended while it is there, unless it or what it was for failed", () => {
    expect(child(aShownAgent()).spawns.state).toBe("running");
    expect(
      child(aShownAgent({ drawn: { status: "waiting", unread: undefined } }))
        .spawns.state,
    ).toBe("running");
    expect(
      child(aShownAgent({ drawn: { status: "idle", unread: undefined } }))
        .spawns.state,
    ).toBe("idle");
    for (const [failed, word] of [
      [
        aShownAgent({ drawn: { status: "error", unread: undefined } }),
        "エラー",
      ],
      [
        aShownAgent({
          drawn: { status: "idle", unread: undefined },
          failed: true,
        }),
        "失敗",
      ],
    ] as const)
      expect(child(failed)).toMatchObject({
        mark: { status: "failed", word },
        spawns: { state: "failed" },
      });
  });

  it("asks with the mark an Agent's question has; at work it is the mark alone", () => {
    expect(child(aShownAgent())).toMatchObject({
      asking: false,
      mark: { status: "working", word: "処理中" },
      note: undefined,
    });
    expect(
      child(aShownAgent({ drawn: { status: "waiting", unread: undefined } })),
    ).toMatchObject({
      asking: true,
      mark: { status: "asking", word: "回答待ち" },
      note: "回答待ち",
    });
    expect(
      child(
        aShownAgent({
          credentialQuestions: [],
        }),
      ).asking,
    ).toBe(true);
  });
});

describe("its line among the background tasks", () => {
  const line = (of: ShownAgent, fork?: Fork) =>
    childRow({ agent: of, fork }, child(of));

  it("opens it, says what it is doing, and stops its turn", async () => {
    const interrupt = vi.fn(() => Promise.resolve());
    window.devhub = shellBridgeOf({ conversation: { interrupt } });
    const row = line(aShownAgent());
    expect(row).toMatchObject({
      title: "!12 の対応",
      kind: "サブエージェント",
      phase: "running",
      callId: "agent-2",
      stop: {},
    });
    await row.stop!.run();
    expect(interrupt).toHaveBeenCalledWith("agent-2");
    const works = working({ activity: "Read a.ts" });
    expect(line(aShownAgent(), works).kind).toBe("Read a.ts");
    expect(
      line(
        aShownAgent({ drawn: { status: "waiting", unread: undefined } }),
        works,
      ).kind,
    ).toBe("回答待ち");
    expect(
      line(aShownAgent({ drawn: { status: "error", unread: undefined } })).kind,
    ).toBe("エラー");
  });

  it("says why there is nothing to stop", () => {
    const unstoppable = (
      standing: AgentStanding | undefined,
      status = "idle",
    ) =>
      line(
        aShownAgent({
          drawn: {
            status: status as ShownAgent["drawn"]["status"],
            unread: undefined,
          },
          standing,
        }),
      ).stop!.unstoppable;
    // One whose message did not go waits for the person, with no turn to stop.
    for (const [standing, status] of [
      [{ kind: "rest" }, "idle"],
      [{ kind: "background" }, "background"],
      [{ kind: "rest" }, "error"],
      [{ kind: "held" }, "waiting"],
      [
        { kind: "broken", stop: { kind: "failed", reason: bothRead("x") } },
        "error",
      ],
      [undefined, "unknown"],
    ] as const)
      expect(unstoppable(standing, status), standing?.kind).toEqual(
        expect.any(String) as string,
      );
    // It is being taken back, so not "nothing runs".
    expect(unstoppable({ kind: "changing" }, "working")).toEqual(
      expect.stringContaining("巻き戻し") as string,
    );
    for (const kind of ["turn", "asked", "going", "written"] as const)
      expect(unstoppable({ kind }), kind).toBeUndefined();
  });

  it("of one whose delivery failed says why, and has what can be done in place of Stop", async () => {
    const routeOrchestratorFork = vi.fn(() => Promise.resolve());
    const dropOrchestratorFork = vi.fn(() => Promise.resolve());
    window.devhub = shellBridgeOf({
      routeOrchestratorFork,
      dropOrchestratorFork,
    });
    const row = line(
      aShownAgent({
        drawn: { status: "idle", unread: undefined },
        failed: true,
      }),
      {
        ...DELIVERY,
        kind: "failed",
        startedAt: 2_000,
        endedAt: 3_000,
        failure: { message: "its agent failed", shown: "失敗しました" },
      },
    );
    expect(row).toMatchObject({
      phase: "failed",
      kind: "失敗",
      detail: "失敗しました",
      callId: "agent-2",
    });
    expect(row.stop).toBeUndefined();
    expect(row.acts!.map((one) => one.label)).toEqual([
      "メインリーダーに渡す",
      "取り消し",
    ]);
    for (const act of row.acts!) await act.run();
    expect(routeOrchestratorFork).toHaveBeenCalledWith("fork-1");
    expect(dropOrchestratorFork).toHaveBeenCalledWith("fork-1");
  });
});

describe("a delivery's line, with no Agent to open", () => {
  it("that waits says for what, since when, and can be dropped", () => {
    const row = deliveryRow(
      queued({ held: { kind: "slots_taken", running: 2, cap: 2 } }),
      LEADER,
    );
    expect(row).toMatchObject({
      phase: "queued",
      kind: "キュー待ち",
      detail: "リーダーの空きがありません（2/2）",
      since: 1_000,
      callId: undefined,
    });
    expect(row.acts!.map((one) => one.label)).toEqual(["取り消し"]);
  });

  it("that the main leader carries itself is stopped by its own Stop, and says so", () => {
    const own = deliveryRow(working({ agentId: LEADER }), LEADER).stop!
      .unstoppable;
    expect(own).toEqual(
      expect.stringContaining("メインリーダー自身") as string,
    );
    // One whose Agent is still being started is not the leader's.
    const starts = deliveryRow(
      { ...DELIVERY, kind: "starting", startedAt: 2_000 },
      LEADER,
    );
    expect(starts.kind).toBe("開始中");
    expect(starts.stop!.unstoppable).not.toEqual(own);
  });
});

describe("drawing them", () => {
  const draw = vi.fn(() => null);
  const endSide = vi.fn();
  const drawnWith = (first: ShownWork) =>
    renderHook(
      ({ shown }: { shown: ShownWork }) =>
        useShownHere(LEADER, shown, draw, endSide),
      { initialProps: { shown: first } },
    );
  const its = aShownAgent();
  const first: ShownWork = {
    agents: [{ agent: its, fork: undefined }],
    deliveries: [],
  };

  it("gives the side conversation alone a way to end it", () => {
    const side = aShownAgent({ side: true });
    const { result } = drawnWith({
      agents: [
        { agent: side, fork: undefined },
        { agent: aShownAgent({ id: anAgentId("agent-3") }), fork: undefined },
      ],
      deliveries: [],
    });
    const [its, other] = result.current!.agents;
    its!.end!();
    expect(endSide).toHaveBeenCalledWith(side.id);
    expect(other!.end).toBeUndefined();
  });

  it("is the same object while what is shown is, and keeps an Agent's way to its question when it is not", () => {
    const { result, rerender } = drawnWith(first);
    const before = result.current!;
    rerender({ shown: first });
    expect(result.current).toBe(before);
    rerender({
      shown: {
        agents: [
          {
            agent: aShownAgent({
              drawn: { status: "waiting", unread: undefined },
            }),
            fork: undefined,
          },
        ],
        deliveries: [],
      },
    });
    const [now] = result.current!.agents;
    expect(now).not.toBe(before.agents[0]);
    expect(now!.showRequest).toBe(before.agents[0]!.showRequest);
    now!.conversation(true, false);
    expect(draw).toHaveBeenCalledWith(
      expect.objectContaining({ id: "agent-2" }),
      true,
      false,
      now!.showRequest,
    );
  });

  it("changes an Agent's line alone when only what it is doing changed", () => {
    const { result, rerender } = drawnWith(first);
    const [before] = result.current!.agents;
    rerender({
      shown: {
        agents: [
          {
            agent: its,
            fork: working({ activity: "Read a.ts" }),
          },
        ],
        deliveries: [],
      },
    });
    expect(result.current!.agents[0]).toBe(before);
    expect(result.current!.rows[0]!.kind).toBe("Read a.ts");
  });
});
