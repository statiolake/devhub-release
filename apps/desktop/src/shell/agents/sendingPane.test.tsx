// @vitest-environment jsdom

/**
 * A message sent from a GUI Agent's pane, as the person sees it: in the
 * conversation in the frame of the key, whatever DevHub is doing, and once at
 * every step after it — held, written, echoed, the engine replaced — or back
 * in the field when it could not be held. And what is asked of the session
 * there: Busy on its control from the same frame, its value as it was.
 */

import { anAgentId } from "../../model/ids.testKit";
import type { DraftFor } from "../../model/draft";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hostPlatform } from "../../model/keyNotation";
import {
  EMPTY_SESSION,
  type ConversationEvent,
  type HeldReceipt,
  type SentMessage,
  type SessionControl,
  type Transcript,
  type TranscriptEntry,
} from "../../model/conversation";
import { operationFailed } from "../failure";
import type {
  ConversationAttachment,
  ConversationEventListener,
} from "../../ipc/conversation";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus";
import { installResizeObserver } from "../conversation/surface.testKit";
import {
  entryEvent,
  foldedTranscript,
  user,
} from "../conversation/transcripts.fixture";
import { ConversationPane } from "./ConversationPane";
import { NamedFailure } from "../../model/failure";

const reportFailure = vi.fn();
vi.mock("./AgentsContext", () => {
  const repositoryStatus: RepositoryStatusWire = {
    workspaces: [],
  };
  const value = () => ({ reportFailure, repositoryStatus, board: undefined });
  return {
    useAgents: value,
    useAgentsPart: (key: keyof ReturnType<typeof value>) => value()[key],
  };
});

beforeAll(installResizeObserver);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SEND = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };
const RUNNING: ConversationEvent = {
  type: "state",
  state: { phase: "ready", turn: "running" },
};
const pending = (
  ...messages: readonly (readonly [SentMessage, boolean])[]
): ConversationEvent => ({
  type: "pending",
  pending: messages.map(([message, sending]) => ({
    ...message,
    state: sending
      ? {
          kind: "going" as const,
          writing: false,
          from: { kind: "waiting" as const },
        }
      : { kind: "waiting" as const },
  })),
});

let frames: FrameRequestCallback[] = [];
const frame = () =>
  act(() => {
    for (const each of frames.splice(0)) each(performance.now());
  });

/** What the page asked of main, in order. */
let asked: string[];
let sends: {
  readonly message: SentMessage;
  readonly hold: (receipt: HeldReceipt) => void;
  readonly refuse: (error: Error) => void;
}[];
/** What was asked of the session, each held silent until answered here. */
let controls: {
  readonly answer: () => void;
  readonly refuse: (error: Error) => void;
}[];
let publish: ConversationEventListener;
let restarted: () => void;
let attaches: ((attachment: ConversationAttachment) => void)[];

beforeEach(() => {
  frames = [];
  asked = [];
  sends = [];
  controls = [];
  attaches = [];
  reportFailure.mockReset();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  // jsdom scrolls nothing, and has not the call.
  Element.prototype.scrollIntoView = vi.fn();
  const control = (what: string) => {
    asked.push(what);
    return new Promise<void>((answer, refuse) =>
      controls.push({ answer, refuse }),
    );
  };
  window.devhub = {
    conversation: {
      attach: (
        _: string,
        onEvent: ConversationEventListener,
        onRestarted: () => void,
      ) => {
        publish = onEvent;
        restarted = onRestarted;
        return new Promise<ConversationAttachment>((resolve) =>
          attaches.push(resolve),
        );
      },
      detach: () => Promise.resolve(),
      profileChoices: () => Promise.resolve([]),
      cliDefaults: () => Promise.resolve(undefined),
      send: (_: string, message: SentMessage) => {
        asked.push(`send ${message.text}`);
        return new Promise<HeldReceipt>((hold, refuse) =>
          sends.push({ message, hold, refuse }),
        );
      },
      interrupt: () => control("stop"),
      setSetting: (_: string, which: string, id: string) =>
        control(`${which} ${id}`),
      sendPendingNow: () => {
        asked.push("send now");
        return Promise.resolve();
      },
    },
    saveDraft: (_: DraftFor, words: string) => {
      asked.push(`draft ${JSON.stringify(words)}`);
      return Promise.resolve(true);
    },
    getDraft: () => Promise.resolve(""),
    getDraftPictures: () => Promise.resolve([]),
    onDraftPictures: () => () => undefined,
    onDraftElsewhere: () => () => undefined,
    onSnapshot: () => () => undefined,
  };
});

