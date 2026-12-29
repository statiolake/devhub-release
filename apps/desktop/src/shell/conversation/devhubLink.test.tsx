// @vitest-environment jsdom

/**
 * `devhub:` links in the conversation's Markdown: drawn as chips with the
 * place's live name, a not-found state for one that leads nowhere, a click
 * that goes there inside DevHub as an explicit move — and an http(s) link
 * that still opens in the browser.
 */

import { aWorkspaceId, anAgentId, aSessionId } from "../../model/ids.testKit";
import { workspaceRoot } from "../../model/location";
import { taskId, escalationId } from "../../model/orchestrationIds";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LinkPlaces } from "../../model/devhubLink";
import { ConversationActionsProvider } from "./ConversationContext";
import { DevhubLinksProvider, type DevhubLinkActs } from "./DevhubLink";
import { Markdown } from "./Markdown";
import { PathLinks, PathLinksProvider } from "./pathLinks";
import { fakeActions } from "./surface.testKit";
import {
  linkPlaces,
  navigateLink,
  type LinkNavigationPorts,
} from "../agents/devhubLinks";
import { workspaceRow, agentRow } from "../../ipc/appShell.testKit";
import { bareSnapshot } from "../snapshot.fixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const AGENT = anAgentId("3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e");

const PLACES: LinkPlaces = {
  workspaces: [
    {
      id: aWorkspaceId("w1"),
      label: "login-fix",
      root: workspaceRoot("/Users/me/app"),
      location: { kind: "local" },
      agents: [{ id: AGENT, name: "API fix", drawn: { status: "waiting" } }],
    },
  ],
  tasks: [{ id: taskId(3), title: "列追加の作業" }],
  escalations: [
    {
      id: escalationId(12),
      taskId: taskId(3),
      title: "列を追加してよいか",
      state: "open",
    },
  ],
  orchestrator: true,
};

function drawn(
  source: string,
  /** `null`: a page with no provider. */
  links: Partial<DevhubLinkActs> | null = {},
  actions = fakeActions(),
) {
  const value: DevhubLinkActs | undefined =
    links === null
      ? undefined
      : {
          places: PLACES,
          navigate: vi.fn(() => Promise.resolve()),
          sessionAgent: vi.fn(() => Promise.resolve(null)),
          closed: vi.fn(() => Promise.resolve(null)),
          reportFailure: vi.fn(),
          copyLink: vi.fn(() => Promise.resolve()),
          showContextMenu: vi.fn(() => Promise.resolve(undefined)),
          ...links,
        };
  const paths = new PathLinks(actions.resolvePaths, actions.reportFailure);
  const tree = (
    <ConversationActionsProvider value={actions}>
      <PathLinksProvider value={paths}>
        <Markdown source={source} streaming={false} />
      </PathLinksProvider>
    </ConversationActionsProvider>
  );
  render(
    value === undefined ? (
      tree
    ) : (
      <DevhubLinksProvider value={value}>{tree}</DevhubLinksProvider>
    ),
  );
  return { value, actions };
}

function chips(): readonly HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("button.mac-place-chip")];
}

