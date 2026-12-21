// @vitest-environment jsdom

/**
 * The Orchestrator board: the tasks by status, a task opened in place with
 * its open questions drawn by the conversation's renderer, and the person's
 * answer going out through the one door it has (`answerEscalation`).
 */

import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshot } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
  type RepositoryStatusWire,
  type TaskAgentWire,
  type TaskWire,
} from "../../ipc/contract";
import { installHistoryButtons } from "../historyButtons";
import { AgentsValueProvider } from "./AgentsContext";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { forgetEntryStates } from "./orchestratorHistory";
import { NODE_WIDTH } from "./planGraph";
import {
  StatusPage,
  resetStatus,
  statusItems,
  type StatusItem,
} from "../statusBar/registry";
import { askingTask, questionWire, taskWire } from "./taskFixture";
import { troubleStopped } from "../components/StatusMark";
import {
  itemIdentity,
  liveFirst,
  taskBase,
  NAV_MS,
  OrchestratorBoard,
  span,
  taskLinkTarget,
} from "./OrchestratorScreen";
import { LAYOUT_DIR, layOut, layoutCommand } from "../styles/layoutPage";
import { agentsValue } from "./agentsFixture";
import { hostPlatform } from "../../model/keyNotation";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

/** A task's cards from URLs, as the wire carries them: its Issue and pull requests. */
function cardsOf(urls: readonly string[]): Pick<TaskWire, "issue" | "pulls"> {
  const row = (url: string) => {
    const match = /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)/u.exec(
      url,
    )!;
    return { url, repo: match[1]!, number: Number(match[2]) };
  };
  const issue = urls.find((url) => url.includes("/issues/"));
  const pulls = urls.filter((url) => url.includes("/pull/"));
  return {
    ...(issue === undefined ? {} : { issue: row(issue) }),
    ...(pulls.length === 0 ? {} : { pulls: pulls.map(row) }),
  };
}

const answerEscalation = vi.fn(() => Promise.resolve());
const sendOrchestratorInstruction = vi.fn(() => Promise.resolve());
/** The files an escalation's thread may draw, by absolute path. */
const FILES: Record<string, Uint8Array> = {
  "/w/payments/out/shot.png": new Uint8Array([137, 80, 78, 71]),
  "/w/wt/src/auth/login.ts": new Uint8Array(),
  "/w/payments/src/auth/retry.ts": new Uint8Array(),
  // In no open Workspace: the Orchestrator's own Neovim opens it.
  "/elsewhere/notes/plan.md": new Uint8Array(),
  "/abs/flow.svg": new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>',
  ),
};
const resolveEscalationPaths = vi.fn(
  (cwd: string | undefined, paths: readonly string[]) =>
    Promise.resolve(
      paths.map((path) => {
        const absolute = path.startsWith("/") ? path : `${cwd ?? ""}/${path}`;
        return absolute in FILES ? absolute : null;
      }),
    ),
);
const readEscalationEmbed = vi.fn((path: string) =>
  Promise.resolve(
    FILES[path] === undefined
      ? null
      : { mediaType: "", bytes: FILES[path], signature: "1" },
  ),
);
/** The native menu: dismissed, unless a test says what is chosen. */
const openLink = vi.fn((_url: string) => Promise.resolve());
const showContextMenu = vi.fn(
  (_request: unknown): Promise<string | undefined> =>
    Promise.resolve(undefined),
);
const moveOrchestratorTask = vi.fn(() => Promise.resolve());
const resumeAgent = vi.fn((_agentId: string) =>
  Promise.resolve("resumed-agent"),
);
const copyText = vi.fn((_text: string) => Promise.resolve());
const openLinkedFile = vi.fn(() => Promise.resolve());
const openOrchestratorFile = vi.fn(() => Promise.resolve());
const runTaskCommand = vi.fn(() => Promise.resolve());
const endDirectTalk = vi.fn((_agentId: string) => Promise.resolve());
window.devhub = {
  endDirectTalk,
  showContextMenu,
  copyText,
  openLinkedFile,
  openOrchestratorFile,
  runTaskCommand,
  answerEscalation,
  sendOrchestratorInstruction,
  setEscalationDrafts: vi.fn(() => Promise.resolve()),
  previewLayout: vi.fn(() => Promise.resolve()),
  setOrchestratorPaused: vi.fn(() => Promise.resolve()),
  openLink,
  resumeAgent,
  readEndedConversation: () =>
    Promise.resolve({ kind: "events" as const, events: [] }),
  moveOrchestratorTask,
  conversation: { resolvePaths: () => Promise.resolve([]) },
  resolveEscalationPaths,
  readEscalationEmbed,
  escalationEmbedSignature: () => Promise.resolve(null),
} as unknown as typeof window.devhub;

