// @vitest-environment jsdom

/**
 * A task's popover over the diagram: what it says and in what order, and what
 * closes it.
 */

import { lessMotion } from "../motion.testKit";
import { anAgentId } from "../../model/ids.testKit";
import { needs } from "../../model/needs.testKit";
import { knownItem } from "../../model/github.testKit";
import { taskId } from "../../model/orchestrationIds";
import { itemIdentity } from "../../model/github";
import {
  regrouped,
  tasksIn,
  aPlanNodeWire,
  aTaskAgentWire,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  OrchestratorBoardWire,
  TaskAgentWire,
  TaskWire,
} from "../../ipc/orchestratorBoard";
import { askingTask, taskWire } from "./task.fixture";
import { LAYOUT_DIR, layOut, lacksLayout } from "../styles/layoutPage.testKit";
import {
  BOARD,
  LOCAL,
  answerEscalation,
  cardsOf,
  mount,
  mountScreen,
  mountWithModel,
  observers,
  openFull,
  openLink,
  resolveEscalationPaths,
  toGraph,
} from "./orchestratorBoard.testKit";
import { PLAN, richQuestion } from "./orchestratorPlan.testKit";
import { THIS_MACHINE } from "../../model/machineId";

describe("the グラフ tab", () => {
  it("opens any task node as a popover: its Issue and pull requests as item links in one line, no state of its own", () => {
    lessMotion();
    const dispatch = mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        moving: [
          taskWire({
            id: taskId(2),
            title: "リトライ方針",
            state: "checking",
            issue: knownItem("https://github.com/acme/app/issues/5", {
              title: "リトライを指数バックオフに",
              assignees: ["me"],
              boards: [{ ref: "acme/7", lane: "ほぼ完了" }],
            }),
            pulls: [
              knownItem("https://github.com/acme/app/pull/9", {
                title: "バックオフ",
              }),
            ],
            plan: {
              after: [],
              before: ["t3"],
            },
          }),
        ],
      }),
    });
    toGraph();
    dispatch.mockClear();
    const node = screen.getByRole("button", {
      name: /%2 リトライ方針: 確認中/u,
    });
    expect(node).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(node);
    // A navigation of its own, drawn: the diagram with this node's popover.
    expect(dispatch).toHaveBeenCalledWith({
      type: "show_orchestrator_view",
      view: { kind: "graph", popover: "t2" },
      reason: "explicit",
    });
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    // A popup at its tier, over every region drawn over the board
    // (`stacking.test.ts`).
    expect(screen.getByRole("dialog")).toHaveClass(
      "orchestrator-graph-popover",
    );
    // What is typed next is the instruction.
    expect(within(popover).getByRole("textbox")).toHaveFocus();
    // Its state is the node's to say: the popover's head is the task's
    // number, its title and its pin.
    expect(popover.querySelector(".orchestrator-popover-status")).toBeNull();
    expect(
      popover.querySelector(".orchestrator-task-head"),
    ).not.toHaveTextContent("確認中");
    expect(popover).not.toHaveTextContent("State");
    // Its Issue and its pull requests as item links in the one line of
    // places: no list, no label, no `dl`.
    expect(popover.querySelector("dl")).toBeNull();
    expect(within(popover).queryByRole("list", { name: "Issue" })).toBeNull();
    const items = [
      ...popover.querySelectorAll<HTMLAnchorElement>(
        ".orchestrator-popover-places .mac-item-link",
      ),
    ];
    expect(items.map((one) => one.getAttribute("href"))).toEqual([
      "https://github.com/acme/app/issues/5",
      "https://github.com/acme/app/pull/9",
    ]);
    expect(items[0]).toHaveTextContent("#5リトライを指数バックオフに");
    expect(items[1]).toHaveTextContent("#9バックオフ");
    fireEvent.click(items[0]!);
    // No Workspace of the task's (no agent, none of its repository open):
    // today's fallback.
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/app/issues/5",
      undefined,
    );
    // What waits on what is the diagram's to say.
    expect(popover).not.toHaveTextContent(/Before|After/u);
    // Escape closes it as Back does: the model is told to go up.
    dispatch.mockClear();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      type: "leave_orchestrator_view",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Keyboard-reachable: each task node is a button in the tab order.
    expect(node.tabIndex).toBe(0);
  });

  it("follows Back and Forward onto a popover, and off it", () => {
    lessMotion();
    const model = mountWithModel(PLAN);
    toGraph();
    model.move({ kind: "graph", popover: "g1" }, "forward", 7);
    expect(screen.getByRole("dialog", { name: /^ゲート 1 /u })).toBeVisible();
    model.move({ kind: "graph", popover: "t3" }, "forward", 8);
    expect(screen.getByRole("dialog", { name: /%3 リリース/u })).toBeVisible();
    model.move({ kind: "graph" }, "back", 6);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not list a task's predecessors or successors: the diagram's lines say them", () => {
    const waiting = tasksIn(PLAN, "waiting")[0]!;
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        waiting: [
          {
            ...waiting,
            plan: {
              ...waiting.plan,
              after: [
                { ...waiting.plan.after[0]!, title: "下準備" },
                {
                  ref: "t8",
                  kind: "task",
                  satisfied: true,
                  short: "%8 の後",
                  words: "%8",
                },
              ],
            },
          },
        ],
      }),
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(popover).not.toHaveTextContent("リトライ方針（%2）");
    expect(popover).not.toHaveTextContent("この後");
    expect(popover).not.toHaveTextContent("After");
    // The heading is the title, the id small beside it.
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "リリース",
    );
  });

  it("opens a node awaiting an answer as a popover over the diagram, answerable there; a link goes to the full view, and Back to the diagram", async () => {
    lessMotion();
    const dispatch = mount(PLAN);
    toGraph();
    dispatch.mockClear();
    const asking = screen.getByRole("button", {
      name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
    });
    // It ripples in step with the others: a delay on the page's clock.
    expect(asking).toHaveAttribute("data-state", "answer");
    expect(asking.style.getPropertyValue("--ripple-delay")).toMatch(
      /^-?\d+ms$/u,
    );
    fireEvent.click(asking);
    // A place of its own: the question over the diagram, the keys in it.
    expect(dispatch).toHaveBeenCalledWith({
      type: "show_orchestrator_view",
      view: { kind: "graph", popover: "t1" },
      reason: "explicit",
    });
    const popover = screen.getByRole("dialog", {
      name: /%1 本番マイグレーション/u,
    });
    expect(asking).toHaveAttribute("aria-expanded", "true");
    expect(popover).toHaveTextContent("推奨");
    // No reversible mark either way: an escalation has no such flag.
    expect(popover).not.toHaveTextContent(/reversible/u);
    // The whole body, by the full view's renderer: every section, its code.
    const body = within(popover).getByLabelText("!1 の本文");
    expect(body).toHaveTextContent("背景");
    expect(body).toHaveTextContent("列を追加します。");
    expect(body.querySelector("code")?.textContent).toContain(
      "ALTER TABLE t ADD c int;",
    );
    // The answer is pinned under the scrolled body, not in it.
    const answer = within(popover).getByRole("textbox", {
      name: "!1 への回答",
    });
    expect(answer).toBeVisible();
    expect(body.contains(answer)).toBe(false);
    // The keys are in the answer's field, and scroll what is read while
    // nothing is written there.
    expect(answer).toHaveFocus();
    expect(body.tabIndex).toBe(0);
    popover.scrollTop = 0;
    fireEvent.keyDown(answer, { key: "ArrowDown" });
    expect(popover.scrollTop).toBe(40);
    fireEvent.change(answer, { target: { value: "はい" } });
    expect(fireEvent.keyDown(answer, { key: "ArrowDown" })).toBe(true);
    expect(popover.scrollTop).toBe(40);
    fireEvent.change(answer, { target: { value: "" } });
    // The node again closes it; Escape does too, and gives the node the keys.
    fireEvent.click(asking);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(asking);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asking).toHaveFocus();
    // A click outside closes it.
    fireEvent.click(asking);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A link to it: the full view, Back named for the diagram.
    openFull(asking);
    const back = screen.getByRole("button", { name: "グラフ に戻る" });
    expect(back).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(back);
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("shows a task whole from the button at its details' top right, the same head on its page without it", () => {
    lessMotion();
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^%1 /u }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "全体を表示" }));
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const head = page.querySelector<HTMLElement>(".orchestrator-task-head")!;
    // The number at the left as on the node, the title, the pin at the
    // right; nothing shows it whole again, and no word tells of neglect.
    expect(head.firstElementChild).toHaveTextContent(/^%1$/u);
    expect(within(head).getByRole("heading", { level: 2 })).toBeVisible();
    expect(
      [...head.lastElementChild!.querySelectorAll("button")].map((one) =>
        one.getAttribute("aria-label"),
      ),
    ).toEqual(["ピン留め"]);
    expect(page).not.toHaveTextContent(/△|要対応/u);
    // Back up is to the details it was shown from, and the keys are in them.
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(screen.getByRole("dialog")).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  it("does not say what a question was raised in, in its popover or its view", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        answer: [
          {
            ...asking,
            escalations: asking.escalations.map((one) => ({
              ...one,
              cause: {
                kinds: ["gate.check"],
                words: "gate.check (gate 5 「Bob の承認」)",
                fork: "fork-12",
              },
            })),
          },
        ],
      }),
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Filed because");
  });

  it("says nothing of who raised a question in its popover, and nothing of a cause it does not know", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    const popover = (origin: "member" | "leader" | "devhub") => {
      cleanup();
      mount({
        ...PLAN,
        tasks: regrouped(PLAN, {
          answer: [
            {
              ...asking,
              escalations: asking.escalations.map((one) => {
                const { cause: _cause, agentId: _agentId, ...rest } = one;
                void _cause;
                void _agentId;
                return { ...rest, origin };
              }),
            },
          ],
        }),
      });
      toGraph();
      fireEvent.click(
        screen.getByRole("button", {
          name: /%1 本番マイグレーションの実行承認/u,
        }),
      );
      return screen.getByRole("dialog");
    };
    // Who raised it is the leader's data: no 起票者 row, whoever it was.
    for (const origin of ["member", "leader", "devhub"] as const) {
      const shown = popover(origin);
      expect(shown).not.toHaveTextContent("起票者");
      expect(shown.querySelector("dl")).toBeNull();
      expect(shown).not.toHaveTextContent("Filed because");
      expect(shown).not.toHaveTextContent("unknown");
      // The question itself is there to answer.
      expect(within(shown).getByLabelText("!1 の本文")).toBeVisible();
    }
  });

  it("names DevHub's escalation by the condition it was raised on, its kind once", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        answer: [
          {
            ...asking,
            escalations: asking.escalations.map((one) => ({
              ...one,
              origin: "devhub" as const,
              kind: "question" as const,
              subject: "devhub_bug card_read acme/app#5 not-found",
            })),
          },
        ],
      }),
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const cause = screen
      .getByRole("dialog")
      .querySelector(".orchestrator-cause");
    // The ledger's own words are the tooltip's, not the person's line.
    expect(cause).toHaveTextContent(/^DevHub が起票$/u);
    expect(cause).toHaveAttribute(
      "title",
      "devhub_bug card_read acme/app#5 not-found",
    );
  });

  it.each([
    ["popover", true],
    ["popover", false],
    ["page", true],
    ["page", false],
  ] as const)(
    "says on an approval, in its %s, that its pull request was updated after it was asked, with the way to it (updated: %s)",
    (place, moved) => {
      lessMotion();
      const asking = tasksIn(PLAN, "answer")[0]!;
      const url = "https://github.com/acme/app/pull/12";
      mount({
        ...PLAN,
        tasks: regrouped(PLAN, {
          answer: [
            {
              ...asking,
              escalations: asking.escalations.map((one) => ({
                ...one,
                kind: "approval" as const,
                ...(moved ? { pullMoved: url } : {}),
              })),
            },
          ],
        }),
      });
      const node = screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      });
      if (place === "page") openFull(node);
      else fireEvent.click(node);
      const lines = document.querySelectorAll<HTMLElement>(
        '[data-cause="pull-moved"]',
      );
      expect(lines).toHaveLength(moved ? 1 : 0);
      if (!moved) return;
      expect(lines[0]).toHaveTextContent(
        /^質問のあとに PR が更新されています/u,
      );
      expect(within(lines[0]!).getByRole("link")).toHaveAttribute("href", url);
    },
  );

  it("names the task's actions by their buttons alone, and a link chip once", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    const url = "https://github.com/acme/payments/issues/412";
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        answer: [
          {
            ...asking,
            escalations: asking.escalations.map((one) => ({
              ...one,
              links: [url],
              linkLabels: { [url]: "Issue #412" },
            })),
          },
        ],
      }),
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const dialog = screen.getByRole("dialog");
    // The pin is the head's mark, as on the board's cards: no actions row,
    // and the instruction is no button, but the foot's composer.
    expect(
      within(dialog).queryByRole("group", { name: /^Task %1 actions$/u }),
    ).toBeNull();
    const title = dialog.querySelector<HTMLElement>(".orchestrator-task-head")!;
    expect(
      within(title).getByRole("button", { name: /^ピン留め/u }),
    ).toHaveClass("orchestrator-popover-pin");
    // The number at the left, the pin and the button that shows the task
    // whole at the right: the head's first and last.
    expect(title.firstElementChild).toHaveTextContent(/^%1$/u);
    expect(
      [...title.lastElementChild!.querySelectorAll("button")].map((one) =>
        one.getAttribute("aria-label"),
      ),
    ).toEqual(["ピン留め", "全体を表示"]);
    expect(
      within(dialog).queryByRole("button", { name: /Instruct/u }),
    ).toBeNull();
    expect(dialog).not.toHaveTextContent(/Pin/u);
    // A plain link of the question's: a link in the accent, named once.
    const chips = [...dialog.querySelectorAll("a.orchestrator-link")];
    expect(
      chips.filter((one) => one.textContent?.includes("412")),
    ).toHaveLength(1);
    const chip = chips.find((one) => one.textContent?.includes("412"));
    expect(chip).toHaveTextContent(/^Issue #412$/u);
    expect(chip).toHaveAttribute("title", `Issue payments#412 — ${url}`);
  });

  it("reads a question's popover as the task's, its escalation below: head, the one line of places and items, then the escalation — each fact once, nothing scrolled apart", () => {
    lessMotion();
    mount(richQuestion(), [
      {
        id: "w-pay",
        label: "payments",
        root: "/w/payments",
        location: LOCAL,
        agents: [{ id: "a1" }],
      },
    ]);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const popover = screen.getByRole("dialog");
    // No toggle, and no box scrolled inside it: the popover scrolls as one.
    expect(popover.querySelector("details")).toBeNull();
    expect(popover.querySelector(".orchestrator-popover-scroll")).toBeNull();
    // The task's screen, then its escalation.
    const head = popover.querySelector<HTMLElement>(".orchestrator-task-head")!;
    const facts = within(popover).getByRole("region", { name: "タスク %1" });
    const escalation = within(popover).getByRole("region", { name: /^!1 / });
    const body = within(escalation).getByLabelText("!1 の本文");
    // The answer is the popover's foot, after the escalation it answers.
    const answer = within(popover).getByRole("textbox", {
      name: "!1 への回答",
    });
    const order = [head, facts, escalation];
    for (const [at, one] of order.slice(1).entries())
      expect(
        order[at]!.compareDocumentPosition(one) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    // The head: the task's number, as on its node, first; no kind word,
    // no Step, no state, no flags. The escalation says its own number.
    expect(head).toHaveTextContent("本番マイグレーション");
    expect(head.querySelector(".orchestrator-node-id")).toHaveTextContent(
      /^%1$/u,
    );
    expect(popover).not.toHaveTextContent(/ステップ|見積もり/u);
    // Its workflow's step, once, under its title; its Issue's assignees
    // after the Issue's title (none: said so).
    expect(popover.textContent.match(/Review/gu)).toHaveLength(1);
    expect(
      popover.querySelector(".mac-item-link .orchestrator-item-assignees"),
    ).toHaveTextContent("未割り当て");
    expect(popover.querySelector(".orchestrator-popover-flags")).toBeNull();
    expect(popover).not.toHaveTextContent("Proceed");
    // The one line: the Agent and its Workspace as place chips, the Issue
    // and the pull requests as item links. No `dl`, no label, no age.
    expect(facts).toHaveClass("orchestrator-popover-places");
    expect(popover.querySelector("dl")).toBeNull();
    expect(facts).not.toHaveTextContent(/エスカレーション|起票者|開始|期限/u);
    expect(
      [...facts.children].map((one) =>
        one.classList.contains("mac-item-link")
          ? one.getAttribute("href")
          : one.textContent,
      ),
    ).toEqual([
      expect.stringMatching(/payments-migration/u),
      "payments",
      "https://github.com/acme/app/issues/5",
      "https://github.com/acme/app/pull/11",
      "https://github.com/acme/app/pull/12",
      "https://github.com/acme/app/pull/13",
    ]);
    expect(
      body.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Each fact once: the agent's pill, the Issue.
    expect(
      within(popover).getAllByRole("link", { name: /payments-migration/u }),
    ).toHaveLength(1);
    expect(namingIssue5(popover)).toHaveLength(1);
    // What is typed next is the answer.
    expect(answer).toHaveFocus();
  });

  /** The question popover of `task` (its first answer task changed). */
  function issuePopover(change: (task: TaskWire) => TaskWire): HTMLElement {
    const board = richQuestion();
    mount({
      ...board,
      tasks: regrouped(board, {
        answer: [change(tasksIn(board, "answer")[0]!)],
      }),
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    return screen.getByRole("dialog");
  }

  /**
   * Everything pressed in `popover` that names acme/app#5, whatever its
   * words: an item link by where it goes, a button by its title or words.
   */
  function namingIssue5(popover: HTMLElement): HTMLElement[] {
    return [...popover.querySelectorAll<HTMLElement>("a[href], button")].filter(
      (one) =>
        itemIdentity(one.getAttribute("href") ?? one.title) ===
          "github.com/acme/app#5" || /app#5\b/iu.test(one.textContent ?? ""),
    );
  }

  it("shows the Issue once when the escalation links it under another URL: case, a comment's anchor, a trailing slash, http, /pull/", () => {
    for (const form of [
      "https://github.com/Acme/App/issues/5",
      "https://github.com/acme/app/issues/5#issuecomment-123",
      "https://github.com/acme/app/issues/5/",
      "http://www.github.com/acme/app/issues/5",
      "https://github.com/acme/app/pull/5",
    ]) {
      const popover = issuePopover((task) => ({
        ...task,
        escalations: task.escalations.map((one) => ({
          ...one,
          links: [form, "https://example.com/runbook"],
        })),
      }));
      expect(namingIssue5(popover), form).toHaveLength(1);
      cleanup();
    }
  });

  it("shows the Issue once when a gate before the task names it", () => {
    const popover = issuePopover((task) => ({
      ...task,
      plan: {
        ...task.plan,
        after: [
          aPlanNodeWire({
            ref: "g9",
            kind: "gate",
            short: "#5 が閉じたら",
            words: "#5 が閉じたら",
            title: "#5 が閉じたら",
            urls: ["https://github.com/acme/app/issues/5"],
          }),
        ],
      },
    }));
    expect(namingIssue5(popover)).toHaveLength(1);
  });

  it("shows a task's Issue once in its own popover too", () => {
    lessMotion();
    const board = richQuestion();
    const task = tasksIn(board, "answer")[0]!;
    mount({
      ...board,
      tasks: regrouped(board, { answer: [{ ...task, escalations: [] }] }),
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", { name: /%1 本番マイグレーション/u }),
    );
    const popover = screen.getByRole("dialog");
    expect(namingIssue5(popover)).toHaveLength(1);
  });

  it(
    "lays a question's popover out as one column that scrolls as one, in DevHub's own Electron",
    { timeout: 90_000, ...needs(lacksLayout) },
    async () => {
      lessMotion();
      mount(richQuestion());
      toGraph();
      fireEvent.click(
        screen.getByRole("button", {
          name: /%1 本番マイグレーションの実行承認/u,
        }),
      );
      const popover = screen.getByRole("dialog").cloneNode(true) as HTMLElement;
      popover.removeAttribute("data-full");
      popover.setAttribute("data-measure", "");
      const at = (width: number, height: number, shot: string) => {
        popover.setAttribute(
          "style",
          `left:0;top:0;width:${String(width)}px;max-height:${String(height)}px`,
        );
        popover.setAttribute("data-shot", shot);
        return `<div class="orchestrator-board" style="position:relative;height:${String(height + 20)}px">${popover.outerHTML}</div>`;
      };
      const { samples, log } = await layOut(
        "question-popover",
        [
          "shell/styles/tokens.css",
          "shell/styles/shell.css",
          "shell/agents/agentsPage.css",
          "shell/conversation/conversation.css",
          "shell/agents/orchestrator.css",
        ],
        [
          {
            name: "question",
            variants: {
              roomy: at(600, 440, "roomy"),
              small: at(320, 260, "small"),
            },
          },
        ],
        "1",
        join(LAYOUT_DIR, "question-popover"),
      );
      expect(samples, log).toBeDefined();
      for (const variant of Object.values(samples![0]!.variants)) {
        // The popover itself scrolls (its question is longer than it)...
        expect(variant.clipped).toBe(true);
        // ...and nothing in it scrolls apart from it.
        expect(variant.innerScrollers).toEqual([]);
      }
    },
  );

  it(
    "wraps a question's snippets at the pane's edge, in DevHub's own Electron",
    { timeout: 90_000, ...needs(lacksLayout) },
    async () => {
      // The person: 「エスカレや回答にあるスニペットを右端で折り返すように
      // したい」 — a long line in a code block, and a
      // long inline code, are read in place, not scrolled sideways to.
      lessMotion();
      const board = richQuestion();
      const asking = tasksIn(board, "answer")[0]!;
      const long = "x".repeat(40);
      mount({
        ...board,
        tasks: regrouped(board, {
          answer: [
            {
              ...asking,
              escalations: asking.escalations.map((one) => ({
                ...one,
                question: {
                  ...one.question,
                  markdown: [
                    `この \`/var/lib/devhub/${long}/${long}/settings.json\` を見る。`,
                    "```sh",
                    `devhub run --config /var/lib/devhub/${long}/${long}/settings.json --verbose`,
                    "```",
                  ].join("\n"),
                },
              })),
            },
          ],
        }),
      });
      toGraph();
      fireEvent.click(
        screen.getByRole("button", {
          name: /%1 本番マイグレーションの実行承認/u,
        }),
      );
      const popover = screen.getByRole("dialog");
      const at = (measure: string) => {
        const copy = popover.cloneNode(true) as HTMLElement;
        copy.removeAttribute("data-full");
        copy.setAttribute("style", "left:0;top:0;width:320px;max-height:600px");
        copy.setAttribute("data-shot", measure);
        copy
          .querySelector(`.orchestrator-entry-body ${measure}`)!
          .setAttribute("data-measure", "");
        return `<div class="orchestrator-board" style="position:relative;height:620px">${copy.outerHTML}</div>`;
      };
      const { samples, log } = await layOut(
        "question-snippets",
        [
          "shell/styles/tokens.css",
          "shell/styles/shell.css",
          "shell/agents/agentsPage.css",
          "shell/conversation/conversation.css",
          "shell/agents/orchestrator.css",
        ],
        [
          {
            name: "snippets",
            variants: { block: at("pre"), inline: at("p") },
          },
        ],
        "1",
        join(LAYOUT_DIR, "question-snippets"),
      );
      expect(samples, log).toBeDefined();
      const { block, inline } = samples![0]!.variants;
      // Each keeps to its width: nothing past the right edge to scroll to
      // but the space a wrapped line ends on, which hangs there (`pre-wrap`).
      // Unwrapped, the block's line is three times as wide.
      const space = 16;
      expect(block!.width).toBeLessThan(320);
      expect(block!.scrollWidth).toBeLessThanOrEqual(block!.width + space);
      expect(inline!.width).toBeLessThan(320);
      expect(inline!.scrollWidth).toBeLessThanOrEqual(inline!.width + space);
    },
  );

  it("reads a task's popover as the same family: head, then its one line of places; a task with nothing to place has no line", () => {
    lessMotion();
    const issue = knownItem("https://github.com/acme/app/issues/5", {
      title: "リトライを指数バックオフに",
    });
    mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        moving: [{ ...tasksIn(PLAN, "moving")[0]!, issue } as TaskWire],
      }),
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    let popover = screen.getByRole("dialog");
    const head = popover.querySelector(".orchestrator-task-head")!;
    const facts = within(popover).getByRole("region", { name: "タスク %2" });
    expect(
      head.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(facts.querySelector("dl")).toBeNull();
    // No toggle, and no box scrolled inside it.
    expect(popover.querySelector("details")).toBeNull();
    expect(popover.querySelector(".orchestrator-popover-scroll")).toBeNull();
    // What is absent is not there: no empty line for a task with no
    // Workspace, Agent, Issue or pull request.
    cleanup();
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    popover = screen.getByRole("dialog");
    expect(popover.querySelector(".orchestrator-popover-places")).toBeNull();
  });

  it("answers from the popover, which closes once the answer went", async () => {
    lessMotion();
    mount(PLAN);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const popover = screen.getByRole("dialog");
    fireEvent.click(
      within(popover).getByRole("button", { name: /^実行する/u }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(answerEscalation).toHaveBeenCalled();
  });
});

describe("a popover while the board keeps updating", () => {
  const AGENT: TaskAgentWire = aTaskAgentWire({
    agentId: anAgentId("a1"),
    name: "payments",
    live: true,
    machine: THIS_MACHINE,
    folder: "/w/payments",
  }) as TaskAgentWire;
  const WORKSPACES = [
    {
      id: "w-pay",
      root: "/w/payments",
      location: { kind: "local" },
      agents: [{ id: "a1" }],
    },
  ];
  const task = (links: readonly string[]) =>
    taskWire({
      id: taskId(2),
      title: "リトライ方針",
      state: "processing",
      agents: [AGENT],
      ...cardsOf(links),
    });
  const board = (
    revision: number,
    links: readonly string[] = ["https://github.com/acme/app/issues/5"],
  ): OrchestratorBoardWire => ({
    ...BOARD,
    revision,
    tasks: [
      task(links),
      taskWire({
        id: taskId(7),
        title: `別の作業 ${String(revision)}`,
        state: "waiting",
      }),
    ],
  });

  it("keeps its links as they are — the same nodes, never plain text — while updates that do not touch its task arrive", async () => {
    const screenView = mountScreen(board(1), WORKSPACES);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    const chip = popover.querySelector(
      '[title="https://github.com/acme/app/issues/5"]',
    );
    expect(chip).not.toBeNull();
    const asked = resolveEscalationPaths.mock.calls.length;
    for (let revision = 2; revision <= 6; revision += 1) {
      screenView.back(board(revision));
      // Synchronously after the update, and after anything it set going.
      expect(
        popover.querySelector('[title="https://github.com/acme/app/issues/5"]'),
      ).toBe(chip);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        popover.querySelector('[title="https://github.com/acme/app/issues/5"]'),
      ).toBe(chip);
    }
    // Nothing was asked again: the answers are the ones it had.
    expect(resolveEscalationPaths.mock.calls.length).toBe(asked);
  });

  it("changes only what changed when the update is its task's: a link added, the others the same nodes", async () => {
    const screenView = mountScreen(board(1), WORKSPACES);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    const chip = popover.querySelector(
      '[title="https://github.com/acme/app/issues/5"]',
    );
    expect(chip).not.toBeNull();
    screenView.back(
      board(2, [
        "https://github.com/acme/app/issues/5",
        "https://github.com/acme/app/pull/9",
      ]),
    );
    expect(
      popover.querySelector('[title="https://github.com/acme/app/pull/9"]'),
    ).not.toBeNull();
    expect(
      popover.querySelector('[title="https://github.com/acme/app/issues/5"]'),
    ).toBe(chip);
  });
});

describe("a node's popover when its page was away", () => {
  it("is placed again, not left a sliver, once the pane has its size back", () => {
    lessMotion();
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, { answer: [askingTask(taskId(9), {})] }),
      },
      [],
    );
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    const rect = (width: number, height: number) =>
      vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: width,
        bottom: height,
        width,
        height,
        toJSON: () => ({}),
      });
    // The page is away: the pane has no size when the popover is placed.
    rect(0, 0);
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(popover).not.toBeNull();
    // Back: the pane is whole, and tells so.
    rect(1000, 700);
    observers.resized(pane);
    // Placed in what the pane shows now: its height, not the 160px floor a
    // pane with no size left it at.
    expect(popover.style.maxHeight).toBe("684px");
    expect(popover.style.width).toBe("600px");
  });

  it("is placed again when what it holds grows: its foot stays inside the pane", () => {
    lessMotion();
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, { answer: [askingTask(taskId(9), {})] }),
      },
      [],
    );
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(observers.watches(popover)).toBe(true);
    // The question's text is drawn after it opened: the popover is as tall
    // as the pane lets it be.
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      observers.resized(popover);
    });
    const top = Number.parseFloat(popover.style.top);
    const maxHeight = Number.parseFloat(popover.style.maxHeight);
    expect(maxHeight).toBe(284);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + maxHeight).toBeLessThanOrEqual(292);
  });

  it("has a close of its own only while it leaves no diagram beside it to press", () => {
    lessMotion();
    mount(
      {
        ...BOARD,
        tasks: regrouped(BOARD, { answer: [askingTask(taskId(9), {})] }),
      },
      [],
    );
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 240,
      bottom: 600,
      width: 240,
      height: 600,
      toJSON: () => ({}),
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    // As wide as the pane but lower than it: the diagram under it closes it.
    expect(screen.queryByRole("button", { name: "詳細を閉じる" })).toBeNull();
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      observers.resized(popover);
    });
    fireEvent.click(screen.getByRole("button", { name: "詳細を閉じる" }));
    expect(document.querySelector(".orchestrator-graph-popover")).toBeNull();
  });
});
