// @vitest-environment jsdom

/**
 * The plan's diagram: its nodes and what each says, the lines, the counts over
 * it, and moving through it by the pointer and the keyboard.
 */

import { needs } from "../../model/needs.testKit";
import { anAgentId } from "../../model/ids.testKit";
import { gateId, taskId } from "../../model/orchestrationIds";
import { regrouped, tasksIn } from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
  type TaskWire,
} from "../../ipc/orchestratorBoard";
import { isPhoneCommand } from "../../model/phoneCommands";
import { NODE_WIDTH } from "./planGraph";
import { statusItems } from "../statusBar/registry";
import { stateOf, taskWire } from "./task.fixture";
import { LAYOUT_DIR, layOut, lacksLayout } from "../styles/layoutPage.testKit";
import { clockTime } from "../../model/clockTime";
import {
  BAR_PAGE,
  BOARD,
  NOW,
  barItem,
  motion,
  mount,
  moveOrchestratorTask,
  openFull,
  toGraph,
} from "./orchestratorBoard.testKit";
import { PLAN } from "./orchestratorPlan.testKit";
import { readSheet } from "../../../test/sheet";
import { THIS_MACHINE } from "../../model/machineId";

/** A press on the item in the bar. */
function pressBarItem(id: string): void {
  act(() => {
    barItem(id).press?.();
  });
}