/** The panes' resize observers, which a test fires by hand. */
const observed: { element: Element; run: () => void }[] = [];
vi.stubGlobal(
  "ResizeObserver",
  class {
    readonly #run: () => void;
    constructor(run: () => void) {
      this.#run = run;
    }
    observe(element: Element) {
      observed.push({ element, run: this.#run });
    }
    disconnect() {
      for (let at = observed.length - 1; at >= 0; at -= 1)
        if (observed[at]!.run === this.#run) observed.splice(at, 1);
    }
  },
);

afterEach(() => {
  observed.length = 0;
  cleanup();
  resetStatus();
  resumeAgent.mockReset();
  forgetEntryStates();
  forgetOrchestratorMemory();
  window.sessionStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

/** Whether the person asked for less motion, as `matchMedia` answers it. */
function motion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

/** The board is the plan's diagram, its task nodes buttons: there is no tab to choose. */
function toGraph() {
  // Kept as the tests' name for "looking at the diagram".
}

function boardSection(): HTMLElement {
  return screen.getByRole("region", { name: "Orchestrator のボード" });
}

/** What of the left pane could size it: its class, style and attributes. */
function paneShape(element: HTMLElement): string {
  return [...element.attributes]
    .map((attribute) => `${attribute.name}=${attribute.value}`)
    .join(" ");
}

const NOW = Date.now();

/** Where a Workspace of these tests is: this Mac. */
const LOCAL = { kind: "local" } as const;

const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: "orch",
  answer: [
    askingTask(1, {
      title: "本番マイグレーションの実行承認",
      agents: [
        {
          agentId: "a1",
          name: "payments-migration",
          status: "idle",
          live: true,
          resumable: false,
        },
      ],
      updatedAt: NOW - 120_000,
      escalations: [
        questionWire({
          id: 1,
          taskId: 1,
          title: "本番マイグレーションの実行承認",
          question: {
            markdown:
              "## 背景\n\n列を追加します。\n\n```sql\nALTER TABLE t ADD c int;\n```",
            at: NOW - 120_000,
            options: ["実行する", "保留"],
          },
        }),
      ],
    }),
  ],
  inProgress: [
    taskWire({
      id: 2,
      title: "リトライ方針",
      updatedAt: NOW - 300_000,
      escalations: [
        questionWire({
          id: 2,
          taskId: 2,
          title: "リトライ方針",
          state: "answered",
          question: { markdown: "A or B?", at: NOW - 600_000 },
          answer: { markdown: "A で", at: NOW - 300_000 },
        }),
      ],
    }),
  ],
};

/** What the page reported as failed (`useAgents().reportFailure`). */
const reportFailure = vi.fn();

/** What moves the mounted pane, as the model does (`orchestratorView`). */
let moveTo: ((taskId: number) => void) | undefined;

/**
 * A task's full page, as the person reaches it: a link to its question
 * (`devhub:escalation/N`), which the model turns into a move of the pane.
 * `target` names the task: its node, whose details' head says the number.
 */
function openFull(target: HTMLElement): void {
  fireEvent.click(target);
  const id = Number(
    /%(\d+)/u.exec(
      document.querySelector(
        ".orchestrator-graph-popover .orchestrator-task-head .orchestrator-node-id",
      )!.textContent,
    )![1],
  );
  fireEvent.keyDown(document.querySelector(".orchestrator-graph-popover")!, {
    key: "Escape",
  });
  act(() => {
    moveTo!(id);
  });
}

/** The page's items in the window's status bar, as the bar would show them. */
const BAR_PAGE = "orchestrator-under-test";

function barItem(id: string): StatusItem {
  const item = statusItems(BAR_PAGE).find((one) => one.id === id);
  if (item === undefined)
    throw new Error(
      `no status item ${id}: ${statusItems(BAR_PAGE)
        .map((one) => one.id)
        .join(", ")}`,
    );
  return item;
}

/** A press on the item in the bar. */
function pressBarItem(id: string): void {
  act(() => {
    barItem(id).press?.();
  });
}

function mount(
  board: OrchestratorBoardWire = BOARD,
  workspaces: readonly unknown[] = [],
  taskCommands?: AppSnapshot["taskCommands"],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const view = (state?: object) => (
    <StatusPage value={BAR_PAGE}>
      <AgentsValueProvider
        value={agentsValue({
          board,
          dispatch,
          reportFailure,
          repositoryStatus: { sequence: 0, workspaces: [] },
        })}
      >
        <OrchestratorBoard
          snapshot={
            {
              workspaces,
              taskCommands,
              orchestratorView: state,
            } as unknown as AppSnapshot
          }
        />
      </AgentsValueProvider>
    </StatusPage>
  );
  const { rerender } = render(view());
  let seq = 0;
  moveTo = (id) => {
    seq += 1;
    rerender(
      view({ view: { kind: "task", id }, seq, arrived: "open" as const }),
    );
  };
  return dispatch;
}

describe("the Orchestrator board", () => {
  it("shows a task's open troubles in its graph popover, with the master's buttons — alone, never beside an escalation on its task", () => {
    motion(true);
    const report = {
      blocking: true,
      origin: "rule" as const,
      markdown: "誰も解消できなかった",
      at: NOW - 60_000,
    };
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          troubles: [
            {
              ...report,
              id: 1,
              title: "誰も解消できなかった: ci_failing",
            },
          ],
        }),
        taskWire({
          id: 7,
          state: "answer",
          troubles: [
            {
              ...report,
              id: 2,
              title: "誰も解消できなかった: no_progress",
            },
          ],
        }),
      ],
    });
    // The bar counts the tasks stopped on a report, apart from the states.
    expect(barItem("orchestrator.trouble-stopped")).toMatchObject({
      count: 2,
      tone: "error",
      side: "left",
    });
    toGraph();
    for (const [task, id, title] of [
      [1, 1, "ci_failing"],
      [7, 2, "no_progress"],
    ] as const) {
      fireEvent.click(
        document.querySelector<HTMLElement>(
          `[data-task-id="${String(task)}"]`,
        )!,
      );
      const popover = document.querySelector<HTMLElement>(
        ".orchestrator-graph-popover",
      )!;
      const trouble = popover.querySelector<HTMLElement>(
        `.orchestrator-trouble[data-trouble-id="${String(id)}"]`,
      );
      expect(trouble).toHaveTextContent(title);
      // Its buttons are its composer's quick replies, at the popover's foot.
      expect(
        within(
          popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
        ).getByRole("button", { name: "再試行" }),
      ).toBeVisible();
      // Task 1's wire carries an escalation too (never sent so): the
      // report stands alone.
      expect(
        popover.querySelector('.orchestrator-report[data-kind="escalation"]'),
      ).toBeNull();
      fireEvent.keyDown(popover, { key: "Escape" });
    }
  });

  it("gives a trouble no words of its own: the master's words go by the task's bar, which carries its two buttons as quick replies — 「再試行」 and 「閉じる」, every report alike — the popover and the task page alike", async () => {
    motion(true);
    const handleTrouble = vi.fn(() => Promise.resolve());
    (window.devhub as { handleTrouble?: unknown }).handleTrouble =
      handleTrouble;
    const base = {
      blocking: true,
      markdown: "本文",
      at: NOW - 60_000,
    };
    mount({
      ...BOARD,
      answer: [
        taskWire({
          id: 7,
          title: "止まる",
          state: "answer",
          troubles: [
            {
              ...base,
              id: 2,
              origin: "rule",
              title: "誰も解消できなかった: no_progress",
            },
            {
              ...base,
              id: 3,
              origin: "agent",
              title: "devhub が読めない",
              revised: [{ at: NOW - 30_000, by: "leader" }],
            },
          ],
        }),
      ],
    });
    toGraph();
    const options = (root: Element) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          ".orchestrator-composer > .orchestrator-options > .orchestrator-option",
        ),
      ].map((one) => one.textContent);
    const bars = (root: Element) =>
      [...root.querySelectorAll<HTMLElement>("textarea")].map((one) =>
        one.getAttribute("aria-label"),
      );
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="7"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    // The popover is about its first report, as it is about a task's first
    // question: its actions are the foot's quick replies, its field the
    // task's bar, the one place for the master's words.
    expect(
      popover.querySelector(".orchestrator-task-head .orchestrator-node-id"),
    ).toHaveTextContent(/^%7$/u);
    expect(
      popover.querySelector(".orchestrator-report .orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 2$/u);
    const foot = popover.querySelector(".orchestrator-popover-foot")!;
    expect(options(foot)).toEqual(["再試行", "閉じる"]);
    expect(bars(popover)).toEqual(["%7 についての指示"]);
    expect(popover).not.toHaveTextContent("リーダーへの言葉");
    fireEvent.click(
      within(foot as HTMLElement).getByRole("button", { name: "再試行" }),
    );
    expect(handleTrouble).toHaveBeenCalledWith(2, "retry");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    // The task page: each report with its composer under it, as each
    // question is, its quick replies its own actions.
    act(() => {
      moveTo!(7);
    });
    const card = (id: number) =>
      document.querySelector<HTMLElement>(
        `.orchestrator-reading .orchestrator-trouble[data-trouble-id="${String(id)}"]`,
      )!;
    expect({ rule: options(card(2)), agent: options(card(3)) }).toEqual({
      rule: ["再試行", "閉じる"],
      agent: ["再試行", "閉じる"],
    });
    // A revised report says who revised it, and when.
    expect(card(3)).toHaveTextContent("改訂 leader");
    expect(card(2)).not.toHaveTextContent("改訂");
    expect([...bars(card(2)), ...bars(card(3))]).toEqual([
      "%7 についての指示",
      "%7 についての指示",
    ]);
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(page).not.toHaveTextContent("リーダーへの言葉");
    // Not said to be in progress while a report holds it.
    expect(page).not.toHaveTextContent("このタスクは進行中です");
  });

  it("draws a trouble in an escalation's own format (one component, its kind an attribute), in the popover and on the task page, and closes it quietly by its special action; never beside an escalation on its task", async () => {
    motion(true);
    const handleTrouble = vi.fn(() => Promise.resolve());
    (window.devhub as { handleTrouble?: unknown }).handleTrouble =
      handleTrouble;
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          // Raised by DevHub: its line of where it came from, as a report's.
          escalations: [
            questionWire({ id: 1, taskId: 1, origin: "devhub", subject: "" }),
          ],
        }),
        askingTask(41, {
          // A wire carrying both (never sent so): what stands is the
          // report alone (`whatStands`).
          escalations: [questionWire({ id: 2, taskId: 41 })],
          troubles: [
            {
              id: 4,
              blocking: true,
              origin: "agent",
              title: "devhub が読めない",
              markdown: "読めない: **太字**",
              at: NOW - 60_000,
            },
          ],
        }),
      ],
    });
    toGraph();
    // The shape of a raised thing, as both kinds draw it: what sits where
    // (its number aside: an escalation's !N chip, a trouble's in its label).
    const shape = (one: Element) =>
      [...one.querySelectorAll("*")]
        .filter(
          (each) =>
            each.classList.contains("orchestrator-popover-title") ||
            each.classList.contains("orchestrator-popover-heading") ||
            each.classList.contains("orchestrator-popover-ask") ||
            each.classList.contains("orchestrator-popover-text") ||
            each.classList.contains("orchestrator-entry-byline") ||
            each.classList.contains("orchestrator-entry-time") ||
            each.classList.contains("orchestrator-cause") ||
            each.classList.contains("orchestrator-entry-body"),
        )
        .map((each) => each.className);
    const reports = (root: HTMLElement) =>
      [...root.querySelectorAll<HTMLElement>(".orchestrator-report")].map(
        (one) => ({ kind: one.dataset["kind"], tag: one.tagName }),
      );
    // The escalation's shape, on task 1's popover.
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="1"]')!);
    const asked = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(reports(asked)).toEqual([{ kind: "escalation", tag: "SECTION" }]);
    const escalationShape = shape(
      asked.querySelector('.orchestrator-report[data-kind="escalation"]')!,
    );
    // Another node's click moves the popover there.
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-task-id="41"]')!,
    );
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    expect(reports(popover)).toEqual([{ kind: "trouble", tag: "SECTION" }]);
    const trouble = popover.querySelector(
      '.orchestrator-report[data-kind="trouble"]',
    )!;
    expect(shape(trouble)).toEqual(escalationShape);
    // Its body is Markdown, drawn as an escalation's is.
    expect(
      trouble.querySelector(".orchestrator-entry-body strong"),
    ).toHaveTextContent("太字");
    // What marks it: its label with its own number, in the danger's colour.
    expect(
      trouble.querySelector(".orchestrator-report-kind"),
    ).toHaveTextContent(/^困りごと 4$/u);
    expect(trouble.querySelector(".orchestrator-card-id")).toBeNull();
    // 「閉じる」: one click, the report's special action, nothing typed.
    fireEvent.click(
      within(
        popover.querySelector<HTMLElement>(".orchestrator-popover-foot")!,
      ).getByRole("button", { name: "閉じる" }),
    );
    expect(handleTrouble).toHaveBeenCalledWith(4, "close");
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(popover, { key: "Escape" });
    act(() => {
      moveTo!(41);
    });
    const page = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(page)).toEqual([{ kind: "trouble", tag: "ARTICLE" }]);
    const troublePage = shape(
      page.querySelector('.orchestrator-report[data-kind="trouble"]')!,
    );
    act(() => {
      moveTo!(1);
    });
    const other = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(reports(other)).toEqual([{ kind: "escalation", tag: "ARTICLE" }]);
    expect(
      shape(
        other.querySelector('.orchestrator-report[data-kind="escalation"]')!,
      ),
    ).toEqual(troublePage);
  });

  // statiolake/project-items#191: 「完了、直してほしいとかと同じスタイルで
  // 来てくれる想定」. A trouble is laid out as an escalation is, wherever
  // either is drawn: the popover's head names it beside the task, its facts
  // say what it is, who raised it and when; its card holds no buttons; its
  // buttons are the quick replies over the composer at the popover's foot,
  // and on the task page the composer under its card — differing only in
  // the words (kind label, number, which buttons).
  it("lays a trouble out exactly as a 完了 or 直してほしい escalation: head, facts, card, quick replies over the composer — the popover and the task page alike", () => {
    motion(true);
    (window.devhub as { handleTrouble?: unknown }).handleTrouble = vi.fn(() =>
      Promise.resolve(),
    );
    const trouble = (
      id: number,
      over: Partial<NonNullable<TaskWire["troubles"]>[number]>,
    ) => ({
      id,
      blocking: true,
      origin: "agent" as const,
      title: `不具合 ${String(id)}`,
      markdown: "本文",
      at: NOW - 60_000,
      ...over,
    });
    mount({
      ...BOARD,
      answer: [
        askingTask(11, {
          escalations: [
            questionWire({
              id: 11,
              taskId: 11,
              kind: "done",
              origin: "leader",
              title: "完了の報告",
              recommendation: undefined,
              question: {
                markdown: "終わりました",
                at: NOW - 60_000,
                options: ["完了", "直してほしい"],
              },
            }),
          ],
        }),
        askingTask(12, {
          escalations: [
            questionWire({
              id: 12,
              taskId: 12,
              kind: "question",
              origin: "leader",
              title: "マージしてよいか",
              recommendation: undefined,
              question: {
                markdown: "マージします",
                at: NOW - 60_000,
                options: ["すすめてよい", "直してほしい"],
              },
            }),
          ],
        }),
        taskWire({ id: 13, state: "answer", troubles: [trouble(3, {})] }),
        taskWire({
          id: 14,
          state: "answer",
          troubles: [trouble(4, { origin: "rule" })],
        }),
        taskWire({
          id: 15,
          state: "answer",
          troubles: [trouble(5, { blocking: false, about: 3 })],
        }),
      ],
    });
    toGraph();
    // What sits where, with the words left out: each region in order, the
    // head's number as its pattern, the facts' first term as what it is.
    const skeleton = (root: Element) => {
      const head = root.querySelector(
        ".orchestrator-task-head .orchestrator-node-id",
      );
      const card = root.querySelector(".orchestrator-report")!;
      const composer = root.querySelector(".orchestrator-composer")!;
      return {
        head: head?.textContent
          ?.replace(/!\d+/u, "<ref>")
          .replace(/困りごと \d+/u, "<ref>")
          .replace(/\d+/gu, "N"),
        facts: [...root.querySelectorAll(".orchestrator-popover-facts dt")]
          .slice(0, 2)
          .map((one, index) =>
            index === 0
              ? ["エスカレーション", "困りごと"].includes(one.textContent ?? "")
              : one.textContent,
          ),
        card: card.tagName,
        // No button of its own but its composer's: its actions are its
        // quick replies.
        cardButtons: [...card.querySelectorAll("button")].filter(
          (one) =>
            one.closest(".orchestrator-composer") === null &&
            one.closest(".orchestrator-entry-body") === null,
        ).length,
        composerPlace: composer.parentElement!.className,
        // Each quick reply's look (as a set: which buttons, and how many,
        // are the words that differ).
        replies: [
          ...new Set(
            [
              ...composer.querySelectorAll(
                ":scope > .orchestrator-options > button",
              ),
            ].map((one) => one.className),
          ),
        ],
        placeholder: /^上から選ぶか、/u.test(
          composer.querySelector("textarea")!.getAttribute("placeholder") ?? "",
        ),
      };
    };
    const popover = (task: number) => {
      fireEvent.click(
        document.querySelector<HTMLElement>(
          `[data-task-id="${String(task)}"]`,
        )!,
      );
      const shown = document.querySelector<HTMLElement>(
        ".orchestrator-graph-popover",
      )!;
      const drawn = skeleton(shown);
      fireEvent.keyDown(shown, { key: "Escape" });
      return drawn;
    };
    const done = popover(11);
    expect(done.replies).toEqual(["mac-button orchestrator-option"]);
    expect(done.head).toBe("%N");
    for (const task of [12, 13, 14, 15]) {
      const drawn = popover(task);
      expect(drawn).toEqual(done);
    }
    // The task page: the card, and the composer under it, alike.
    const page = (task: number) => {
      act(() => {
        moveTo!(task);
      });
      const reading = document.querySelector(".orchestrator-reading")!;
      const card = reading.querySelector(".orchestrator-report")!;
      const composer = card.querySelector(":scope > .orchestrator-composer");
      return {
        card: card.tagName,
        composer: composer === null,
        replies: [
          ...new Set(
            [
              ...(composer?.querySelectorAll(
                ":scope > .orchestrator-options > button",
              ) ?? []),
            ].map((one) => one.className),
          ),
        ],
        cardButtons: [...card.querySelectorAll("button")].filter(
          (one) =>
            one.closest(".orchestrator-composer") === null &&
            one.closest(".orchestrator-entry-body") === null,
        ).length,
      };
    };
    const donePage = page(11);
    expect(donePage).toEqual({
      card: "ARTICLE",
      composer: false,
      replies: ["mac-button orchestrator-option"],
      cardButtons: 0,
    });
    for (const task of [12, 13, 14, 15]) expect(page(task)).toEqual(donePage);
  });

  it("jumps to an escalation's agent as a deliberate move, for Back and Forward", () => {
    motion(true);
    const dispatch = mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.click(screen.getByRole("link", { name: /payments-migration/u }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: "a1" },
      reason: "explicit",
    });
  });

  it("sends an option pressed with words written as both: the option, and the words as its supplement", async () => {
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: /!1 への回答/u });
    fireEvent.change(field, { target: { value: "ただし staging で先に流す" } });
    // Nothing says the words go along: they just do.
    const option = screen.getByRole("button", { name: /^保留/u });
    expect(option).toHaveTextContent(/^保留$/u);
    expect(document.body).not.toHaveTextContent("補足");
    fireEvent.click(option);
    expect(answerEscalation).toHaveBeenCalledWith(
      1,
      "ただし staging で先に流す",
      "保留",
      [],
    );
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("opens an escalation in place, and answers it through the bridge", async () => {
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      document.querySelector(
        ".orchestrator-thread pre, .orchestrator-thread code",
      ),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保留" }));
    expect(answerEscalation).toHaveBeenCalledWith(1, "保留", "保留", []);
    await act(async () => {
      await Promise.resolve();
    });
    // Answered: back on the board.
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    // An answered question is past: there is nothing to answer again.
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(screen.queryByRole("textbox", { name: "!2 への回答" })).toBeNull();
  });

  it("shows only the open question: no past ones, no answers", () => {
    motion(true);
    mount();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    const view = document.querySelector(".orchestrator-reading")!;
    // The answered question is kept (the orchestrator reads it), not drawn.
    expect(view).not.toHaveTextContent("A or B?");
    expect(view).not.toHaveTextContent("A で");
    expect(view.querySelector("details")).toBeNull();
    expect(view.querySelectorAll(".orchestrator-question")).toHaveLength(0);
    fireEvent.keyDown(view, { key: "Escape" });
    // Opened from the diagram: the task asking is a node there too, its
    // question over the diagram, and in full a click on.
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      document.querySelectorAll(".orchestrator-reading .orchestrator-question"),
    ).toHaveLength(1);
  });

  it("shows a task's links and agents, and a stopped agent as resumable", () => {
    motion(true);
    mount({
      ...BOARD,
      inProgress: [
        {
          ...BOARD.inProgress[0]!,
          ...cardsOf(["https://github.com/acme/app/issues/128"]),
          agents: [
            {
              agentId: "s1",
              name: "retry-fix",
              live: false,
              resumable: true,
              stoppedAt: NOW,
            },
          ],
        },
      ],
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(
      within(view).getByRole("link", { name: /retry-fix/u }),
    ).toHaveTextContent("停止中 · 再開可能");
  });

  it("marks the task's primary member 主担当, and only it", () => {
    motion(true);
    mount({
      ...BOARD,
      inProgress: [
        {
          ...BOARD.inProgress[0]!,
          primaryAgentId: "p1",
          agents: [
            {
              agentId: "p1",
              name: "main-fix",
              live: false,
              resumable: true,
              stoppedAt: NOW,
            },
            {
              agentId: "v1",
              name: "verifier",
              live: false,
              resumable: true,
              stoppedAt: NOW,
            },
          ],
        },
      ],
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const primary = within(view).getByRole("link", { name: /main-fix/u });
    expect(primary).toHaveTextContent("主担当 · 停止中 · 再開可能");
    expect(primary.getAttribute("title")).toMatch(/^主担当: /u);
    expect(
      within(view).getByRole("link", { name: /verifier/u }),
    ).not.toHaveTextContent("主担当");
  });

  it("shows a stopped agent whose resume would be refused as stopped, saying what is in the way, and a press asks main, which says it", async () => {
    resumeAgent.mockResolvedValue(undefined as never);
    motion(true);
    mount({
      ...BOARD,
      inProgress: [
        {
          ...BOARD.inProgress[0]!,
          agents: [
            {
              agentId: "s1",
              name: "retry-fix",
              live: false,
              resumable: false,
              obstacle: {
                kind: "clone_unknown",
                folder: "/src/app_128",
                clones: [],
              },
              stoppedAt: NOW,
            },
          ],
        },
      ],
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const pill = within(view).getByText("retry-fix").closest("[title]")!;
    expect(pill).toHaveTextContent("停止中 · 再開できない");
    expect(pill).not.toHaveTextContent("再開可能");
    expect(pill).toHaveAttribute(
      "title",
      "retry-fix は停止中で、再開できない: ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
    );
    // Reachable without hover: the press opens its ended conversation,
    // whose 「再開」 goes to main, whose refusal is the notice with the
    // same sentence; the conversation stays open.
    fireEvent.click(pill);
    const ended = document.querySelector<HTMLElement>(".ended-conversation")!;
    expect(ended).toHaveTextContent(
      "ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
    );
    expect(resumeAgent).not.toHaveBeenCalled();
    fireEvent.click(within(ended).getByRole("button", { name: "再開" }));
    await waitFor(() => expect(resumeAgent).toHaveBeenCalledWith("s1"));
    expect(document.querySelector(".ended-conversation")).not.toBeNull();
  });
});

describe("a task's entries", () => {
  const REVIEW: AppSnapshot["taskCommands"] = [
    {
      repository: "o/review",
      entries: [
        {
          id: "open",
          title: "差分を開く",
          key: "d",
          when: { taskHas: "workspace" },
        },
      ],
    },
  ];
  const withAgent = (workspaceId: string | undefined) => ({
    ...BOARD,
    inProgress: [
      {
        ...BOARD.inProgress[0]!,
        agents: [
          {
            agentId: "m1",
            name: "member",
            live: true,
            resumable: false,
            ...(workspaceId === undefined ? {} : { workspaceId }),
          },
        ],
      },
    ],
  });
  const workspaces = [{ id: "w1", label: "app", agents: [{ id: "m1" }] }];

  it("offers an extension's entry in the row of the task's quick replies, and runs it by a click or its key", () => {
    runTaskCommand.mockClear();
    motion(true);
    mount(withAgent("w1"), workspaces, REVIEW);
    toGraph();
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    const buttons = [
      ...popover.querySelectorAll<HTMLElement>(
        ".orchestrator-popover-foot .orchestrator-options [data-task-entry]",
      ),
    ].map((one) => [one.textContent, one.title]);
    // The face is the name; the key is in the tooltip.
    expect(buttons).toEqual([["差分を開く", "差分を開く (d)"]]);
    fireEvent.click(
      within(popover).getByRole("button", { name: /差分を開く/u }),
    );
    fireEvent.keyDown(
      popover.querySelector<HTMLElement>(".orchestrator-popover-body")!,
      { key: "d" },
    );
    expect(runTaskCommand.mock.calls).toEqual([
      [2, "o/review", "open"],
      [2, "o/review", "open"],
    ]);
  });

  it("hides the entry, not greys it, on a task its when does not hold for", () => {
    runTaskCommand.mockClear();
    motion(true);
    mount(withAgent(undefined), [], REVIEW);
    toGraph();
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    expect(screen.queryByRole("button", { name: /差分を開く/u })).toBeNull();
    expect(document.querySelector("[data-task-entry]")).toBeNull();
    fireEvent.keyDown(
      document.querySelector<HTMLElement>(".orchestrator-popover-body")!,
      { key: "d" },
    );
    expect(runTaskCommand).not.toHaveBeenCalled();
  });
});

describe("after an answer", () => {
  const TWO: OrchestratorBoardWire = {
    ...BOARD,
    answer: [
      ...BOARD.answer,
      askingTask(3, {
        title: "ステージングの再作成",
        escalations: [
          questionWire({
            id: 3,
            taskId: 3,
            question: { markdown: "作り直してよい?", at: NOW },
          }),
        ],
      }),
    ],
  };

  async function sent() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("goes back to the diagram once answered, as Esc goes", async () => {
    motion(false);
    vi.useFakeTimers();
    mount(TWO);
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    await sent();
    // The same slide as Esc.
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
    act(() => {
      vi.advanceTimersByTime(NAV_MS);
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(
      screen.getByRole("button", { name: /%3 ステージングの再作成/u }),
    ).toBeVisible();
  });

  it("moves on at the click, never waiting on the answer's round trip", () => {
    motion(false);
    // Main is still reading the premise: the answer has not come back.
    answerEscalation.mockImplementationOnce(
      () => new Promise<void>(() => undefined),
    );
    mount(TWO);
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    expect(answerEscalation).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
  });

  it("a send that fails is said, and its words wait for the question's return", async () => {
    motion(true);
    answerEscalation.mockImplementationOnce(() =>
      Promise.reject(new Error("the orchestrator is gone")),
    );
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "実行して" } });
    fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    await sent();
    expect(reportFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: "the orchestrator is gone" }),
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
      "実行して",
    );
  });
});

describe("a start waiting on the person's trust answer", () => {
  it("says so on its task, with the folder", () => {
    mount({
      ...BOARD,
      inProgress: [taskWire({ id: 3, title: "掃除", trustWait: "/w/alpha" })],
    });
    openFull(screen.getByRole("button", { name: /掃除/u }));
    expect(document.querySelector("[data-trust-wait]")).toHaveTextContent(
      "開始は /w/alpha についての信頼の回答待ち",
    );
  });
});

describe("DevHub's escalation on its tracking task, answered", () => {
  it("sends the answer like any task's: nothing thrown, no error shown, back to the diagram", async () => {
    const alarm = questionWire({
      id: 40,
      taskId: 40,
      origin: "devhub",
      kind: "question",
      title: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
      question: { markdown: "- 理由: 上限", at: NOW },
    });
    motion(false);
    mount({
      ...BOARD,
      answer: [
        askingTask(40, {
          title:
            "タスクがリンクする 1 枚のカードを GitHub から読めていない を追跡",
          escalations: [alarm],
        }),
      ],
    });
    // A node of the graph like any task: opened, its question answered.
    openFull(screen.getByRole("button", { name: /を追跡/u }));
    const field = screen.getByRole("textbox", { name: "!40 への回答" });
    fireEvent.change(field, { target: { value: "あとで見る" } });
    fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(answerEscalation).toHaveBeenCalledWith(
      40,
      "あとで見る",
      undefined,
      [],
    );
    expect(reportFailure).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    // Like any task's answer: back to the diagram.
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "pop",
    );
  });
});

