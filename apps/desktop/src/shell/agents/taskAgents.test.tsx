// @vitest-environment jsdom

/**
 * A task's Agents and places: which is shown, what a press on one does, and
 * where the task's links open.
 */

import { lessMotion } from "../motion.testKit";
import type { WorkspaceRepositories } from "../../model/workspaceRepository";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit";
import type { WorkspaceId, AgentId } from "../../model/ids";
import { knownItem, pullState } from "../../model/github.testKit";
import {
  regrouped,
  tasksIn,
  aTaskAgentWire,
} from "../../ipc/orchestratorBoard.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import type { TaskAgentWire, TaskWire } from "../../ipc/orchestratorBoard";
import { shownAgents, taskLinkTarget } from "../../ipc/taskPlaces";
import {
  BOARD,
  LOCAL,
  NOW,
  cardsOf,
  mount,
  mountScreen,
  openFull,
  openLink,
  reportFailure,
  resumeAgent,
  toGraph,
} from "./orchestratorBoard.testKit";
import { contactPlan } from "./orchestratorPlan.testKit";

describe("the Orchestrator board", () => {
  it("jumps to an escalation's agent as a deliberate move, for Back and Forward", () => {
    lessMotion();
    const dispatch = mount();
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    fireEvent.click(screen.getByRole("link", { name: /payments-migration/u }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: "a1" },
      reason: "explicit",
    });
  });

  it("shows a task's links and agents, and a stopped agent as resumable", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          {
            ...tasksIn(BOARD, "moving")[0]!,
            ...cardsOf(["https://github.com/acme/app/issues/128"]),
            agents: [
              {
                agentId: anAgentId("s1"),
                name: "retry-fix",
                live: false,
                resumable: true,
                stoppedAt: NOW,
              },
            ],
          },
        ],
      }),
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    expect(
      within(view).getByRole("link", { name: /retry-fix/u }),
    ).toHaveTextContent("停止中 · 再開できる");
  });

  it("marks the task's member 担当, and only it", () => {
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          {
            ...tasksIn(BOARD, "moving")[0]!,
            memberAgentId: anAgentId("p1"),
            agents: [
              {
                agentId: anAgentId("p1"),
                name: "main-fix",
                live: false,
                resumable: true,
                stoppedAt: NOW,
              },
              {
                agentId: anAgentId("v1"),
                name: "verifier",
                live: false,
                resumable: true,
                stoppedAt: NOW,
              },
            ],
          },
        ],
      }),
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const member = within(view).getByRole("link", { name: /main-fix/u });
    expect(member).toHaveTextContent("担当 · 停止中 · 再開できる");
    expect(member.getAttribute("title")).toMatch(/^担当: /u);
    expect(
      within(view).getByRole("link", { name: /verifier/u }),
    ).not.toHaveTextContent("担当");
  });

  it("shows a stopped agent whose resume would be refused as stopped, saying what is in the way, and a press asks main, which says it", async () => {
    resumeAgent.mockResolvedValue(undefined as never);
    lessMotion();
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        moving: [
          {
            ...tasksIn(BOARD, "moving")[0]!,
            agents: [
              aTaskAgentWire({
                agentId: anAgentId("s1"),
                name: "retry-fix",
                live: false,
                obstacle: {
                  kind: "clone_unknown",
                  folder: "/src/app_128",
                  clones: [],
                },
                stoppedAt: NOW,
              }),
            ],
          },
        ],
      }),
    });
    toGraph();
    openFull(document.querySelector<HTMLElement>('[data-task-id="2"]')!);
    const view = document.querySelector<HTMLElement>(".orchestrator-reading")!;
    const pill = within(view).getByText("retry-fix").closest("[title]")!;
    expect(pill).toHaveTextContent("停止中 · 再開できない");
    expect(pill).not.toHaveTextContent("再開できる");
    expect(pill).toHaveAttribute(
      "title",
      "会話を表示 — retry-fix は停止中で、再開できません。ワークツリー app_128 は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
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
    // The way back names what it is over: the task's page.
    expect(
      within(ended).getByRole("button", { name: "タスク に戻る" }),
    ).toHaveFocus();
    fireEvent.click(within(ended).getByRole("button", { name: "再開" }));
    await waitFor(() => expect(resumeAgent).toHaveBeenCalledWith("s1"));
    expect(document.querySelector(".ended-conversation")).not.toBeNull();
  });
});

describe("an Agent being stopped", () => {
  it("says so on its pill", () => {
    lessMotion();
    mount(contactPlan({ live: true, closing: true }));
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    expect(
      within(screen.getByRole("dialog")).getByRole("link", {
        name: /payments-migration/u,
      }),
    ).toHaveTextContent("閉じています…");
  });
});

