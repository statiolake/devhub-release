/**
 * `window.devhub` on the phone (`docs/web-ui.md`, "How the page reaches
 * DevHub").
 *
 * The desktop's components read their page's bridge from `window.devhub`;
 * on the phone it is this object, one for every pane: the Sidebar's and the
 * Agents page's bridges together. Each member is one of four things:
 *
 * - a call to DevHub (`POST /api/call`, `calls.ts`), which the server answers
 *   only when the call is declared a phone's (`ipc/phone.ts`);
 * - a state (`ipc/calls.ts`) heard on the page's stream (`GET /api/events`,
 *   `link.ts`), as the window's document hears it;
 * - something the phone answers itself: the selection (the router is it),
 *   links, the clipboard, its menus (drawn on the page: `PhoneUi.menu`),
 *   and the window's tooltips and layout, which a phone has none of;
 * - refused, with a message that says it is not on the phone: only what has
 *   no way to the phone yet (a terminal, dictation). Nothing is quietly
 *   answered with a default.
 *
 * What the phone asks does what the desktop does (`ipc/phone.ts`). A call
 * whose effect is drawn on the desktop — a native dialog, a file in the
 * Editor — runs there, and the page says so (`PhoneUi.say`); a
 * file a link names is shown first, with the choice to open it there.
 */

import type { AgentId } from "../model/ids";
import { taskId } from "../model/orchestrationIds";
import type { AppErrorWire } from "../ipc/failure";
import type {
  AppIntentWire,
  AppOutcomeWire,
  AppSnapshotWire,
} from "../ipc/appShell";
import { agentById } from "../model/snapshotReading";
import {
  AGENT_PROFILE_CALLS,
  APPEARANCE_CALLS,
  PHONE_INTENT_CALLS,
  PROJECTION_CALLS,
} from "../ipc/appShell";
import { AGENT_ACTION_CALLS } from "../ipc/agentActions";
import type { Bridge, Family, PhonePart } from "../ipc/calls";
import type {
  AgentsBridge,
  PickerBridge,
  ShellBridge,
  SidebarBridge,
} from "../ipc/contract";
import {
  PHONE_CONVERSATION_CALLS,
  PHONE_EDIT_CALLS,
  type ConversationApi,
  type FileRange,
} from "../ipc/conversation";
import { DRAFT_CALLS } from "../ipc/drafts";
import { ESCALATION_EMBED_CALLS } from "../ipc/escalationEmbeds";
import { LINK_CALLS } from "../ipc/links";
import type { ContextMenu } from "../ipc/contextMenu";
import { ORCHESTRATOR_CALLS } from "../ipc/orchestrator";
import { ORCHESTRATOR_BOARD_CALLS } from "../ipc/orchestratorBoard";
import { PAGE_CALLS } from "../ipc/page";
import { PICKER_CALLS } from "../ipc/picker";
import {
  WORKSPACE_OPENING_CALLS,
  type WorkspacePickerEvent,
} from "../ipc/workspaceOpening";
import type { PHONE_FAMILIES, PhoneCall } from "../ipc/phone";
import { REPOSITORY_STATUS_CALLS } from "../ipc/repositoryStatus";
import { ROW_CALLS } from "../ipc/rows";
import type { CopyMaking } from "../ipc/clipboard";
import { SLIDE_CALLS } from "../ipc/slides";
import { USAGE_LIMIT_CALLS } from "../ipc/usageLimits";
import type { VoiceApi } from "../ipc/voice";
import { PHONE_PAGE_CALLS, PHONE_STREAM_CALLS } from "../ipc/webWire";
import { draftKey, draftOf, type DraftFor } from "../model/draft";
import { phoneCommandOf } from "../model/phoneCommands";
import { waitAfterMs } from "../shell/motion";
import type { Transport } from "./calls";
import { followConversations } from "./conversations";
import { inTurn } from "../model/inTurn";
import type { PushStream } from "./link";
import { Listeners } from "../model/listeners";
import type { PhoneModals } from "./phoneModals";
import { routePath, type Route, type Router } from "./router";
import { draftHere } from "../shell/draftBook";
import { keptDrafts } from "./unsent";
import { Refusal } from "../model/refusal";

