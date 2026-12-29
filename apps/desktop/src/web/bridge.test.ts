// @vitest-environment jsdom
import { linesSelected } from "../model/editorFileAt";
import { nextMoment } from "../model/waiting.testKit";
import { agentProfileId, type AgentId } from "../model/ids";
import { anAgentId, aWorkspaceId } from "../model/ids.testKit";
import { taskId, escalationId } from "../model/orchestrationIds";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_ACTION_CALLS } from "../ipc/agentActions";
import { LINK_CALLS } from "../ipc/links";
import { SLIDE_CALLS } from "../ipc/slides";
import {
  PHONE_PAGE_CALLS,
  PHONE_STREAM_CALLS,
  wireParse,
  wireStringify,
} from "../ipc/webWire";
import { PHONE_INTENT_CALLS, PROJECTION_CALLS } from "../ipc/appShell";
import type { OpenModal } from "../ipc/modals";
import { PhoneModals } from "./phoneModals";
import { REPOSITORY_STATUS_CALLS } from "../ipc/repositoryStatus";
import { ORCHESTRATOR_CALLS } from "../ipc/orchestrator";
import { ROW_CALLS } from "../ipc/rows";
import { PHONE_CONVERSATION_CALLS } from "../ipc/conversation";
import { DRAFT_CALLS } from "../ipc/drafts";
import type { DraftFor } from "../model/draft";
import { pendingId } from "../model/conversation";
import { waitAfterMs } from "../shell/motion";
import { createWebBridge, type PhoneUi } from "./bridge";
import type { Transport } from "./calls";
import type { PushStream } from "./link";
import { createRouter } from "./router";
import { forgetDrafts, wordsWritten } from "../shell/draftBook";
import { holdsUnsentWords, keptDrafts } from "./unsent";
import { bareSnapshot } from "../shell/snapshot.fixture";
import { unasked } from "../model/fake.testKit";

/** What is written to the Agent. */
const to = (agentId: AgentId): DraftFor => ({ kind: "agent", agentId });

afterEach(() => {
  keptDrafts.clear();
  forgetDrafts();
  window.history.replaceState(null, "", "/");
});

const desktopSnapshot = bareSnapshot({
  revision: 4,
  selection: {
    context: { kind: "workspace", workspaceId: aWorkspaceId("W") },
  },
  showing: aWorkspaceId("W"),
  workspaces: [],
});

/** What DevHub answers a pane that opens a short conversation. */
const attached = {
  kind: "anew",
  run: "R1",
  revision: 1,
  transcript: { entries: [] },
  draft: "",
};

