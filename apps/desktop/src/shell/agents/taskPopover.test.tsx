// @vitest-environment jsdom

import { lessMotion } from "../motion.testKit";
import {
  anAgentId,
  aNode,
  aTaskId,
  aMarkedNode,
} from "../../model/ids.testKit";
import { needs } from "../../model/needs.testKit";
import { knownItem } from "../../model/github.testKit";
import { linkId } from "../../model/github";
import {
  withQuestions,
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
  answerEscalation,
  cardsOf,
  mount,
  mountScreen,
  mountWithModel,
  observers,
  openFull,
  openLink,
  resolveEscalationPaths,
  gateButton,
  openPopover,
} from "./orchestratorBoard.testKit";
import { PLAN, richQuestion } from "./orchestratorPlan.testKit";
import { THIS_MACHINE } from "../../model/machineId";
import { mediaWhere } from "../media.testKit";
import { openAt } from "../../ipc/appShell.testKit";

describe("the グラフ tab", () => {
  it("opens any task node as a popover: its Issue and pull requests as item links in one line, no state of its own", () => {
    lessMotion();
    const dispatch = mount({
      ...PLAN,
      tasks: regrouped(PLAN, {
        moving: [
          taskWire({
            id: aTaskId(2),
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
              before: [aMarkedNode("t3")],
            },
          }),
        ],
      }),
    });
    dispatch.mockClear();
    const node = screen.getByRole("button", {
      name: /%2 リトライ方針: 確認中/u,
    });
    expect(node).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(node);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "show_orchestrator_view",
      view: { kind: "graph", popover: aNode("t2") },
      reason: "explicit",
    });
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    expect(screen.getByRole("dialog")).toHaveClass(
      "orchestrator-graph-popover",
    );
    expect(within(popover).getByRole("textbox")).toHaveFocus();
    expect(popover.querySelector(".orchestrator-popover-status")).toBeNull();
    expect(
      popover.querySelector(".orchestrator-task-head"),
    ).not.toHaveTextContent("確認中");
    expect(popover).not.toHaveTextContent("State");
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
    // No agent of it, and none of its repository's Workspaces open.
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/app/issues/5",
      undefined,
    );
    expect(popover).not.toHaveTextContent(/Before|After/u);
    dispatch.mockClear();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      kind: "leave_orchestrator_view",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(node.tabIndex).toBe(0);
  });

  it("follows Back and Forward onto a popover, and off it", () => {
    lessMotion();
    const model = mountWithModel(PLAN);
    model.move({ kind: "graph", popover: aNode("g1") }, "forward", 7);
    expect(screen.getByRole("dialog", { name: /^ゲート 1 /u })).toBeVisible();
    model.move({ kind: "graph", popover: aNode("t3") }, "forward", 8);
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
                  ...aMarkedNode("t8"),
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
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(popover).not.toHaveTextContent("リトライ方針（%2）");
    expect(popover).not.toHaveTextContent("この後");
    expect(popover).not.toHaveTextContent("After");
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "リリース",
    );
  });

  it("gives the keys of a page opened to be read to what is read on a touch screen, whose keyboard would cover it", () => {
    mount(PLAN);
    const original = window.matchMedia;
    window.matchMedia = mediaWhere((query) => query === "(pointer: coarse)");
    try {
      const asking = gateButton("回答待ち");
      openFull(asking);
      expect(document.querySelector(".orchestrator-thread")).toHaveFocus();
    } finally {
      window.matchMedia = original;
    }
  });

  it("opens a node awaiting an answer as a popover over the diagram, answerable there; a link goes to the full view, and Back to the diagram", async () => {
    lessMotion();
    const dispatch = mount(PLAN);
    dispatch.mockClear();
    const asking = gateButton("回答待ち");
    // In step with the others: a delay on the page's clock.
    expect(asking).toHaveAttribute("data-state", "answer");
    expect(asking.style.getPropertyValue("--ripple-delay")).toMatch(
      /^-?\d+ms$/u,
    );
    fireEvent.click(asking);
    expect(dispatch).toHaveBeenCalledWith({
      kind: "show_orchestrator_view",
      view: { kind: "graph", popover: aNode("t1") },
      reason: "explicit",
    });
    const popover = screen.getByRole("dialog", {
      name: /%1 本番マイグレーション/u,
    });
    expect(asking).toHaveAttribute("aria-expanded", "true");
    expect(popover).toHaveTextContent("推奨");
    expect(popover).not.toHaveTextContent(/reversible/u);
    const body = within(popover).getByLabelText("!1 の本文");
    expect(body).toHaveTextContent("背景");
    expect(body).toHaveTextContent("列を追加します。");
    expect(body.querySelector("code")?.textContent).toContain(
      "ALTER TABLE t ADD c int;",
    );
    const answer = within(popover).getByRole("textbox", {
      name: "!1 への回答",
    });
    expect(answer).toBeVisible();
    expect(body.contains(answer)).toBe(false);
    expect(answer).toHaveFocus();
    expect(body.tabIndex).toBe(0);
    popover.scrollTop = 0;
    fireEvent.keyDown(answer, { key: "ArrowDown" });
    expect(popover.scrollTop).toBe(40);
    fireEvent.change(answer, { target: { value: "はい" } });
    expect(fireEvent.keyDown(answer, { key: "ArrowDown" })).toBe(true);
    expect(popover.scrollTop).toBe(40);
    Object.defineProperty(popover, "clientHeight", { value: 400 });
    expect(fireEvent.keyDown(answer, { key: "PageDown" })).toBe(false);
    expect(popover.scrollTop).toBe(390);
    fireEvent.change(answer, { target: { value: "" } });
    fireEvent.click(asking);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(asking);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asking).toHaveFocus();
    fireEvent.click(asking);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    openFull(asking);
    const back = screen.getByRole("button", { name: "グラフ に戻る" });
    expect(back).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(back);
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("shows a task whole from the button at its details' top right, the same head on its page without it", () => {
    lessMotion();
    mount(PLAN);
    fireEvent.click(screen.getByRole("button", { name: /^%1 /u }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "全体を表示" }));
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const head = page.querySelector<HTMLElement>(".orchestrator-task-head")!;
    expect(head.firstElementChild).toHaveTextContent(/^%1$/u);
    expect(within(head).getByRole("heading", { level: 2 })).toBeVisible();
    expect(
      [...head.lastElementChild!.querySelectorAll("button")].map((one) =>
        one.getAttribute("aria-label"),
      ),
    ).toEqual(["ピン留め"]);
    expect(page).not.toHaveTextContent(/△|要対応/u);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(screen.getByRole("dialog")).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  it("does not say what a question was raised in, in its popover or its view", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    mount(
      withQuestions(PLAN, [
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
      ]),
    );
    fireEvent.click(gateButton());
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Filed because");
  });

  it("says nothing of who raised a question in its popover, and nothing of a cause it does not know", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    const popover = (origin: "member" | "leader" | "devhub") => {
      cleanup();
      mount(
        withQuestions(PLAN, [
          {
            ...asking,
            escalations: asking.escalations.map((one) => {
              const { cause: _cause, agentId: _agentId, ...rest } = one;
              void _cause;
              void _agentId;
              return { ...rest, origin };
            }),
          },
        ]),
      );
      fireEvent.click(gateButton());
      return screen.getByRole("dialog");
    };
    for (const origin of ["member", "leader", "devhub"] as const) {
      const shown = popover(origin);
      expect(shown).not.toHaveTextContent("起票者");
      expect(shown.querySelector("dl")).toBeNull();
      expect(shown).not.toHaveTextContent("Filed because");
      expect(shown).not.toHaveTextContent("unknown");
      expect(within(shown).getByLabelText("!1 の本文")).toBeVisible();
    }
  });

  it("names DevHub's escalation by the condition it was raised on, its kind once", () => {
    lessMotion();
    const asking = tasksIn(PLAN, "answer")[0]!;
    mount(
      withQuestions(PLAN, [
        {
          ...asking,
          escalations: asking.escalations.map((one) => ({
            ...one,
            origin: "devhub" as const,
            kind: "question" as const,
            subject: "devhub_bug card_read acme/app#5 not-found",
          })),
        },
      ]),
    );
    fireEvent.click(gateButton());
    const cause = screen
      .getByRole("dialog")
      .querySelector(".orchestrator-cause");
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
      mount(
        withQuestions(PLAN, [
          {
            ...asking,
            escalations: asking.escalations.map((one) => ({
              ...one,
              kind: "approval" as const,
              ...(moved ? { pullMoved: url } : {}),
            })),
          },
        ]),
      );
      const node = gateButton();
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
    mount(
      withQuestions(PLAN, [
        {
          ...asking,
          escalations: asking.escalations.map((one) => ({
            ...one,
            links: [url],
            linkLabels: { [url]: "Issue #412" },
          })),
        },
      ]),
    );
    fireEvent.click(gateButton());
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).queryByRole("group", { name: /^Task %1 actions$/u }),
    ).toBeNull();
    const title = dialog.querySelector<HTMLElement>(".orchestrator-task-head")!;
    expect(
      within(title).getByRole("button", { name: /^ピン留め/u }),
    ).toHaveClass("orchestrator-popover-pin");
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
    mount(richQuestion(), [openAt("w-pay", "/w/payments", "a1")]);
    fireEvent.click(gateButton());
    const popover = screen.getByRole("dialog");
    expect(popover.querySelector("details")).toBeNull();
    expect(popover.querySelector(".orchestrator-popover-scroll")).toBeNull();
    const head = popover.querySelector<HTMLElement>(".orchestrator-task-head")!;
    const facts = within(popover).getByRole("region", { name: "タスク %1" });
    const escalation = within(popover).getByRole("region", { name: /^!1 / });
    const body = within(escalation).getByLabelText("!1 の本文");
    const answer = within(popover).getByRole("textbox", {
      name: "!1 への回答",
    });
    const order = [head, facts, escalation];
    for (const [at, one] of order.slice(1).entries())
      expect(
        order[at]!.compareDocumentPosition(one) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    expect(head).toHaveTextContent("本番マイグレーション");
    expect(head.querySelector(".orchestrator-node-id")).toHaveTextContent(
      /^%1$/u,
    );
    expect(popover).not.toHaveTextContent(/ステップ|見積もり/u);
    expect(popover.textContent.match(/Review/gu)).toHaveLength(1);
    expect(
      popover.querySelector(".mac-item-link .orchestrator-item-assignees"),
    ).toHaveTextContent("未割り当て");
    expect(popover.querySelector(".orchestrator-popover-flags")).toBeNull();
    expect(popover).not.toHaveTextContent("Proceed");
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
    expect(
      within(popover).getAllByRole("link", { name: /payments-migration/u }),
    ).toHaveLength(1);
    expect(namingIssue5(popover)).toHaveLength(1);
    expect(answer).toHaveFocus();
  });

  /** The question's, its task changed. */
  function issuePopover(change: (task: TaskWire) => TaskWire): HTMLElement {
    const board = richQuestion();
    mount(withQuestions(board, [change(tasksIn(board, "answer")[0]!)]));
    fireEvent.click(gateButton());
    return screen.getByRole("dialog");
  }

  /** Everything pressed in `popover` that names acme/app#5, whatever its words. */
  function namingIssue5(popover: HTMLElement): HTMLElement[] {
    return [...popover.querySelectorAll<HTMLElement>("a[href], button")].filter(
      (one) =>
        linkId(one.getAttribute("href") ?? one.title) ===
          "https://github.com/acme/app/issues/5" ||
        /app#5\b/iu.test(one.textContent ?? ""),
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
            ref: aNode("g9"),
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
    mount(withQuestions(board, [{ ...task, escalations: [] }]));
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
      fireEvent.click(gateButton());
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
        expect(variant.clipped).toBe(true);
        expect(variant.innerScrollers).toEqual([]);
      }
    },
  );

  it(
    "wraps a question's snippets at the pane's edge, in DevHub's own Electron",
    { timeout: 90_000, ...needs(lacksLayout) },
    async () => {
      lessMotion();
      const board = richQuestion();
      const asking = tasksIn(board, "answer")[0]!;
      const long = "x".repeat(40);
      mount(
        withQuestions(board, [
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
        ]),
      );
      fireEvent.click(gateButton());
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
      // Nothing past the right edge but the space a wrapped line ends on, which
      // hangs there (`pre-wrap`). Unwrapped, the block's line is three times as
      // wide.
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
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    let popover = screen.getByRole("dialog");
    const head = popover.querySelector(".orchestrator-task-head")!;
    const facts = within(popover).getByRole("region", { name: "タスク %2" });
    expect(
      head.compareDocumentPosition(facts) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(facts.querySelector("dl")).toBeNull();
    expect(popover.querySelector("details")).toBeNull();
    expect(popover.querySelector(".orchestrator-popover-scroll")).toBeNull();
    cleanup();
    mount(PLAN);
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    popover = screen.getByRole("dialog");
    expect(popover.querySelector(".orchestrator-popover-places")).toBeNull();
  });

  it("answers from the popover, which closes once the answer went", async () => {
    lessMotion();
    mount(PLAN);
    fireEvent.click(gateButton());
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
  const WORKSPACES = [openAt("w-pay", "/w/payments", "a1")];
  const task = (links: readonly string[]) =>
    taskWire({
      id: aTaskId(2),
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
        id: aTaskId(7),
        title: `別の作業 ${String(revision)}`,
        state: "waiting",
      }),
    ],
  });

  it("keeps its links as they are — the same nodes, never plain text — while updates that do not touch its task arrive", async () => {
    const screenView = mountScreen(board(1), WORKSPACES);
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    const chip = popover.querySelector(
      '[title="https://github.com/acme/app/issues/5"]',
    );
    expect(chip).not.toBeNull();
    const asked = resolveEscalationPaths.mock.calls.length;
    for (let revision = 2; revision <= 6; revision += 1) {
      screenView.back(board(revision));
      // At once, and after anything the update set going.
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
    expect(resolveEscalationPaths.mock.calls.length).toBe(asked);
  });

  it("changes only what changed when the update is its task's: a link added, the others the same nodes", async () => {
    const screenView = mountScreen(board(1), WORKSPACES);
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
    mount(withQuestions(BOARD, [askingTask(aTaskId(9), {})]), []);
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    const rect = (width: number, height: number) =>
      vi
        .spyOn(pane, "getBoundingClientRect")
        .mockReturnValue(new DOMRect(0, 0, width, height));
    // The page is away.
    rect(0, 0);
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    const popover = openPopover()!;
    expect(popover).not.toBeNull();
    rect(1000, 700);
    observers.resized(pane);
    // Not the 160px floor a pane with no size left it at.
    expect(popover.style.maxHeight).toBe("692px");
    expect(popover.style.width).toBe("600px");
  });

  it("is placed again when what it holds grows: its foot stays inside the pane", () => {
    lessMotion();
    mount(withQuestions(BOARD, [askingTask(aTaskId(9), {})]), []);
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    const popover = openPopover()!;
    expect(observers.watches(popover)).toBe(true);
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      observers.resized(popover);
    });
    const top = Number.parseFloat(popover.style.top);
    const maxHeight = Number.parseFloat(popover.style.maxHeight);
    expect(maxHeight).toBe(292);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + maxHeight).toBeLessThanOrEqual(292);
  });

  it("goes under the line of its pane's handle", () => {
    lessMotion();
    mount(withQuestions(BOARD, [askingTask(aTaskId(9), {})]), []);
    const pane = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    pane.style.scrollPaddingTop = "36px";
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    const popover = openPopover()!;
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      observers.resized(popover);
    });
    expect(Number.parseFloat(popover.style.maxHeight)).toBe(256);
    expect(Number.parseFloat(popover.style.top)).toBeGreaterThanOrEqual(36);
  });

  it("has a close of its own only while it leaves no diagram beside it to press", () => {
    lessMotion();
    mount(withQuestions(BOARD, [askingTask(aTaskId(9), {})]), []);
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
    fireEvent.click(
      document.querySelector<HTMLElement>(`[data-task-id="${aTaskId(9)}"]`)!,
    );
    const popover = openPopover()!;
    // As wide as the pane, but lower than it.
    expect(screen.queryByRole("button", { name: "詳細を閉じる" })).toBeNull();
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      observers.resized(popover);
    });
    fireEvent.click(screen.getByRole("button", { name: "詳細を閉じる" }));
    expect(openPopover()).toBeNull();
  });
});
