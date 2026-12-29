// @vitest-environment jsdom

/**
 * What an Agent shown in another's conversation says of itself as a
 * subagent, and its line — and a waiting or failed delivery's — among the
 * background tasks.
 */

import { taskId } from "../../model/orchestrationIds";
import type { Fork, QueuedFork, WorkingFork } from "../../model/forkWait";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Standing } from "../../model/conversationStanding";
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
import { shellBridgeOf } from "../bridge.testKit.js";
import { taskWire } from "./task.fixture.js";

afterEach(() => {
  delete window.devhub;
});

const LEADER = anAgentId("leader");

function agent(over: Partial<ShownAgent> = {}): ShownAgent {
  return {
    id: anAgentId("agent-2"),
    workspaceId: aWorkspaceId("w-1"),
    name: "!12 の対応",
    title: "!12 の対応",
    cli: "Claude",
    notStarted: undefined,
    billingVia: undefined,
    apiAsk: undefined,
    credentialQuestions: undefined,
    notice: undefined,
    filesHere: true,
    drawn: { status: "working", unread: undefined },
    standing: { at: "turn" },
    launch: undefined,
    failure: undefined,
    failed: false,
    ...over,
  };
}

const DELIVERY = {
  key: "fork-1",
  label: "%7 の対応",
  tasks: [taskId(7)],
  queuedAt: 1_000,
};
const queued = (over: Partial<QueuedFork> = {}): QueuedFork => ({
  ...DELIVERY,
  state: "queued",
  held: { kind: "starting" },
  ...over,
});
const working = (over: Partial<WorkingFork> = {}): WorkingFork => ({
  ...DELIVERY,
  state: "working",
  agentId: anAgentId("agent-2"),
  startedAt: 2_000,
  ...over,
});

const child = (of: ShownAgent) =>
  childAgent(of, () => null, { current: undefined });
/** What the pane has of an Agent before it is placed. */
const seen = (over: Partial<ShownAgent> = {}) => {
  const { failed: _failed, title: _title, ...rest } = agent(over);
  return rest;
};

describe("what is shown in a conversation", () => {
  const board = {
    ...EMPTY_BOARD,
    orchestratorAgentId: LEADER,
    tasks: [taskWire({ id: taskId(7), title: "Fix the parser" })],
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
      agents: [{ agent: agent(), fork: undefined }],
      deliveries: [],
    });
    expect(shownIn(anAgentId("another"), [], board)).toBeUndefined();
    expect(shownIn(LEADER, [], undefined)).toBeUndefined();
  });
});