const attach = (transcript: Transcript, revision: number, draft = "") =>
  act(async () => {
    attaches.shift()!({ transcript, revision, draft });
  });

async function pane(...events: ConversationEvent[]) {
  render(
    <ConversationPane
      agentId={anAgentId("agent-1")}
      workspaceId="workspace-1"
      label="Agent 1"
      cli="Claude Code"
      hidden={false}
      ownsNotices
    />,
  );
  await attach(foldedTranscript(events), 1);
}

const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "エージェントへのメッセージ",
  });
const type = (text: string) =>
  fireEvent.change(field(), { target: { value: text } });
const press = () => fireEvent.keyDown(field(), { key: "Enter", ...SEND });
/** Every message of the person's drawn, in order, and whether it is one being sent. */
const said = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      ".conversation-transcript .conversation-user",
    ),
  ].map((each) => [
    each.querySelector(".conversation-user-text")?.textContent,
    each.closest("[data-sending]") !== null,
  ]);

describe("a message sent while DevHub does not answer", () => {
  it("is in the conversation as being sent in the frame of the key, and the field is empty and ready", async () => {
    await pane();
    type("fix the build");
    press();
    expect(said()).toEqual([["fix the build", true]]);
    expect(field()).toHaveValue("");
    expect(field()).toBeEnabled();
    // Main has the words before it hears that the field holds none.
    expect(asked.slice(0, 3)).toEqual([
      'draft "fix the build"',
      "send fix the build",
      'draft ""',
    ]);
    // And the next goes behind it, in its order.
    type("then the docs");
    press();
    expect(said()).toEqual([
      ["fix the build", true],
      ["then the docs", false],
    ]);
    expect(sends.map((each) => each.message.text)).toEqual([
      "fix the build",
      "then the docs",
    ]);
  });

  it("waits, as drawn, behind a turn that runs, and Send now on it follows once DevHub holds it", async () => {
    await pane(RUNNING);
    type("look at this too");
    press();
    expect(said()).toEqual([["look at this too", false]]);
    fireEvent.click(screen.getByRole("button", { name: "今すぐ送信" }));
    expect(asked).not.toContain("send now");
    await act(async () => {
      sends[0]!.hold({ revision: 2 });
    });
    expect(asked.at(-1)).toBe("send now");
  });
});

describe("a message sent, once at every step", () => {
  it("held, on its way, written and echoed, whichever of the answer and the events is first", async () => {
    await pane();
    type("fix the build");
    press();
    const { message, hold } = sends[0]!;
    const once = (sending: boolean) =>
      expect(said()).toEqual([["fix the build", sending]]);
    const bubble = document.querySelector("[data-sending]");
    act(() => publish(2, pending([message, true])));
    frame();
    once(true);
    // The very element: nothing is drawn anew when the conversation's own takes over.
    expect(document.querySelector("[data-sending]")).toBe(bubble);
    await act(async () => {
      hold({ revision: 2 });
    });
    once(true);
    act(() => {
      publish(3, {
        type: "sending",
        sending: [
          { id: "u-1", text: message.text, images: [], origin: "person" },
        ],
      });
      publish(4, pending());
    });
    frame();
    once(true);
    act(() => {
      // The CLI's echo says which message it is (`UserEntry.send`).
      publish(
        5,
        entryEvent({
          ...user("u1", message.text),
          send: "u-1",
        } as TranscriptEntry),
      );
      publish(6, { type: "sending", sending: [] });
    });
    frame();
    once(false);
    // It arrived when it was sent: its echo does not arrive again.
    expect(document.querySelector('[data-entry-id="u1"]')).not.toHaveAttribute(
      "data-fresh",
    );
  });

  it("across an engine that ends with it unanswered, the field's words left as they are", async () => {
    await pane();
    type("fix the build");
    press();
    type("typed since");
    await act(async () => {
      sends[0]!.hold({ revision: undefined });
      restarted();
    });
    expect(said()).toEqual([["fix the build", true]]);
    await attach(
      foldedTranscript([pending([sends[0]!.message, true])]),
      1,
      "typed since",
    );
    expect(said()).toEqual([["fix the build", true]]);
    expect(field()).toHaveValue("typed since");
  });
});