describe("a devhub: link in Markdown", () => {
  it("draws each kind as a chip with the place's live name", () => {
    drawn(
      [
        `[the agent](devhub:agent/${AGENT.slice(0, 8)})`,
        "[ws](devhub:workspace/w1)",
        "[test](devhub:file/Users/me/app/src/a%20b.ts:40:2)",
        "[q](devhub:escalation/12)",
        "[o](devhub:orchestrator)",
      ].join(" "),
    );
    expect(
      chips().map((chip) => [chip.dataset["kind"], chip.textContent]),
    ).toEqual([
      ["agent", "API fix"],
      ["workspace", "login-fix"],
      ["file", "a b.ts:40:2"],
      ["escalation", "!12列を追加してよいか"],
      ["orchestrator", "Orchestrator"],
    ]);
    // The agent's status mark: an Agent that waits asks the person.
    expect(
      chips()[0]!.querySelector(".mac-status")?.getAttribute("data-status"),
    ).toBe("asking");
    // A chip is a button, not a link a browser could follow.
    expect(document.querySelector("a[href^='devhub:']")).toBeNull();
  });

  it("leaves one that leads nowhere as its text, marked Not found", () => {
    drawn(
      [
        "[gone](devhub:agent/deadbeef)",
        "[bad](devhub:robot/1)",
        "[outside](devhub:file/etc/hosts)",
        "[old](devhub:escalation/99)",
      ].join(" "),
    );
    expect(chips()).toEqual([]);
    const missing = [
      ...document.querySelectorAll<HTMLElement>(".mac-place-missing"),
    ];
    expect(missing.map((one) => one.textContent)).toEqual([
      "gone見つかりません",
      "bad見つかりません",
      "outside見つかりません",
      "old見つかりません",
    ]);
  });

  it("draws a task or an escalation that closed as what it was: its number, title, how and when it closed — quiet, going nowhere", async () => {
    const at = new Date(2026, 11, 10, 15).getTime();
    const closed = vi.fn((kind: "task" | "escalation", id: number) =>
      Promise.resolve(
        kind === "task" && id === 7
          ? { kind, id: taskId(id), title: "移行の作業", how: "完了", at }
          : kind === "escalation" && id === 99
            ? {
                kind,
                id: escalationId(id),
                title: "本番に出してよいか",
                how: "回答済み",
                at,
                taskId: taskId(7),
              }
            : null,
      ),
    );
    const { value } = drawn(
      "[t](devhub:task/7) [e](devhub:escalation/99) [never](devhub:task/50)",
      { closed },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(closed.mock.calls).toEqual([
      ["task", 7],
      ["escalation", 99],
      ["task", 50],
    ]);
    expect(chips()).toEqual([]);
    const shown = [
      ...document.querySelectorAll<HTMLElement>(".mac-place-chip[data-closed]"),
    ];
    expect(shown.map((one) => one.textContent)).toEqual([
      "%7移行の作業閉じた · 完了 2026-12-10",
      "!99本番に出してよいか閉じた · 回答済み 2026-12-10",
    ]);
    expect(shown[1]!.title).toContain("%7 のもの");
    fireEvent.click(shown[0]!);
    expect(value!.navigate).not.toHaveBeenCalled();
    // One that never was, or main does not know: Not found, as ever.
    expect(
      [...document.querySelectorAll<HTMLElement>(".mac-place-missing")].map(
        (one) => one.textContent,
      ),
    ).toEqual(["never見つかりません"]);
  });

  it("is text, marked, on a page that cannot follow it", () => {
    drawn("[o](devhub:orchestrator)", null);
    expect(chips()).toEqual([]);
    expect(document.querySelector(".mac-place-missing")).toHaveTextContent(
      "o見つかりません",
    );
  });

  it("goes where it leads on a click, and never out of DevHub", () => {
    const { value, actions } = drawn("[f](devhub:file/Users/me/app/x.ts:3)");
    fireEvent.click(chips()[0]!);
    expect(value!.navigate).toHaveBeenCalledWith({
      kind: "file",
      path: "/Users/me/app/x.ts",
      line: 3,
      workspace: PLACES.workspaces[0],
    });
    expect(actions.openLink).not.toHaveBeenCalled();
  });

  it("draws a session as the agent running it, or not found", async () => {
    const sessionAgent = vi.fn((session: string) =>
      Promise.resolve(session === "s-1" ? AGENT : null),
    );
    drawn("[a](devhub:session/s-1) [b](devhub:session/s-2)", { sessionAgent });
    await act(async () => {
      await Promise.resolve();
    });
    expect(chips().map((chip) => chip.textContent)).toEqual(["API fix"]);
    expect(document.querySelector(".mac-place-missing")).toHaveTextContent(
      "b見つかりません",
    );
  });

  it("leaves an http(s) link to open in the browser", () => {
    const { actions } = drawn("[docs](https://example.com/a)");
    fireEvent.click(document.querySelector("a")!);
    expect(actions.openLink).toHaveBeenCalledWith("https://example.com/a");
  });
});

describe("following a link on the Agents page", () => {
  function ports(): LinkNavigationPorts & {
    readonly dispatch: ReturnType<typeof vi.fn>;
  } {
    return {
      dispatch: vi.fn(() => Promise.resolve(undefined)),
      openLinkedFile: vi.fn(() => Promise.resolve()),
      sessionAgent: vi.fn(() => Promise.resolve(AGENT)),
    };
  }
  const workspace = PLACES.workspaces[0]!;
  const agent = workspace.agents[0]!;

  it("selects an agent, a workspace or the Orchestrator row, explicitly", async () => {
    const to = ports();
    await navigateLink({ kind: "agent", agent, workspace }, to);
    await navigateLink({ kind: "workspace", workspace }, to);
    await navigateLink({ kind: "orchestrator" }, to);
    expect(to.dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      {
        type: "select_context",
        context: { kind: "agent", agentId: AGENT },
        reason: "explicit",
      },
      {
        type: "select_context",
        context: { kind: "workspace", workspaceId: "w1" },
        reason: "explicit",
      },
      {
        type: "select_context",
        context: { kind: "orchestrator" },
        reason: "explicit",
      },
    ]);
  });

  it("opens an escalation's task on the board as one move, one place in Back and Forward", async () => {
    const to = ports();
    await navigateLink(
      {
        kind: "escalation",
        escalation: PLACES.escalations[0]!,
        task: PLACES.tasks[0]!,
      },
      to,
    );
    expect(to.dispatch.mock.calls.map(([intent]) => intent)).toEqual([
      {
        type: "show_orchestrator_view",
        view: { kind: "task", id: 3 },
        reason: "explicit",
      },
    ]);
  });

  it("opens a file through main's routing, in the workspace that holds it", async () => {
    const to = ports();
    await navigateLink(
      { kind: "file", path: "/Users/me/app/x.ts", line: 3, workspace },
      to,
    );
    await navigateLink(
      { kind: "file", path: "/Users/me/app/y.ts", workspace },
      to,
    );
    expect(to.openLinkedFile).toHaveBeenNthCalledWith(
      1,
      "w1",
      "/Users/me/app/x.ts",
      { line: 3, column: 1 },
    );
    expect(to.openLinkedFile).toHaveBeenNthCalledWith(
      2,
      "w1",
      "/Users/me/app/y.ts",
      undefined,
    );
    expect(to.dispatch).not.toHaveBeenCalled();
  });

  it("shows the agent running a session, and resumes nothing", async () => {
    const to = ports();
    await navigateLink({ kind: "session", session: aSessionId("s-1") }, to);
    expect(to.dispatch).toHaveBeenCalledWith({
      type: "select_context",
      context: { kind: "agent", agentId: AGENT },
      reason: "explicit",
    });
    const none = { ...ports(), sessionAgent: () => Promise.resolve(null) };
    await expect(
      navigateLink({ kind: "session", session: aSessionId("s-2") }, none),
    ).rejects.toThrow(/No open agent is running the session s-2/u);
    expect(none.dispatch).not.toHaveBeenCalled();
  });

  it("takes of a row only what a link asks, so a turn moves none of the places", () => {
    const row = {
      id: aWorkspaceId("w1"),
      label: "app",
      root: workspaceRoot("/s"),
      location: { kind: "local" as const },
      agents: [{ id: AGENT, name: "API fix", drawn: { status: "working" } }],
    };
    const working = workspaceRow("w1", "app", {
      ...row,
      agents: [
        agentRow(AGENT, row.id, {
          name: "API fix",
          drawn: { status: "working", unread: undefined },
          activity: "Read a.ts",
        }),
      ],
    });
    expect(
      linkPlaces(bareSnapshot({ workspaces: [working] }), EMPTY_BOARD)
        .workspaces,
    ).toEqual([row]);
  });
});

