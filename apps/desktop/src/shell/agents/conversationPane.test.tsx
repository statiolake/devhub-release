// @vitest-environment jsdom

/**
 * A GUI Agent's pane draws its conversation at most once per frame.
 *
 * Events are folded as they arrive, so the fold refuses a bad one at that
 * event; the transcript that is drawn is published once per animation frame,
 * so a burst of streaming deltas is one redraw rather than one per token.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryId,
  type ConversationEvent,
  type Transcript,
} from "../../model/conversation";
import type {
  ConversationAttachment,
  ConversationEventListener,
} from "../../ipc/conversation";
import {
  assistant,
  put,
  transcriptOf,
} from "../conversation/transcriptFixtures";
import {
  EMPTY_BOARD,
  type AgentOrchestrationWire,
  type OrchestratorBoardWire,
  type RepositoryStatusWire,
} from "../../ipc/contract";
import { useContext, type RefObject } from "react";
import { ComposerFooterExtra } from "../conversation/BackgroundTasks";
import type { ComposerSend } from "../conversation/Composer";
import { StatusPage, resetStatus, statusItems } from "../statusBar/registry";
import type { IssuePlace } from "../conversation/issueLinks";
import { ConversationPane } from "./ConversationPane";

const drawn: Transcript[] = [];
const drafts: (string | undefined)[] = [];
const repositories: IssuePlace[] = [];
/** What the composer would send now, as the surface was given it. */
let composerSends: RefObject<ComposerSend> | undefined;
vi.mock("../conversation/ConversationSurface", () => ({
  ConversationSurface: ({
    transcript,
    savedDraft,
    issues,
    composerSend,
  }: {
    transcript: Transcript;
    savedDraft: string | undefined;
    issues: IssuePlace;
    composerSend?: RefObject<ComposerSend>;
  }) => {
    drawn.push(transcript);
    drafts.push(savedDraft);
    repositories.push(issues);
    composerSends = composerSend;
    // What the composer's footer would show above its own row.
    return (
      <div data-testid="footer-extra">{useContext(ComposerFooterExtra)}</div>
    );
  },
}));

const reportFailure = vi.fn();
let repositoryStatus: RepositoryStatusWire = { sequence: 0, workspaces: [] };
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
  repositoryStatus = { sequence: 0, workspaces: [] };
  board = undefined;
  composerSends = undefined;
  resetStatus();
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
    replay: () => new Promise(() => undefined),
    getSnapshot: () => new Promise(() => undefined),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.devhub;
});

const STREAMING = transcriptOf([put(assistant("a1", "", { streaming: true }))]);

function pane(hidden: boolean) {
  return (
    <ConversationPane
      agentId="agent-1"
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
      sequence: 1,
      workspaces: [
        {
          workspaceId: "workspace-2",
          issueRepository: { owner: "other-org", repository: "gadget" },
        },
        {
          workspaceId: "workspace-1",
          issueRepository: { owner: "example", repository: "widget" },
          issue: { number: 128, title: "Tidy", state: "open", url: "u" },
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
      sequence: 1,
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
  const conversationBridge = () =>
    (window.devhub as unknown as { conversation: Record<string, unknown> })
      .conversation;
  // Closing a Codex GUI Agent while its app-server was still starting drew
  // "DevHub could not finish what it was doing." over the page: main answered the
  // pending attach (and the detach) with "there is no Agent …" after the
  // pane was already gone.
  function pane() {
    return render(
      <ConversationPane
        agentId="agent-1"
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

  it("still reports an attach that fails while it is open", async () => {
    conversationBridge().attach = () =>
      Promise.reject(new Error("the conversation did not start"));
    pane();
    await act(async () => {});
    expect(reportFailure).toHaveBeenCalledOnce();
  });
});

describe("ending direct talk with words in the composer (#289)", () => {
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

  it("registers its own switches only, no terminal or browser access (#312)", async () => {
    await directPane(
      () => undefined,
      vi.fn(() => Promise.resolve()),
    );
    expect(statusItems("page-1").map((one) => one.id)).toEqual([
      "conversation.direct",
    ]);
  });

  it("says it under the composer, in the accent's state mark and its words (#323)", async () => {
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