describe("a question's pictures", () => {
  it("draws relative and absolute images — in a table too — and an svg block, from its task's workspace", async () => {
    const markdown = [
      "![画面](out/shot.png)",
      "",
      "| 前 | 後 |",
      "|---|---|",
      "| ![前](out/shot.png) | ![図](/abs/flow.svg) |",
      "",
      "```svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>',
      "```",
    ].join("\n");
    mount(
      {
        ...BOARD,
        answer: [
          {
            ...BOARD.answer[0]!,
            escalations: [
              questionWire({
                id: 1,
                taskId: 1,
                question: { markdown, at: NOW },
              }),
            ],
          },
        ],
      },
      [
        {
          id: "w-pay",
          root: "/w/payments",
          location: { kind: "local" },
          agents: [{ id: "a1" }],
        },
      ],
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const thread = document.querySelector(".orchestrator-thread")!;
    await waitFor(() => {
      expect(
        within(thread as HTMLElement).getByRole("img", { name: "前" }),
      ).toBeInTheDocument();
    });
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/payments", [
      "out/shot.png",
    ]);
    expect(
      within(thread as HTMLElement)
        .getByRole("img", { name: "図" })
        .getAttribute("src"),
    ).toMatch(/^data:image\/svg\+xml;base64,/u);
    expect(thread.querySelector('figure[data-kind="svg"] img')).not.toBeNull();
  });

  it("takes relative paths from its latest open agent's workspace, else the orchestrator's folder", () => {
    const one = BOARD.answer[0]!;
    const workspaces = [
      { id: "w1", root: "/w/one", location: LOCAL, agents: [{ id: "b2" }] },
      { id: "w2", root: "/w/two", location: LOCAL, agents: [{ id: "a1" }] },
    ] as unknown as AppSnapshot["workspaces"];
    expect(taskBase(one, workspaces, "/orch")).toBe("/w/two");
    expect(
      taskBase(
        {
          ...one,
          agents: [
            ...one.agents,
            { agentId: "b2", name: "b", live: true, resumable: false },
          ],
        },
        workspaces,
        "/orch",
      ),
    ).toBe("/w/one");
    expect(taskBase({ ...one, agents: [] }, workspaces, "/orch")).toBe("/orch");
  });
});

describe("a question, drawn as the conversation draws a message", () => {
  const ESC = "/u/devhub/escalations/9";
  const markdown = [
    "## 決めてほしいこと",
    "",
    "`src/auth/login.ts:42` と `src/auth/retry.ts` の retry を3回にするか決める。",
    "",
    "## 添付",
    "",
    "**staging での再試行** — *retry.png*",
    "",
    `![staging での再試行](<${ESC}/a1-retry.png>)`,
    "",
    "*backoff.png*",
    "",
    `![backoff.png](<${ESC}/a2-backoff.png>)`,
  ].join("\n");
  const TASK = askingTask(9, {
    title: "ログインの retry 方針",
    agents: [
      {
        agentId: "a1",
        name: "login-fix",
        live: true,
        resumable: false,
        // Its worktree: a path is looked for there first, then in its
        // Workspace's folder.
        folder: "/w/wt",
      },
    ],
    escalations: [
      questionWire({ id: 9, taskId: 9, question: { markdown, at: NOW } }),
    ],
  });
  const WORKSPACES = [
    {
      id: "w-pay",
      label: "payments",
      root: "/w/payments",
      location: LOCAL,
      agents: [{ id: "a1" }],
    },
  ];

  function open() {
    FILES[`${ESC}/a1-retry.png`] = new Uint8Array([137, 80, 78, 71]);
    FILES[`${ESC}/a2-backoff.png`] = new Uint8Array([137, 80, 78, 71]);
    motion(true);
    mount({ ...BOARD, answer: [TASK] }, WORKSPACES);
    openFull(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    return document.querySelector<HTMLElement>(".orchestrator-thread")!;
  }

  it("keeps its popover open, on the same node, when a picture opened from it closes by a click", async () => {
    FILES[`${ESC}/a1-retry.png`] = new Uint8Array([137, 80, 78, 71]);
    FILES[`${ESC}/a2-backoff.png`] = new Uint8Array([137, 80, 78, 71]);
    motion(true);
    const dispatch = mount({ ...BOARD, answer: [TASK] }, WORKSPACES);
    const node = document.querySelector<HTMLElement>('[data-task-id="9"]')!;
    fireEvent.click(node);
    const popover = () =>
      document.querySelector<HTMLElement>(".orchestrator-graph-popover");
    const before = popover();
    expect(before).not.toBeNull();
    // A picture placed in the body, drawn in place once its bytes are read.
    const thumbnail = await waitFor(() => {
      const found = before!.querySelector<HTMLElement>(
        ".conversation-diagram-picture",
      );
      expect(found?.querySelector("img[src]")).not.toBeNull();
      return found!;
    });
    const clicked = vi.fn();
    document.addEventListener("click", clicked);
    try {
      for (const close of ["backdrop", "button", "image"] as const) {
        fireEvent.click(thumbnail);
        const dialog = document.querySelector<HTMLElement>(
          ".conversation-lightbox-dialog",
        )!;
        expect(dialog).not.toBeNull();
        dispatch.mockClear();
        clicked.mockClear();
        const target =
          close === "backdrop"
            ? document.querySelector<HTMLElement>(".conversation-lightbox")!
            : close === "button"
              ? within(dialog).getByRole("button", { name: "閉じる" })
              : dialog.querySelector<HTMLElement>("img")!;
        fireEvent.pointerDown(target);
        fireEvent.mouseDown(target);
        fireEvent.mouseUp(target);
        fireEvent.click(target);
        if (close === "image") {
          // A click on the picture sizes it; Esc then closes it.
          expect(
            document.querySelector(".conversation-lightbox-dialog"),
          ).not.toBeNull();
          fireEvent.keyDown(dialog, { key: "Escape" });
        }
        expect(document.querySelector(".conversation-lightbox")).toBeNull();
        // The same popover, on the same node; nothing under it was told.
        expect(popover()).toBe(before);
        expect(before).toBeInTheDocument();
        expect(dispatch).not.toHaveBeenCalled();
        expect(clicked).not.toHaveBeenCalled();
      }
    } finally {
      document.removeEventListener("click", clicked);
    }
    // A press outside it, with no picture open, still closes it.
    fireEvent.mouseDown(boardSection());
    expect(popover()).toBeNull();
  });

  it("emphasizes only the node whose popover is open, among escalated ones", () => {
    motion(true);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    try {
      render(
        <AgentsValueProvider
          value={agentsValue({
            board: { ...BOARD, answer: [TASK, askingTask(2)] },
            dispatch: vi.fn().mockResolvedValue(undefined),
            reportFailure,
          })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshot}
          />
        </AgentsValueProvider>,
      );
      // The bold edge is drawn for `aria-expanded="true"` (orchestrator.css):
      // an escalated node alone has none.
      const emphasized = () =>
        [...document.querySelectorAll("[data-task-id]")]
          .filter((one) => one.getAttribute("aria-expanded") === "true")
          .map((one) => one.getAttribute("data-task-id"));
      expect(document.querySelector('[data-task-id="2"]')).not.toBeNull();
      expect(emphasized()).toEqual([]);
      fireEvent.click(document.querySelector('[data-task-id="9"]')!);
      expect(emphasized()).toEqual(["9"]);
      fireEvent.click(document.querySelector('[data-task-id="9"]')!);
      expect(emphasized()).toEqual([]);
      fireEvent.click(document.querySelector('[data-task-id="2"]')!);
      expect(emphasized()).toEqual(["2"]);
    } finally {
      rect.mockRestore();
    }
  });

  it("leaves the answer being typed alone when the board changes under its popover", () => {
    motion(true);
    const view = (board: OrchestratorBoardWire) => (
      <AgentsValueProvider
        value={agentsValue({
          board,
          dispatch: vi.fn().mockResolvedValue(undefined),
          reportFailure,
        })}
      >
        <OrchestratorBoard
          snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshot}
        />
      </AgentsValueProvider>
    );
    // jsdom lays nothing out: give the pane a size, as a window has.
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    const { rerender } = render(view({ ...BOARD, answer: [TASK] }));
    fireEvent.click(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    const popover = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    )!;
    const field = popover.querySelector<HTMLTextAreaElement>("textarea")!;
    field.focus();
    fireEvent.change(field, { target: { value: "途中まで書いた答え" } });
    // New asking tasks arrive (a poll, a new escalation): the diagram grows.
    const more = [2, 3, 4, 5].map((id) =>
      askingTask(id, { title: `別件 ${String(id)}` }),
    );
    rerender(view({ ...BOARD, answer: [...more, TASK] }));
    const after = document.querySelector<HTMLElement>(
      ".orchestrator-graph-popover",
    );
    expect(after).toBe(popover);
    expect(after!.querySelector("textarea")).toBe(field);
    expect(field.value).toBe("途中まで書いた答え");
    expect(document.activeElement).toBe(field);
    rect.mockRestore();
  });

  it("moves its popover to another node with one word to the model, not a close and then an open", () => {
    motion(true);
    const model = mountWithModel({
      ...BOARD,
      answer: [TASK, askingTask(2, { title: "別件" })],
    });
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 900,
        bottom: 700,
        width: 900,
        height: 700,
        toJSON: () => ({}),
      });
    const node = (id: number) =>
      document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
    fireEvent.click(node(9));
    // A press on another node, then its click: the press must not close
    // the popover first, or the model's word for that close can come back
    // after the click opened the other one, and close it.
    fireEvent.mouseDown(node(2));
    fireEvent.click(node(2));
    expect(
      document.querySelector(".orchestrator-graph-popover"),
    ).toHaveAccessibleName(/%2/u);
    expect(model.said()).toEqual([
      expect.objectContaining({ view: { kind: "graph", popover: "t9" } }),
      expect.objectContaining({ view: { kind: "graph", popover: "t2" } }),
    ]);
    rect.mockRestore();
  });

  describe("a popover closed and another opened at once", () => {
    const BOARD2 = {
      ...BOARD,
      answer: [TASK, askingTask(2, { title: "別件" })],
    };
    const mount = () => {
      motion(true);
      // The model's outcome of a leave arrives only when the test says.
      let settleLeave: (outcome: unknown) => void = () => undefined;
      const dispatch = vi.fn((intent: { type: string }) =>
        intent.type === "leave_orchestrator_view"
          ? new Promise((resolve) => {
              settleLeave = resolve;
            })
          : Promise.resolve(undefined),
      );
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      render(
        <AgentsValueProvider
          value={agentsValue({ board: BOARD2, dispatch, reportFailure })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshot}
          />
        </AgentsValueProvider>,
      );
      const node = (id: number) =>
        document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
      return {
        dispatch,
        rect,
        node,
        leaveAnswered: (popover?: string) =>
          act(async () => {
            settleLeave({
              kind: "updated",
              snapshot: {
                orchestratorView: {
                  view: { kind: "graph", popover },
                  seq: 1,
                  arrived: "open",
                },
              },
            });
            await Promise.resolve();
          }),
      };
    };
    const open = () => document.querySelector(".orchestrator-graph-popover");

    it("keeps the one opened after Esc when the answer to the close comes late", async () => {
      const { node, rect, leaveAnswered } = mount();
      fireEvent.click(node(9));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(open()).toBeNull();
      fireEvent.click(node(2));
      await leaveAnswered(undefined);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      rect.mockRestore();
    });

    // A popover is not a place (statiolake/project-items#166): closing one
    // is never Back, so nothing the answer to the close says opens one.
    it("stays closed whatever the answer to the close says", async () => {
      const { node, rect, leaveAnswered } = mount();
      fireEvent.click(node(9));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      await leaveAnswered("t2");
      expect(open()).toBeNull();
      rect.mockRestore();
    });

    it("keeps the one opened right after an answer closed the first", async () => {
      const { node, rect, dispatch } = mount();
      fireEvent.click(node(9));
      const field = screen.getByRole("dialog").querySelector("textarea")!;
      fireEvent.change(field, { target: { value: "実行して" } });
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      fireEvent.click(node(2));
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      // Nothing the pane said about its popovers is left for the model to
      // answer with a move of the pane.
      for (const [intent] of dispatch.mock.calls)
        expect(intent).toMatchObject({ drawn: true });
      rect.mockRestore();
    });
  });

  describe("one popover at a time", () => {
    const BOARD2 = {
      ...BOARD,
      answer: [TASK, askingTask(2, { title: "別件" })],
    };
    const mount = () => {
      motion(true);
      const dispatch = vi.fn().mockResolvedValue(undefined);
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      const tree = (seq: number, popover?: string) => (
        <AgentsValueProvider
          value={agentsValue({ board: BOARD2, dispatch, reportFailure })}
        >
          <OrchestratorBoard
            snapshot={
              {
                workspaces: WORKSPACES,
                orchestratorView: {
                  view: { kind: "graph", popover },
                  seq,
                  arrived: "open",
                },
              } as unknown as AppSnapshot
            }
          />
        </AgentsValueProvider>
      );
      const view = render(tree(0));
      const node = (id: number) =>
        document.querySelector<HTMLElement>(`[data-task-id="${String(id)}"]`)!;
      return { dispatch, rect, node, view, tree };
    };
    const open = () => document.querySelector(".orchestrator-graph-popover");
    const left = (dispatch: ReturnType<typeof vi.fn>) =>
      dispatch.mock.calls.filter(
        ([intent]) =>
          (intent as { type: string }).type === "leave_orchestrator_view",
      );

    it("opens another node's popover in place of the first, and Esc closes it with one word", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.click(node(2));
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).toBeNull();
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });

    // The side buttons are Back and Forward, answered on release; Back
    // closes the popover itself. Closed by the press as well, one press
    // was two steps (statiolake/project-items#166).
    it("leaves a press of the mouse's side buttons to Back and Forward", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.mouseDown(document.body, { button: 3 });
      fireEvent.mouseDown(document.body, { button: 4 });
      expect(open()).not.toBeNull();
      expect(left(dispatch)).toHaveLength(0);
      rect.mockRestore();
    });

    it("closes with a press outside, whole", () => {
      const { dispatch, node, rect } = mount();
      fireEvent.click(node(9));
      fireEvent.mouseDown(document.body);
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });

    it("offers Back inside the popover after a link moved it, and the backdrop is not Back", () => {
      const { dispatch, node, rect, view, tree } = mount();
      fireEvent.click(node(9));
      // A link inside it (`%2`) moved the popover: the model says so.
      view.rerender(tree(1, "t2"));
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%2/u);
      const back = document.querySelector<HTMLElement>(
        ".orchestrator-popover-nav button",
      )!;
      expect(back).toHaveTextContent(/戻る/u);
      // Alt+Left goes back, as the button does.
      fireEvent.keyDown(screen.getByRole("dialog"), {
        key: "ArrowLeft",
        altKey: true,
      });
      expect(screen.getByRole("dialog")).toHaveAccessibleName(/%9/u);
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "show_orchestrator_view",
          view: { kind: "graph", popover: "t9" },
          drawn: true,
        }),
      );
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).toBeNull();
      // Moved again, then the backdrop: closed whole, no trail.
      view.rerender(tree(2, "t2"));
      expect(
        document.querySelector(".orchestrator-popover-nav button"),
      ).not.toBeNull();
      fireEvent.mouseDown(document.body);
      expect(open()).toBeNull();
      expect(left(dispatch)).toHaveLength(1);
      rect.mockRestore();
    });
  });

  describe("an answer sent from the graph popover", () => {
    const mountPopover = () => {
      motion(true);
      const dispatch = vi.fn().mockResolvedValue(undefined);
      const rect = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockReturnValue({
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 900,
          bottom: 700,
          width: 900,
          height: 700,
          toJSON: () => ({}),
        });
      render(
        <AgentsValueProvider
          value={agentsValue({
            board: { ...BOARD, answer: [TASK] },
            dispatch,
            reportFailure,
          })}
        >
          <OrchestratorBoard
            snapshot={{ workspaces: WORKSPACES } as unknown as AppSnapshot}
          />
        </AgentsValueProvider>,
      );
      fireEvent.click(
        document.querySelector<HTMLElement>('[data-task-id="9"]')!,
      );
      const popover = () =>
        document.querySelector<HTMLElement>(".orchestrator-graph-popover");
      expect(popover()).not.toBeNull();
      const field = popover()!.querySelector<HTMLTextAreaElement>("textarea")!;
      fireEvent.change(field, { target: { value: "実行して" } });
      return { popover, field, rect, dispatch };
    };
    const settle = () =>
      act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

    it("closes the popover when sent with ⌘Enter", async () => {
      const { popover, field, rect } = mountPopover();
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await settle();
      expect(answerEscalation).toHaveBeenCalledWith(
        expect.anything(),
        "実行して",
        undefined,
        [],
      );
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("closes the popover when sent with the button, the same", async () => {
      const { popover, rect } = mountPopover();
      fireEvent.click(
        popover()!.querySelector<HTMLElement>(".conversation-send")!,
      );
      await settle();
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("closes for good, not as Back to the popover before it", async () => {
      const { field, rect, dispatch } = mountPopover();
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await settle();
      // Back could land on the popover this one was moved to from.
      expect(dispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: "leave_orchestrator_view" }),
      );
      // Drawn: it never comes back as the model's order, which would close
      // the popover opened next.
      expect(dispatch).toHaveBeenLastCalledWith({
        type: "show_orchestrator_view",
        view: { kind: "graph" },
        drawn: true,
      });
      rect.mockRestore();
    });

    it("closes at the click, never waiting on the answer's round trip", () => {
      const { popover, field, rect } = mountPopover();
      answerEscalation.mockImplementationOnce(
        () => new Promise<void>(() => undefined),
      );
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      expect(answerEscalation).toHaveBeenCalledTimes(1);
      expect(popover()).toBeNull();
      rect.mockRestore();
    });

    it("a send that fails is said, and its words wait for the popover's return", async () => {
      const { popover, field, rect } = mountPopover();
      answerEscalation.mockImplementationOnce(() =>
        Promise.reject(new Error("the orchestrator is gone")),
      );
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await settle();
      expect(popover()).toBeNull();
      expect(reportFailure).toHaveBeenCalledWith(
        expect.objectContaining({ message: "the orchestrator is gone" }),
      );
      fireEvent.click(
        document.querySelector<HTMLElement>('[data-task-id="9"]')!,
      );
      expect(
        popover()!.querySelector<HTMLTextAreaElement>("textarea")!.value,
      ).toBe("実行して");
      rect.mockRestore();
    });
  });

  it("is typeset as the conversation is: the CJK–Latin spacing on the thread, the quick replies and the answer", () => {
    const thread = open();
    expect(thread).toHaveClass("conversation-typeset");
    expect(thread.querySelector(".orchestrator-options")).not.toBeNull();
    expect(thread.querySelector("textarea")).not.toBeNull();
  });

  it("draws its pictures where the body places them, and lists nothing under it", async () => {
    const thread = open();
    // An escalation from before every attachment had to be placed: its
    // `## 添付` section is ordinary Markdown, its pictures drawn in place.
    expect(
      within(thread).getByRole("heading", { name: "添付" }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(
        thread.querySelectorAll(".conversation-diagram-picture"),
      ).toHaveLength(2);
    });
    expect(within(thread).queryByRole("group", { name: "添付" })).toBeNull();
    expect(thread.querySelector(".conversation-image-open")).toBeNull();
  });

  it("says over the body that its raiser judged no visual could help", () => {
    motion(true);
    const task = askingTask(12, {
      title: "設定の既定値",
      escalations: [
        questionWire({
          id: 12,
          taskId: 12,
          question: { markdown: "既定値を 30 秒にしてよいか", at: NOW },
          noVisualAppropriate: true,
        }),
      ],
    });
    mount({ ...BOARD, answer: [task] });
    openFull(document.querySelector<HTMLElement>('[data-task-id="12"]')!);
    expect(
      document.querySelector(".orchestrator-thread .orchestrator-no-visual"),
    ).toHaveTextContent(/視覚資料なし/u);
  });

  it("links a path found in any of the task's folders, opens it in the Workspace that holds it, and copies it from its menu", async () => {
    const thread = open();
    const inWorktree = await within(thread).findByTitle(
      "/w/wt/src/auth/login.ts:42 をエディタで開く",
    );
    const inWorkspace = await within(thread).findByTitle(
      "/w/payments/src/auth/retry.ts をエディタで開く",
    );
    // Every relative candidate of the body, its 添付 section's file names
    // among them (ordinary Markdown now), asked of each folder.
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/wt", [
      "src/auth/login.ts",
      "src/auth/retry.ts",
      "retry.png",
      "backoff.png",
    ]);
    expect(resolveEscalationPaths).toHaveBeenCalledWith("/w/payments", [
      "src/auth/retry.ts",
      "retry.png",
      "backoff.png",
    ]);
    fireEvent.click(inWorkspace);
    expect(openLinkedFile).toHaveBeenCalledWith(
      "w-pay",
      "/w/payments/src/auth/retry.ts",
      undefined,
    );
    showContextMenu.mockResolvedValueOnce("copy-link");
    fireEvent.contextMenu(inWorktree, { clientX: 10, clientY: 20 });
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        "devhub:file/w/wt/src/auth/login.ts:42",
      );
    });
    expect(showContextMenu).toHaveBeenCalledWith({
      items: [
        { id: "open", label: "開く" },
        { id: "copy-path", label: "パスをコピー" },
        { id: "copy-link", label: "リンクをコピー" },
      ],
      at: { x: 10, y: 20 },
    });
    // ⌘C on the focused link, nothing selected: its path.
    fireEvent.keyDown(inWorktree, { key: "c", metaKey: true });
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith("/w/wt/src/auth/login.ts");
    });
  });

  it("opens a path in no open Workspace in the Orchestrator's own Workspace's Editor", async () => {
    motion(true);
    const task = askingTask(11, {
      title: "計画の見直し",
      agents: [],
      escalations: [
        questionWire({
          id: 11,
          taskId: 11,
          question: {
            markdown: "`/elsewhere/notes/plan.md` を読んで決める。",
            at: NOW,
          },
        }),
      ],
    });
    mount({ ...BOARD, answer: [task] }, WORKSPACES);
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-task-id="11"]')!,
    );
    fireEvent.click(
      await screen.findByTitle("/elsewhere/notes/plan.md をエディタで開く"),
    );
    expect(openOrchestratorFile).toHaveBeenCalledWith(
      "/elsewhere/notes/plan.md",
      undefined,
    );
    expect(openLinkedFile).not.toHaveBeenCalled();
  });

  it("gives a URL chip the conversation's link menu", async () => {
    motion(true);
    mount(
      {
        ...BOARD,
        answer: [
          { ...TASK, ...cardsOf(["https://github.com/acme/app/pull/12"]) },
        ],
      },
      WORKSPACES,
    );
    openFull(document.querySelector<HTMLElement>('[data-task-id="9"]')!);
    showContextMenu.mockResolvedValueOnce("copy-link");
    fireEvent.contextMenu(
      screen.getByTitle("https://github.com/acme/app/pull/12"),
    );
    await waitFor(() => {
      expect(copyText).toHaveBeenCalledWith(
        "https://github.com/acme/app/pull/12",
      );
    });
    expect(showContextMenu.mock.calls[0]![0]).toMatchObject({
      items: [
        { id: "open-in-builtin-browser", label: "内蔵ブラウザで開く" },
        { id: "open-in-system-browser", label: "システムブラウザで開く" },
        { id: "copy-link", label: "リンクをコピー" },
      ],
    });
  });
});