/** Everything the panes on the phone read. */
export type WebBridge = SidebarBridge &
  AgentsBridge &
  Omit<
    PickerBridge,
    // Of sheets the phone never opens, or absent from those it does.
    | "answerTrust"
    | "answerCookieImport"
    | "chooseWorkspaceFolder"
    | "listWorkspaceFiles"
    | "onWorkspaceFiles"
    | "stopWorkspaceFiles"
    | "previewColorTheme"
  > &
  // The document's Model hears it beside the sheets (`windowLayout`).
  Pick<ShellBridge, "onWindowArrangement">;

/** What the page draws for the bridge: its menus, and what it says about the desktop. */
export interface PhoneUi {
  /** A row's menu (the window's native one), drawn on the page; the item chosen, if one was. */
  menu(request: ContextMenu): Promise<string | undefined>;
  /**
   * Before opening a file on the desktop: what it would open, and whether
   * to. `true` opens it there.
   */
  confirmOnDesktop(what: {
    readonly title: string;
    readonly detail: string;
  }): Promise<boolean>;
  /**
   * A word on the page: that something the phone asked was shown on the
   * desktop, or, for as long as it is so (`during`), that it is being asked
   * there or how something stands here.
   */
  say(message: string, during?: Promise<unknown>): void;
}

/** A file and the lines of it a link names, as the phone shows it. */
export function fileLabel(path: string, range: FileRange | undefined): string {
  if (range === undefined) return path;
  if (range.kind === "line")
    return `${path}:${String(range.line)}:${String(range.column)}`;
  return range.from === range.to
    ? `${path}:${String(range.from)}`
    : `${path}:${String(range.from)}-${String(range.to)}`;
}

/**
 * An Agent's goal is set, paused, resumed and cleared on the desktop only
 * (`PHONE_CONVERSATION_CALLS`). Its ordinary messages are sent as before.
 */
const GOAL_ON_THE_DESKTOP =
  "エージェントの目標（/goal）の設定・一時停止・再開・取り消しはスマートフォンからはできません。デスクトップの DevHub で、そのエージェントの入力欄の /goal か、入力欄の上の目標のボタンから行ってください。ふつうのメッセージはスマートフォンからもこれまでどおり送れます。";

/** An Agent's loop is, too. */
const LOOP_ON_THE_DESKTOP =
  "エージェントの繰り返し（/loop）の設定・一時停止・再開・停止はスマートフォンからはできません。デスクトップの DevHub で、そのエージェントの入力欄の /loop か、入力欄の上の繰り返しのボタンから行ってください。いまの番を止めることとふつうのメッセージは、スマートフォンからもこれまでどおりできます。";

/** What is not on the phone: said, never answered with a default. */
export function notOnThePhone(what: string): Refusal {
  return new Refusal(
    `${what}はスマートフォンでは使えません。デスクトップの DevHub を使ってください。`,
  );
}