describe("what is asked of the session while DevHub does not answer", () => {
  const stop = () => screen.getByRole("button", { name: "停止" });
  const model = () => screen.getByRole("combobox", { name: "モデル" });
  const SESSION = {
    type: "session",
    session: {
      ...EMPTY_SESSION,
      model: {
        current: "large",
        choices: [
          { id: "large", label: "Large" },
          { id: "small", label: "Small" },
        ],
      },
    },
  } satisfies ConversationEvent;
  const askedOf = (...what: readonly SessionControl[]): ConversationEvent => ({
    type: "asked",
    asked: what.map((control) => ({ control })),
  });

  it("shows Stop Busy in the frame of the press, and until the turn has ended", async () => {
    await pane(RUNNING);
    expect(stop()).not.toHaveAttribute("data-busy");
    fireEvent.click(stop());
    expect(asked).toContain("stop");
    expect(stop()).toHaveAttribute("data-busy");
    expect(stop()).toBeEnabled();
    act(() => publish(2, askedOf("stop")));
    await act(async () => {
      controls[0]!.answer();
    });
    frame();
    expect(stop()).toHaveAttribute("data-busy");
    act(() =>
      publish(3, { type: "state", state: { phase: "ready", turn: "none" } }),
    );
    act(() => publish(4, askedOf()));
    frame();
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull();
  });

  it("shows Stop Busy for the key that stops, too", async () => {
    await pane(RUNNING);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(stop()).toHaveAttribute("data-busy");
  });

  it("shows a chosen model Busy at once and the session's own until it changes it", async () => {
    await pane(SESSION);
    fireEvent.click(model());
    fireEvent.click(screen.getByRole("option", { name: /Small/u }));
    expect(asked).toContain("model small");
    expect(model()).toHaveAttribute("data-busy");
    expect(model()).toHaveTextContent("Large");
    act(() => publish(2, askedOf("model")));
    await act(async () => {
      controls[0]!.answer();
    });
    frame();
    expect(model()).toHaveAttribute("data-busy");
    expect(model()).toHaveTextContent("Large");
    act(() => {
      publish(3, {
        ...SESSION,
        session: {
          ...SESSION.session,
          model: { ...SESSION.session.model, current: "small" },
        },
      });
      publish(4, askedOf());
    });
    frame();
    expect(model()).not.toHaveAttribute("data-busy");
    expect(model()).toHaveTextContent("Small");
  });

  it("says under the composer why it could not be asked, until the session is another", async () => {
    await pane(RUNNING);
    fireEvent.click(stop());
    await act(async () => {
      controls[0]!.refuse(
        new NamedFailure(
          operationFailed("会話が止まっています。", "つなぎ直してください。"),
        ),
      );
    });
    expect(stop()).not.toHaveAttribute("data-busy");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "会話が止まっています。つなぎ直してください。",
    );
    expect(reportFailure).not.toHaveBeenCalled();
    act(() =>
      publish(2, { type: "state", state: { phase: "ready", turn: "none" } }),
    );
    frame();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hands on a failure with no words for the person", async () => {
    await pane(RUNNING);
    fireEvent.click(stop());
    await act(async () => {
      controls[0]!.refuse(new Error("no such channel"));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reportFailure).toHaveBeenCalledOnce();
  });
});

describe("a message DevHub could not hold", () => {
  it("is in the conversation no more and back in the field, with why", async () => {
    await pane();
    type("fix the build");
    press();
    type("typed since");
    await act(async () => {
      sends[0]!.refuse(new Error("disk full"));
    });
    expect(said()).toEqual([]);
    expect(field()).toHaveValue("fix the build\n\ntyped since");
    expect(reportFailure).toHaveBeenCalledOnce();
  });
});