describe("a question that stands on its own", () => {
  const SHOT = "/u/devhub/escalations/5/a1-shot.png";
  const QUESTION = questionWire({
    id: 5,
    taskId: 5,
    title: "決済リトライのタイムアウト延長をマージしてよいか",
    question: {
      markdown: `## 背景\n\n決済が二重に失敗している。\n\n## 決めてほしいこと\n\n**マージしてよいか**\n\n## マスターに聞く理由\n\n本番の挙動が変わる。\n\n## 添付\n\n**staging** — *shot.png*\n\n![staging](<${SHOT}>)`,
      at: NOW - 60_000,
    },
    links: ["https://github.com/acme/pay/pull/1234"],
    linkLabels: {
      "https://github.com/acme/pay/pull/1234": "タイムアウト延長の PR",
    },
  });
  const ONE = askingTask(5, {
    title: "決済リトライのタイムアウト延長",
    escalations: [QUESTION],
  });

  it("names a link by its label once, its short form on hover", () => {
    mount({ ...BOARD, answer: [ONE] });
    openFull(document.querySelector<HTMLElement>('[data-task-id="5"]')!);
    // The label alone on the chip; its short form and URL on hover.
    const chip = screen.getByTitle(
      "PR pay#1234 — https://github.com/acme/pay/pull/1234",
    );
    expect(chip).toHaveTextContent(/^タイムアウト延長の PR$/u);
  });
});

describe("may be stale", () => {
  it("says DevHub's reasons in the task's own view", () => {
    motion(true);
    mount({
      ...BOARD,
      inProgress: [
        {
          ...BOARD.inProgress[0]!,
          mayBeStale: {
            since: NOW - 60_000,
            reasons: ["PR acme/pay#12 はマージ済み"],
          },
        },
      ],
    });
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(document.querySelector(".orchestrator-reading")).toHaveTextContent(
      "PR acme/pay#12 はマージ済み",
    );
  });
});