describe("an Agent as a subagent", () => {
  it("has not ended while it is there, unless it or what it was for failed", () => {
    expect(child(agent()).spawns.state).toBe("running");
    expect(
      child(agent({ drawn: { status: "waiting", unread: undefined } })).spawns
        .state,
    ).toBe("running");
    expect(
      child(agent({ drawn: { status: "idle", unread: undefined } })).spawns
        .state,
    ).toBe("idle");
    for (const [failed, word] of [
      [agent({ drawn: { status: "error", unread: undefined } }), "エラー"],
      [
        agent({ drawn: { status: "idle", unread: undefined }, failed: true }),
        "失敗",
      ],
    ] as const)
      expect(child(failed)).toMatchObject({
        mark: { status: "failed", word },
        spawns: { state: "failed" },
      });
  });

  it("asks with the mark an Agent's question has; at work it is the mark alone", () => {
    expect(child(agent())).toMatchObject({
      asking: false,
      mark: { status: "working", word: "処理中" },
      note: undefined,
    });
    expect(
      child(agent({ drawn: { status: "waiting", unread: undefined } })),
    ).toMatchObject({
      asking: true,
      mark: { status: "asking", word: "回答待ち" },
      note: "回答待ち",
    });
    expect(
      child(
        agent({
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
    const row = line(agent());
    expect(row).toMatchObject({
      title: "!12 の対応",
      kind: "サブエージェント",
      phase: "running",
      call: "agent-2",
      stop: { stoppable: true },
    });
    await row.stop!.run();
    expect(interrupt).toHaveBeenCalledWith("agent-2");
    const works = working({ activity: "Read a.ts" });
    expect(line(agent(), works).kind).toBe("Read a.ts");
    expect(
      line(agent({ drawn: { status: "waiting", unread: undefined } }), works)
        .kind,
    ).toBe("回答待ち");
    expect(
      line(agent({ drawn: { status: "error", unread: undefined } })).kind,
    ).toBe("エラー");
  });

  it("says why there is nothing to stop", () => {
    const stoppable = (at: Standing | undefined, status = "idle") =>
      line(
        agent({
          drawn: {
            status: status as ShownAgent["drawn"]["status"],
            unread: undefined,
          },
          standing: at === undefined ? undefined : { at },
        }),
      ).stop!.stoppable;
    // One whose message did not go waits for the person, with no turn to stop.
    for (const [standing, status] of [
      ["rest", "idle"],
      ["background", "background"],
      ["rest", "error"],
      ["held", "waiting"],
      ["broken", "error"],
      [undefined, "unknown"],
    ] as const)
      expect(stoppable(standing, status), standing).toEqual({
        reason: expect.any(String) as string,
      });
    // Not "nothing runs": it is being taken back.
    expect(stoppable("changing", "working")).toEqual({
      reason: expect.stringContaining("巻き戻し") as string,
    });
    for (const standing of ["turn", "asked", "going", "written"] as const)
      expect(stoppable(standing), standing).toBe(true);
  });

  it("of one whose delivery failed says why, and has what can be done in place of Stop", async () => {
    const routeOrchestratorFork = vi.fn(() => Promise.resolve());
    const dropOrchestratorFork = vi.fn(() => Promise.resolve());
    window.devhub = shellBridgeOf({
      routeOrchestratorFork,
      dropOrchestratorFork,
    });
    const row = line(
      agent({ drawn: { status: "idle", unread: undefined }, failed: true }),
      {
        ...DELIVERY,
        state: "failed",
        startedAt: 2_000,
        endedAt: 3_000,
        failure: { message: "its agent failed", shown: "失敗しました" },
      },
    );
    expect(row).toMatchObject({
      phase: "failed",
      kind: "失敗",
      detail: "失敗しました",
      call: "agent-2",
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
      call: undefined,
    });
    expect(row.acts!.map((one) => one.label)).toEqual(["取り消し"]);
  });

  it("that the main leader carries itself is stopped by its own Stop, and says so", () => {
    const own = deliveryRow(working({ agentId: LEADER }), LEADER).stop!
      .stoppable;
    expect(own).toEqual({
      reason: expect.stringContaining("メインリーダー自身") as string,
    });
    // One whose Agent is still being started is not the leader's.
    const starts = deliveryRow(
      { ...DELIVERY, state: "starting", startedAt: 2_000 },
      LEADER,
    );
    expect(starts.kind).toBe("開始中");
    expect(starts.stop!.stoppable).not.toEqual(own);
  });
});

describe("drawing them", () => {
  const draw = vi.fn(() => null);
  const drawnWith = (first: ShownWork) =>
    renderHook(
      ({ shown }: { shown: ShownWork }) => useShownHere(LEADER, shown, draw),
      { initialProps: { shown: first } },
    );
  const its = agent();
  const first: ShownWork = {
    agents: [{ agent: its, fork: undefined }],
    deliveries: [],
  };

  it("is the same object while what is shown is, and keeps an Agent's way to its question when it is not", () => {
    const { result, rerender } = drawnWith(first);
    const before = result.current!;
    rerender({ shown: first });
    expect(result.current).toBe(before);
    rerender({
      shown: {
        agents: [
          {
            agent: agent({ drawn: { status: "waiting", unread: undefined } }),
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