function fixture(
  options: {
    readonly openOnDesktop?: boolean;
    /** The Agent DevHub selects as it carries out an intent. */
    readonly started?: string;
    /** What the server does with a message to an Agent; answered with nothing unless given. */
    readonly send?: () => Promise<unknown>;
    /** What it does with a draft; answered at once unless given. */
    readonly saveDraft?: (args: readonly unknown[]) => Promise<unknown>;
    readonly beginDraft?: (args: readonly unknown[]) => Promise<unknown>;
    /** What it does with a question asked on the desktop; answered at once unless given. */
    readonly question?: () => Promise<unknown>;
    /** What it does with an attach; answered at once unless given. */
    readonly attach?: () => Promise<unknown>;
  } = {},
) {
  window.history.replaceState(null, "", "/agents");
  const router = createRouter(window);
  const calls: { name: string; args: readonly unknown[]; to?: unknown }[] = [];
  /** What DevHub does with each. */
  const answered = (
    name: string,
    args: readonly unknown[],
  ): Promise<unknown> => {
    if (
      options.question !== undefined &&
      [
        ROW_CALLS.attachContainer.channel,
        ORCHESTRATOR_CALLS.deleteOrchestratorTask.channel,
        ORCHESTRATOR_CALLS.dropOrchestratorFork.channel,
        SLIDE_CALLS.saveSlidesPdf.channel,
      ].includes(name)
    )
      return options.question();
    if (
      name === PHONE_INTENT_CALLS.dispatch.channel ||
      name === AGENT_ACTION_CALLS.runAgentAction.channel
    )
      return Promise.resolve({
        kind: "updated",
        snapshot:
          options.started === undefined
            ? desktopSnapshot
            : {
                ...desktopSnapshot,
                selection: {
                  context: { kind: "agent", agentId: options.started },
                },
              },
      });
    if (name === PHONE_STREAM_CALLS.attach.channel)
      return options.attach?.() ?? Promise.resolve(attached);
    if (
      name === DRAFT_CALLS.saveDraft.channel &&
      options.saveDraft !== undefined
    )
      return options.saveDraft(args);
    if (
      name === DRAFT_CALLS.beginDraft.channel &&
      options.beginDraft !== undefined
    )
      return options.beginDraft(args);
    if (
      name === PHONE_CONVERSATION_CALLS.send.channel &&
      options.send !== undefined
    )
      return options.send();
    return Promise.resolve(undefined);
  };
  const transport: Transport = {
    call: (asked, args, to) => {
      const name = asked.channel;
      calls.push({ name, args, ...(to === undefined ? {} : { to }) });
      return answered(name, args) as Promise<never>;
    },
  };
  const listeners = new Map<string, (payload: unknown) => void>();
  const reopened: (() => unknown)[] = [];
  let streams = 1;
  const hear: PushStream["on"] = (channel, listener) => {
    listeners.set(channel, listener);
    return () => listeners.delete(channel);
  };
  const stream: PushStream = {
    id: () => Promise.resolve(`S${String(streams)}`),
    on: hear,
    onState: hear,
    onReopened: (listener) => {
      reopened.push(listener);
      return () => undefined;
    },
  };
  const desktop: string[] = [];
  const asked: { title: string; detail: string }[] = [];
  const menus: unknown[] = [];
  const questions: Promise<unknown>[] = [];
  const ui: PhoneUi = {
    menu: (request) => {
      menus.push(request);
      return Promise.resolve("copy");
    },
    confirmOnDesktop: (what) => {
      asked.push(what);
      return Promise.resolve(options.openOnDesktop ?? true);
    },
    say: (message, during) => {
      desktop.push(message);
      if (during !== undefined) questions.push(during);
    },
  };
  const bridge = createWebBridge({
    transport,
    stream,
    router,
    raiseFailure: () => undefined,
    ui,
    modals: new PhoneModals(),
  });
  return {
    router,
    calls,
    bridge,
    desktop,
    questions,
    asked,
    menus,
    /** The stream says it. */
    say: (channel: string, payload: unknown) =>
      listeners.get(channel)?.(payload),
    /** The stream is a new one; resolves once what it followed is read again. */
    reopen: () => {
      streams += 1;
      return Promise.all(reopened.map((each) => each()));
    },
  };
}

/** A pane's listener nothing is asked of. */
const unheard = () => undefined;