describe("opening an escalation and going back", () => {
  it("keeps the left pane's width: nothing about the pane changes", () => {
    motion(true);
    mount();
    const before = paneShape(boardSection());
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
    expect(paneShape(boardSection())).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(paneShape(boardSection())).toBe(before);
  });

  it("sizes the pane in one rule, keyed on nothing it shows", () => {
    const css = readFileSync(
      "src/shell/agents/orchestrator.css",
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const sizing = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, selector]) =>
        /orchestrator-board(?![\w-])/u.test(selector ?? ""),
      )
      .filter(([, , body]) =>
        /(?:^|[;\s])(?:min-|max-)?width\s*:/u.test(body ?? ""),
      )
      .map(([, selector]) => (selector ?? "").trim());
    // Its own width, and the one it takes beside the Start screen where
    // the Workspace is not there yet.
    expect(sizing).toEqual([
      ".orchestrator-board",
      ".orchestrator-board:not(:only-child)",
    ]);
  });

  it("slides: the view stays while it goes back, then leaves", () => {
    motion(false);
    vi.useFakeTimers();
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(document.querySelector(".orchestrator-graph")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "グラフ に戻る" }), {
      key: "Escape",
    });
    expect(stage).toHaveAttribute("data-nav", "pop");
    const leaving = document.querySelector(".orchestrator-reading");
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    expect(leaving).toHaveAttribute("inert");
    act(() => {
      vi.advanceTimersByTime(NAV_MS);
    });
    expect(stage).toHaveAttribute("data-nav", "idle");
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });

  it("swaps at once under Reduce Motion", () => {
    motion(true);
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.keyDown(screen.getByRole("button", { name: "グラフ に戻る" }), {
      key: "Escape",
    });
    expect(document.querySelector(".orchestrator-stage")).toHaveAttribute(
      "data-nav",
      "idle",
    );
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(document.querySelector(".orchestrator-graph")).not.toHaveAttribute(
      "aria-hidden",
    );
  });

  it("focuses the answer on open, and the popover it came from on return", () => {
    motion(false);
    vi.useFakeTimers();
    mount();
    const node = screen.getByRole("button", { name: /本番マイグレーション/u });
    node.focus();
    openFull(node);
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    expect(field).toHaveFocus();
    // Esc in the empty composer goes back, to the diagram and its popover.
    fireEvent.keyDown(field, { key: "Escape" });
    act(() => {
      vi.advanceTimersByTime(NAV_MS);
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    // The keys are back where it was opened: the node, or its popover.
    const at = document.activeElement;
    expect(
      at === node || (screen.queryByRole("dialog")?.contains(at) ?? false),
    ).toBe(true);
  });

  it("focuses the view when nothing is asked, and keeps a draft on Esc", () => {
    motion(true);
    mount();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    expect(document.querySelector(".orchestrator-thread")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const field = screen.getByRole("textbox", { name: "!1 への回答" });
    fireEvent.change(field, { target: { value: "やはり B" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
  });

  it("takes no focus from outside the board", () => {
    motion(true);
    const outside = document.createElement("input");
    document.body.append(outside);
    const model = mountWithModel();
    outside.focus();
    // A link elsewhere opens the task's page.
    model.move({ kind: "task", id: 1 }, "open", 2);
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
    expect(outside).toHaveFocus();
    outside.remove();
  });
});

/**
 * The board under a model that keeps Back and Forward: the snapshot's
 * `orchestratorView` and `historyEntry` are set by the test as the model
 * would set them, and every intent the pane sends is recorded.
 */
function mountWithModel(
  board: OrchestratorBoardWire = BOARD,
  orchestrator?: { readonly id: string; readonly root: string },
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  let state: NonNullable<AppSnapshot["orchestratorView"]> = {
    view: { kind: "graph" },
    seq: 0,
    arrived: "open",
  };
  let entry = 1;
  const view = () => (
    <AgentsValueProvider
      value={agentsValue({ board, dispatch, reportFailure: vi.fn() })}
    >
      <OrchestratorBoard
        snapshot={
          {
            workspaces:
              orchestrator === undefined
                ? []
                : [
                    {
                      ...orchestrator,
                      label: "Orchestrator",
                      location: LOCAL,
                      agents: [],
                    },
                  ],
            orchestratorWorkspaceId: orchestrator?.id,
            orchestratorView: state,
            historyEntry: entry,
          } as unknown as AppSnapshot
        }
      />
    </AgentsValueProvider>
  );
  const { rerender } = render(view());
  moveTo = (id) => {
    state = { view: { kind: "task", id }, seq: state.seq + 1, arrived: "open" };
    entry += 1;
    rerender(view());
  };
  return {
    dispatch,
    /** What the pane said, in order. */
    said: () =>
      dispatch.mock.calls
        .map(([intent]) => intent as { type: string })
        .filter(
          (intent) =>
            intent.type === "show_orchestrator_view" ||
            intent.type === "leave_orchestrator_view",
        ),
    /** The model moved the pane (Back, Forward, a link) onto `at`. */
    move: (
      next: NonNullable<AppSnapshot["orchestratorView"]>["view"],
      arrived: "back" | "forward" | "open",
      at: number = entry,
    ) => {
      state = { view: next, seq: state.seq + 1, arrived };
      entry = at;
      act(() => {
        rerender(view());
      });
    },
    /** The pane's own word arrived back as the model's state, seq unmoved. */
    settle: (
      next: NonNullable<AppSnapshot["orchestratorView"]>["view"],
      at: number,
    ) => {
      state = { ...state, view: next };
      entry = at;
      act(() => {
        rerender(view());
      });
    },
  };
}

describe("the board in Back and Forward", () => {
  function press(target: Element, button: number): MouseEvent {
    fireEvent.mouseDown(target, { button });
    const up = new MouseEvent("mouseup", {
      button,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      target.dispatchEvent(up);
    });
    return up;
  }

  it("opens a card as a navigation of its own, drawn at once", () => {
    motion(true);
    const model = mountWithModel();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toBeVisible();
    // Its popover is opened (the model told, not a place of its own); its
    // page is reached by a link, which the model moves the pane to (not
    // the pane's word).
    expect(model.said()).toEqual([
      {
        type: "show_orchestrator_view",
        view: { kind: "graph", popover: "t1" },
        reason: "explicit",
        drawn: true,
      },
      // The popover closed as the link opened the page.
      { type: "leave_orchestrator_view", drawn: true },
    ]);
  });

  it('closes with its own ‹ as "up to the board", which the model decides', () => {
    motion(true);
    const model = mountWithModel();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    // Named for the tab it goes back to.
    expect(
      screen.getByRole("button", { name: "グラフ に戻る" }),
    ).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(model.said().at(-1)).toEqual({
      type: "leave_orchestrator_view",
      drawn: true,
    });
  });

  it("leaves the side buttons to the window's history, and follows it", () => {
    motion(true);
    const app = vi.fn();
    const uninstall = installHistoryButtons(document, app);
    try {
      const model = mountWithModel();
      openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
      model.settle({ kind: "task", id: 1 }, 2);
      const back = press(thread(), 3);
      expect(back.defaultPrevented).toBe(true);
      expect(app).toHaveBeenCalledWith("back");
      // The pane does not go back by itself: the model says where Back led.
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      model.move({ kind: "graph" }, "back", 1);
      expect(document.querySelector(".orchestrator-reading")).toBeNull();
      model.move({ kind: "task", id: 1 }, "forward", 2);
      expect(
        screen.getByRole("textbox", { name: "!1 への回答" }),
      ).toBeVisible();
      // Following the model says nothing back to it: the popover and the
      // page it opened are all it said.
      expect(model.said()).toHaveLength(2);
    } finally {
      uninstall();
    }
  });

  it("opens what a link names, and slides what Back brings in from the leading edge", () => {
    motion(false);
    const model = mountWithModel();
    model.move({ kind: "task", id: 2 }, "open", 2);
    const stage = document.querySelector(".orchestrator-stage");
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: 1 }, "open", 3);
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toBeVisible();
    model.move({ kind: "task", id: 2 }, "back", 2);
    expect(stage).toHaveAttribute("data-arrived", "back");
    model.move({ kind: "graph" }, "back", 1);
    expect(stage).toHaveAttribute("data-nav", "pop");
    expect(stage).not.toHaveAttribute("data-arrived");
    model.move({ kind: "task", id: 2 }, "forward", 2);
    expect(stage).toHaveAttribute("data-nav", "push");
    expect(model.said()).toEqual([]);
  });

  it("writes an escalation that left the board over its entry, rather than adding one", () => {
    motion(true);
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const value = (board: OrchestratorBoardWire) => (
      <AgentsValueProvider
        value={agentsValue({ board, dispatch, reportFailure: vi.fn() })}
      >
        <OrchestratorBoard
          snapshot={
            {
              workspaces: [],
              orchestratorView: {
                view: { kind: "graph" },
                seq: 0,
                arrived: "open",
              },
              historyEntry: 1,
            } as unknown as AppSnapshot
          }
        />
      </AgentsValueProvider>
    );
    const { rerender } = render(value(BOARD));
    moveTo = (id) => {
      rerender(
        <AgentsValueProvider
          value={agentsValue({
            board: BOARD,
            dispatch,
            reportFailure: vi.fn(),
          })}
        >
          <OrchestratorBoard
            snapshot={
              {
                workspaces: [],
                orchestratorView: {
                  view: { kind: "task", id },
                  seq: 1,
                  arrived: "open",
                },
                historyEntry: 2,
              } as unknown as AppSnapshot
            }
          />
        </AgentsValueProvider>,
      );
    };
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    dispatch.mockClear();
    rerender(value({ ...BOARD, answer: [] }));
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(dispatch).toHaveBeenCalledWith({
      type: "show_orchestrator_view",
      view: { kind: "graph" },
      drawn: true,
    });
  });

  it("puts the board's scroll back as each entry left it", () => {
    motion(true);
    const model = mountWithModel();
    const lanes = document.querySelector<HTMLElement>(".orchestrator-graph")!;
    lanes.scrollTop = 120;
    fireEvent.scroll(lanes);
    model.move({ kind: "graph" }, "open", 2);
    lanes.scrollTop = 0;
    fireEvent.scroll(lanes);
    model.move({ kind: "graph" }, "back", 1);
    expect(lanes.scrollTop).toBe(120);
  });
});

describe("the board's words", () => {
  it("says how long in one short word", () => {
    expect(span(45_000)).toBe("45s");
    expect(span(12 * 60_000)).toBe("12m");
    expect(span(3 * 3_600_000)).toBe("3h");
  });
});

describe("the answer composer", () => {
  function open() {
    motion(true);
    mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    return screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "!1 への回答",
    });
  }

  /**
   * A question with no options and no recommendation still has one quick
   * reply, 「OK」 (statiolake/project-items#306): one press answers it, and
   * the field still takes words.
   */
  it("offers 「OK」 as the one quick reply of a question with no options", () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "本番マイグレーションの実行承認",
          escalations: [
            questionWire({ question: { markdown: "どうする?", at: NOW } }),
          ],
        }),
      ],
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const row = document.querySelector(
      ".orchestrator-composer > .orchestrator-options",
    );
    expect(row).not.toBeNull();
    expect(row).not.toHaveAttribute("data-empty");
    expect(
      [...row!.querySelectorAll(".orchestrator-option")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["OK"]);
    expect(
      screen.getByRole("textbox", { name: "!1 への回答" }),
    ).toBeInTheDocument();
  });

  it("offers one obvious button for what is recommended: the option itself, marked 推奨, never a separate yes beside すすめてよい", () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "ログイン修正のレビュー公開",
          escalations: [
            questionWire({
              kind: "question",
              recommendation: {
                text: "レビューに公開する",
                option: "すすめてよい",
                reversible: true,
              },
              question: {
                markdown: "公開してよいか",
                at: NOW,
                options: ["すすめてよい", "直してほしい"],
              },
            }),
          ],
        }),
      ],
    });
    openFull(
      screen.getByRole("button", { name: /ログイン修正のレビュー公開/u }),
    );
    const row = screen.getByLabelText("クイック返信");
    // The recommended option is the default answer: last (`Answers`).
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "すすめてよい",
    ]);
    expect(row).not.toHaveTextContent("はい (推奨どおり)");
    // The recommendation is the primary fill and nothing drawn on it
    // (#263); its description says it to a screen reader.
    const recommended = row.lastElementChild!;
    expect(recommended).toHaveAttribute("data-kind", "primary");
    expect(recommended.querySelector(".orchestrator-option-tag")).toBeNull();
    expect(recommended.getAttribute("aria-description")).toMatch(/^推奨: /u);
    expect(row.firstElementChild).not.toHaveAttribute("data-kind");
  });

  it("offers an approval its approving answer as the one that goes on, on its page and in its details (statiolake/project-items#244)", () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "本番に出してよいか",
          escalations: [
            questionWire({
              kind: "approval",
              recommendation: undefined,
              question: {
                markdown: "出してよいか",
                at: NOW,
                // Its kind's buttons, as a release gives them.
                options: ["すすめてよい", "直してほしい"],
              },
            }),
          ],
        }),
      ],
    });
    const node = () =>
      screen.getByRole("button", { name: /本番に出してよいか/u });
    const labels = () =>
      [...screen.getByLabelText("クイック返信").children].map(
        (one) => one.textContent,
      );
    // In its details over the diagram.
    fireEvent.click(node());
    expect(labels()).toEqual(["直してほしい", "すすめてよい"]);
    fireEvent.keyDown(document.querySelector(".orchestrator-graph-popover")!, {
      key: "Escape",
    });
    // And on its page.
    openFull(node());
    expect(labels()).toEqual(["直してほしい", "すすめてよい"]);
    fireEvent.click(screen.getByRole("button", { name: "すすめてよい" }));
    expect(answerEscalation).toHaveBeenCalledWith(
      1,
      "すすめてよい",
      "すすめてよい",
      [],
    );
  });

  it("ends a direct talk from the task's details, beside the agent it is with, in the page's own words (statiolake/project-items#241)", () => {
    motion(true);
    const agent = (directTalk: number | undefined) => ({
      agentId: "agent-7",
      name: "member-7",
      live: true,
      resumable: false,
      status: "idle",
      ...(directTalk === undefined ? {} : { directTalk }),
    });
    for (const talking of [true, false]) {
      mount({
        ...BOARD,
        answer: [
          askingTask(1, {
            title: "直接話している",
            agents: [agent(talking ? NOW : undefined)] as TaskWire["agents"],
          }),
        ],
      });
      fireEvent.click(screen.getByRole("button", { name: /直接話している/u }));
      const popover = screen.getByRole("dialog", { name: /直接話している/u });
      const end = within(popover).queryByRole("button", {
        name: "直接会話を終了",
      });
      if (!talking) {
        expect(end).toBeNull();
      } else {
        // Among its places, never among the answers to the question.
        expect(end?.closest(".orchestrator-popover-places")).not.toBeNull();
        expect(end?.closest(".mac-answers")).toBeNull();
        fireEvent.click(end!);
        // It ends the talk without sending the composer's words, which the
        // board does not show: main keeps them and says so.
        expect(endDirectTalk).toHaveBeenCalledWith("agent-7");
      }
      cleanup();
    }
  });

  it("reads a completion's buttons as 完了 and 直してほしい: never 承認 nor approve", () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "ログイン修正の完了の報告",
          escalations: [
            questionWire({
              kind: "done",
              question: {
                markdown: "直した。証拠は PR に",
                at: NOW,
                options: ["完了", "直してほしい"],
              },
            }),
          ],
        }),
      ],
    });
    openFull(screen.getByRole("button", { name: /ログイン修正の完了の報告/u }));
    const row = screen.getByLabelText("クイック返信");
    // 「完了」 approves it: the answer that goes on, last (`Answers`).
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "完了",
    ]);
    const reading = document.querySelector(".orchestrator-reading")!;
    expect(reading).not.toHaveTextContent("承認");
    expect(reading).not.toHaveTextContent(/approv/iu);
  });

  it("promises no pictures on 完了 or a DevHub rule's リトライ, and says why on a press, sending nothing", async () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "ログイン修正の完了の報告",
          escalations: [
            questionWire({
              kind: "done",
              question: {
                markdown: "直した。証拠は PR に",
                at: NOW,
                options: ["完了", "直してほしい"],
              },
            }),
          ],
        }),
      ],
    });
    openFull(screen.getByRole("button", { name: /ログイン修正の完了の報告/u }));
    const field = screen.getByRole("textbox", { name: /!1 への回答/u });
    fireEvent.paste(field, {
      clipboardData: {
        files: [
          new File(
            [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
            "shot.png",
            { type: "image/png" },
          ),
        ],
      },
    });
    await screen.findByRole("button", { name: "shot.png を削除" });
    const row = screen.getByLabelText("クイック返信");
    // 直してほしい goes back to work with them; 完了 only closes the task.
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "直してほしい",
      "完了",
    ]);
    fireEvent.click(within(row).getByRole("button", { name: /^完了/u }));
    expect(answerEscalation).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "「完了」はタスクを閉じるだけで、画像はだれにも読まれません",
    );
    expect(
      screen.getByRole("button", { name: "shot.png を削除" }),
    ).toBeInTheDocument();
  });

  it("names a yes with no options by what it does", () => {
    motion(true);
    mount({
      ...BOARD,
      answer: [
        askingTask(1, {
          title: "本番マイグレーションの実行承認",
          escalations: [
            questionWire({
              recommendation: {
                text: "金曜の夜にマイグレーションを流す",
                reversible: true,
              },
              question: { markdown: "どうする?", at: NOW },
            }),
          ],
        }),
      ],
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const row = screen.getByLabelText("クイック返信");
    expect([...row.children].map((one) => one.textContent)).toEqual([
      "金曜の夜にマイグレーションを流す",
    ]);
  });

  it("puts the replies in that row, before the field", () => {
    open();
    const row = screen.getByLabelText("クイック返信");
    expect(row.parentElement?.firstElementChild).toBe(row);
    expect(row).not.toHaveAttribute("data-empty");
    expect(row.children).toHaveLength(2);
  });

  it("draws no hint line, only the field, the quick replies and Send", () => {
    open();
    const composer = document.querySelector(".orchestrator-composer")!;
    expect(composer).not.toHaveTextContent(/Markdown|to send|relays/u);
    expect(composer.querySelector(".orchestrator-composer-hint")).toBeNull();
    expect(
      screen.getByRole("button", { name: "!1 に回答を送信" }),
    ).toBeInTheDocument();
  });

  it("a press on the box's padding or the frame lands in the field, at the end", () => {
    const field = open();
    fireEvent.change(field, { target: { value: "実行して" } });
    for (const selector of [
      ".conversation-composer-box",
      ".orchestrator-composer",
      ".orchestrator-options",
    ]) {
      screen.getByRole("button", { name: "グラフ に戻る" }).focus();
      expect(fireEvent.mouseDown(document.querySelector(selector)!)).toBe(
        false,
      );
      expect(field).toHaveFocus();
      expect(field.selectionStart).toBe(4);
    }
  });

  it("a press on a quick reply does not take the keyboard into the field", () => {
    const field = open();
    const back = screen.getByRole("button", {
      name: "グラフ に戻る",
    });
    back.focus();
    const reply = screen.getByRole("button", { name: "保留" });
    expect(fireEvent.mouseDown(reply)).toBe(true);
    expect(field).not.toHaveFocus();
    expect(
      fireEvent.mouseDown(
        screen.getByRole("button", { name: "!1 に回答を送信" }),
      ),
    ).toBe(true);
    expect(field).not.toHaveFocus();
  });
});

/**
 * The Orchestrator row selected or not, as `AgentsApp` draws it: the left
 * pane unmounts while another place is shown, and mounts again on return.
 */
function mountScreen(
  board: OrchestratorBoardWire = BOARD,
  workspaces: readonly unknown[] = [],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  // One, as the page's own is (`useRaiseFailure`).
  const reportFailure = vi.fn();
  const view = (shown: boolean, now: OrchestratorBoardWire, state?: object) => (
    <AgentsValueProvider
      value={agentsValue({
        board: now,
        dispatch,
        reportFailure,
        repositoryStatus: { sequence: 0, workspaces: [] },
      })}
    >
      {shown ? (
        <OrchestratorBoard
          snapshot={
            { workspaces, orchestratorView: state } as unknown as AppSnapshot
          }
        />
      ) : null}
    </AgentsValueProvider>
  );
  const { rerender } = render(view(true, board));
  let seq = 0;
  moveTo = (id) => {
    seq += 1;
    rerender(
      view(true, board, {
        view: { kind: "task", id },
        seq,
        arrived: "open",
      }),
    );
  };
  return {
    dispatch,
    /** Another place is selected. */
    leave: (now: OrchestratorBoardWire = board) => {
      rerender(view(false, now));
    },
    /** The Orchestrator row again. */
    back: (now: OrchestratorBoardWire = board) => {
      rerender(view(true, now));
    },
  };
}

function thread(): HTMLElement {
  return document.querySelector<HTMLElement>(".orchestrator-thread")!;
}