describe("%N and !N in the prose", () => {
  const refs = () => [
    ...document.querySelectorAll<HTMLElement>("button.conversation-ref-link"),
  ];

  it("links a known task and escalation as written, and leaves the rest as text", () => {
    drawn("%3 (!12) を見る。%99 と !98 は無い、`%3` はコード、100% は割合");
    expect(refs().map((one) => [one.dataset["kind"], one.textContent])).toEqual(
      [
        ["task", "%3"],
        ["escalation", "!12"],
      ],
    );
    expect(refs()[0]).toHaveAttribute("role", "link");
    expect(refs()[0]).toHaveAttribute("title", "%3 列追加の作業");
  });

  it("goes to the task or the escalation on a click, as a devhub: link does", () => {
    const { value } = drawn("%3 と !12");
    fireEvent.click(refs()[0]!);
    fireEvent.click(refs()[1]!);
    expect(value!.navigate).toHaveBeenNthCalledWith(1, {
      kind: "task",
      task: PLACES.tasks[0],
    });
    expect(value!.navigate).toHaveBeenNthCalledWith(2, {
      kind: "escalation",
      escalation: PLACES.escalations[0],
      task: PLACES.tasks[0],
    });
  });

  it("is plain text on a page with no devhub: links", () => {
    drawn("%3 と !12", null);
    expect(refs()).toEqual([]);
  });
});