describe("the phone's bridge", () => {
  it("keeps the selection on the phone: a tap moves its address, never the window", async () => {
    const { bridge, router, calls, say } = fixture();
    say(PROJECTION_CALLS.onSnapshot.channel, desktopSnapshot);
    const outcome = await bridge.dispatch({
      type: "select_context",
      context: { kind: "agent", agentId: anAgentId("A1") },
      reason: "explicit",
    });
    expect(router.current()).toEqual({ kind: "agent", agentId: "A1" });
    expect(calls).toEqual([]);
    // DevHub's snapshot is handed on as it said it.
    expect(outcome.snapshot).toBe(desktopSnapshot);
  });

  it("has the branch of an Agent opened here read again, once an opening, as soon as its Workspace is known", () => {
    const { router, calls, say } = fixture();
    const looks = () =>
      calls.map((each) => {
        expect(each.name).toBe(
          REPOSITORY_STATUS_CALLS.lookedAtWorkspace.channel,
        );
        return each.args[0];
      });
    const arrives = (revision: number) =>
      say(PROJECTION_CALLS.onSnapshot.channel, {
        ...desktopSnapshot,
        revision,
        workspaces: [
          { id: "W1", agents: [{ id: "A1" }] },
          { id: "W2", agents: [{ id: "A2" }] },
        ],
      });
    router.navigate({ kind: "agent", agentId: anAgentId("A1") });
    expect(looks()).toEqual([]);
    arrives(5);
    arrives(6);
    expect(looks()).toEqual(["W1"]);
    router.navigate({ kind: "agent", agentId: anAgentId("A2") });
    expect(looks()).toEqual(["W1", "W2"]);
    router.navigate({ kind: "agents" });
    router.navigate({ kind: "agent", agentId: anAgentId("A2") });
    expect(looks()).toEqual(["W1", "W2", "W2"]);
  });

  it("sends every other intent to DevHub, as the window does", async () => {
    const { bridge, calls } = fixture();
    const intents: Parameters<typeof bridge.dispatch>[0][] = [
      { type: "mark_agent_unread", agentId: anAgentId("A1") },
      { type: "request_close_agent", agentId: anAgentId("A1") },
      { type: "rename_agent", agentId: anAgentId("A1"), name: "x" },
    ];
    for (const intent of intents) await bridge.dispatch(intent);
    expect(
      calls.map((each) => (each.args[0] as { type: string }).type),
    ).toEqual(["mark_agent_unread", "request_close_agent", "rename_agent"]);
  });

  it("asks a family's calls by their channel, and hears its states on the stream", async () => {
    const { bridge, calls, router, say } = fixture();
    router.navigate({ kind: "agent", agentId: anAgentId("A1") });
    await bridge.answerAgentFailure(anAgentId("A1"), "start_again");
    await bridge.runAgentAction(anAgentId("A1"), "commit");
    expect(calls).toEqual([
      {
        name: AGENT_ACTION_CALLS.answerAgentFailure.channel,
        args: ["A1", "start_again"],
      },
      {
        name: AGENT_ACTION_CALLS.runAgentAction.channel,
        args: ["A1", "commit"],
      },
    ]);
    const heard = vi.fn();
    bridge.onAgentActions(heard);
    say(AGENT_ACTION_CALLS.onAgentActions.channel, []);
    expect(heard).toHaveBeenCalledWith([]);
  });

  it("opens its sheets on its own page, and asks DevHub for none", async () => {
    const { bridge, calls, desktop } = fixture();
    let open: readonly OpenModal[] = [];
    bridge.onModals((now) => (open = now));
    const id = await bridge.openModal({
      kind: "agent-rename",
      agentId: anAgentId("A1"),
    });
    await bridge.runCommandLine("open_issue_picker");
    expect(open.map((one) => one.request.kind)).toEqual([
      "agent-rename",
      "issue-assignment",
    ]);
    await bridge.closeModal(id);
    expect(open.map((one) => one.request.kind)).toEqual(["issue-assignment"]);
    expect(calls).toEqual([]);
    expect(desktop).toEqual([]);
  });

  it("goes to the Agent it started", async () => {
    const { bridge, router } = fixture({ started: "A9" });
    await bridge.dispatch({
      type: "create_agent",
      workspaceId: aWorkspaceId("W"),
      profileId: agentProfileId("claude"),
    });
    expect(router.current()).toEqual({ kind: "agent", agentId: "A9" });
  });

  it("runs on the desktop what the desktop shows, and says so on the phone", async () => {
    const { bridge, calls, desktop } = fixture();
    await bridge.openCliInTerminal(anAgentId("A1"));
    await bridge.attachContainer(aWorkspaceId("W"));
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      [ROW_CALLS.openCliInTerminal.channel, "A1"],
      [ROW_CALLS.attachContainer.channel, "W"],
    ]);
    expect(desktop).toEqual([
      "エージェントの CLI のターミナルはデスクトップの DevHub に開きます。",
    ]);
  });

  it.each([
    [
      "コンテナはデスクトップの DevHub で選びます。",
      (bridge: ReturnType<typeof createWebBridge>) =>
        bridge.attachContainer(aWorkspaceId("W")),
    ],
    [
      "タスクを削除する前に、デスクトップで確認します。",
      (bridge: ReturnType<typeof createWebBridge>) =>
        bridge.deleteOrchestratorTask(taskId(1), false),
    ],
    [
      "入力内容を破棄する前に、デスクトップで確認します。",
      (bridge: ReturnType<typeof createWebBridge>) =>
        bridge.dropOrchestratorFork("fork-1"),
    ],
    [
      "スライドはデスクトップの DevHub から保存します。",
      (bridge: ReturnType<typeof createWebBridge>) =>
        bridge.saveSlidesPdf(unasked("SlidesPdf")),
    ],
  ])(
    "says that a question is asked on the desktop while it is: %s",
    async (words, ask) => {
      vi.useFakeTimers();
      // A test's document has no stylesheet to read it from.
      const { style } = document.documentElement;
      style.setProperty("--wait-after", "320ms");
      try {
        let answer: () => void = () => undefined;
        const { bridge, desktop, questions } = fixture({
          question: () =>
            new Promise((resolve) => (answer = () => resolve(undefined))),
        });
        const asked = ask(bridge);
        await vi.advanceTimersByTimeAsync(waitAfterMs() - 1);
        expect(desktop).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(desktop).toEqual([words]);
        const over = vi.fn();
        void questions[0]?.then(over);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(over).not.toHaveBeenCalled();
        answer();
        await asked;
        await vi.advanceTimersByTimeAsync(0);
        expect(over).toHaveBeenCalled();
      } finally {
        style.removeProperty("--wait-after");
        vi.useRealTimers();
      }
    },
  );

  it("shows the file a link opens, and opens it on the desktop only when asked to", async () => {
    const yes = fixture();
    await yes.bridge.conversation.openFile(
      anAgentId("A1"),
      "/w/a.ts",
      linesSelected(3, 9),
    );
    await yes.bridge.openLinkedFile(aWorkspaceId("W"), "/w/b.ts", undefined);
    expect(yes.asked.map((each) => each.detail)).toEqual([
      "/w/a.ts:3-9",
      "/w/b.ts",
    ]);
    expect(yes.calls.map((each) => each.name)).toEqual([
      PHONE_CONVERSATION_CALLS.openFile.channel,
      LINK_CALLS.openLinkedFile.channel,
    ]);
    expect(yes.desktop).toEqual([
      "/w/a.ts:3-9 をデスクトップのエディタで開きました。",
      "/w/b.ts をデスクトップのエディタで開きました。",
    ]);
    // A place in it is said as the desktop's link says it.
    const placed = fixture();
    for (const column of [1, 5])
      await placed.bridge.conversation.openFile(anAgentId("A1"), "/w/a.ts", {
        line: 12,
        column,
      });
    expect(placed.asked.map((each) => each.detail)).toEqual([
      "/w/a.ts:12",
      "/w/a.ts:12:5",
    ]);
    const no = fixture({ openOnDesktop: false });
    await no.bridge.openOrchestratorFile("/w/c.ts");
    expect(no.asked).toHaveLength(1);
    expect(no.calls).toEqual([]);
  });

  it("reads an answer's pictures and files as the window does", async () => {
    const { bridge, calls } = fixture();
    await bridge.conversation.resolvePaths(anAgentId("A1"), "/w", ["a.png"]);
    await bridge.conversation.readEmbedFile(anAgentId("A1"), "/w/a.png");
    await bridge.conversation.embedSignature(anAgentId("A1"), "/w/a.png");
    await bridge.conversation.send(
      anAgentId("A1"),
      {
        id: pendingId("held:1"),
        text: "look",
        images: [
          {
            mediaType: "image/png",
            source: { kind: "data", base64: "AAAA" },
            label: "shot.png",
          },
        ],
      },
      { words: "" },
    );
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      [PHONE_CONVERSATION_CALLS.resolvePaths.channel, "A1", "/w", ["a.png"]],
      [PHONE_CONVERSATION_CALLS.readEmbedFile.channel, "A1", "/w/a.png"],
      [PHONE_CONVERSATION_CALLS.embedSignature.channel, "A1", "/w/a.png"],
      [
        PHONE_CONVERSATION_CALLS.send.channel,
        "A1",
        {
          id: "held:1",
          text: "look",
          images: [
            {
              mediaType: "image/png",
              source: { kind: "data", base64: "AAAA" },
              label: "shot.png",
            },
          ],
        },
        { words: "", from: "" },
      ],
    ]);
  });

  it("refuses an Agent's goal, saying to set it on the desktop, and asks DevHub nothing", async () => {
    const { bridge, calls } = fixture();
    await expect(
      bridge.conversation.goal(anAgentId("A1"), { action: "clear" }),
    ).rejects.toThrow(/デスクトップの DevHub で/);
    expect(calls).toEqual([]);
  });

  it("refuses an Agent's loop the same way", async () => {
    const { bridge, calls } = fixture();
    await expect(
      bridge.conversation.loop(anAgentId("A1"), { action: "stop" }),
    ).rejects.toThrow(/デスクトップの DevHub で/);
    expect(calls).toEqual([]);
  });

  describe("a message to an Agent", () => {
    const message = (id: string) => ({
      id: pendingId(id),
      text: id,
      images: [],
    });

    it("is asked for once the one before it is answered, so requests cannot overtake each other", async () => {
      const answers: ((value: unknown) => void)[] = [];
      const { bridge, calls } = fixture({
        send: () => new Promise((resolve) => answers.push(resolve)),
      });
      const first = bridge.conversation.send(
        anAgentId("A1"),
        message("held:1"),
        {
          words: "",
        },
      );
      const second = bridge.conversation.send(
        anAgentId("A1"),
        message("held:2"),
        {
          words: "",
        },
      );
      // Another Agent's waits for neither.
      void bridge.conversation.send(anAgentId("A2"), message("held:3"), {
        words: "",
      });
      await nextMoment();
      const asked = () =>
        calls.map((each) => (each.args[1] as { id: string }).id);
      expect(asked()).toEqual(["held:1", "held:3"]);
      answers[0]!({ revision: 4 });
      expect(await first).toEqual({ revision: 4 });
      await nextMoment();
      expect(asked()).toEqual(["held:1", "held:3", "held:2"]);
      answers[2]!({ revision: 5 });
      expect(await second).toEqual({ revision: 5 });
    });

    it("may be asked for as often as it takes: DevHub knows it by its id", async () => {
      const { bridge, calls } = fixture();
      await bridge.conversation.send(anAgentId("A1"), message("held:1"), {
        words: "",
      });
      expect(calls.at(-1)?.to).toEqual({ repeatable: true });
      await bridge.conversation.interrupt(anAgentId("A1"));
      expect(calls.at(-1)?.to).toBeUndefined();
    });

    it("refused is that one's: the next is asked for all the same", async () => {
      const outcomes = [
        () => Promise.reject(new Error("disk full")),
        () => Promise.resolve({ revision: 9 }),
      ];
      const { bridge } = fixture({ send: () => outcomes.shift()!() });
      const first = bridge.conversation.send(
        anAgentId("A1"),
        message("held:1"),
        {
          words: "",
        },
      );
      const second = bridge.conversation.send(
        anAgentId("A1"),
        message("held:2"),
        {
          words: "",
        },
      );
      await expect(first).rejects.toThrow("disk full");
      expect(await second).toEqual({ revision: 9 });
    });
  });

  describe("a draft", () => {
    it("is told one at a time, the newest only, and as often as it takes: nobody pressed anything", async () => {
      const answers: (() => void)[] = [];
      const { bridge, calls } = fixture({
        saveDraft: () =>
          new Promise((resolve) => answers.push(() => resolve(true))),
      });
      const told = () =>
        calls
          .filter((each) => each.name === DRAFT_CALLS.saveDraft.channel)
          .map((each) => each.args);
      const first = bridge.saveDraft(to(anAgentId("A1")), "a");
      await nextMoment();
      const rest = ["ab", "abc"].map((text) =>
        bridge.saveDraft(to(anAgentId("A1")), text),
      );
      void bridge.saveDraft(to(anAgentId("A2")), "z");
      await nextMoment();
      expect(told()).toEqual([
        [to(anAgentId("A1")), "a", ""],
        [to(anAgentId("A2")), "z", ""],
      ]);
      expect(calls.at(-1)?.to).toEqual({ repeatable: true });
      answers[0]?.();
      await first;
      await nextMoment();
      // With the draft it began from: the one DevHub took last.
      expect(told().at(-1)).toEqual([to(anAgentId("A1")), "abc", "a"]);
      answers[2]?.();
      await Promise.all(rest);
      expect(told()).toHaveLength(3);
    });

    describe("when another was written on the desktop meanwhile", () => {
      /** DevHub, whose draft is `held`: taken from the phone as `Drafts` does. */
      function devhub(held: string) {
        const main = { held };
        const made = fixture({
          attach: () => Promise.resolve({ ...attached, draft: main.held }),
          saveDraft: (args) => {
            const [, text, from] = args as [DraftFor, string, string];
            if (main.held !== from && main.held !== text)
              return Promise.resolve(false);
            main.held = text;
            return Promise.resolve(true);
          },
          beginDraft: (args) => {
            const had = main.held;
            main.held = `${had}\n\n${args[2] as string}`;
            return Promise.resolve(had);
          },
        });
        return { main, ...made };
      }

      it("leaves the desktop's, keeps its own words in the field, and says so until they are sent", async () => {
        const { main, bridge, desktop, questions } = devhub("fix");
        const { conversation } = bridge;
        const attach = () =>
          conversation.attach(anAgentId("A1"), unheard, unheard);
        const type = (words: string) => {
          // As its field does (`useDraftReport`).
          wordsWritten(to(anAgentId("A1")), words);
          return bridge.saveDraft(to(anAgentId("A1")), words);
        };
        await attach();
        await type("fix the");
        expect(main.held).toBe("fix the");
        main.held = "on the desktop";
        await type("fix the build");
        await type("fix the build now");
        expect(main.held).toBe("on the desktop");
        expect(desktop).toHaveLength(1);
        expect(desktop[0]).toContain("デスクトップ");
        expect(holdsUnsentWords(document)).toBe(true);
        // The stream was opened again: the field is what it was.
        void conversation.detach(anAgentId("A1"));
        await attach();
        await type("fix it");
        expect(main.held).toBe("on the desktop");
        // Another pane, and back: the field is given the phone's own words.
        await conversation.detach(anAgentId("A1"));
        expect(await attach()).toMatchObject({
          draft: "fix it",
        });
        await type("");
        await questions[0];
        expect(main.held).toBe("on the desktop");
        expect(holdsUnsentWords(document)).toBe(false);
        // The next field begins from the desktop's.
        await conversation.detach(anAgentId("A1"));
        expect(await attach()).toMatchObject({
          draft: "on the desktop",
        });
        await type("on the desktop, and here");
        expect(main.held).toBe("on the desktop, and here");
        expect(desktop).toHaveLength(1);
      });

      it("takes what was typed before the draft came, and goes on from both", async () => {
        const { main, bridge, calls } = devhub("fix");
        void bridge.conversation.attach(anAgentId("A1"), unheard, unheard);
        expect(
          await bridge.beginDraft(to(anAgentId("A1")), "f1", "the build"),
        ).toBe("fix");
        expect(
          calls.filter(({ name }) => name === DRAFT_CALLS.beginDraft.channel),
        ).toMatchObject([
          { args: [to(anAgentId("A1")), "f1", "the build", true] },
        ]);
        await bridge.saveDraft(to(anAgentId("A1")), "fix\n\nthe build now");
        expect(main.held).toBe("fix\n\nthe build now");
      });

      it("is told before the field is given a draft again", async () => {
        const { main, bridge } = devhub("");
        const { conversation } = bridge;
        const attach = () =>
          conversation.attach(anAgentId("A1"), unheard, unheard);
        await attach();
        void bridge.saveDraft(to(anAgentId("A1")), "typed and left");
        await conversation.detach(anAgentId("A1"));
        await nextMoment();
        expect(await attach()).toMatchObject({
          draft: "typed and left",
        });
        expect(main.held).toBe("typed and left");
      });

      it("sends a message after the pictures it takes along are DevHub's", async () => {
        const { bridge, calls } = fixture();
        const image = {
          mediaType: "image/png",
          source: { kind: "data", base64: "iVBORw==" },
          label: "image.png",
        } as const;
        void bridge.addDraftPicture(to(anAgentId("A1")), { id: "p-1", image });
        void bridge.dropDraftPicture(to(anAgentId("A1")), "p-0");
        await bridge.conversation.send(
          anAgentId("A1"),
          {
            id: pendingId("held:1"),
            text: "look",
            images: [image],
          },
          { words: "" },
        );
        expect(calls.map(({ name }) => name).slice(-3)).toEqual([
          DRAFT_CALLS.addDraftPicture.channel,
          DRAFT_CALLS.dropDraftPicture.channel,
          PHONE_CONVERSATION_CALLS.send.channel,
        ]);
      });

      it("counts the words of a message that could not be held as the draft's again", async () => {
        const { bridge, calls } = fixture({
          saveDraft: () => Promise.resolve(true),
          send: () => Promise.reject(new Error("disk full")),
        });
        await bridge.conversation.attach(anAgentId("A1"), unheard, unheard);
        await bridge.saveDraft(to(anAgentId("A1")), "and then");
        await expect(
          bridge.conversation.send(
            anAgentId("A1"),
            {
              id: pendingId("held:1"),
              text: "fix it",
              images: [],
            },
            { words: "and then" },
          ),
        ).rejects.toThrow("disk full");
        await bridge.saveDraft(to(anAgentId("A1")), "fix it\n\nand then that");
        expect(calls.at(-1)?.args).toEqual([
          to(anAgentId("A1")),
          "fix it\n\nand then that",
          "fix it\n\nand then",
        ]);
      });
    });
  });

  it("draws a row's menu on the page, and sets a Workspace's switches by the window's call", async () => {
    const { bridge, calls, menus } = fixture();
    const request = {
      items: [{ id: "copy", label: "Copy" }],
      at: { x: 1, y: 2 },
    };
    expect(await bridge.showContextMenu(request)).toBe("copy");
    expect(menus).toEqual([request]);
    await bridge.setAgentAccess(aWorkspaceId("W"), {
      agentId: anAgentId("a1"),
      grant: "private",
      on: true,
    });
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      [
        ORCHESTRATOR_CALLS.setAgentAccess.channel,
        "W",
        { agentId: "a1", grant: "private", on: true },
      ],
    ]);
  });

  it("refuses only what has no way to the phone yet", async () => {
    const { bridge } = fixture();
    await expect(
      bridge.terminal.attach(
        "A1",
        unasked("TerminalAttachRequest"),
        () => undefined,
      ),
    ).rejects.toThrow(/スマートフォンでは使えません/);
    await expect(bridge.voice.begin(unasked("VoiceBegin"))).rejects.toThrow(
      /スマートフォンでは使えません/,
    );
  });
});