describe("leaving the Orchestrator screen and coming back", () => {
  // Back (prefix+h), a click on the Sidebar's Orchestrator row and
  // `devhub --tell focus orchestrator` all select the row, and the page
  // draws the pane again: each lands on what was left.
  it.each(["prefix+h", "a Sidebar click", "focus orchestrator"])(
    "via %s, is back on the open escalation, scrolled as it was, with the draft",
    (_path) => {
      motion(false);
      const screenNow = mountScreen();
      openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
      fireEvent.change(screen.getByRole("textbox", { name: "!1 への回答" }), {
        target: { value: "書きかけ" },
      });
      thread().scrollTop = 120;
      fireEvent.scroll(thread());
      screenNow.leave();
      expect(document.querySelector(".orchestrator-board")).toBeNull();
      screenNow.back();
      expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
      // Shown where it was, not slid in again.
      const stage = document.querySelector(".orchestrator-stage");
      expect(stage).toHaveAttribute("data-nav", "push");
      expect(stage).toHaveAttribute("data-restored", "true");
      expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
        "書きかけ",
      );
      expect(thread().scrollTop).toBe(120);
      // And Esc still goes back to the board, as from any reading.
      fireEvent.keyDown(thread(), { key: "Escape" });
      expect(stage).toHaveAttribute("data-nav", "pop");
    },
  );

  it("lands on the board when it was left there", () => {
    motion(true);
    const screenNow = mountScreen();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.click(screen.getByRole("button", { name: "グラフ に戻る" }));
    screenNow.leave();
    screenNow.back();
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });

  it("reads a question that came while it was away from the top", () => {
    motion(true);
    const screenNow = mountScreen();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    thread().scrollTop = 7;
    fireEvent.scroll(thread());
    screenNow.leave();
    const more: OrchestratorBoardWire = {
      ...BOARD,
      inProgress: [],
      answer: [
        ...BOARD.answer,
        {
          ...BOARD.inProgress[0]!,
          state: "answer",
          escalations: [
            ...BOARD.inProgress[0]!.escalations,
            questionWire({
              id: 9,
              taskId: 2,
              question: { markdown: "B も試す?", at: NOW },
            }),
          ],
        },
      ],
    };
    screenNow.back(more);
    expect(within(thread()).getByText("B も試す?")).toBeInTheDocument();
    expect(thread().scrollTop).toBe(0);
  });

  it("falls back to the board when the task was done meanwhile", () => {
    motion(true);
    const screenNow = mountScreen();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    screenNow.leave();
    const closed: OrchestratorBoardWire = { ...BOARD, answer: [] };
    screenNow.back(closed);
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("falls back to the board when the task is gone", () => {
    motion(true);
    const screenNow = mountScreen();
    toGraph();
    openFull(screen.getByRole("button", { name: /リトライ方針/u }));
    screenNow.leave();
    screenNow.back({ ...BOARD, inProgress: [] });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });
});

describe("going to a Workspace from a task", () => {
  const WORKSPACES = [
    {
      id: "w-pay",
      label: "payments",
      root: "/w/payments",
      location: LOCAL,
      agents: [{ id: "a1" }],
    },
    { id: "w-ops", label: "ops", root: "/w/ops", location: LOCAL, agents: [] },
  ];

  it("offers each agent's Workspace — a stopped one's by its folder's — by name with a folder, no tooltip", () => {
    motion(true);
    mountScreen(
      {
        ...BOARD,
        answer: [
          {
            ...BOARD.answer[0]!,
            agents: [
              ...BOARD.answer[0]!.agents,
              {
                agentId: "gone",
                name: "ops-fix",
                live: false,
                resumable: true,
                workspaceId: "w-ops",
              },
            ],
          },
        ],
      },
      WORKSPACES,
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const pay = screen.getByRole("link", { name: "ワークスペース payments" });
    expect(pay).toHaveTextContent("payments");
    expect(pay.querySelector("svg")).not.toBeNull();
    expect(pay).not.toHaveAttribute("title");
    // Beside the agent it is the Workspace of.
    expect(pay.previousElementSibling).toHaveTextContent("payments-migration");
    expect(
      screen.getByRole("link", { name: "ワークスペース ops" }),
    ).toBeInTheDocument();
  });

  it("selects a task's Workspace from its popover's line of places, as the sidebar does, by click or by t", () => {
    motion(true);
    const agent = BOARD.answer[0]!.agents[0]!;
    const screenNow = mountScreen(
      {
        ...BOARD,
        inProgress: [{ ...BOARD.inProgress[0]!, agents: [agent] }],
      },
      WORKSPACES,
    );
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%2 リトライ方針/u }));
    const popover = screen.getByRole("dialog");
    // Under the head, in the one line of places (no label, no `dl`).
    const places = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-places",
    )!;
    const terminal = within(places).getByRole("link", {
      name: "ワークスペース payments (t)",
    });
    fireEvent.click(terminal);
    expect(screenNow.dispatch).toHaveBeenLastCalledWith({
      type: "select_context",
      context: { kind: "workspace", workspaceId: "w-pay" },
      reason: "explicit",
    });
    screenNow.dispatch.mockClear();
    fireEvent.keyDown(
      within(popover).getByRole("button", { name: /ピン留め/u }),
      {
        key: "t",
      },
    );
    expect(screenNow.dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "workspace", workspaceId: "w-pay" },
      reason: "explicit",
    });
  });

  it("selects the Workspace of an escalation's task from its popover: its agent's, by click or Enter", () => {
    motion(true);
    const screenNow = mountScreen(BOARD, WORKSPACES);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    const popover = screen.getByRole("dialog");
    const places = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-places",
    )!;
    // A button, so the keyboard reaches it: Tab to it, Enter presses it.
    const workspace = within(places).getByRole("link", {
      name: "ワークスペース payments",
    });
    expect(workspace.tagName).toBe("BUTTON");
    screenNow.dispatch.mockClear();
    fireEvent.click(workspace);
    expect(screenNow.dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "workspace", workspaceId: "w-pay" },
      reason: "explicit",
    });
    // `t` is the task popover's: here it may be the start of an answer.
    screenNow.dispatch.mockClear();
    fireEvent.keyDown(within(popover).getByLabelText("!1 の本文"), {
      key: "t",
    });
    expect(screenNow.dispatch).not.toHaveBeenCalled();
  });

  it("goes there explicitly, and Back comes back to the task", () => {
    motion(true);
    const screenNow = mountScreen(BOARD, WORKSPACES);
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.change(screen.getByRole("textbox", { name: "!1 への回答" }), {
      target: { value: "確認中" },
    });
    fireEvent.click(
      screen.getByRole("link", { name: "ワークスペース payments" }),
    );
    expect(screenNow.dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "workspace", workspaceId: "w-pay" },
      reason: "explicit",
    });
    // The Workspace is selected; then Back (prefix+h) selects the row again.
    screenNow.leave();
    screenNow.back();
    expect(screen.getByRole("textbox", { name: "!1 への回答" })).toHaveValue(
      "確認中",
    );
    // The agent chip still shows the agent.
    fireEvent.click(screen.getByRole("link", { name: /payments-migration/u }));
    expect(screenNow.dispatch).toHaveBeenLastCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: "a1" },
      reason: "explicit",
    });
  });
});

