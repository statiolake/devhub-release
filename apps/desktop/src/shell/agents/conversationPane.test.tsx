// @vitest-environment jsdom

/**
 * A GUI Agent's pane draws its conversation at most once per frame.
 *
 * Events are folded as they arrive, so the fold refuses a bad one at that
 * event; the transcript that is drawn is published once per animation frame,
 * so a burst of streaming deltas is one redraw rather than one per token.
 */

import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import { knownItem } from "../../model/github.testKit";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryId,
  type ConversationEvent,
  type Transcript,
} from "../../model/conversation";
import type {
  ConversationApi,
  ConversationAttachment,
  ConversationEventListener,
} from "../../ipc/conversation";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
} from "../conversation/transcripts.fixture";
import {
  EMPTY_BOARD,
  type AgentOrchestrationWire,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus";
import { useContext, type ReactNode, type RefObject } from "react";
import { ComposerFooterExtra } from "../conversation/BackgroundTasks";
import type { ComposerSend } from "../conversation/Composer";
import {
  ConversationActionsProvider,
  type ConversationActions,
} from "../conversation/ConversationContext";
import { StatusPage, resetStatus, statusItems } from "../statusBar/registry";
import type { IssuePlace } from "../conversation/issueLinks";
import type { ShownHere, Unread } from "../conversation/ConversationSurface";
import { PREPARE_QUIET_MS } from "../conversation/prepareAhead";
import {
  RenderContext,
  type RenderService,
} from "../conversation/render/renderService";
import { pageNotices, resetPageNotices } from "../pageNotices/registry";
import { ConversationPane } from "./ConversationPane";
import type { ShownAgent } from "./childAgents";
import { Refusal } from "../../model/refusal";

const drawn: Transcript[] = [];
const drafts: (string | undefined)[] = [];
const repositories: IssuePlace[] = [];
/** What the composer would send now, as the surface was given it. */
let composerSends: RefObject<ComposerSend> | undefined;
/** Why the conversation is not read, as the surface was last told. */
let unreads: Unread | undefined;
/** What each surface was last given to show besides its transcript, by its name. */
const shownHere = new Map<string, ShownHere | undefined>();
vi.mock("../conversation/ConversationSurface", () => ({
  ConversationSurface: ({
    transcript,
    actions,
    savedDraft,
    issues,
    composerSend,
    unread,
    label,
    shownHere: shown,
    instead,
  }: {
    transcript: Transcript;
    actions: ConversationActions;
    savedDraft: string | undefined;
    issues: IssuePlace;
    composerSend?: RefObject<ComposerSend>;
    unread?: Unread;
    label: string;
    shownHere?: ShownHere;
    instead?: ReactNode;
  }) => {
    shownHere.set(label, shown);
    drawn.push(transcript);
    drafts.push(savedDraft);
    repositories.push(issues);
    composerSends = composerSend;
    unreads = unread;
    // What the composer's footer would show above its own row.
    return (
      <ConversationActionsProvider value={actions}>
        <div data-testid="footer-extra">{useContext(ComposerFooterExtra)}</div>
        {instead}
        {shown?.agents.map((one) => (
          <div key={one.id}>{one.conversation(false, false)}</div>
        ))}
      </ConversationActionsProvider>
    );
  },
}));

const reportFailure = vi.fn();
let repositoryStatus: RepositoryStatusWire = { workspaces: [] };
/** No board: a pane drawn alone, unless a test gives it one. */
let board: OrchestratorBoardWire | undefined;
vi.mock("./AgentsContext", () => {
  const value = () => ({ reportFailure, repositoryStatus, board });
  return {
    useAgents: value,
    useAgentsPart: (key: keyof ReturnType<typeof value>) => value()[key],
  };
});

/** Animation frames, run by hand. */
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
function runFrame() {
  const due = [...frames.values()];
  frames = new Map();
  act(() => {
    for (const callback of due) callback(performance.now());
  });
}

let listener: ConversationEventListener | undefined;
let answerAttach: (attachment: ConversationAttachment) => void = () => {};

beforeEach(() => {
  drawn.length = 0;
  drafts.length = 0;
  repositories.length = 0;
  repositoryStatus = { workspaces: [] };
  board = undefined;
  composerSends = undefined;
  shownHere.clear();
  resetStatus();
  resetPageNotices();
  reportFailure.mockReset();
  frames = new Map();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  window.devhub = {
    conversation: {
      attach: (_agentId: string, onEvent: ConversationEventListener) => {
        listener = onEvent;
        return new Promise<ConversationAttachment>((resolve) => {
          answerAttach = resolve;
        });
      },
      detach: () => Promise.resolve(),
    },
    // The document's snapshot, which the pane's status items read (its
    // Workspace's switches): never answered here, so it has none.
    onSnapshot: () => () => undefined,
    // The box to write to an Agent shown here: nothing kept for it.
    getDraft: () => Promise.resolve(""),
    saveDraft: () => Promise.resolve(true),
    beginDraft: () => Promise.resolve(""),
    onDraftElsewhere: () => () => undefined,
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.devhub;
});

const conversationBridge = () =>
  (window.devhub as unknown as { conversation: Record<string, unknown> })
    .conversation;

const STREAMING = foldedTranscript([
  entryEvent(assistant("a1", "", { streaming: true })),
]);

function pane(hidden: boolean) {
  return (
    <ConversationPane
      agentId={anAgentId("agent-1")}
      workspaceId="workspace-1"
      label="Agent 1"
      cli="Claude"
      hidden={hidden}
      ownsNotices={!hidden}
    />
  );
}

async function attached(revision = 5, draft = "", hidden = false) {
  const view = render(pane(hidden));
  await act(async () => {
    answerAttach({ transcript: STREAMING, revision, draft });
  });
  return view;
}

function delta(text: string): ConversationEvent {
  return { type: "text-delta", entry: entryId("a1"), block: 0, text };
}

function markdownOf(transcript: Transcript): string {
  const entry = transcript.entries[0]!;
  if (entry.kind !== "assistant") throw new Error("not an answer");
  const block = entry.blocks[0]!;
  if (block.kind !== "text") throw new Error("not text");
  return block.markdown;
}

describe("a pane not on view, while the page is quiet", () => {
  const TWO = foldedTranscript([
    entryEvent(assistant("a1", "first")),
    entryEvent(assistant("a2", "second")),
  ]);
  const asked: string[] = [];
  const service: RenderService = {
    markdown: (source) => {
      asked.push(source);
      return { type: "root", children: [] };
    },
    colour: () => [],
  };
  const held = (hidden: boolean) => (
    <RenderContext value={service}>{pane(hidden)}</RenderContext>
  );
  const quiet = () =>
    act(() => vi.advanceTimersByTimeAsync(PREPARE_QUIET_MS * 2 + 100));

  beforeEach(() => {
    asked.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("has what it would open on formatted, and again what arrived since; one on view has nothing", async () => {
    const view = render(held(true));
    await act(async () => {
      answerAttach({ transcript: TWO, revision: 5, draft: "" });
    });
    expect(asked).toEqual([]);
    await quiet();
    expect(asked).toEqual(["second", "first"]);
    asked.length = 0;
    act(() => listener!(6, entryEvent(assistant("a3", "third"))));
    await quiet();
    expect(asked).toEqual(["third", "second", "first"]);
    asked.length = 0;
    view.rerender(held(false));
    act(() => listener!(7, entryEvent(assistant("a4", "fourth"))));
    await quiet();
    expect(asked).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("drawing once per frame", () => {
  it("folds 300 events that arrive in one frame and draws once, with all of them", async () => {
    await attached();
    const before = drawn.length;
    act(() => {
      for (let index = 1; index <= 300; index += 1) {
        listener!(5 + index, delta("x"));
      }
    });
    expect(drawn.length).toBe(before);
    runFrame();
    expect(drawn.length).toBe(before + 1);
    expect(markdownOf(drawn.at(-1)!)).toBe("x".repeat(300));
  });

  it("draws again on the next frame for the events after it", async () => {
    await attached();
    act(() => listener!(6, delta("a")));
    runFrame();
    const after = drawn.length;
    act(() => {
      listener!(7, delta("b"));
      listener!(8, delta("c"));
    });
    runFrame();
    expect(drawn.length).toBe(after + 1);
    expect(markdownOf(drawn.at(-1)!)).toBe("abc");
  });

  it("refuses an event at that event, and draws what was still true", async () => {
    await attached();
    act(() => {
      listener!(6, delta("good"));
      // A delta to an entry that does not exist: the fold refuses it.
      listener!(7, {
        type: "text-delta",
        entry: entryId("nobody"),
        block: 0,
        text: "bad",
      });
    });
    expect(reportFailure).toHaveBeenCalledOnce();
    runFrame();
    expect(markdownOf(drawn.at(-1)!)).toBe("good");
  });

  it("reports a gap in the revisions at the event that shows it", async () => {
    await attached();
    act(() => listener!(9, delta("late")));
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(String(reportFailure.mock.calls[0]![0])).toContain(
      "skipped from event 5 to 9",
    );
  });

  it("draws nothing after it is gone", async () => {
    const view = await attached();
    act(() => listener!(6, delta("x")));
    expect(frames.size).toBe(1);
    view.unmount();
    expect(frames.size).toBe(0);
  });
});

describe("a hidden pane", () => {
  // Every Agent's pane is in one page, beside the other Agents' terminals:
  // a hidden conversation redrawing on every frame made their keys wait.
  it("folds what arrives and draws none of it until it is shown", async () => {
    const view = await attached(5, "", true);
    const before = drawn.length;
    act(() => {
      listener!(6, delta("a"));
      listener!(7, delta("b"));
    });
    runFrame();
    expect(frames.size).toBe(0);
    expect(drawn.length).toBe(before);
    view.rerender(pane(false));
    expect(markdownOf(drawn.at(-1)!)).toBe("ab");
  });

  it("goes back to drawing once per frame when it is shown", async () => {
    const view = await attached(5, "", true);
    view.rerender(pane(false));
    const after = drawn.length;
    act(() => listener!(6, delta("c")));
    runFrame();
    expect(drawn.length).toBe(after + 1);
    expect(markdownOf(drawn.at(-1)!)).toBe("c");
  });

  it("stops drawing once it is hidden again", async () => {
    const view = await attached();
    view.rerender(pane(true));
    const after = drawn.length;
    act(() => listener!(6, delta("d")));
    runFrame();
    expect(drawn.length).toBe(after);
  });
});

describe("the Workspace's GitHub repository", () => {
  it("is where the surface numbers a bare #12: its own Workspace's, not another's, with every Workspace's as the clones known", async () => {
    repositoryStatus = {
      workspaces: [
        {
          workspaceId: "workspace-2",
          issueRepository: { owner: "other-org", repository: "gadget" },
        },
        {
          workspaceId: "workspace-1",
          issueRepository: { owner: "example", repository: "widget" },
          issue: knownItem("https://github.com/example/widget/issues/128", {
            title: "Tidy",
          }),
        },
      ],
    };
    await attached();
    const last = repositories.at(-1);
    expect(last?.current).toEqual({ owner: "example", repository: "widget" });
    expect(last?.items.get(128)).toEqual({ title: "Tidy", kind: "issue" });
    expect(last?.known).toEqual([
      { owner: "other-org", repository: "gadget" },
      { owner: "example", repository: "widget" },
    ]);
  });

  it("is nothing while its Workspace has no GitHub repository", async () => {
    repositoryStatus = {
      workspaces: [{ workspaceId: "workspace-1" }],
    };
    await attached();
    expect(repositories.at(-1)?.current).toBeUndefined();
  });
});

describe("the kept draft", () => {
  it("is not known to the surface until the attachment answers, then is the one main kept", async () => {
    await attached(5, "half a thought");
    expect(drafts[0]).toBeUndefined();
    expect(drafts.at(-1)).toBe("half a thought");
  });
});

describe("closing the Agent", () => {
  // Closing a Codex GUI Agent while its app-server was still starting drew
  // "DevHub could not finish what it was doing." over the page: main answered the
  // pending attach (and the detach) with "there is no Agent …" after the
  // pane was already gone.
  function pane() {
    return render(
      <ConversationPane
        agentId={anAgentId("agent-1")}
        workspaceId="workspace-1"
        label="Agent 1"
        cli="Codex"
        hidden={false}
        ownsNotices
      />,
    );
  }

  it("says nothing when the attach it was waiting for fails after it is gone", async () => {
    let refuse: (error: Error) => void = () => {};
    conversationBridge().attach = () =>
      new Promise<ConversationAttachment>((_resolve, reject) => {
        refuse = reject;
      });
    const view = pane();
    view.unmount();
    await act(async () => {
      refuse(new Error("there is no Agent agent-1"));
    });
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("says nothing when its detach fails because the Agent is already gone", async () => {
    conversationBridge().detach = () =>
      Promise.reject(new Error("there is no Agent agent-1"));
    const view = await attached();
    view.unmount();
    await act(async () => {});
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("folds no event that arrives after it is gone", async () => {
    const view = await attached();
    view.unmount();
    act(() => listener!(9, delta("late")));
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("says in its place why the conversation could not be read, and reads it again when asked", async () => {
    const attach = vi.fn(() =>
      Promise.reject<ConversationAttachment>(
        new Refusal("the conversation did not start"),
      ),
    );
    const { attach: answered } = conversationBridge();
    conversationBridge().attach = attach;
    pane();
    await act(async () => {});
    expect(unreads?.reason).toBe("the conversation did not start");
    expect(reportFailure).not.toHaveBeenCalled();
    conversationBridge().attach = answered;
    act(() => unreads!.again!());
    expect(unreads).toBeUndefined();
    await act(async () => {
      answerAttach({ transcript: STREAMING, revision: 5, draft: "" });
    });
    expect(drawn.at(-1)?.entries).toEqual(STREAMING.entries);
    expect(attach).toHaveBeenCalledOnce();
  });
});

describe("ending direct talk with words in the composer", () => {
  async function directPane(
    send: ComposerSend,
    setAgentDirect: (agentId: string, on: boolean) => Promise<void>,
  ) {
    board = {
      ...EMPTY_BOARD,
      agentStates: {
        "agent-1": {
          orchestrated: true,
          direct: true,
        } as unknown as AgentOrchestrationWire,
      },
    };
    (window.devhub as unknown as Record<string, unknown>)["setAgentDirect"] =
      setAgentDirect;
    render(
      <StatusPage.Provider value="page-1">{pane(false)}</StatusPage.Provider>,
    );
    await act(async () => {
      answerAttach({ transcript: STREAMING, revision: 5, draft: "" });
    });
    composerSends!.current = send;
    const toggle = statusItems("page-1").find(
      (one) => one.id === "conversation.direct",
    );
    expect(toggle?.text).toBe("直接会話モード");
    return toggle!;
  }

  it("sends the words first, then ends direct talk", async () => {
    const order: string[] = [];
    const setAgentDirect = vi.fn((_agentId: string, on: boolean) => {
      order.push(`direct ${String(on)}`);
      return Promise.resolve();
    });
    const toggle = await directPane(() => {
      order.push("sent");
      return Promise.resolve();
    }, setAgentDirect);
    await act(async () => {
      toggle.press?.();
    });
    expect(order).toEqual(["sent", "direct false"]);
  });

  it("registers its own switches only, no terminal or browser access", async () => {
    await directPane(
      () => undefined,
      vi.fn(() => Promise.resolve()),
    );
    expect(statusItems("page-1").map((one) => one.id)).toEqual([
      "conversation.direct",
    ]);
  });

  it("says it under the composer, in the accent's state mark and its words", async () => {
    await directPane(
      () => undefined,
      vi.fn(() => Promise.resolve()),
    );
    const said = document.querySelector(
      ".conversation-direct .mac-status[data-status='direct']",
    );
    expect(said).toHaveTextContent(
      "直接会話中: Orchestrator からの指示を保留中",
    );
  });

  it("ends it at once when the composer holds nothing", async () => {
    const setAgentDirect = vi.fn(() => Promise.resolve());
    const toggle = await directPane(() => undefined, setAgentDirect);
    await act(async () => {
      toggle.press?.();
    });
    expect(setAgentDirect).toHaveBeenCalledWith("agent-1", false);
  });

  it("stays direct, and says so, when the words could not be sent", async () => {
    const setAgentDirect = vi.fn(() => Promise.resolve());
    const toggle = await directPane(
      () => Promise.reject(new Error("refused")),
      setAgentDirect,
    );
    await act(async () => {
      toggle.press?.();
    });
    expect(setAgentDirect).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalled();
  });
});

describe("one that ended while it was read in another's conversation", () => {
  const inside = { current: undefined };
  const its = (ended: boolean) => (
    <ConversationPane
      agentId={anAgentId("agent-1")}
      workspaceId="workspace-1"
      label="Agent 1"
      cli="Claude"
      hidden={false}
      ownsNotices={false}
      inside={inside}
      ended={ended}
    />
  );
  const RUNNING = foldedTranscript([
    entryEvent(assistant("a1", "the answer so far", { streaming: true })),
    entryEvent(tool("t1", "Bash: npm test", { status: "running" })),
    { type: "state", state: { phase: "ready", turn: "running" } },
  ]);
  const heldAtTheEnd = async (transcript: Transcript) => {
    const view = render(its(false));
    await act(async () => {
      answerAttach({ transcript, revision: 5, draft: "" });
    });
    view.rerender(its(true));
    return view;
  };

  it("keeps every word the page held, with nothing of it going on, and asks main for nothing", async () => {
    const bridge = conversationBridge();
    const attach = vi.fn(bridge["attach"] as ConversationApi["attach"]);
    bridge["attach"] = attach;
    await heldAtTheEnd(RUNNING);
    const { entries, state } = drawn.at(-1)!;
    expect(markdownOf(drawn.at(-1)!)).toBe("the answer so far");
    expect(entries[0]).toMatchObject({ streaming: false });
    expect(entries[1]).toMatchObject({ status: "interrupted" });
    expect(state).toEqual({ phase: "ready", turn: "none" });
    expect(unreads).toBeUndefined();
    expect(attach).toHaveBeenCalledOnce();
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("says it has ended where the box to write to it was", async () => {
    await heldAtTheEnd(RUNNING);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Agent 1 は停止中です。",
    );
  });

  it("says what was not read yet can be read no more, with nothing to try again", async () => {
    await heldAtTheEnd({ ...RUNNING, restoring: true });
    expect(unreads?.reason).toMatch(/もう読めません/u);
    expect(unreads?.again).toBeUndefined();
    expect(drawn.at(-1)!.restoring).toBe(false);
  });

  it("does not attach again when what ran it starts over", async () => {
    let startsOver: (() => void) | undefined;
    const bridge = conversationBridge();
    const attach = bridge["attach"] as ConversationApi["attach"];
    const counted = vi.fn<ConversationApi["attach"]>(
      (agentId, onEvent, onRestarted) => {
        startsOver = onRestarted;
        return attach(agentId, onEvent, onRestarted);
      },
    );
    bridge["attach"] = counted;
    await heldAtTheEnd(RUNNING);
    act(() => startsOver!());
    expect(counted).toHaveBeenCalledOnce();
    expect(unreads).toBeUndefined();
  });

  it("is attached to afresh when its Agent is there again, whatever started over meanwhile", async () => {
    let startsOver: (() => void) | undefined;
    const bridge = conversationBridge();
    const attach = bridge["attach"] as ConversationApi["attach"];
    const counted = vi.fn<ConversationApi["attach"]>(
      (agentId, onEvent, onRestarted) => {
        startsOver = onRestarted;
        return attach(agentId, onEvent, onRestarted);
      },
    );
    bridge["attach"] = counted;
    const view = await heldAtTheEnd(RUNNING);
    act(() => startsOver!());
    view.rerender(its(false));
    expect(counted).toHaveBeenCalledTimes(2);
    await act(async () => {
      answerAttach({
        transcript: foldedTranscript([
          entryEvent(assistant("a1", "what it said since")),
        ]),
        revision: 1,
        draft: "",
      });
    });
    expect(markdownOf(drawn.at(-1)!)).toBe("what it said since");
  });
});

describe("the Agents shown in it", () => {
  const CHILD: ShownAgent = {
    id: anAgentId("agent-2"),
    workspaceId: aWorkspaceId("workspace-1"),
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
    failed: false,
  };
  const withChild = (child: ShownAgent) => (
    <StatusPage.Provider value="page-1">
      <ConversationPane
        agentId={anAgentId("agent-1")}
        workspaceId="workspace-1"
        label="Agent 1"
        cli="Claude"
        hidden={false}
        ownsNotices
        shown={{ agents: [{ agent: child, fork: undefined }], deliveries: [] }}
      />
    </StatusPage.Provider>
  );

  it("each has its own conversation in it, with a box to write to it and none of its own to show", async () => {
    const send = vi.fn((_agentId: string, _message: { text: string }) =>
      Promise.resolve({ revision: 0 }),
    );
    (window.devhub as { conversation: Record<string, unknown> }).conversation[
      "send"
    ] = send;
    render(withChild(CHILD));
    expect(shownHere.get("Agent 1")!.rows).toHaveLength(1);
    expect(shownHere.has(CHILD.title)).toBe(true);
    expect(shownHere.get(CHILD.title)).toBeUndefined();
    const box = screen.getByRole("textbox", {
      name: "!12 の対応 へのメッセージ",
    });
    fireEvent.change(box, { target: { value: "stop there" } });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "!12 の対応 に送信" }),
      );
    });
    expect(send).toHaveBeenCalledWith(
      "agent-2",
      expect.objectContaining({ text: "stop there" }),
      expect.objectContaining({ words: "" }),
    );
  });

  it("one stopped at the API question asks it on this page, once, and the answer is its own", async () => {
    const answerApiAsk = vi.fn(() => Promise.resolve());
    (window.devhub as { conversation: Record<string, unknown> }).conversation[
      "answerApiAsk"
    ] = answerApiAsk;
    render(
      withChild({
        ...CHILD,
        billingVia: "profile",
        apiAsk: { agents: ["agent-2"] } as unknown as NonNullable<
          ShownAgent["apiAsk"]
        >,
      }),
    );
    const notices = pageNotices("page-1");
    expect(notices.map((one) => one.key).sort()).toEqual([
      "api-ask",
      "api-billing:agent-2",
    ]);
    // What is said of it on another's page names it.
    expect(
      notices.find((one) => one.key === "api-billing:agent-2")!.summary,
    ).toMatch(/^!12 の対応: /u);
    await act(async () => {
      notices
        .find((one) => one.key === "api-ask")!
        .actions!.at(-1)!
        .run();
    });
    expect(answerApiAsk).toHaveBeenCalledWith("agent-2", "wait");
  });
});