export function createWebBridge(options: {
  readonly transport: Transport;
  readonly stream: PushStream;
  readonly router: Router;
  /** A failure the page raised: drawn by the page's own failure area. */
  readonly raiseFailure: (error: AppErrorWire) => void;
  readonly ui: PhoneUi;
  /** The sheets open on the page. */
  readonly modals: PhoneModals;
}): WebBridge {
  const { transport, stream, router, ui, modals } = options;
  /** A call whose effect is drawn on the desktop: run there, and said on the phone. */
  const onDesktop = async <T>(
    message: string,
    asked: Promise<T>,
  ): Promise<T> => {
    const value = await asked;
    ui.say(message);
    return value;
  };
  /**
   * A call that may stop to ask the person on the desktop (a native
   * dialog): said on the phone once it has lasted as long as any wait, until
   * it is answered.
   */
  const mayAskOnDesktop = async <T>(
    message: string,
    asked: Promise<T>,
  ): Promise<T> => {
    const slow = setTimeout(() => ui.say(message, asked), waitAfterMs());
    try {
      return await asked;
    } finally {
      clearTimeout(slow);
    }
  };
  /** A file a link names: shown, and opened on the desktop if the person says so. */
  const openOnDesktop = async (
    path: string,
    range: FileRange | undefined,
    open: () => Promise<unknown>,
  ): Promise<void> => {
    const label = fileLabel(path, range);
    const go = await ui.confirmOnDesktop({
      title: "デスクトップのエディタで開く",
      detail: label,
    });
    if (!go) return;
    await onDesktop(`${label} をデスクトップのエディタで開きました。`, open());
  };
  /**
   * What of a family is the phone's (`ipc/phone.ts`): its calls asked of
   * DevHub, its states heard on the page's stream. What is not is absent,
   * and the page says what stands for it. What is asked of the stream itself
   * (`PHONE_STREAM_CALLS`) names it, and is asked where the stream is known.
   */
  const ofDevHub = <
    F extends Exclude<
      (typeof PHONE_FAMILIES)[number],
      typeof PHONE_STREAM_CALLS
    >,
  >(
    family: F,
  ): PhonePart<F> =>
    Object.fromEntries(
      Object.entries(family as Family)
        .filter(([, { phone }]) => phone !== undefined)
        .map(([name, member]) => [
          name,
          member.kind === "state"
            ? (listener: (value: unknown) => void) =>
                stream.onState(member.channel, listener)
            : (...given: unknown[]) =>
                transport.call(member as PhoneCall, given as never),
        ]),
    ) as unknown as PhonePart<F>;
  const agentActions = ofDevHub(AGENT_ACTION_CALLS);
  const projection = ofDevHub(PROJECTION_CALLS);
  const intents = ofDevHub(PHONE_INTENT_CALLS);
  const links = ofDevHub(LINK_CALLS);
  const orchestrator = ofDevHub(ORCHESTRATOR_CALLS);
  const own = ofDevHub(PHONE_PAGE_CALLS);
  const repositories = ofDevHub(REPOSITORY_STATUS_CALLS);
  const rows = ofDevHub(ROW_CALLS);
  const picker = ofDevHub(PICKER_CALLS);
  const opening = ofDevHub(WORKSPACE_OPENING_CALLS);
  const slides = ofDevHub(SLIDE_CALLS);

  /** The newest snapshot, as DevHub said it: where the phone is stands beside it (`here.ts`). */
  let last: AppSnapshotWire | undefined;
  /** The Agent open here whose branch was read again for it: once an opening. */
  let lookedAt: string | undefined;
  const lookAtOpened = (): void => {
    const route = router.current();
    const agentId = route.kind === "agent" ? route.agentId : undefined;
    if (agentId === lookedAt) return;
    const workspace = last?.workspaces.find((one) =>
      one.agents.some((agent) => agent.id === agentId),
    );
    // One the snapshot does not have yet is looked at once it does.
    lookedAt = workspace === undefined ? undefined : agentId;
    if (workspace === undefined) return;
    repositories.lookedAtWorkspace(workspace.id).catch(() => {
      // Out of touch: the page says so itself, and opening it again asks again.
      lookedAt = undefined;
    });
  };
  projection.onSnapshot((arrived) => {
    last = arrived;
    lookAtOpened();
  });
  router.subscribe(lookAtOpened);
  const current = (): AppSnapshotWire => {
    if (last === undefined) throw new Error("DevHub has not answered yet.");
    return last;
  };

  /** The selection intents: the phone's router, never the window's. */
  const select = (intent: AppIntentWire): AppOutcomeWire | undefined => {
    switch (intent.type) {
      case "select_context": {
        const context = intent.context;
        if (context.kind === "agent")
          router.navigate({
            kind: "agent",
            agentId: context.agentId as AgentId,
          });
        else if (context.kind === "orchestrator")
          router.navigate({ kind: "orchestrator" });
        else router.navigate({ kind: "agents" });
        return { kind: "noop", snapshot: current() };
      }
      case "show_orchestrator_view": {
        const view = intent.view;
        const next: Route =
          view.kind === "task"
            ? { kind: "task", id: taskId(view.id) }
            : { kind: "orchestrator" };
        if (routePath(next) !== routePath(router.current()))
          router.navigate(next, {
            replace: intent.reason !== "explicit",
          });
        if (view.kind === "graph") router.keepPopover(view.popover);
        return { kind: "noop", snapshot: current() };
      }
      case "leave_orchestrator_view": {
        // As the model leaves a view (`parentView`): a popover, then a
        // task's page; the diagram alone is left by the pane's own arrow.
        const at = router.current();
        if (at.kind === "task") router.up();
        else if (at.kind === "orchestrator") router.keepPopover(undefined);
        return { kind: "noop", snapshot: current() };
      }
      default:
        return undefined;
    }
  };

  /**
   * What starts an Agent: the phone goes to it, as the window does. DevHub
   * selects the one it started, so that is the one its answer selects.
   */
  const toItsAgent = async (
    asked: Promise<AppOutcomeWire>,
  ): Promise<AppOutcomeWire> => {
    const outcome = await asked;
    const { context } = outcome.snapshot.selection;
    if (context.kind === "agent")
      router.navigate({ kind: "agent", agentId: context.agentId });
    return outcome;
  };
  /** Who hears of the workspace picker's search. */
  const finding = new Listeners<(event: WorkspacePickerEvent) => void>();

  const asked = ofDevHub(PHONE_CONVERSATION_CALLS);
  const askedDrafts = ofDevHub(DRAFT_CALLS);
  /** The Agents whose field was given a draft: one, on a phone. */
  const fieldsOnPage = new Set<string>();
  /** The last message to each Agent. */
  const delivering = new Map<string, Promise<unknown>>();
  /** The last word on each draft, and the newest that waits for it to be told: by `draftKey`. */
  const saving = new Map<string, Promise<unknown>>();
  const drafted = new Map<string, string>();
  /** The last word on each draft's pictures: a message goes after it, or one it takes along would be attached again. */
  const picturing = new Map<string, Promise<unknown>>();
  /**
   * The drafts DevHub did not take, since another was written on the desktop
   * meanwhile (`Drafts.set`): the words are the page's alone. By `draftKey`,
   * what to say once they are not any more.
   */
  const refused = new Map<string, () => void>();
  const draftsSaid = (): Promise<unknown> =>
    Promise.allSettled([...saving.values(), ...picturing.values()]);
  /**
   * The draft `attachment` brings the Agent's field, if it is only now given
   * one: attaching again does not change what a field holds. What it holds
   * from then on began from that, then from each that DevHub took from it.
   */
  const givenDraft = (agentId: string, draft: string): string => {
    if (fieldsOnPage.has(agentId)) return draft;
    fieldsOnPage.add(agentId);
    // The phone's own words are still from the draft they began from.
    return draftGiven({ kind: "agent", agentId }, draft);
  };
  /** The draft DevHub has, given a field: the phone's own words, if it has any, stand. */
  const draftGiven = (of: DraftFor, draft: string): string => {
    const key = draftKey(of);
    if (refused.has(key)) return draftHere(of).words;
    keptDrafts.set(key, draft);
    return draft;
  };
  /** The draft is `text` here, and DevHub has `taken` it or kept another. */
  const draftSaid = (of: DraftFor, text: string, taken: boolean): void => {
    const key = draftKey(of);
    if (taken) keptDrafts.set(key, text);
    if (taken || text === "") {
      refused.get(key)?.();
      refused.delete(key);
    } else if (!refused.has(key)) {
      const only = new Promise<void>((over) => {
        refused.set(key, over);
      });
      const agent =
        "agentId" in of && last !== undefined
          ? agentById(last, of.agentId)
          : undefined;
      ui.say(
        `${agent?.name ?? ("agentId" in of ? "エージェント" : "Orchestrator ")}への下書きはデスクトップで書き換えられていたので、そちらを残しました。ここで書いた文はこのスマートフォンの入力欄だけにあり、そのまま送れます。`,
        only,
      );
    }
  };

  const conversation: ConversationApi = {
    ...asked,
    ...ofDevHub(PHONE_EDIT_CALLS),
    ...followConversations({
      transport,
      stream,
      draft: {
        // What was typed here before is the draft before one is given.
        told: (agentId) =>
          fieldsOnPage.has(agentId)
            ? undefined
            : saving
                .get(draftKey({ kind: "agent", agentId }))
                ?.catch(() => undefined),
        given: givenDraft,
        left: (agentId) => fieldsOnPage.delete(agentId),
      },
      say: (message, during) => ui.say(message, during),
    }),
    // DevHub knows a message by its id, so it may be asked for as often as it
    // takes: its words are never given back to be sent again.
    send: (agentId, message, left) =>
      inTurn(delivering, agentId, async () => {
        const key = draftKey({ kind: "agent", agentId });
        await picturing.get(key)?.catch(() => undefined);
        // Another may have been written on the desktop since, which stands.
        const from =
          left.field === undefined ? (keptDrafts.get(key) ?? "") : undefined;
        try {
          return await transport.call(
            PHONE_CONVERSATION_CALLS.send,
            [
              agentId,
              message,
              { ...left, ...(from === undefined ? {} : { from }) },
            ],
            { repeatable: true },
          );
        } catch (failure: unknown) {
          // DevHub has its words in the draft again, as the field has
          // (`Drafts.notKept`).
          const draft = keptDrafts.get(key);
          if (draft !== undefined)
            keptDrafts.set(
              key,
              // Not told since what the message left.
              draftOf([message.text, draft === from ? left.words : draft]),
            );
          throw failure;
        }
      }),
    // Set on the desktop alone (`docs/web-ui.md`, "What a phone may do").
    goal: () => Promise.reject(new Refusal(GOAL_ON_THE_DESKTOP)),
    loop: () => Promise.reject(new Refusal(LOOP_ON_THE_DESKTOP)),
    openFile: (agentId, path, range) =>
      openOnDesktop(path, range, () => asked.openFile(agentId, path, range)),
  };

  const drafting: Bridge<typeof DRAFT_CALLS> = {
    getDraft: async (of) => {
      // What was typed here before is the draft before one is given.
      await saving.get(draftKey(of))?.catch(() => undefined);
      return draftGiven(of, await askedDrafts.getDraft(of));
    },
    getBoardDrafts: async () => {
      await Promise.allSettled([...saving.values(), ...picturing.values()]);
      return (await askedDrafts.getBoardDrafts()).map((draft) => ({
        ...draft,
        words: draftGiven(draft.of, draft.words),
      }));
    },
    getDraftPictures: async (of) => {
      await picturing.get(draftKey(of))?.catch(() => undefined);
      return askedDrafts.getDraftPictures(of);
    },
    // DevHub knows a picture by its id: said again, it is the same one.
    addDraftPicture: (of, picture) =>
      inTurn(picturing, draftKey(of), () =>
        transport.call(DRAFT_CALLS.addDraftPicture, [of, picture, true], {
          repeatable: true,
        }),
      ),
    dropDraftPicture: (of, id) =>
      inTurn(picturing, draftKey(of), () =>
        transport.call(DRAFT_CALLS.dropDraftPicture, [of, id, true], {
          repeatable: true,
        }),
      ),
    onDraftPictures: () => () => undefined,
    saveDraft: (of, words) => {
      const key = draftKey(of);
      drafted.set(key, words);
      return inTurn(saving, key, async () => {
        const newest = drafted.get(key);
        // Told with one before it.
        if (newest === undefined) return true;
        drafted.delete(key);
        // Nobody pressed anything, and the whole draft is said each time: it
        // is told whenever DevHub can be, and never asked about. By then
        // another may have been written on the desktop, so it is said with
        // the one it began from (`Drafts.set`).
        const taken = await transport.call(
          DRAFT_CALLS.saveDraft,
          [of, newest, keptDrafts.get(key) ?? ""],
          { repeatable: true },
        );
        draftSaid(of, newest, taken);
        return taken;
      });
    },
    beginDraft: (of, field, words) => {
      const key = draftKey(of);
      // The phone's own words stand, and are here alone (`draftSaid`).
      if (refused.has(key)) return Promise.resolve(draftHere(of).words);
      // Given its draft by this answer, whatever the attachment says.
      if (of.kind === "agent") fieldsOnPage.add(of.agentId);
      return inTurn(saving, key, async () => {
        const had = await transport.call(
          DRAFT_CALLS.beginDraft,
          [of, field, words, true],
          { repeatable: true },
        );
        keptDrafts.set(key, draftOf([had, words]));
        return had;
      });
    },
    // Heard as this page's next words are refused (`draftSaid`).
    onDraftElsewhere: () => () => undefined,
  };

  const voice: VoiceApi = {
    onStatus: (listener) => {
      let listening = true;
      queueMicrotask(() => {
        if (listening)
          listener({
            available: false,
            reason: "スマートフォンでは音声入力は使えません。",
          });
      });
      return () => {
        listening = false;
      };
    },
    setUp: () => Promise.reject(notOnThePhone("音声入力")),
    requestMicrophone: () => Promise.reject(notOnThePhone("音声入力")),
    warm: () => Promise.reject(notOnThePhone("音声入力")),
    begin: () => Promise.reject(notOnThePhone("音声入力")),
    audio: () => undefined,
    end: () => Promise.reject(notOnThePhone("音声入力")),
    cancel: () => Promise.reject(notOnThePhone("音声入力")),
    onUpdate: () => () => undefined,
  };

  /**
   * Puts `content` on the phone's clipboard. A browser writes it only for a
   * write that begins in the press that asked for it, and takes what is still
   * being made (`ClipboardItem`): so the write begins now, whatever it waits
   * for. What could not be made is said, not that the browser had nothing to
   * write.
   */
  const write = async (
    content: Readonly<Record<string, Promise<Blob>>>,
  ): Promise<void> => {
    await Promise.all([
      ...Object.values(content),
      navigator.clipboard.write([new ClipboardItem(content)]),
    ]);
  };
  const blobOf = async (
    type: string,
    made: CopyMaking<BlobPart>,
  ): Promise<Blob> => new Blob([await made], { type });
  const copy = (text: CopyMaking<string>): Promise<void> =>
    write({ "text/plain": blobOf("text/plain", text) });
  const never = () => () => undefined;

  return {
    raiseFailure: (error) => options.raiseFailure(error),
    ...ofDevHub(PAGE_CALLS),

    onSnapshot: projection.onSnapshot,
    onPromptCaches: never,
    dispatch: async (intent) => {
      const selected = select(intent);
      if (selected !== undefined) return selected;
      const answered = intents.dispatch(intent);
      return intent.type === "create_agent" ? toItsAgent(answered) : answered;
    },

    ...ofDevHub(APPEARANCE_CALLS),
    ...repositories,
    ...ofDevHub(USAGE_LIMIT_CALLS),
    ...ofDevHub(AGENT_PROFILE_CALLS),
    ...ofDevHub(ORCHESTRATOR_BOARD_CALLS),
    ...agentActions,

    // Pictures go as their bytes: `{ "$bytes": … }` on the wire (`webWire.ts`).
    ...orchestrator,
    // Words go after what was last said of their draft, or that would be a
    // new one for what they end.
    answerEscalation: async (...given) => {
      await draftsSaid();
      return orchestrator.answerEscalation(...given);
    },
    sendOrchestratorInstruction: async (...given) => {
      await draftsSaid();
      return orchestrator.sendOrchestratorInstruction(...given);
    },
    // The person's answer about a secret is given at the desktop: the phone
    // has no call for it (`ipc/secretQuestions.ts`).
    answerCredentialQuestion: () =>
      Promise.reject(notOnThePhone("シークレットについての質問への回答")),
    // Nor is one registered there: the value is typed at the desktop only.
    registerSecret: () => Promise.reject(notOnThePhone("シークレットの登録")),
    // Nor read again: 1Password asks at the desktop's screen.
    readApiKeyAgain: () => Promise.reject(notOnThePhone("API キーの読み直し")),
    onOpenOrchestratorRequest: never,
    onOpenOrchestratorMemory: never,
    onFocusStatusBar: never,
    onResumePicker: never,

    ...drafting,
    conversation,
    voice,
    // An Agent's terminal is not drawn on the phone (`docs/web-ui.md`).
    terminal: {
      attach: () => Promise.reject(notOnThePhone("ターミナル")),
      control: () => Promise.reject(notOnThePhone("ターミナル")),
      detach: () => Promise.reject(notOnThePhone("ターミナル")),
      restart: () => Promise.reject(notOnThePhone("ターミナルの再起動")),
      onRevived: never,
    },

    // Links open in the phone's browser; the clipboard is the phone's.
    openLink: (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
      return Promise.resolve();
    },
    copyText: copy,
    writeClipboard: copy,
    // What the window would copy (a Markdown link names its place), on the
    // phone's clipboard.
    copyDevhubLink: (link, markdown) =>
      copy(own.devhubLinkText(link, markdown)),
    writeClipboardImage: (png) =>
      write({
        "image/png": blobOf(
          "image/png",
          png as CopyMaking<Uint8Array<ArrayBuffer>>,
        ),
      }),
    writeClipboardRich: (content) => {
      const made = Promise.resolve(content);
      return write({
        "text/plain": blobOf(
          "text/plain",
          made.then(({ text }) => text),
        ),
        "text/html": blobOf(
          "text/html",
          made.then(({ html }) => html),
        ),
      });
    },

    // A phone has no window menus: what the window's document tells main
    // about itself the phone keeps.
    onFocusSidebar: never,
    onChordKeys: never,
    onCloseLightbox: never,
    lightboxOpen: () => Promise.resolve(),
    focusSurface: () => Promise.resolve(),
    // A row's menu, drawn on the page (a long press opens it: `longPress.ts`).
    showContextMenu: (request) => ui.menu(request),

    // The sheets are the window's own, open on this page (`phoneModals.ts`);
    // what DevHub has to ask first comes with its answer (`Calls.onAsked`).
    openModal: (request) => Promise.resolve(modals.open(request)),
    closeModal: (id) => Promise.resolve(modals.close(id)),
    onModals: modals.listen,
    onWindowArrangement: never,
    closeWorkspace: rows.closeWorkspace,
    ...picker,
    resumeSessionElsewhere: (request) =>
      toItsAgent(picker.resumeSessionElsewhere(request)),
    ...opening,
    selectWorkspacePicker: (...given) =>
      toItsAgent(opening.selectWorkspacePicker(...given)),
    openBranchWorkspace: (...given) =>
      toItsAgent(opening.openBranchWorkspace(...given)),
    createProject: (...given) => toItsAgent(opening.createProject(...given)),
    cloneProject: (...given) => toItsAgent(opening.cloneProject(...given)),
    openSshWorkspace: (...given) =>
      toItsAgent(opening.openSshWorkspace(...given)),
    assignIssue: (request) => toItsAgent(opening.assignIssue(request)),
    // The whole of a search in one answer, said on as the window hears it.
    startWorkspacePicker: async (query) => {
      const events = await own.findWorkspaces(query);
      for (const event of events) finding.tell(event);
      return events[0]?.operationId ?? "";
    },
    // A search nobody waits for ends by itself, or with the next.
    cancelWorkspacePicker: () => Promise.resolve(),
    onWorkspacePicker: (listener) => finding.add(listener),
    // They are of the desktop's selection, which is not where the phone is.
    listSelectionBranches: () => Promise.resolve(undefined),
    openCliInTerminal: (agentId) =>
      onDesktop(
        "エージェントの CLI のターミナルはデスクトップの DevHub に開きます。",
        rows.openCliInTerminal(agentId),
      ),
    attachContainer: (workspaceId) =>
      mayAskOnDesktop(
        "コンテナはデスクトップの DevHub で選びます。",
        rows.attachContainer(workspaceId),
      ),
    // A press's command: only the phone's run (`model/phoneCommands.ts`); a
    // sheet is this page's to open.
    runCommandLine: async (line) => {
      const opens = phoneCommandOf(line)?.opens;
      if (opens === undefined) return own.runCommandLine(line);
      modals.open({ kind: opens });
      return null;
    },
    // The person's own words are asked about, in a dialog on the desktop.
    dropOrchestratorFork: (key) =>
      mayAskOnDesktop(
        "入力内容を破棄する前に、デスクトップで確認します。",
        orchestrator.dropOrchestratorFork(key),
      ),
    deleteOrchestratorTask: (task, worktree) =>
      mayAskOnDesktop(
        "タスクを削除する前に、デスクトップで確認します。",
        orchestrator.deleteOrchestratorTask(task, worktree),
      ),
    ...links,
    openOrchestratorFile: (path, range) =>
      openOnDesktop(path, range, () => links.openOrchestratorFile(path, range)),
    openLinkedFile: (workspaceId, path, range) =>
      openOnDesktop(path, range, () =>
        links.openLinkedFile(workspaceId, path, range),
      ),
    // The desktop's browser, or the desktop's system browser: run there.
    openFileInBrowser: (path, where, target) =>
      onDesktop(
        where === "builtin"
          ? "デスクトップの内蔵ブラウザで開きました。"
          : "デスクトップのシステムブラウザで開きました。",
        links.openFileInBrowser(path, where, target),
      ),
    saveSlidesPdf: (request) =>
      mayAskOnDesktop(
        "スライドはデスクトップの DevHub から保存します。",
        slides.saveSlidesPdf(request),
      ),
    saveSlideImages: (request) =>
      mayAskOnDesktop(
        "スライドはデスクトップの DevHub から保存します。",
        slides.saveSlideImages(request),
      ),
    ...ofDevHub(ESCALATION_EMBED_CALLS),
  };
}