describe("a question's view: its contact agent and its pull requests", () => {
  it("shows the contact agent's pill alone, and each pull request on a row of its own", () => {
    motion(true);
    const asking = BOARD.answer[0]!;
    mount({
      ...BOARD,
      answer: [
        {
          ...asking,
          agents: [
            ...asking.agents,
            {
              agentId: "a2",
              name: "payments-review",
              status: "idle",
              live: true,
              resumable: false,
            },
          ],
          escalations: asking.escalations.map((one) => ({
            ...one,
            agentId: "a2",
          })),
          pulls: [
            {
              url: "https://github.com/acme/app/pull/7",
              repo: "acme/app",
              number: 7,
              title: "列 c を追加",
              state: "open",
              checks: "failing",
              additions: 120,
              deletions: 8,
            },
          ],
        },
      ],
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      screen.getByRole("link", { name: /payments-review/u }),
    ).toBeVisible();
    expect(
      screen.queryByRole("link", { name: /payments-migration/u }),
    ).toBeNull();
    const pulls = screen.getByRole("list", { name: "プルリクエスト" });
    expect(within(pulls).getByRole("button")).toHaveTextContent(
      "acme/app#7列 c を追加オープンCI 失敗+120 −8",
    );
    // Not a pill as well.
    expect(
      document.querySelectorAll(
        ".orchestrator-reading-refs .is-link[title*='/pull/7']",
      ),
    ).toHaveLength(0);
  });
});

describe("the グラフ tab", () => {
  const PLAN: OrchestratorBoardWire = {
    ...BOARD,
    waiting: [
      taskWire({
        id: 3,
        title: "リリース",
        state: "waiting",
        plan: {
          state: "waiting",
          after: [
            {
              ref: "t2",
              kind: "task",
              satisfied: false,
              short: "#2 の後",
              words: "%2",
            },
            {
              ref: "g1",
              kind: "gate",
              satisfied: false,
              short: "#9",
              words: "gate=1",
            },
          ],
          before: [],
          risk: "late",
        },
      }),
    ],
    plan: {
      gates: [
        {
          id: 1,
          ref: "g1",
          state: "open",
          conditions: [
            {
              words: "changed acme/app#9",
              short: "#9 が変わったら",
              full: "#9 が変わったら (changed acme/app#9)",
              urls: ["https://github.com/acme/app/pull/9"],
            },
          ],
          by: "upstream maintainer",
          after: [],
          before: ["t3"],
          stalled: true,
        },
      ],
    },
  };

  it("puts the keys on the nodes awaiting an answer from the header's 回答待ち, one after another", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: { running: [], limit: 5, order: [1] },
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
    expect(barItem("orchestrator.processing").tooltip).toContain("（なし）");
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
        plan: { ...PLAN.plan, run: { running: [], limit: 5, order: [1] } },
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
        plan: { ...PLAN.plan, run: { running: [], limit: 5, order: [1] } },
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
        plan: { ...PLAN.plan, run: { running: [], limit: 5, order: [1] } },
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
    const css = readFileSync(join(__dirname, "orchestrator.css"), "utf8");
    const reduce = [
      ...css.matchAll(
        /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g,
      ),
    ]
      .map((one) => one[1]!)
      .find((one) => one.includes("[data-beat]"));
    expect(reduce).toBeDefined();
    expect(reduce).toContain("orchestrator-node-arrive-light");
    expect(reduce).not.toMatch(/orchestrator-node-arrive[^-]/);
    // Not cut to an instant with the rest of the page: the light is how
    // the node is found.
    const tokens = readFileSync(
      join(__dirname, "../styles/tokens.css"),
      "utf8",
    );
    const cut =
      /:not\(([^)]*)\)::after\s*\{\s*transition-duration: 0\.01ms/.exec(
        tokens.replace(/\/\*[\s\S]*?\*\//g, ""),
      );
    expect(cut?.[1]).toContain(".orchestrator-node[data-beat]");
  });

  it("groups the header's counts by whose move it is, from the tasks' states", () => {
    mount({
      ...PLAN,
      plan: {
        ...PLAN.plan,
        run: {
          running: [2],
          accepted: [5],
          limit: 5,
          order: [1, 2, 3],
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
          running: [2],
          limit: 5,
          order: [1, 2, 3],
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
    expect(barItem("orchestrator.checking").tooltip).not.toContain("（なし）");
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

  it("shows, on a gate DevHub cannot check, when it was last checked and when the next check is due", () => {
    const now = Date.now();
    const at = (ms: number) => {
      const date = new Date(ms);
      const two = (n: number) => String(n).padStart(2, "0");
      return `${two(date.getHours())}:${two(date.getMinutes())}`;
    };
    const last = now - 10 * 60_000;
    const next = now + 20 * 60_000;
    const { stalled: _stalled, ...gateBase } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gateBase,
            conditions: [
              {
                words: "external 'Bob の承認'",
                short: "「Bob の承認」",
                full: "「Bob の承認」",
              },
            ],
            by: "human: Bob",
            check: {
              everyMs: 30 * 60_000,
              lastAt: last,
              lastNote: "Slack: まだ返事なし",
              nextAt: next,
            },
          },
        ],
      },
    });
    toGraph();
    const gate = screen.getByRole("button", {
      name: /ゲート 1 「Bob の承認」/u,
    });
    expect(gate.querySelector("[data-check]")).toHaveTextContent(
      `確認 ${at(last)} → 次回 ${at(next)}`,
    );
    expect(gate).toHaveAccessibleName(
      new RegExp(`確認 ${at(last)} → 次回 ${at(next)}`, "u"),
    );
    // The rest on hover: who, and what the last check found.
    expect(gate.getAttribute("title")).toContain("担当: human: Bob");
    expect(gate.getAttribute("title")).toContain("“Slack: まだ返事なし”");
  });

  it("opens any task node as a popover: its Issue and pull requests as item links in one line, no state of its own", () => {
    motion(true);
    const dispatch = mount({
      ...PLAN,
      inProgress: [
        taskWire({
          id: 2,
          title: "リトライ方針",
          state: "processing",
          issue: {
            url: "https://github.com/acme/app/issues/5",
            repo: "acme/app",
            number: 5,
            title: "リトライを指数バックオフに",
            state: "open",
            assignees: ["me"],
            lanes: ["ほぼ完了"],
          },
          pulls: [
            {
              url: "https://github.com/acme/app/pull/9",
              repo: "acme/app",
              number: 9,
              title: "バックオフ",
              state: "open",
            },
          ],
          plan: {
            state: "runnable",
            after: [],
            before: ["t3"],
            place: { kind: "checking" },
          },
        }),
      ],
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
      drawn: true,
    });
    const popover = screen.getByRole("dialog", { name: /%2 リトライ方針/u });
    // A popup at its tier, over every region drawn over the board
    // (`stacking.test.ts`).
    expect(screen.getByRole("dialog")).toHaveClass(
      "orchestrator-graph-popover",
    );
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
      drawn: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Keyboard-reachable: each task node is a button in the tab order.
    expect(node.tabIndex).toBe(0);
  });

  it("follows Back and Forward onto a popover, and off it", () => {
    motion(true);
    const model = mountWithModel(PLAN);
    toGraph();
    model.move({ kind: "graph", popover: "g1" }, "forward", 7);
    expect(screen.getByRole("dialog", { name: /^ゲート 1 /u })).toBeVisible();
    model.move({ kind: "graph", popover: "t3" }, "forward", 8);
    expect(screen.getByRole("dialog", { name: /%3 リリース/u })).toBeVisible();
    model.move({ kind: "graph" }, "back", 6);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a gate in full in its popover: a long note, a long word, an unbroken URL", () => {
    const what = `Bob が ${"ステージングで確認して ".repeat(8)}OK と言うこと`;
    const url = `https://example.com/${"a".repeat(180)}`;
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                words: `external '${what.slice(0, 59)}…'`,
                short: `「${what.slice(0, 24)}」`,
                full: `「${what}」`,
              },
            ],
            note: `確認の手順: ${url} を開いて ${"手順を読む ".repeat(10)}`,
            by: "human: Bob",
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    // Uncut: the whole condition, the whole note with its URL.
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      what,
    );
    expect(
      popover.querySelector(".orchestrator-popover-note"),
    ).toHaveTextContent(url);
    expect(popover).toHaveTextContent("手順を読む ".repeat(10).trim());
  });

  it("says a gate's condition once: no Waiting for row repeating its heading", () => {
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    const full = "「Bob がステージングで OK と言う」";
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [{ words: "external 'Bob'", short: full, full }],
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    const said = (popover.textContent ?? "").split(full).length - 1;
    expect(said).toBe(1);
    expect(popover).not.toHaveTextContent("待っているもの");
  });

  it("links a URL an external gate waits on, in its popover's heading, and opens it", () => {
    const url = "https://example.com/deploys/42";
    const { stalled: _stalled, ...gate } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                words: `external '${url} が緑'`,
                short: `「${url.slice(0, 24)}」`,
                full: `「${url} が緑」`,
              },
            ],
          },
        ],
      },
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    // Said once, in the heading, its URL linked there.
    expect(popover).not.toHaveTextContent("待っているもの");
    const heading = popover.querySelector(".orchestrator-task-title")!;
    const link = within(heading as HTMLElement).getByRole("link", {
      name: /example\.com/u,
    });
    link.focus();
    expect(link).toHaveFocus();
    fireEvent.click(link);
    expect(openLink).toHaveBeenCalledWith(url, undefined);
  });

  /** PLAN with its gate's pull request read, titled or not. */
  function titledGate(title: string | undefined): OrchestratorBoardWire {
    const gate = PLAN.plan.gates[0]!;
    const condition = gate.conditions[0]!;
    const waiting = PLAN.waiting[0]!;
    return {
      ...PLAN,
      waiting: [
        {
          ...waiting,
          plan: {
            ...waiting.plan,
            after: waiting.plan.after.map((one) =>
              one.ref === "g1"
                ? { ...one, urls: ["https://github.com/acme/app/pull/9"] }
                : one,
            ),
          },
        },
      ],
      plan: {
        gates: [
          {
            ...gate,
            conditions: [
              {
                ...condition,
                item: {
                  url: "https://github.com/acme/app/pull/9",
                  kind: "pr",
                  state: "open",
                  ...(title === undefined ? {} : { title }),
                },
              },
            ],
          },
        ],
      },
    };
  }

  it("names a gate's pull request by its title: the heading, its row, the chips elsewhere", () => {
    mount(titledGate("Fix the login race"));
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "#9 が変わったら「Fix the login race」",
    );
    // Its number at the head's left, as on its node.
    expect(
      popover.querySelector(".orchestrator-task-head > :first-child"),
    ).toHaveTextContent("ゲート 1");
    // Its item on the shared row, with its title.
    expect(popover.querySelector(".orchestrator-pull")).not.toBeNull();
    expect(popover).toHaveTextContent("Fix the login race");
    // The task waiting on it says nothing of it: the diagram's line does.
    fireEvent.keyDown(popover, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const task = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(task).not.toHaveTextContent("この後");
  });

  it("names the workflow step a task is at, after its state on its node and under its title in the popover; nothing when it matches none", () => {
    const plan = (workflow: TaskWire["workflow"]): OrchestratorBoardWire => ({
      ...BOARD,
      waiting: [
        taskWire({
          id: 3,
          title: "リリース",
          state: "waiting",
          plan: { state: "waiting", after: [] },
          ...(workflow === undefined ? {} : { workflow }),
        }),
      ],
    });
    const open = (board: OrchestratorBoardWire) => {
      mount(board);
      toGraph();
      fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
      return screen.getByRole("dialog", { name: /%3 リリース/u });
    };
    for (const workflow of [
      { project: "acme/1", status: "matched", name: "Review" },
      { project: "acme/1", status: "unmatched" },
      undefined,
    ] as const) {
      const popover = open(plan(workflow));
      const node = screen.getByRole("button", { name: /%3 リリース/u });
      const step = workflow?.status === "matched" ? workflow.name : undefined;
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

  it("falls back to the condition and the link's id when the title is unknown", () => {
    mount(titledGate(undefined));
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /^ゲート 1 /u }));
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "#9 が変わったら (changed acme/app#9)",
    );
    expect(popover).toHaveTextContent("acme/app#9");
  });

  it("does not list a task's predecessors or successors: the diagram's lines say them", () => {
    const waiting = PLAN.waiting[0]!;
    mount({
      ...PLAN,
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
                short: "#8 の後",
                words: "%8",
              },
            ],
          },
        },
      ],
    });
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(popover).not.toHaveTextContent("リトライ方針 (%2)");
    expect(popover).not.toHaveTextContent("この後");
    expect(popover).not.toHaveTextContent("After");
    // The heading is the title, the id small beside it.
    expect(popover.querySelector(".orchestrator-task-title")).toHaveTextContent(
      "リリース",
    );
  });

  /** PLAN with question #1's contact agent `a1`, in the state given, and a link. */
  function contactPlan(agent: Partial<TaskAgentWire>): OrchestratorBoardWire {
    const task = PLAN.answer[0]!;
    return {
      ...PLAN,
      answer: [
        {
          ...task,
          agents: [{ ...task.agents[0]!, ...agent }],
          escalations: [
            {
              ...task.escalations[0]!,
              agentId: "a1",
              links: ["https://github.com/acme/app/issues/5"],
            },
          ],
        },
      ],
    };
  }

  it("routes a task's links by its Workspace: the question's agent's, else %N's, else the latest open's, else a stopped one's, else its repository's one open Workspace", () => {
    const agent = (agentId: string, live: boolean, workspaceId?: string) =>
      ({ agentId, live, workspaceId }) as TaskAgentWire;
    const task = (over: Partial<TaskWire>) =>
      ({ agents: [], ...over }) as unknown as TaskWire;
    const workspaces = [
      { id: "wa", agents: [{ id: "a" }] },
      { id: "wb", agents: [{ id: "b" }] },
      { id: "wc", agents: [] },
    ] as unknown as AppSnapshot["workspaces"];
    const none = { sequence: 0, workspaces: [] };
    const agents = [
      agent("a", true),
      agent("b", true),
      agent("c", false, "wc"),
    ];
    const target = (
      one: TaskWire,
      prefer?: string,
      repositories: RepositoryStatusWire = none,
    ) => taskLinkTarget(one, workspaces, repositories, prefer);
    expect(target(task({ agents }), "a")).toEqual({
      workspaceId: "wa",
      agentId: "a",
    });
    // A stopped question's agent: still its Workspace, none beside.
    expect(target(task({ agents, primaryAgentId: "a" }), "c")).toEqual({
      workspaceId: "wc",
    });
    expect(target(task({ agents, primaryAgentId: "a" }), "x")).toEqual({
      workspaceId: "wa",
      agentId: "a",
    });
    expect(target(task({ agents }))).toEqual({
      workspaceId: "wb",
      agentId: "b",
    });
    // No agent open: still the task's Workspace, nothing to show beside.
    expect(target(task({ agents: [agent("c", false, "wc")] }))).toEqual({
      workspaceId: "wc",
    });
    // No agent's Workspace open: its repository's, when only one is.
    const issue = {
      issue: { url: "u", repo: "Acme/App", number: 1 },
    } as Partial<TaskWire>;
    const repo = (workspaceId: string) => ({
      workspaceId,
      issueRepository: { owner: "acme", repository: "app" },
    });
    expect(
      target(task({ ...issue, agents: [agent("x", false)] }), undefined, {
        sequence: 0,
        workspaces: [repo("wb"), repo("gone")],
      }),
    ).toEqual({ workspaceId: "wb" });
    // Several (worktrees): none of them is the task's.
    expect(
      target(task(issue), undefined, {
        sequence: 0,
        workspaces: [repo("wb"), repo("wc")],
      }),
    ).toBe(undefined);
    expect(target(task({ agents: [] }), "x")).toBe(undefined);
  });

  it("opens a question popover's link chip in its task's Workspace though no agent of it is open", () => {
    motion(true);
    mount(contactPlan({ live: false, workspaceId: "w2" }), [
      { id: "w1", root: "/w/one", location: LOCAL, agents: [] },
      { id: "w2", root: "/w/two", location: LOCAL, agents: [] },
    ]);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    const popover = screen.getByRole("dialog");
    fireEvent.click(
      within(popover).getByRole("link", { name: /Issue app#5/u }),
    );
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/app/issues/5",
      { workspaceId: "w2" },
    );
  });

  it("opens a popover's Issue link in its task's Workspace though no agent of it is open", () => {
    motion(true);
    const board = contactPlan({ live: false, workspaceId: "w2" });
    const task = board.answer[0]!;
    mount(
      {
        ...board,
        answer: [
          {
            ...task,
            escalations: [],
            issue: {
              url: "https://github.com/acme/app/issues/7",
              repo: "acme/app",
              number: 7,
              title: "行の Issue",
              state: "open",
            },
          },
        ],
      },
      [
        { id: "w1", root: "/w/one", location: LOCAL, agents: [] },
        { id: "w2", root: "/w/two", location: LOCAL, agents: [] },
      ],
    );
    toGraph();
    fireEvent.click(
      screen.getByRole("button", { name: /%1 本番マイグレーション/u }),
    );
    const popover = screen.getByRole("dialog");
    fireEvent.click(within(popover).getByRole("link", { name: /#7/u }));
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/app/issues/7",
      { workspaceId: "w2" },
    );
  });

  it("opens the popover's pills as everywhere: the contact agent jumps, a link opens in its Workspace's browser, and the popover stays its entry's", () => {
    motion(true);
    const dispatch = mount(contactPlan({ live: true }), [
      { id: "w2", root: "/w/two", location: LOCAL, agents: [{ id: "a1" }] },
    ]);
    toGraph();
    const asking = screen.getByRole("button", {
      name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
    });
    fireEvent.click(asking);
    const popover = screen.getByRole("dialog");
    fireEvent.click(
      within(popover).getByRole("link", { name: /Issue app#5/u }),
    );
    expect(openLink).toHaveBeenCalledWith(
      "https://github.com/acme/app/issues/5",
      { workspaceId: "w2", agentId: "a1" },
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    fireEvent.click(
      within(popover).getByRole("link", {
        name: /payments-migration/u,
      }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: "a1" },
      reason: "explicit",
    });
    // Back from the agent comes back to it, open.
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("resumes a stopped contact agent from the popover and goes to it: once, however many clicks, 再開中… meanwhile", async () => {
    motion(true);
    let finish: (id: string) => void = () => undefined;
    resumeAgent.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    mount(contactPlan({ live: false, resumable: true, status: undefined }));
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    // The contact's pill, once: in the head, as who the question is for.
    const pill = within(screen.getByRole("dialog")).getByRole("link", {
      name: /payments-migration/u,
    });
    expect(pill).toHaveTextContent("停止中 · 再開可能");
    // Nothing known of what it runs on: no fact, no placeholder (#258).
    expect(pill.querySelector(".mac-place-chip-fact")).toBeNull();
    // The press opens its ended conversation; its 「再開」 resumes.
    fireEvent.click(pill);
    expect(resumeAgent).not.toHaveBeenCalled();
    const ended = document.querySelector<HTMLElement>(".ended-conversation")!;
    const resume = within(ended).getByRole("button", { name: "再開" });
    fireEvent.click(resume);
    fireEvent.click(resume);
    expect(resumeAgent).toHaveBeenCalledTimes(1);
    expect(resumeAgent).toHaveBeenCalledWith("a1");
    expect(resume).toHaveTextContent("再開中…");
    await act(async () => {
      finish("resumed-agent");
      await Promise.resolve();
    });
    // Main jumped to it; the ended conversation closed.
    expect(document.querySelector(".ended-conversation")).toBeNull();
  });

  it("says the model and effort an Agent runs on, on its pill after its name; small on a node, in the tooltip", () => {
    motion(true);
    mount(contactPlan({ runs: { model: "Opus 4.5", effort: "high" } }));
    toGraph();
    const node = screen.getByRole("button", {
      name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
    });
    // The node's pill is the name alone; the facts are its tooltip's.
    const small = node.querySelector('.mac-place-chip[data-size="small"]')!;
    expect(small.querySelector(".mac-place-chip-fact")).toBeNull();
    expect(small).toHaveAttribute(
      "title",
      expect.stringContaining("モデル Opus 4.5 · Effort high"),
    );
    fireEvent.click(node);
    const pill = within(screen.getByRole("dialog")).getByRole("link", {
      name: /payments-migration/u,
    });
    const fact = pill.querySelector(".mac-place-chip-facts")!;
    expect(
      [...fact.querySelectorAll(".mac-place-chip-fact")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["Opus 4.5", "high"]);
    expect(
      pill
        .querySelector(".mac-place-chip-name")!
        .compareDocumentPosition(fact) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(pill).toHaveAttribute(
      "title",
      expect.stringContaining("モデル Opus 4.5 · Effort high"),
    );
  });

  it("says the model alone of an Agent whose CLI has no effort", () => {
    motion(true);
    mount(contactPlan({ runs: { model: "gpt-5" } }));
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    const pill = within(screen.getByRole("dialog")).getByRole("link", {
      name: /payments-migration/u,
    });
    expect(pill.querySelector(".mac-place-chip-facts")).toHaveTextContent(
      /^gpt-5$/u,
    );
    expect(pill.getAttribute("title")).not.toMatch(/Effort/u);
  });

  it("stays put and reports a failed resume", async () => {
    motion(true);
    const failure = new Error("its CLI no longer has the session");
    resumeAgent.mockRejectedValue(failure);
    mount(contactPlan({ live: false, resumable: true, status: undefined }));
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    // The contact's pill, once: in the head, as who the question is for.
    const pill = within(screen.getByRole("dialog")).getByRole("link", {
      name: /payments-migration/u,
    });
    fireEvent.click(pill);
    const ended = document.querySelector<HTMLElement>(".ended-conversation")!;
    await act(async () => {
      fireEvent.click(within(ended).getByRole("button", { name: "再開" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reportFailure).toHaveBeenCalledWith(failure);
    expect(document.querySelector(".ended-conversation")).not.toBeNull();
    expect(pill).toHaveTextContent("停止中 · 再開可能");
  });

  it("opens a node awaiting an answer as a popover over the diagram, answerable there; a link goes to the full view, and Back to the diagram", async () => {
    motion(true);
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
      drawn: true,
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
    // The keys are in the body: they scroll it.
    expect(body).toHaveFocus();
    expect(body.tabIndex).toBe(0);
    // The node again closes it; Escape does too, and gives the node the keys.
    fireEvent.click(asking);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(asking);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asking).toHaveFocus();
    // A click outside closes it.
    fireEvent.click(asking);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A link to it: the full view, Back named for the diagram.
    openFull(asking);
    const back = screen.getByRole("button", { name: "グラフ に戻る" });
    expect(back).toHaveTextContent(/^グラフ$/u);
    fireEvent.click(back);
    expect(document.querySelector(".orchestrator-graph")).not.toBeNull();
  });

  it("shows a task whole from the button at its details' top right, the same head on its page without it", () => {
    motion(true);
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
  });

  it("does not say what a question was raised in, in its popover or its view", () => {
    motion(true);
    const asking = PLAN.answer[0]!;
    mount({
      ...PLAN,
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
    motion(true);
    const asking = PLAN.answer[0]!;
    const popover = (origin: "member" | "leader" | "devhub") => {
      cleanup();
      mount({
        ...PLAN,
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
    motion(true);
    const asking = PLAN.answer[0]!;
    mount({
      ...PLAN,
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
    expect(cause).toHaveTextContent(
      "DevHub が起票 (devhub_bug card_read acme/app#5 not-found)",
    );
    expect(cause?.textContent?.match(/devhub_bug/gu)).toHaveLength(1);
  });

  it("names the task's actions by their buttons alone, and a link chip once", () => {
    motion(true);
    const asking = PLAN.answer[0]!;
    const url = "https://github.com/acme/payments/issues/412";
    mount({
      ...PLAN,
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

  /** A question of a realistic length on a task with an Issue and PRs. */
  function richQuestion(): OrchestratorBoardWire {
    const board = contactPlan({ live: true });
    const asking = board.answer[0]!;
    const pull = (number: number) => ({
      url: `https://github.com/acme/app/pull/${String(number)}`,
      repo: "acme/app",
      number,
      title: `PR ${String(number)}`,
      state: "open",
    });
    return {
      ...board,
      answer: [
        {
          ...asking,
          issue: {
            url: "https://github.com/acme/app/issues/5",
            repo: "acme/app",
            number: 5,
            title: "移行の Issue",
            state: "open",
          },
          pulls: [pull(11), pull(12), pull(13)],
          escalations: asking.escalations.map((one) => ({
            ...one,
            question: {
              ...one.question,
              markdown: [
                "## 背景",
                "本番の `orders` テーブルに列を追加するマイグレーションを、今夜のメンテナンス枠で実行したい。",
                "ステージングでは 3 回流して問題なし。所要は約 4 分、その間は書き込みが止まる。",
                "## 選択肢",
                "1. 今夜実行する（推奨）",
                "2. 来週の枠まで待つ",
                "## 影響",
                ...Array.from(
                  { length: 8 },
                  (_, at) =>
                    `- 影響 ${String(at + 1)}: 下流の集計ジョブは再実行が必要になる。`,
                ),
                "```sql",
                "ALTER TABLE orders ADD COLUMN settled_at timestamptz;",
                "```",
              ].join("\n"),
            },
          })),
          workflow: { project: "acme/1", status: "matched", name: "Review" },
        },
      ],
    } as OrchestratorBoardWire;
  }

  it("holds the answer — its options and its words together — at the popover's foot while the question scrolls above it", () => {
    motion(true);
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
    const footer = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    // The options and the field, together in it; the way to the full view
    // is not (it scrolls with the question).
    expect(
      within(footer).getByRole("textbox", { name: "!1 への回答" }),
    ).toBeVisible();
    expect(within(footer).getAllByRole("button").length).toBeGreaterThan(1);
    expect(within(footer).queryByRole("button", { name: /^Open/u })).toBeNull();
    // Last in the popover (what scrolls), held at its foot on the sticky
    // layer of the z-index scale, never a literal.
    const last = [...popover.querySelectorAll("*")].at(-1)!;
    expect(footer.contains(last)).toBe(true);
    const css = readFileSync(
      "src/shell/agents/orchestrator.css",
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
    const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].find(
      ([, selector]) => selector?.trim() === ".orchestrator-popover-foot",
    )![2]!;
    expect(rule).toMatch(/position:\s*sticky/u);
    expect(rule).toMatch(/bottom:/u);
    expect(rule).toMatch(/background:/u);
    expect(rule).toMatch(/z-index:\s*var\(--z-sticky\)/u);
    // The composer keeps its own room above its answers there, as
    // everywhere: the question scrolls under the foot, and the recommended
    // answer must not touch it (statiolake/project-items#223).
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
    const own = rules.find(
      ([, selector]) =>
        selector?.trim() === ".orchestrator-composer.conversation-composer",
    )![2]!;
    expect(own).toMatch(/padding:\s*var\(--space-2\)/u);
    const inFoot = rules.find(
      ([, selector]) =>
        selector?.trim() ===
        ".orchestrator-popover-foot .orchestrator-composer.conversation-composer",
    )![2]!;
    expect(inFoot).not.toMatch(/padding(?:-top)?:/u);
  });

  /** A PNG as the clipboard or a drop hands it over. */
  const shot = () =>
    new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7])],
      "shot.png",
      { type: "image/png" },
    );

  // project-items#180: the composer names whom the words go to, as main says.
  it.each([
    ["member", "%3 のメンバーに指示"],
    ["leader", "%3 のリーダーに指示"],
  ] as const)(
    "names the instruction's recipient as main decides it: %s",
    (to, placeholder) => {
      mount({
        ...PLAN,
        waiting: PLAN.waiting.map((one) => ({ ...one, instructTo: to })),
      });
      toGraph();
      fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
      const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
      expect(
        within(popover).getByRole("textbox", { name: "%3 についての指示" }),
      ).toHaveAttribute("placeholder", placeholder);
    },
  );

  it("ends a task's popover with the instruction's composer: words and pictures, sent with ⌘Return, no Instruct button", async () => {
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const popover = screen.getByRole("dialog", { name: /%3 リリース/u });
    expect(
      within(popover).queryByRole("button", { name: /Instruct/u }),
    ).toBeNull();
    // No question: no modes, the instruction alone.
    expect(within(popover).queryByRole("radiogroup")).toBeNull();
    const foot = popover.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const last = [...popover.querySelectorAll("*")].at(-1)!;
    expect(foot.contains(last)).toBe(true);
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    // A pasted picture: a thumbnail over the field, with its own Remove,
    // and placed in the words by its name, where the person moves it.
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    const remove = await within(foot).findByRole("button", {
      name: "shot.png を削除",
    });
    expect(field).toHaveValue("![shot](shot.png)\n");
    // Removed from the keyboard: the keys go back to the field, and its
    // place in the words goes with it.
    remove.focus();
    fireEvent.click(remove);
    expect(
      within(foot).queryByRole("button", { name: "shot.png を削除" }),
    ).toBeNull();
    expect(field).toHaveFocus();
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "この画面の崩れを先に" } });
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    await within(foot).findByRole("button", { name: "shot.png を削除" });
    expect(field).toHaveValue("この画面の崩れを先に\n\n![shot](shot.png)\n");
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await Promise.resolve();
    });
    expect(sendOrchestratorInstruction).toHaveBeenCalledWith(
      3,
      "この画面の崩れを先に\n\n![shot](shot.png)",
      [{ name: "shot.png", bytes: expect.any(Uint8Array) }],
    );
    const [[, , pictures]] = sendOrchestratorInstruction.mock
      .calls as unknown as [[number, string, { bytes: Uint8Array }[]]];
    expect([...pictures[0]!.bytes.subarray(0, 4)]).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    expect(within(foot).getByRole("status")).toHaveTextContent("送信しました");
    expect(field).toHaveValue("");
    expect(
      within(foot).queryByRole("button", { name: "shot.png を削除" }),
    ).toBeNull();
  });

  it("says main's refusal in its words, not the wire it crossed IPC in, and keeps what was written", async () => {
    sendOrchestratorInstruction.mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'devhub:send-orchestrator-instruction': NamedFailure: ${JSON.stringify(
          {
            code: "unexpected_failure",
            summary: "The instruction failed.",
            module: "app",
            timestampMs: 1,
            runtimeVersion: "0.1.0",
            actions: ["retry"],
            detail: "%3 は終わっている。",
          },
        )}`,
      ),
    );
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const foot = screen
      .getByRole("dialog", { name: /%3 リリース/u })
      .querySelector<HTMLElement>(".orchestrator-popover-foot")!;
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    fireEvent.change(field, { target: { value: "先にこれ" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await Promise.resolve();
    });
    const alert = await within(foot).findByRole("alert");
    expect(alert).toHaveTextContent(
      // The one composer's line, an answer's and an instruction's alike.
      "送信できませんでした: The instruction failed. %3 は終わっている。",
    );
    expect(alert.textContent).not.toMatch(/NamedFailure|\{/u);
    expect(field).toHaveValue("先にこれ");
  });

  it("refuses a file that is not a picture an agent reads, saying so, attaching nothing", async () => {
    mount(PLAN);
    toGraph();
    fireEvent.click(screen.getByRole("button", { name: /%3 リリース/u }));
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "%3 についての指示",
    });
    fireEvent.paste(field, {
      clipboardData: {
        files: [new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })],
      },
    });
    expect(await within(foot).findByRole("alert")).toHaveTextContent(
      "logo.svg は添付できません",
    );
    expect(
      within(foot).queryByRole("list", { name: "添付した画像" }),
    ).toBeNull();
  });

  it("with a question pending, ends the popover in its answer alone: no modes, no instruction", () => {
    mount(richQuestion());
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = screen
      .getByRole("dialog")
      .querySelector<HTMLElement>(".orchestrator-popover-foot")!;
    expect(within(foot).queryByRole("radiogroup")).toBeNull();
    expect(
      within(foot).getByRole("textbox", { name: "!1 への回答" }),
    ).toBeVisible();
    expect(
      within(foot).queryByRole("textbox", { name: "%1 についての指示" }),
    ).toBeNull();
    expect(foot).not.toHaveTextContent(/回答|指示/u);
  });

  it("says an instruction went, until the next is written", async () => {
    const asking = richQuestion();
    mount({
      ...asking,
      answer: [],
      inProgress: asking.answer.map((task) => ({
        ...task,
        plan: { ...task.plan, place: { kind: "processing" as const } },
        escalations: task.escalations.map((one) => ({
          ...one,
          state: "withdrawn" as const,
        })),
      })),
    } as OrchestratorBoardWire);
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "%1 についての指示",
    });
    fireEvent.change(field, { target: { value: "先にステージングで" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter", ...SUBMIT });
      await Promise.resolve();
    });
    expect(within(foot).getByRole("status")).toHaveTextContent(
      /^送信しました$/u,
    );
    fireEvent.change(field, { target: { value: "次" } });
    expect(within(foot).queryByRole("status")).toBeNull();
  });

  it("sends an option pressed with only pictures attached: the option, the pictures placed as its supplement", async () => {
    mount(richQuestion());
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    const foot = document.querySelector<HTMLElement>(
      ".orchestrator-popover-foot",
    )!;
    const field = within(foot).getByRole("textbox", {
      name: "!1 への回答",
    });
    fireEvent.paste(field, { clipboardData: { files: [shot()] } });
    await within(foot).findByRole("button", { name: "shot.png を削除" });
    const option = within(
      within(foot).getByLabelText("クイック返信"),
    ).getAllByRole("button")[0]!;
    fireEvent.click(option);
    const [call] = answerEscalation.mock.calls as unknown as [
      [number, string, string, { name: string }[]],
    ];
    expect(call[0]).toBe(1);
    // The words are the picture's place; the option goes as the answer.
    expect(call[1]).toBe("![shot](shot.png)\n");
    expect(call[2]).toEqual(expect.any(String));
    expect(call[3]).toEqual([
      { name: "shot.png", bytes: expect.any(Uint8Array) },
    ]);
  });

  it("reads a question's popover as the task's, its escalation below: head, the one line of places and items, then the escalation — each fact once, nothing scrolled apart", () => {
    motion(true);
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
    // The one line: the Workspace and the Agent as place chips, the Issue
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
      "payments",
      expect.stringMatching(/payments-migration/u),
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
    // The keys start in the escalation's body, to answer it soon.
    expect(body).toHaveFocus();
  });

  /** The question popover of `task` (its first answer task changed). */
  function issuePopover(change: (task: TaskWire) => TaskWire): HTMLElement {
    const board = richQuestion();
    mount({ ...board, answer: [change(board.answer[0]!)] });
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
          {
            ref: "g9",
            kind: "gate",
            satisfied: false,
            short: "#5 が閉じたら",
            words: "#5 が閉じたら",
            title: "#5 が閉じたら",
            urls: ["https://github.com/acme/app/issues/5"],
          },
        ],
      },
    }));
    expect(namingIssue5(popover)).toHaveLength(1);
  });

  it("shows a task's Issue once in its own popover too", () => {
    motion(true);
    const board = richQuestion();
    const task = board.answer[0]!;
    mount({
      ...board,
      answer: [],
      waiting: [{ ...task, escalations: [] }],
    });
    toGraph();
    fireEvent.click(
      screen.getByRole("button", { name: /%1 本番マイグレーション/u }),
    );
    const popover = screen.getByRole("dialog");
    expect(namingIssue5(popover)).toHaveLength(1);
  });

  it.skipIf(layoutCommand === undefined)(
    "lays a question's popover out as one column that scrolls as one, in DevHub's own Electron",
    async () => {
      motion(true);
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
    90_000,
  );

  it.skipIf(layoutCommand === undefined)(
    "wraps a question's snippets at the pane's edge, in DevHub's own Electron",
    async () => {
      // The person: 「エスカレや回答にあるスニペットを右端で折り返すように
      // したい」 (project-items#144) — a long line in a code block, and a
      // long inline code, are read in place, not scrolled sideways to.
      motion(true);
      const board = richQuestion();
      const asking = board.answer[0]!;
      const long = "x".repeat(40);
      mount({
        ...board,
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
    90_000,
  );

  it.skipIf(layoutCommand === undefined)(
    "draws a task queued for a run slot apart from one that runs, light and dark, in DevHub's own Electron",
    async () => {
      motion(true);
      const agent = (id: string, status: "working" | "idle") => ({
        agentId: id,
        name: `member ${id}`,
        profileId: "claude",
        machine: "local",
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
        inProgress: [
          taskWire({
            id: 2,
            title: "ログインの 500 を直す",
            state: "processing",
            agents: [agent("a2", "working")] as never,
          }),
          taskWire({
            id: 3,
            title: "CSV の出力を速くする",
            state: "processing",
            queued: true,
          }),
        ],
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
    90_000,
  );

  it("reads a task's popover as the same family: head, then its one line of places; a task with nothing to place has no line", () => {
    motion(true);
    const issue = {
      url: "https://github.com/acme/app/issues/5",
      repo: "acme/app",
      number: 5,
      title: "リトライを指数バックオフに",
      state: "open",
    };
    mount({
      ...PLAN,
      inProgress: [{ ...PLAN.inProgress[0]!, issue } as TaskWire],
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
    motion(true);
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

  it("says on a gate's details why its command's last run did not meet it (statiolake/project-items#315)", () => {
    const ran = Date.now() - 5 * 60_000;
    const { stalled: _stalled, ...gateBase } = PLAN.plan.gates[0]!;
    mount({
      ...PLAN,
      plan: {
        gates: [
          {
            ...gateBase,
            conditions: [
              {
                words: "cmd 'gh pr checks 9'",
                short: "「gh pr checks 9」が成功したら",
                full: "「gh pr checks 9」が成功したら",
                unmet: {
                  at: ran,
                  words:
                    "コマンドが見つからない (終了コード 127)「sh: 1: gh: not found」",
                },
              },
            ],
          },
        ],
      },
    });
    toGraph();
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });
    gate.focus();
    fireEvent.keyDown(gate, { key: "Enter" });
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover.querySelector("[data-unmet]")).toHaveTextContent(
      "の実行では満たされていない: コマンドが見つからない (終了コード 127)「sh: 1: gh: not found」",
    );
  });

  it("opens a gate's details over it from the keyboard: every condition, who, when, what waits", () => {
    mount(PLAN);
    toGraph();
    const gate = screen.getByRole("button", { name: /^ゲート 1 /u });
    gate.focus();
    fireEvent.keyDown(gate, { key: "Enter" });
    const popover = screen.getByRole("dialog", { name: /^ゲート 1 /u });
    expect(popover).toHaveTextContent("changed acme/app#9");
    expect(popover).toHaveTextContent("upstream maintainer");
    expect(popover).toHaveTextContent("待機対象リリース (%3)");
    // Its target is a link to the pull request.
    expect(
      within(popover).getByRole("link", { name: /app#9|acme\/app/u }),
    ).toHaveAttribute("title", "https://github.com/acme/app/pull/9");
    // One at a time: another node's replaces it.
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認/u,
      }),
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/%1/u);
  });

  it("shows no flag for a deadline's risk or a void gate: the node says its state alone", () => {
    const stalled = {
      ...PLAN.waiting[0]!,
      plan: {
        ...PLAN.waiting[0]!.plan,
        risk: "late" as const,
        voidGates: [5],
        place: { kind: "processing" as const },
      },
    };
    mount({ ...PLAN, waiting: [stalled] });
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
      ...PLAN.waiting[0]!,
      state: "processing" as const,
      plan: {
        ...PLAN.waiting[0]!.plan,
        state: "runnable" as const,
        place: { kind: "processing" as const },
      },
      instruction: [{ from: "person" as const, text: "リリースする", at: 1 }],
    };
    mount({ ...PLAN, waiting: [], inProgress: [given] });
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

  it("marks a task 処理中 held for a run slot Queued beside its state — its node (its one flag), its neighbours' lists, its view — and one that runs not", () => {
    const running = taskWire({
      id: 2,
      title: "動いている",
      state: "processing",
    });
    const queued = taskWire({
      id: 3,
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
    mount({ ...PLAN, waiting: [], inProgress: [running, queued] });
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
      /枠待ち \(%3\) 進行中 キュー待ち/u,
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
      mount({ ...PLAN, plan: { ...PLAN.plan, run: { ...run, order } } });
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
      plan: { ...PLAN.plan, run: { order: [1, 2, 3], running: [], limit: 5 } },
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

describe("a popover while the board keeps updating", () => {
  const AGENT: TaskAgentWire = {
    agentId: "a1",
    name: "payments",
    live: true,
    resumable: false,
    machine: "local",
    folder: "/w/payments",
  } as TaskAgentWire;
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
      id: 2,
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
    answer: [],
    inProgress: [task(links)],
    // Something else on the board changes with every update.
    waiting: [
      taskWire({
        id: 7,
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

describe("a task stopped on a trouble (statiolake/project-items#227)", () => {
  it("says so on its node, by the failed mark and its own words; a question, or a report apart from it, does not", () => {
    const trouble = (
      id: number,
      over: Partial<NonNullable<TaskWire["troubles"]>[number]>,
    ) => ({
      id,
      blocking: true,
      origin: "agent" as const,
      title: `不具合 ${String(id)}`,
      markdown: "本文",
      at: NOW - 60_000,
      ...over,
    });
    mount(
      {
        ...BOARD,
        answer: [
          taskWire({ id: 13, state: "answer", troubles: [trouble(3, {})] }),
          taskWire({
            id: 15,
            state: "answer",
            troubles: [trouble(5, { blocking: false, about: 3 })],
          }),
          askingTask(9, {}),
        ],
      },
      [],
    );
    const stateOf = (id: number) =>
      document.querySelector<HTMLElement>(
        `[data-task-id="${String(id)}"] .orchestrator-node-head .mac-status`,
      )!;
    expect(stateOf(13)).toHaveAttribute("data-status", "failed");
    expect(stateOf(13)).toHaveTextContent("困りごとで停止中");
    for (const id of [15, 9]) {
      expect(stateOf(id)).toHaveAttribute("data-status", "asking");
      expect(stateOf(id)).not.toHaveTextContent("困りごと");
    }
    expect(troubleStopped(taskWire({ id: 1, state: "answer" }))).toBe(false);
  });
});

describe("a node's popover when its page was away", () => {
  it("is placed again, not left a sliver, once the pane has its size back", () => {
    motion(true);
    mount({ ...BOARD, answer: [askingTask(9, {})] }, []);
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
    for (const one of observed.filter((o) => o.element === pane)) one.run();
    // Placed in what the pane shows now: its height, not the 160px floor a
    // pane with no size left it at.
    expect(popover.style.maxHeight).toBe("684px");
    expect(popover.style.width).toBe("600px");
  });

  it("is placed again when what it holds grows: its foot stays inside the pane (statiolake/project-items#215)", () => {
    motion(true);
    mount({ ...BOARD, answer: [askingTask(9, {})] }, []);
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
    const own = observed.filter((o) => o.element === popover);
    expect(own).toHaveLength(1);
    // The question's text is drawn after it opened: the popover is as tall
    // as the pane lets it be.
    vi.spyOn(popover, "offsetHeight", "get").mockReturnValue(1000);
    act(() => {
      own[0]!.run();
    });
    const top = Number.parseFloat(popover.style.top);
    const maxHeight = Number.parseFloat(popover.style.maxHeight);
    expect(maxHeight).toBe(284);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + maxHeight).toBeLessThanOrEqual(292);
  });
});

describe("liveFirst", () => {
  it("lists a task's open agents before its stopped ones, each in the task's order (the sim's F9b)", () => {
    const agents = [
      { agentId: "stopped-dup", live: false },
      { agentId: "member", live: true },
      { agentId: "old", live: false },
      { agentId: "reviewer", live: true },
    ];
    expect(liveFirst(agents).map((one) => one.agentId)).toEqual([
      "member",
      "reviewer",
      "stopped-dup",
      "old",
    ]);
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
    const first = BOARD.inProgress[0]!;
    mount({
      ...BOARD,
      inProgress: [
        {
          ...first,
          plan: {
            ...first.plan,
            deadline: { at: NOW + 12 * 3_600_000, setAt: NOW, weight0: 1 },
            latestFinish: { at: NOW + 12 * 3_600_000, from: first.id },
          },
        },
      ],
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