describe("the グラフ tab", () => {
  it("puts the keys on the nodes awaiting an answer from the header's 回答待ち, one after another", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: { running: [], limit: 5, order: [1].map(taskId) },
      },
    });
    expect(barItem("orchestrator.answer")).toMatchObject({
      text: "回答待ち",
      count: 1,
    });
    pressBarItem("orchestrator.answer");
    const first = screen.getByRole("button", {
      name: /%1 本番マイグレーションの実行承認/u,
    });
    expect(first).toHaveFocus();
    // The only one: pressed again, the same node.
    pressBarItem("orchestrator.answer");
    expect(first).toHaveFocus();
    // A zero says so in its tooltip and goes nowhere.
    expect(barItem("orchestrator.processing").tooltip).toContain("いまはなし");
    pressBarItem("orchestrator.processing");
    expect(first).toHaveFocus();
  });

  /*
   * The pane laid out as a 400x300 scroll box, the counts bar over its top
   * 40px, and the node awaiting an answer 1000px down the diagram: off
   * screen below. Its middle comes to the middle of what the pane shows
   * under the bar at scrollTop 1030 - (40 + 300) / 2 = 860.
   */
  function paneOverAnswerBelow() {
    const box = (left: number, top: number, width: number, height: number) =>
      ({
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;
    const graph = () =>
      document.querySelector<HTMLElement>(".orchestrator-graph")!;
    const spies: { mockRestore: () => void }[] = [];
    spies.push(
      vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          if (this.classList.contains("orchestrator-graph"))
            return box(0, 0, 400, 300);
          if (this.classList.contains("orchestrator-summary"))
            return box(0, 0, 400, 40);
          if (
            this.classList.contains("orchestrator-node") &&
            this.getAttribute("data-state") === "answer"
          )
            return box(96, 1000 - graph().scrollTop, NODE_WIDTH, 60);
          return box(0, 0, 0, 0);
        }),
    );
    const sizes = {
      clientWidth: 400,
      clientHeight: 300,
      scrollWidth: 400,
      scrollHeight: 2000,
    };
    for (const [name, value] of Object.entries(sizes))
      spies.push(
        vi
          .spyOn(HTMLElement.prototype, name as keyof typeof sizes, "get")
          // Only the pane has a size; the rest are not laid out.
          .mockImplementation(function (this: HTMLElement) {
            return this.classList.contains("orchestrator-graph") ? value : 0;
          }),
      );
    // `requestAnimationFrame`, run by hand: `run` runs the frames due.
    const due = new Map<number, FrameRequestCallback>();
    let id = 0;
    const { requestAnimationFrame, cancelAnimationFrame } = window;
    window.requestAnimationFrame = (callback) => {
      id += 1;
      due.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (handle) => {
      due.delete(handle);
    };
    return {
      graph,
      pending: () => due.size,
      run: (now: number) => {
        const callbacks = [...due.values()];
        due.clear();
        for (const callback of callbacks) callback(now);
      },
      restore: () => {
        for (const spy of spies) spy.mockRestore();
        window.requestAnimationFrame = requestAnimationFrame;
        window.cancelAnimationFrame = cancelAnimationFrame;
      },
    };
  }

  const ended = (node: HTMLElement, animationName: string) => {
    const event = new Event("animationend", { bubbles: true });
    Object.assign(event, { animationName });
    node.dispatchEvent(event);
  };

  it("glides the diagram to the node a count goes to, then beats it once", () => {
    motion(false);
    const laid = paneOverAnswerBelow();
    try {
      mount({
        ...PLAN,
        plan: {
          ...PLAN.plan,
          run: { running: [], limit: 5, order: [1].map(taskId) },
        },
      });
      const node = screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      });
      pressBarItem("orchestrator.answer");
      // The keys at once; the scroll not yet: it glides.
      expect(node).toHaveFocus();
      expect(laid.graph().scrollTop).toBe(0);
      expect(node).not.toHaveAttribute("data-beat");
      laid.run(1000);
      laid.run(1100);
      const midway = laid.graph().scrollTop;
      expect(midway).toBeGreaterThan(0);
      // (The node's middle at the pane's: the counts take no band from it.)
      expect(midway).toBeLessThan(880);
      expect(node).not.toHaveAttribute("data-beat");
      // Landed exactly, and only then the beat.
      laid.run(2000);
      expect(laid.graph().scrollTop).toBe(880);
      expect(laid.pending()).toBe(0);
      expect(node).toHaveAttribute("data-beat");
      // The swell's end is not the beat's: the light's is.
      ended(node, "orchestrator-node-arrive");
      expect(node).toHaveAttribute("data-beat");
      ended(node, "orchestrator-node-arrive-light");
      expect(node).not.toHaveAttribute("data-beat");
    } finally {
      laid.restore();
    }
  });

  it("lets go of the glide when the person scrolls the diagram", () => {
    motion(false);
    const laid = paneOverAnswerBelow();
    try {
      mount({
        ...PLAN,
        plan: {
          ...PLAN.plan,
          run: { running: [], limit: 5, order: [1].map(taskId) },
        },
      });
      pressBarItem("orchestrator.answer");
      laid.run(1000);
      laid.run(1100);
      const midway = laid.graph().scrollTop;
      expect(midway).toBeGreaterThan(0);
      fireEvent.wheel(laid.graph());
      laid.run(2000);
      expect(laid.graph().scrollTop).toBe(midway);
    } finally {
      laid.restore();
    }
  });

  it("under Reduce Motion lands at once from the off-screen mark, and beats without a glide", () => {
    motion(true);
    const laid = paneOverAnswerBelow();
    try {
      mount({
        ...PLAN,
        plan: {
          ...PLAN.plan,
          run: { running: [], limit: 5, order: [1].map(taskId) },
        },
      });
      const node = screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      });
      fireEvent.click(
        screen.getByRole("button", { name: "↓ さらに 1 件が回答待ち" }),
      );
      expect(node).toHaveFocus();
      expect(laid.graph().scrollTop).toBe(880);
      expect(laid.pending()).toBe(0);
      expect(node).toHaveAttribute("data-beat");
      ended(node, "orchestrator-node-arrive-light");
      expect(node).not.toHaveAttribute("data-beat");
    } finally {
      laid.restore();
    }
  });

  it("beats under Reduce Motion with the edge and glow alone, never a swell", () => {
    const css = readSheet(join(__dirname, "orchestrator.css"));
    const beat = /\.orchestrator-node\[data-beat\] \{([^}]*)\}/u.exec(css)?.[1];
    expect(beat).toMatch(
      /orchestrator-node-arrive calc\(640ms \* var\(--motion-travel\)\)/u,
    );
    // The light is how the node is found, and moves nothing.
    expect(beat).toMatch(/orchestrator-node-arrive-light 1200ms /u);
  });

  it("groups the header's counts by whose move it is, from the tasks' states", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: {
          running: [taskId(2)],
          accepted: [taskId(5)],
          limit: 5,
          order: [1, 2, 3].map(taskId),
        },
      },
    });
    toGraph();
    const groups = statusItems(BAR_PAGE)
      .filter(
        (one) => one.id.startsWith("orchestrator.") && one.side === "left",
      )
      .map((one) =>
        one.count === undefined
          ? one.text
          : `${one.text ?? ""} ${String(one.count)}`,
      );
    // Whose move it is, and no more: what only waits (待機, 読込中, ゲート,
    // 放置) is not counted in the bar.
    expect(groups).toEqual([
      "回答待ち 1",
      // run_background's counts, globally: no task's own state says it waits.
      // What is queued beside is the tooltip's.
      "メンバー 1/5",
      "リーダー 1",
    ]);
    expect(groups.join(" ")).not.toMatch(/待機|読込中|ゲート|放置/u);
  });

  it("counts the leader's check queue: handlers of their cap, deliveries waiting", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: {
          running: [taskId(2)],
          limit: 5,
          order: [1, 2, 3].map(taskId),
          checks: { running: 1, limit: 3, waiting: 4 },
        },
      },
    });
    toGraph();
    // One item for the leader: its handlers of their cap; how many
    // deliveries wait is in the tooltip.
    expect(barItem("orchestrator.checking").text).toBe("リーダー 1/3");
    expect(barItem("orchestrator.checking").tooltip).toContain(
      "キュー待ち 4 件",
    );
    expect(barItem("orchestrator.checking").tooltip).not.toContain(
      "いまはなし",
    );
  });

  it("draws the plan: the roots on top, lines to what waits on them, each node's state, and nothing of a deadline", () => {
    mount(PLAN);
    toGraph();
    const node = (name: RegExp) => screen.getByRole("button", { name });
    expect(node(/%1 本番マイグレーションの実行承認: 回答待ち/u)).toBeVisible();
    expect(node(/%2 リトライ方針: 確認中/u)).toBeVisible();
    // Its state and no more: a deadline's risk is the leader's data, said
    // by no word, no attribute and no edge.
    const release = node(/%3 リリース: 待機/u);
    expect(release).toHaveTextContent("待機");
    expect(release).not.toHaveAttribute("data-risk");
    expect(release).not.toHaveAttribute("data-stalled");
    expect(release.getAttribute("aria-label")).not.toMatch(/間に合わない/u);
    expect(release.querySelector(".mac-flag")).toBeNull();
    // A gate is not a place to go: a group, saying who satisfies it.
    const gate = screen.getByRole("button", {
      name: /ゲート 1 #9 が変わったら: ゲート/u,
    });
    expect(gate).toHaveTextContent("担当: upstream maintainer");
    expect(gate.getAttribute("aria-label")).not.toMatch(/期限超過/u);
    expect(gate).not.toHaveTextContent(/予定|期限/u);
    expect(
      document.querySelectorAll(".orchestrator-graph-edges > path"),
    ).toHaveLength(2);
    // Done work is gone from it.
    expect(screen.queryByText("終わった件")).toBeNull();
  });

  it("names the workflow step a task is at, after its state on its node and under its title in the popover; nothing when it matches none", () => {
    const plan = (workflow: TaskWire["workflow"]): OrchestratorBoardWire => ({
      ...BOARD,
      tasks: regrouped(BOARD, {
        waiting: [
          taskWire({
            id: taskId(3),
            title: "リリース",
            state: "waiting",
            plan: { after: [] },
            ...(workflow === undefined ? {} : { workflow }),
          }),
        ],
      }),
    });
    const open = (board: OrchestratorBoardWire) => {
      mount(board);
      toGraph();
      fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
      return screen.getByRole("dialog", { name: /%3 リリース/u });
    };
    for (const workflow of [
      {
        project: "acme/1",
        reading: { kind: "matched", state: { name: "Review", when: [] } },
      },
      { project: "acme/1", reading: { kind: "unmatched" } },
      undefined,
    ] as const) {
      const popover = open(plan(workflow));
      const node = screen.getByRole("button", { name: /%3 リリース/u });
      const step =
        workflow?.reading.kind === "matched"
          ? workflow.reading.state.name
          : undefined;
      expect(popover).not.toHaveTextContent(/acme\/1/u);
      if (step === undefined) {
        expect(popover.querySelector(".orchestrator-task-step")).toBeNull();
        expect(node.querySelector(".orchestrator-node-step")).toBeNull();
      } else {
        expect(
          popover.querySelector(
            ".orchestrator-task-head .orchestrator-task-step",
          ),
        ).toHaveTextContent(`工程: ${step}`);
        const said = node.querySelector(".orchestrator-node-step");
        expect(said).toHaveTextContent(step);
        // After the state's word, on the head's one line.
        expect(
          said?.previousElementSibling?.classList.contains("mac-status"),
        ).toBe(true);
      }
      cleanup();
    }
  });

  it(
    "draws a task queued for a run slot apart from one that runs, light and dark, in DevHub's own Electron",
    { timeout: 90_000, ...needs(lacksLayout) },
    async () => {
      motion(true);
      const agent = (id: string, status: "working" | "idle") => ({
        agentId: id,
        name: `member ${id}`,
        profileId: "claude",
        machine: THIS_MACHINE,
        folder: "/w",
        sessions: [],
        startedAt: 0,
        workedAt: 0,
        seenAt: 0,
        live: true,
        status,
        resumable: false,
      });
      mount({
        ...BOARD,
        tasks: regrouped(BOARD, {
          moving: [
            taskWire({
              id: taskId(2),
              title: "ログインの 500 を直す",
              state: "processing",
              agents: [agent("a2", "working")] as never,
            }),
            taskWire({
              id: taskId(3),
              title: "CSV の出力を速くする",
              state: "processing",
              queued: true,
            }),
          ],
        }),
      });
      toGraph();
      const canvas = document
        .querySelector(".orchestrator-graph-canvas")!
        .cloneNode(true) as HTMLElement;
      fireEvent.click(screen.getByRole("button", { name: /^%3 CSV/u }));
      const popover = screen.getByRole("dialog").cloneNode(true) as HTMLElement;
      popover.removeAttribute("data-full");
      popover.setAttribute(
        "style",
        "position:relative;left:0;top:0;width:360px;margin-top:12px",
      );
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      openFull(screen.getByRole("button", { name: /^%3 CSV/u }));
      const head = document
        .querySelector(".orchestrator-reading-head")!
        .cloneNode(true) as HTMLElement;
      const at = (scheme: "light" | "dark") =>
        `<div class="orchestrator-board" data-measure data-shot="${scheme}" style="color-scheme:${scheme};background:var(--chrome);padding:12px;width:520px">${canvas.outerHTML}<div class="orchestrator-reading" style="position:relative;margin-top:12px">${head.outerHTML}</div>${popover.outerHTML}</div>`;
      const { samples, log } = await layOut(
        "queued-mark",
        [
          "shell/styles/tokens.css",
          "shell/styles/shell.css",
          "shell/agents/agentsPage.css",
          "shell/conversation/conversation.css",
          "shell/agents/orchestrator.css",
        ],
        [
          {
            name: "queued",
            variants: { light: at("light"), dark: at("dark") },
          },
        ],
        "2",
        join(LAYOUT_DIR, "queued-mark"),
      );
      expect(samples, log).toBeDefined();
    },
  );

  it("names a task's primary Agent on its node, and nobody where it has none", () => {
    motion(true);
    const agents = [
      { agentId: anAgentId("a1"), name: "実装", live: false, resumable: true },
      {
        agentId: anAgentId("a2"),
        name: "レビュー",
        live: false,
        resumable: true,
      },
    ];
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          taskWire({
            id: taskId(2),
            title: "主担当あり",
            primaryAgentId: anAgentId("a1"),
            agents,
          }),
          taskWire({ id: taskId(3), title: "主担当なし", agents }),
        ],
      }),
    });
    toGraph();
    const named = (name: RegExp) =>
      screen.getByRole("button", { name }).querySelector(".mac-place-chip-name")
        ?.textContent;
    expect(named(/主担当あり/u)).toBe("実装");
    expect(named(/主担当なし/u)).toBeUndefined();
  });

  it("shows no flag for a deadline's risk or a void gate: the node says its state alone", () => {
    const stalled = {
      ...tasksIn(PLAN, "waiting")[0]!,
      state: { kind: "processing" as const },
      plan: {
        ...tasksIn(PLAN, "waiting")[0]!.plan,
        risk: "late" as const,
        voidGates: [gateId(5)],
      },
    };
    mount({ ...PLAN, tasks: regrouped(PLAN, { waiting: [stalled] }) });
    toGraph();
    const node = screen.getByRole("button", { name: /%3 リリース/u });
    // Its state, never a place in a queue; deadlines and what is derived
    // from them are the leader's data, drawn nowhere.
    expect(node.querySelectorAll(".mac-flag")).toHaveLength(0);
    expect(node.querySelector(".mac-status")).toHaveTextContent(/^進行中$/u);
    expect(node).toHaveAccessibleName(/リリース: 進行中$/u);
    expect(node).not.toHaveAttribute("data-risk");
    expect(node).not.toHaveTextContent(/間に合わない|無効|\+\d/u);
  });

  it("never marks a task that runs Queued though words wait for its member; its popover has no instruction row", () => {
    const given = {
      ...tasksIn(PLAN, "waiting")[0]!,
      state: { kind: "processing" as const },
      instruction: [{ from: "person" as const, text: "リリースする", at: 1 }],
    };
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, { waiting: [], moving: [given] }),
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    // The words given are the member's to read: no row repeats them here,
    // and the state is the node's to say.
    expect(popover).not.toHaveTextContent(/指示リリースする|リリースする/u);
    expect(popover.querySelector(".orchestrator-popover-status")).toBeNull();
    const node = screen.getByRole("button", { name: /%3 リリース/u });
    expect(node.querySelector(".mac-status")).toHaveTextContent(/^進行中$/u);
    expect(node).not.toHaveAttribute("data-queued");
    expect(node.querySelector(".mac-flag")).toBeNull();
    expect(popover).not.toHaveTextContent(
      /Queued|キュー待ち|Waiting:|run slot|Pending/u,
    );
  });

  it.each([
    ["マスターが通知を止めた", { kind: "muted" }],
    ["ネットワーク待ち", { kind: "network" }],
  ] as const)(
    "says why a task waits wherever its state is: %s",
    (why, reason) => {
      const waits = taskWire({
        id: taskId(3),
        title: "止めてある",
        state: { kind: "waiting", on: reason },
      });
      mount({ ...PLAN, tasks: regrouped(PLAN, { waiting: [waits] }) });
      toGraph();
      const node = screen.getByRole("button", { name: /^%3 止めてある/u });
      expect(
        within(node).getByRole("img", { name: new RegExp(`: ${why}$`, "u") }),
      ).toBeInTheDocument();
      openFull(node);
      expect(
        document.querySelector("[data-state-why='waiting']"),
      ).toHaveTextContent(`待機: ${why}`);
    },
  );

  it.each([
    ["processing", "進行中", "いまは進行中です。"],
    ["checking", "確認中", "いまは確認中です。"],
    ["neglected", "放置", "いまは誰も作業していません。"],
    ["waiting", "待機", "先行するタスクやゲートを待っています。"],
  ] as const)(
    "says on a task's page its own state, and what before it is open beside it, whatever the state: %s",
    (state, word, note) => {
      const task = { ...tasksIn(PLAN, "waiting")[0]!, state: stateOf(state) };
      mount({
        ...PLAN,
        tasks: regrouped(PLAN, { waiting: [task] }),
      });
      toGraph();
      openFull(screen.getByRole("button", { name: /^%3 リリース/u }));
      const head = document.querySelector<HTMLElement>(
        ".orchestrator-task-state",
      )!;
      expect(head).toHaveTextContent(new RegExp(`^${word}`, "u"));
      expect(document.querySelector("[data-state-why='waiting']")).toBeNull();
      expect(
        document.querySelector("[data-state-why='neglected']")?.textContent ??
          "",
      ).toBe(state === "neglected" ? "次: 何をするか決める" : "");
      expect(
        document.querySelector(".orchestrator-task-wait"),
      ).toHaveTextContent(/^前が未了/u);
      expect(
        document.querySelector(".orchestrator-closed-note"),
      ).toHaveTextContent(note);
    },
  );

  it("marks a task with an act of DevHub's that failed beside its state, with when it is tried again: its node, its neighbours' lists; its page says why", () => {
    const next = Date.now() + 5 * 60_000;
    const at = clockTime(next, Date.now());
    const failing = taskWire({
      id: taskId(3),
      title: "片付かない",
      state: "waiting",
      retry: {
        act: "cleanup",
        reason: {
          message: "git worktree remove: Permission denied",
          shown: "worktree を消せない: 権限がありません",
        },
        tries: 2,
        since: next - 7 * 60_000,
        at: next - 60_000,
        next,
      },
      plan: {
        after: [
          {
            ref: "g1",
            kind: "gate",
            satisfied: false,
            short: "#9",
            words: "gate=1",
          },
        ],
      },
    });
    const fine = taskWire({
      id: taskId(2),
      title: "動いている",
      state: "processing",
    });
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, { waiting: [failing], moving: [fine] }),
    });
    toGraph();
    const nodeOf = (name: RegExp) => screen.getByRole("button", { name });
    const node = nodeOf(/^%3 片付かない/u);
    const flags = [...node.querySelectorAll(".mac-flag")];
    expect(flags.map((one) => one.textContent)).toEqual([`再試行 ${at}`]);
    expect(flags[0]).toHaveAttribute(
      "title",
      `後片付けが 2 回続けて失敗しました。${at} にまた試します: worktree を消せない: 権限がありません`,
    );
    expect(
      nodeOf(/^%2 動いている/u).querySelectorAll(".mac-flag"),
    ).toHaveLength(0);
    // A gate's list of what waits on it: marked there too.
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector('[data-move="t3"]')).toHaveTextContent(
      `再試行 ${at}`,
    );
    fireEvent.keyDown(popover, { key: "Escape" });
    // Its page: the whole line, the machine's own words in it.
    openFull(nodeOf(/^%3 片付かない/u));
    expect(document.querySelector('[data-retry="cleanup"]')).toHaveTextContent(
      `${at} にまた試します: worktree を消せない: 権限がありません`,
    );
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    openFull(nodeOf(/^%2 動いている/u));
    expect(document.querySelector("[data-retry]")).toBeNull();
  });

  it.each([
    { state: { kind: "waiting", on: { kind: "off" } } },
    { state: { kind: "answer" } },
  ] as const)(
    "of a leader turn the mode holds, says that it goes again once on, never a time: its mark, its page ($state.kind)",
    (shown) => {
      const at = Date.now();
      const held = taskWire({
        id: taskId(3),
        title: "伝わっていない",
        ...shown,
        retry: {
          act: "leader_turn",
          reason: { message: "silent", shown: "手を付けていない" },
          tries: 1,
          since: at,
          at,
          next: at + 5 * 60_000,
          held: true,
        },
      });
      mount({ ...PLAN, tasks: regrouped(PLAN, { waiting: [held] }) });
      toGraph();
      const node = screen.getByRole("button", { name: /^%3 伝わっていない/u });
      expect(
        [...node.querySelectorAll(".mac-flag")].map((one) => one.textContent),
      ).toEqual(["オンで再試行"]);
      openFull(node);
      const line = document.querySelector('[data-retry="leader_turn"]');
      expect(line).toHaveTextContent(
        "オンにすると、また伝えます: 手を付けていない。",
      );
      expect(line).not.toHaveTextContent(/\d\d:\d\d/u);
      expect(
        document
          .querySelector("[data-state-why='waiting']")
          ?.textContent?.trim(),
      ).toBe(shown.state.kind === "waiting" ? "待機: オフ" : undefined);
    },
  );

  it("marks a task 処理中 held for a run slot Queued beside its state — its node (its one flag), its neighbours' lists, its view — and one that runs not", () => {
    const running = taskWire({
      id: taskId(2),
      title: "動いている",
      state: "processing",
    });
    const queued = taskWire({
      id: taskId(3),
      title: "枠待ち",
      state: "processing",
      queued: true,
      plan: {
        after: [
          {
            ref: "g1",
            kind: "gate",
            satisfied: false,
            short: "#9",
            words: "gate=1",
          },
        ],
      },
    });
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, { waiting: [], moving: [running, queued] }),
    });
    toGraph();
    const nodeOf = (name: RegExp) => screen.getByRole("button", { name });
    const queuedNode = nodeOf(/^%3 枠待ち/u);
    const runningNode = nodeOf(/^%2 動いている/u);
    // The node: its state still In progress, said quietly, and the mark.
    expect(queuedNode).toHaveAttribute("data-state", "processing");
    expect(queuedNode).toHaveAttribute("data-queued", "true");
    expect(queuedNode.querySelector(".mac-status")).toHaveTextContent(
      /^進行中$/u,
    );
    // The one flag a node has.
    expect(
      [...queuedNode.querySelectorAll(".mac-flag")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["キュー待ち"]);
    expect(queuedNode).toHaveAccessibleName(/進行中、キュー待ち/u);
    expect(runningNode).not.toHaveAttribute("data-queued");
    expect(runningNode).not.toHaveTextContent(/Queued/u);
    expect(runningNode).toHaveAccessibleName(/動いている: 進行中$/u);
    // Its popover has no flags line: the node says it.
    fireEvent.click(queuedNode);
    let popover = screen.getByRole("dialog", { name: /%3 枠待ち/u });
    expect(popover.querySelector(".orchestrator-popover-flags")).toBeNull();
    expect(popover.querySelector(".orchestrator-popover-status")).toBeNull();
    fireEvent.click(runningNode);
    popover = screen.getByRole("dialog", { name: /%2 動いている/u });
    expect(popover).not.toHaveTextContent(/Queued|キュー待ち/u);
    // A gate's list of what waits on it: %3 marked there too.
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector('[data-move="t3"]')).toHaveTextContent(
      /枠待ち（%3） 進行中 キュー待ち/u,
    );
    fireEvent.keyDown(popover, { key: "Escape" });
    // Its view: the state as its node says it, quiet, and the flag beside it.
    openFull(nodeOf(/^%3 枠待ち/u));
    const head = document.querySelector(".orchestrator-task-state")!;
    expect(head).toHaveAttribute("data-queued", "true");
    // Still 進行中 in words; its mark is the held one, so nothing turns.
    expect(head.querySelector(".mac-status")).toHaveAttribute(
      "data-status",
      "held",
    );
    expect(head).toHaveTextContent(/進行中\s*キュー待ち/u);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    openFull(nodeOf(/^%2 動いている/u));
    expect(
      document.querySelector(".orchestrator-task-state"),
    ).not.toHaveTextContent(/キュー待ち/u);
  });

  it("draws every node at the one width the layout plans with", () => {
    mount(PLAN);
    toGraph();
    const nodes = [
      ...document.querySelectorAll<HTMLElement>(
        ".orchestrator-node, .orchestrator-node-slot",
      ),
    ];
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node.style.width).toBe(`${NODE_WIDTH}px`);
  });

  it("stacks the roots top to bottom in the plan order", () => {
    const run = { running: [], limit: 5 };
    const top = (order: number[]) => {
      mount({
        ...PLAN,
        plan: { ...PLAN.plan, run: { ...run, order: order.map(taskId) } },
      });
      toGraph();
      // A task's node is placed by the slot it shares with its pin.
      const y = (name: RegExp) =>
        parseFloat(
          screen
            .getByRole("button", { name })
            .closest<HTMLElement>(".orchestrator-node-slot")!.style.top,
        );
      const above = y(/%2 リトライ方針/u) < y(/%1 本番マイグレーション/u);
      cleanup();
      return above;
    };
    expect(top([2, 1, 3])).toBe(true);
    expect(top([1, 2, 3])).toBe(false);
  });

  it("moves a root by keyboard, while dependent tasks and gates keep their graph positions", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: { order: [1, 2, 3].map(taskId), running: [], limit: 5 },
      },
    });
    toGraph();
    const root = screen.getByRole("button", { name: /%2 リトライ方針/u });
    const dependent = screen.getByRole("button", { name: /%3 リリース/u });
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });

    fireEvent.keyDown(dependent, { altKey: true, key: "ArrowUp" });
    fireEvent.keyDown(gate, { altKey: true, key: "ArrowUp" });
    fireEvent.keyDown(root, { altKey: true, key: "ArrowDown" });
    expect(moveOrchestratorTask).not.toHaveBeenCalled();

    fireEvent.keyDown(root, { altKey: true, key: "ArrowUp" });
    expect(moveOrchestratorTask).toHaveBeenCalledExactlyOnceWith(2, 1, true);
    fireEvent.click(root);
    expect(root).toHaveAttribute("aria-expanded", "true");
  });

  it("draws out a node's lines in and out while it is pointed at or focused", () => {
    mount(PLAN);
    toGraph();
    const lines = () =>
      [...document.querySelectorAll(".orchestrator-graph-edges > path")].map(
        (one) => one.getAttribute("data-lit"),
      );
    expect(lines()).toEqual([null, null]);
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });
    // The keyboard reaches a gate as well as a task.
    fireEvent.focus(gate);
    expect(lines().sort()).toEqual(["false", "true"]);
    fireEvent.blur(gate);
    expect(lines()).toEqual([null, null]);
    fireEvent.mouseEnter(screen.getByRole("button", { name: /%3 リリース/u }));
    expect(lines()).toEqual(["true", "true"]);
    // Each line ends in an arrowhead, entering #3 at a point of its own.
    const ends = [
      ...document.querySelectorAll(".orchestrator-graph-edges > path"),
    ].map((one) => /(\S+)$/u.exec(one.getAttribute("d")!)![1]);
    expect(new Set(ends).size).toBe(2);
    expect(
      document
        .querySelector(".orchestrator-graph-edges > path")!
        .getAttribute("marker-end"),
    ).toBe("url(#orchestrator-graph-arrow)");
  });
});