describe("bytes on the phone's wire", () => {
  it("travel as base64 and arrive as bytes again", () => {
    const bytes = new Uint8Array([0, 1, 254, 255]);
    const text = wireStringify({ value: { mediaType: "image/png", bytes } });
    expect(text).toContain('"$bytes":"AAH+/w=="');
    const back = wireParse(text) as { value: { bytes: Uint8Array } };
    expect(back.value.bytes).toBeInstanceOf(Uint8Array);
    expect([...back.value.bytes]).toEqual([0, 1, 254, 255]);
  });
});

describe("the person's pictures from the phone", () => {
  it("go with an answer and an instruction as their bytes, in the call's arguments", async () => {
    const { bridge, calls } = fixture();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await bridge.answerEscalation(escalationId(3), "B 案", "B 案", [
      { name: "photo.jpg", bytes },
    ]);
    await bridge.sendOrchestratorInstruction(taskId(7), "見て", [
      { name: "shot.png", bytes },
    ]);
    const [answer, instruction] = calls.slice(-2);
    expect(answer).toEqual({
      name: ORCHESTRATOR_CALLS.answerEscalation.channel,
      args: [3, "B 案", "B 案", [{ name: "photo.jpg", bytes }]],
    });
    expect(instruction).toEqual({
      name: ORCHESTRATOR_CALLS.sendOrchestratorInstruction.channel,
      args: [7, "見て", [{ name: "shot.png", bytes }]],
    });
    // On the wire as the phone posts it, and bytes again on the desktop.
    const back = wireParse(
      wireStringify({ call: instruction!.name, args: instruction!.args }),
    ) as { args: [number, string, { name: string; bytes: Uint8Array }[]] };
    expect(back.args[2][0]!.bytes).toBeInstanceOf(Uint8Array);
    expect([...back.args[2][0]!.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("the phone's clipboard", () => {
  /** What the browser was given, at the moment it was asked. */
  const begun: Record<string, Promise<Blob>>[] = [];
  let taken: Promise<void>;

  beforeEach(() => {
    begun.length = 0;
    taken = Promise.resolve();
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly content: Record<string, Promise<Blob>>) {}
      },
    );
    vi.stubGlobal(
      "navigator",
      Object.create(navigator, {
        clipboard: {
          value: {
            write: ([item]: { content: Record<string, Promise<Blob>> }[]) => {
              begun.push(item!.content);
              return taken;
            },
          },
        },
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is written from the press on, with what is made after it", async () => {
    const { bridge } = fixture();
    let make!: (content: { text: string; html: string }) => void;
    const copied = bridge.writeClipboardRich(
      new Promise((resolve) => (make = resolve)),
    );
    expect(begun.map((each) => Object.keys(each))).toEqual([
      ["text/plain", "text/html"],
    ]);
    make({ text: "four", html: "<b>four</b>" });
    await copied;
    const text = await begun[0]!["text/plain"];
    expect([text!.type, text!.size]).toEqual(["text/plain", 4]);
  });

  it("takes a picture still being drawn, and a path still being asked for", async () => {
    const { bridge } = fixture();
    const copied = [
      bridge.writeClipboardImage(
        Promise.resolve(Uint8Array.from([0x89, 0x50])),
      ),
      bridge.copyText(Promise.resolve("/w/a.ts")),
    ];
    expect(begun.map((each) => Object.keys(each))).toEqual([
      ["image/png"],
      ["text/plain"],
    ]);
    await Promise.all(copied);
    expect((await begun[0]!["image/png"])!.size).toBe(2);
    expect((await begun[1]!["text/plain"])!.size).toBe(7);
  });

  it("says why what was to be copied could not be made, not what the browser made of it", async () => {
    taken = new Promise((_resolve, reject) =>
      setTimeout(() => {
        reject(new Error("the write was refused"));
      }),
    );
    const { bridge } = fixture();
    await expect(
      bridge.writeClipboardRich(Promise.reject(new Error("not drawn"))),
    ).rejects.toThrow("not drawn");
  });

  it("has a link's words asked of the desktop after its write began", () => {
    const { bridge, calls } = fixture();
    void bridge.copyDevhubLink("devhub:agent/A1", true);
    expect(calls.at(-1)?.name).toBe(PHONE_PAGE_CALLS.devhubLinkText.channel);
    expect(begun).toHaveLength(1);
  });
});