describe("a stopped Agent with nothing to go on with", () => {
  const open = (workspaceId?: WorkspaceId) => {
    lessMotion();
    mount(
      contactPlan({
        live: false,
        resumable: false,
        status: undefined,
        workspaceId,
      }),
    );
    toGraph();
    fireEvent.click(
      screen.getByRole("button", {
        name: /%1 本番マイグレーションの実行承認: 回答待ち/u,
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("link", {
        name: /payments-migration/u,
      }),
    );
    return within(document.querySelector<HTMLElement>(".ended-conversation")!);
  };

  it("offers a new one in its Workspace, not 「再開」", () => {
    const openModal = vi.fn(() => Promise.resolve("m1"));
    Object.assign(window.devhub as object, { openModal });
    const ended = open(aWorkspaceId("w1"));
    expect(ended.queryByRole("button", { name: "再開" })).toBeNull();
    fireEvent.click(ended.getByRole("button", { name: "新しいエージェント…" }));
    expect(openModal).toHaveBeenCalledWith({
      kind: "agent-picker",
      workspaceId: "w1",
    });
  });

  it("offers nothing where its Workspace is not open", () => {
    const ended = open();
    expect(ended.queryByRole("button", { name: "再開" })).toBeNull();
    expect(
      ended.queryByRole("button", { name: "新しいエージェント…" }),
    ).toBeNull();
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
    lessMotion();
    mountScreen(
      {
        ...BOARD,
        tasks: regrouped(BOARD, {
          answer: [
            {
              ...tasksIn(BOARD, "answer")[0]!,
              agents: [
                ...tasksIn(BOARD, "answer")[0]!.agents,
                {
                  agentId: anAgentId("gone"),
                  name: "ops-fix",
                  live: false,
                  resumable: true,
                  workspaceId: aWorkspaceId("w-ops"),
                },
              ],
            },
          ],
        }),
      },
      WORKSPACES,
    );
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    const pay = screen.getByRole("link", { name: "ワークスペース payments" });
    expect(pay).toHaveTextContent("payments");
    expect(pay.querySelector("svg")).not.toBeNull();
    // Beside the agent it is the Workspace of.
    expect(pay.previousElementSibling).toHaveTextContent("payments-migration");
    expect(
      screen.getByRole("link", { name: "ワークスペース ops" }),
    ).toBeInTheDocument();
  });

  it("selects a task's Workspace from its popover's line of places, as the sidebar does, by click or by t", () => {
    lessMotion();
    const agent = tasksIn(BOARD, "answer")[0]!.agents[0]!;
    const screenNow = mountScreen(
      {
        ...BOARD,
        tasks: regrouped(BOARD, {
          moving: [{ ...tasksIn(BOARD, "moving")[0]!, agents: [agent] }],
        }),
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
      name: "ワークスペース payments（t）",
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
    lessMotion();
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
    lessMotion();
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
  it("shows the contact agent first of the task's, and each pull request on a row of its own", () => {
    lessMotion();
    const asking = tasksIn(BOARD, "answer")[0]!;
    mount({
      ...BOARD,
      tasks: regrouped(BOARD, {
        answer: [
          {
            ...asking,
            agents: [
              ...asking.agents,
              aTaskAgentWire({
                agentId: anAgentId("a2"),
                name: "payments-review",
                status: "idle",
                live: true,
              }),
            ],
            escalations: asking.escalations.map((one) => ({
              ...one,
              agentId: anAgentId("a2"),
            })),
            pulls: [
              knownItem("https://github.com/acme/app/pull/7", {
                title: "列 c を追加",
                pull: pullState({
                  checks: "failing",
                  additions: 120,
                  deletions: 8,
                }),
              }),
            ],
          },
        ],
      }),
    });
    openFull(screen.getByRole("button", { name: /本番マイグレーション/u }));
    expect(
      [
        ...document.querySelectorAll(
          ".orchestrator-reading-refs .mac-place-chip-name",
        ),
      ].map((one) => one.textContent),
    ).toEqual(["payments-review", "payments-migration"]);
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
  it("routes a task's links by its Workspace: the question's agent's, else %N's, else the latest open's, else a stopped one's, else its repository's one open Workspace", () => {
    const agent = (
      agentId: AgentId,
      live: boolean,
      workspaceId?: WorkspaceId,
    ) => ({ agentId, live, workspaceId }) as TaskAgentWire;
    const task = (over: Partial<TaskWire>) =>
      ({ agents: [], ...over }) as unknown as TaskWire;
    const workspaces = [
      { id: "wa", agents: [{ id: "a" }] },
      { id: "wb", agents: [{ id: "b" }] },
      { id: "wc", agents: [] },
    ] as unknown as AppSnapshotWire["workspaces"];
    const none = { workspaces: [] };
    const agents = [
      agent(anAgentId("a"), true),
      agent(anAgentId("b"), true),
      agent(anAgentId("c"), false, aWorkspaceId("wc")),
    ];
    const target = (
      one: TaskWire,
      prefer?: AgentId,
      repositories: WorkspaceRepositories = none,
    ) => taskLinkTarget(one, workspaces, repositories, prefer);
    expect(target(task({ agents }), anAgentId("a"))).toEqual({
      workspaceId: "wa",
      agentId: "a",
    });
    // A stopped question's agent: still its Workspace, none beside.
    expect(
      target(task({ agents, memberAgentId: anAgentId("a") }), anAgentId("c")),
    ).toEqual({
      workspaceId: "wc",
    });
    expect(
      target(task({ agents, memberAgentId: anAgentId("a") }), anAgentId("x")),
    ).toEqual({
      workspaceId: "wa",
      agentId: "a",
    });
    expect(target(task({ agents }))).toEqual({
      workspaceId: "wb",
      agentId: "b",
    });
    // No agent open: still the task's Workspace, nothing to show beside.
    expect(
      target(
        task({ agents: [agent(anAgentId("c"), false, aWorkspaceId("wc"))] }),
      ),
    ).toEqual({
      workspaceId: "wc",
    });
    // No agent's Workspace open: its repository's, when only one is.
    const issue = {
      issue: knownItem("https://github.com/Acme/App/issues/1"),
    } as Partial<TaskWire>;
    const repo = (workspaceId: WorkspaceId) => ({
      workspaceId,
      issueRepository: { owner: "acme", repository: "app" },
    });
    expect(
      target(
        task({ ...issue, agents: [agent(anAgentId("x"), false)] }),
        undefined,
        {
          workspaces: [repo(aWorkspaceId("wb")), repo(aWorkspaceId("gone"))],
        },
      ),
    ).toEqual({ workspaceId: "wb" });
    // Several (worktrees): none of them is the task's.
    expect(
      target(task(issue), undefined, {
        workspaces: [repo(aWorkspaceId("wb")), repo(aWorkspaceId("wc"))],
      }),
    ).toBe(undefined);
    expect(target(task({ agents: [] }), anAgentId("x"))).toBe(undefined);
  });

  it("opens a question popover's link chip in its task's Workspace though no agent of it is open", () => {
    lessMotion();
    mount(contactPlan({ live: false, workspaceId: aWorkspaceId("w2") }), [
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
    lessMotion();
    const board = contactPlan({ live: false, workspaceId: aWorkspaceId("w2") });
    const task = tasksIn(board, "answer")[0]!;
    mount(
      {
        ...board,
        tasks: regrouped(board, {
          answer: [
            {
              ...task,
              escalations: [],
              issue: knownItem("https://github.com/acme/app/issues/7", {
                title: "行の Issue",
              }),
            },
          ],
        }),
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
    lessMotion();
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

  it("resumes a stopped contact agent from the popover and goes to it: once, however many clicks, its spinner meanwhile", async () => {
    lessMotion();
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
    expect(pill).toHaveTextContent("停止中 · 再開できる");
    // Nothing known of what it runs on: no fact, no placeholder.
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
    expect(resume).toHaveAttribute("data-busy");
    expect(resume).toHaveTextContent(/^再開$/u);
    await act(async () => {
      finish("resumed-agent");
      await Promise.resolve();
    });
    // Main jumped to it; the ended conversation closed.
    expect(document.querySelector(".ended-conversation")).toBeNull();
  });

  it("says the model and effort an Agent runs on, on its pill after its name; small on a node, in the tooltip", () => {
    lessMotion();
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
    lessMotion();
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
    lessMotion();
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
    expect(pill).toHaveTextContent("停止中 · 再開できる");
  });
});

describe("shownAgents", () => {
  it("lists the contact, then a task's open agents, then its stopped ones, each in the task's order (the sim's F9b)", () => {
    const agents = [
      { agentId: anAgentId("stopped-dup"), live: false },
      { agentId: anAgentId("member"), live: true },
      { agentId: anAgentId("old"), live: false },
      { agentId: anAgentId("reviewer"), live: true },
    ];
    const order = (contact?: AgentId) =>
      shownAgents(agents, contact).map((one) => one.agentId);
    expect(order()).toEqual(["member", "reviewer", "stopped-dup", "old"]);
    expect(order(anAgentId("old"))).toEqual([
      "old",
      "member",
      "reviewer",
      "stopped-dup",
    ]);
  });
});