describe("the plan's two rules for a node and its popover", () => {
  const popoverOf = (node: HTMLElement): HTMLElement => {
    fireEvent.click(node);
    return document.querySelector<HTMLElement>(".orchestrator-graph-popover")!;
  };
  const shut = (popover: HTMLElement) => {
    fireEvent.keyDown(popover, { key: "Escape" });
  };

  it("has exactly one composer in a popover, with a question and without one", () => {
    motion(true);
    mount(BOARD);
    toGraph();
    const asked = document.querySelector<HTMLElement>('[data-task-id="1"]')!;
    const plain = document.querySelector<HTMLElement>('[data-task-id="2"]')!;
    for (const node of [asked, plain]) {
      const popover = popoverOf(node);
      expect(
        popover.querySelectorAll("textarea"),
        node.dataset["taskId"],
      ).toHaveLength(1);
      shut(popover);
    }
  });

  it("says a deadline in no node and no popover: neither its day, its hour nor the time left", () => {
    motion(true);
    const first = tasksIn(BOARD, "moving")[0]!;
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          {
            ...first,
            plan: {
              ...first.plan,
              deadline: { at: NOW + 12 * 3_600_000, setAt: NOW, weight0: 1 },
              latestFinish: { at: NOW + 12 * 3_600_000, from: first.id },
            },
          },
        ],
      }),
    });
    toGraph();
    const node = document.querySelector<HTMLElement>(
      `[data-task-id="${String(first.id)}"]`,
    )!;
    const told =
      /締切|期限|デッドライン|あと\s*\d|\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}/u;
    expect(node.textContent).not.toMatch(told);
    const popover = popoverOf(node);
    expect(popover.textContent).not.toMatch(told);
    shut(popover);
  });
});

describe("the board with no open task", () => {
  it("is the empty state", () => {
    mount(EMPTY_BOARD);
    expect(
      screen.getByText("未完了のタスクはありません").closest(".mac-empty"),
    ).toHaveAttribute("role", "status");
    // The way to put something on it.
    expect(
      screen.getByRole("button", { name: "新しいリクエスト…" }),
    ).toBeTruthy();
  });

  it("offers no request on the phone, which has nowhere to write one", () => {
    mount(EMPTY_BOARD, [], undefined, isPhoneCommand);
    expect(screen.getByText("未完了のタスクはありません")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "新しいリクエスト…" }),
    ).toBeNull();
  });
});
