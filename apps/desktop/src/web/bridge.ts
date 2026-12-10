/**
 * `window.devhub` on the phone (`docs/web-ui.md`, "How the page reaches
 * DevHub").
 *
 * The desktop's components read their page's bridge from `window.devhub`;
 * on the phone it is this object, one for every pane: the Sidebar's and the
 * Agents page's bridges together. Each member is one of four things:
 *
 * - a call to DevHub (`POST /api/call`), which the server answers only when
 *   the call is on its list (`main/web/webCalls.ts`);
 * - a subscription to the page's stream (`GET /api/events`), which carries
 *   the pushes the window's pages get;
 * - something the phone answers itself: the selection (the router is it),
 *   links, the clipboard, its menus (drawn on the page: `PhoneUi.menu`),
 *   and the window's tooltips and layout, which a phone has none of;
 * - refused, with a message that says it is not on the phone: only what has
 *   no way to the phone yet (a terminal, dictation). Nothing is quietly
 *   answered with a default.
 *
 * What the phone asks does what the desktop does (`webCalls.ts`). A call
 * whose effect is drawn on the desktop — a sheet, a native dialog, a file in
 * the Editor — runs there, and the page says so (`PhoneUi.onDesktop`); a
 * file a link names is shown first, with the choice to open it there.
 */

import type {
  AppError,
  AppIntent,
  AppOutcome,
  AppSnapshot,
  ContextWire,
  ReplayWire,
} from "../ipc/appShell";
import {
  CHANNELS,
  type AgentsBridge,
  type BrowserChromeWire,
  type ContextMenuRequestWire,
  type SidebarBridge,
} from "../ipc/contract";
import type {
  ConversationApi,
  ConversationAttachment,
  ConversationEventBatch,
  ConversationEventListener,
  FileRange,
} from "../ipc/conversation";
import type { VoiceApi } from "../ipc/voice";
import { wireParse, wireStringify } from "../ipc/webWire";
import { parentOf, routePath, type Route, type Router } from "./router";

/**
 * A Workspace's browser from the phone (`docs/web-ui.md`, "The browser"):
 * the phone is no right area's page, so each call names its Workspace.
 */
export interface WebBrowserApi {
  browser(workspaceId: string): Promise<BrowserChromeWire>;
  onBrowser(
    workspaceId: string,
    listener: (browser: BrowserChromeWire) => void,
  ): () => void;
  setBrowserMode(
    workspaceId: string,
    mode: BrowserChromeWire["mode"],
  ): Promise<void>;
  /**
   * Stop the Workspace's Agents using its browser, now: its mode to OFF,
   * the browser's kill switch (`docs/browser.md`, "On and off") — a command
   * or script in flight stops at its next step, held ones are refused, its
   * Agents' connections close. Tabs stay as they are.
   */
  stopBrowser(workspaceId: string): Promise<void>;
}

/** Everything the panes on the phone read. */
export type WebBridge = SidebarBridge &
  AgentsBridge & { readonly web: WebBrowserApi };

/** What the page draws for the bridge: its menus, and what it says about the desktop. */
export interface PhoneUi {
  /** A row's menu (the window's native one), drawn on the page; the item chosen, if one was. */
  menu(request: ContextMenuRequestWire): Promise<string | undefined>;
  /**
   * Before opening a file on the desktop: what it would open, and whether
   * to. `true` opens it there.
   */
  confirmOnDesktop(what: {
    readonly title: string;
    readonly detail: string;
  }): Promise<boolean>;
  /** Something the phone asked was shown on the desktop: said on the page. */
  onDesktop(message: string): void;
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

/** A refusal or failure the server said, with its status. */
export class WebCallError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** How long a call that may ask on the desktop takes before the phone says it is asking. */
export const ASKS_AFTER_MS = 600;

/** What is not on the phone: said, never answered with a default. */
export function notOnThePhone(what: string): Error {
  return new Error(
    `${what}はスマートフォンでは使えません。デスクトップの DevHub を使ってください。`,
  );
}

export interface Transport {
  call(
    name: string,
    args: readonly unknown[],
    extra?: Record<string, unknown>,
  ): Promise<unknown>;
}

/** Calls over `fetch`; a sign-in that ended is said to `onSignedOut`. */
export function httpTransport(
  onSignedOut: (message: string) => void,
): Transport {
  return {
    call: async (name, args, extra) => {
      const response = await fetch("/api/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: wireStringify({ call: name, args, ...extra }),
      });
      const body = (await response
        .text()
        .then(wireParse)
        .catch(() => ({}))) as {
        value?: unknown;
        error?: string;
      };
      if (!response.ok) {
        const message =
          body.error ??
          `${name} が失敗しました（${String(response.status)}）。`;
        if (response.status === 401) onSignedOut(message);
        throw new WebCallError(response.status, message);
      }
      return body.value;
    },
  };
}

/** The page's one stream of pushes. */
export interface PushStream {
  /** The stream's id, once the server said it: attaching names it. */
  id(): Promise<string>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  /** The stream was opened again (a drop, a phone waking up): what it followed is gone. */
  onReopened(listener: () => void): () => void;
}

/** The stream over `EventSource`, opened again by the browser when it drops. */
export function eventStream(source: EventSource): PushStream {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const reopened = new Set<() => void>();
  let current: string | undefined;
  let waiting: ((id: string) => void)[] = [];
  source.addEventListener("message", (event: MessageEvent<string>) => {
    const { channel, payload } = wireParse(event.data) as {
      channel: string;
      payload: unknown;
    };
    if (channel === "stream") {
      const again = current !== undefined;
      current = payload as string;
      for (const resolve of waiting) resolve(current);
      waiting = [];
      if (again) for (const listener of [...reopened]) listener();
      return;
    }
    for (const listener of [...(listeners.get(channel) ?? [])])
      listener(payload);
  });
  return {
    id: () =>
      current !== undefined
        ? Promise.resolve(current)
        : new Promise((resolve) => waiting.push(resolve)),
    on: (channel, listener) => {
      let set = listeners.get(channel);
      if (set === undefined) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
    onReopened: (listener) => {
      reopened.add(listener);
      return () => {
        reopened.delete(listener);
      };
    },
  };
}

/** The context a route shows, for the snapshot's `selection`. */
function contextOf(route: Route): ContextWire | undefined {
  switch (route.kind) {
    case "agent":
      return { kind: "agent", agentId: route.agentId };
    case "orchestrator":
    case "task":
      return { kind: "orchestrator" };
    case "agents":
    case "unknown":
      return undefined;
  }
}

export function createWebBridge(options: {
  readonly transport: Transport;
  readonly stream: PushStream;
  readonly router: Router;
  /** A failure the page raised: drawn by the page's own failure area. */
  readonly raiseFailure: (error: AppError) => void;
  readonly ui: PhoneUi;
}): WebBridge {
  const { transport, stream, router, ui } = options;
  const channels = CHANNELS;
  const call = <T>(name: string, ...args: unknown[]): Promise<T> =>
    transport.call(name, args) as Promise<T>;
  /** A call whose effect is drawn on the desktop: run there, and said on the phone. */
  const onDesktop = async <T>(
    message: string,
    asked: Promise<T>,
  ): Promise<T> => {
    const value = await asked;
    ui.onDesktop(message);
    return value;
  };
  /**
   * A call that may stop to ask the person on the desktop (a native
   * dialog): said on the phone when it has not answered at once.
   */
  const mayAskOnDesktop = async <T>(
    message: string,
    asked: Promise<T>,
  ): Promise<T> => {
    const slow = setTimeout(() => ui.onDesktop(message), ASKS_AFTER_MS);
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
  const listen =
    <T>(channel: string) =>
    (listener: (payload: T) => void) =>
      stream.on(channel, (payload) => listener(payload as T));

  // The snapshot, with the phone's own selection in it.
  let last: AppSnapshot | undefined;
  let lastAgent: ContextWire | undefined;
  let viewSeq = 0;
  const snapshotListeners = new Set<(snapshot: AppSnapshot) => void>();
  const mine = (snapshot: AppSnapshot): AppSnapshot => {
    last = snapshot;
    const route = router.current();
    const context = contextOf(route) ?? lastAgent ?? snapshot.selection.context;
    if (context.kind === "agent") lastAgent = context;
    const layout: AppSnapshot["layout"] =
      context.kind === "agent"
        ? { kind: "agent", agentKey: `agent:${context.agentId}` }
        : context.kind === "orchestrator"
          ? snapshot.orchestratorAgentId === undefined
            ? { kind: "orchestrator" }
            : {
                kind: "orchestrator",
                agentKey: `agent:${snapshot.orchestratorAgentId}`,
              }
          : snapshot.layout;
    return {
      ...snapshot,
      selection: { context, presentation: "full" },
      layout,
      orchestratorView: {
        view:
          route.kind === "task"
            ? { kind: "task", id: route.id }
            : { kind: "graph" },
        seq: viewSeq,
        arrived: "open",
      },
    };
  };
  stream.on(channels.snapshotChanged, (payload) => {
    const snapshot = mine(payload as AppSnapshot);
    for (const listener of [...snapshotListeners]) listener(snapshot);
  });
  router.subscribe(() => {
    // The route moved the Orchestrator pane: it follows `seq`.
    viewSeq += 1;
    if (last === undefined) return;
    const snapshot = mine(last);
    for (const listener of [...snapshotListeners]) listener(snapshot);
  });
  const current = (): AppSnapshot => {
    if (last === undefined) throw new Error("DevHub has not answered yet.");
    return mine(last);
  };

  /** The selection intents: the phone's router, never the window's. */
  const select = (intent: AppIntent): AppOutcome | undefined => {
    switch (intent.type) {
      case "select_context": {
        const context = intent.context;
        if (context.kind === "agent")
          router.navigate({ kind: "agent", agentId: context.agentId });
        else if (context.kind === "orchestrator")
          router.navigate({ kind: "orchestrator" });
        else router.navigate({ kind: "agents" });
        return { kind: "noop", snapshot: current() };
      }
      case "show_orchestrator_view": {
        const view = intent.view;
        const next: Route =
          view.kind === "task"
            ? { kind: "task", id: view.id }
            : { kind: "orchestrator" };
        if (routePath(next) !== routePath(router.current()))
          router.navigate(next, {
            replace: intent.reason !== "explicit" && intent.drawn === true,
          });
        return { kind: "noop", snapshot: current() };
      }
      case "leave_orchestrator_view": {
        const parent = parentOf(router.current());
        if (parent !== undefined) router.up();
        return { kind: "noop", snapshot: current() };
      }
      case "navigate_history":
        if (intent.direction === "back") router.back();
        else router.forward();
        return { kind: "noop", snapshot: current() };
      default:
        return undefined;
    }
  };

  // The conversations the panes attached, by Agent.
  const conversationListeners = new Map<string, ConversationEventListener>();
  const restarts = new Map<string, () => void>();
  stream.on("conversation.events", (payload) => {
    for (const [agentId, revision, event] of payload as ConversationEventBatch)
      conversationListeners.get(agentId)?.(revision, event);
  });
  const restarted = () => {
    for (const restart of [...restarts.values()]) restart();
  };
  stream.on("conversation.restarted", restarted);
  // A stream opened again follows nothing: every pane attaches afresh.
  stream.onReopened(restarted);

  const command = (agentId: string, wire: unknown): Promise<void> =>
    call("conversation.command", agentId, wire);

  const conversation: ConversationApi = {
    attach: async (agentId, onEvent, onRestarted) => {
      conversationListeners.set(agentId, onEvent);
      if (onRestarted !== undefined) restarts.set(agentId, onRestarted);
      try {
        return (await transport.call("conversation.attach", [agentId], {
          stream: await stream.id(),
        })) as ConversationAttachment;
      } catch (failure: unknown) {
        conversationListeners.delete(agentId);
        restarts.delete(agentId);
        throw failure;
      }
    },
    detach: async (agentId) => {
      conversationListeners.delete(agentId);
      restarts.delete(agentId);
      await transport.call("conversation.detach", [agentId], {
        stream: await stream.id(),
      });
    },
    send: (agentId, text, images) =>
      command(agentId, { kind: "send", text, images }),
    startEditingPending: (agentId, pending) =>
      command(agentId, { kind: "start-editing-pending", pending }),
    stopEditingPending: (agentId, pending) =>
      command(agentId, { kind: "stop-editing-pending", pending }),
    editPending: (agentId, pending, text) =>
      command(agentId, { kind: "edit-pending", pending, text }),
    removePending: (agentId, pending) =>
      command(agentId, { kind: "remove-pending", pending }),
    sendPendingNow: (agentId, pending) =>
      command(agentId, { kind: "send-pending-now", pending }),
    instruct: (agentId, subagent, text) =>
      command(agentId, { kind: "instruct", subagent, text }),
    cancelLimitResume: (agentId) =>
      command(agentId, { kind: "cancel-limit-resume" }),
    followAgain: (agentId) => command(agentId, { kind: "follow-again" }),
    interrupt: (agentId) => command(agentId, { kind: "interrupt" }),
    stopTask: (agentId, task) => command(agentId, { kind: "stop-task", task }),
    runInBackground: (agentId, call) =>
      command(agentId, { kind: "background", call }),
    answer: (agentId, request, answer) =>
      command(agentId, { kind: "answer", request, answer }),
    setSetting: (agentId, which, id) =>
      command(agentId, { kind: "set-setting", which, id }),
    rewind: (agentId, message) => call("conversation.rewind", agentId, message),
    saveDraft: (agentId, text) => call("conversation.saveDraft", agentId, text),
    cliDefaults: (agentId) => call("conversation.cliDefaults", agentId),
    setCliDefault: (agentId, which, value) =>
      call("conversation.setCliDefault", agentId, which, value),
    mcp: (agentId, request) => command(agentId, { kind: "mcp", request }),
    answerApiAsk: (agentId, choice) =>
      call("conversation.answerApiAsk", agentId, choice),
    // The Agent goes on in a terminal, which is the desktop's.
    continueInTerminal: (agentId) =>
      onDesktop(
        "エージェントはデスクトップの DevHub のターミナルで続行します。",
        call("conversation.continueInTerminal", agentId),
      ),
    continueInGui: (agentId) => call("conversation.continueInGui", agentId),
    restartSession: (agentId) => call("conversation.restartSession", agentId),
    listSessions: (agentId, scope) =>
      call("conversation.listSessions", agentId, scope),
    previewSession: (agentId, session, cwd) =>
      call("conversation.previewSession", agentId, session, cwd),
    resumeSession: (agentId, session) =>
      call("conversation.resumeSession", agentId, session),
    resumeSessionElsewhere: (agentId, session) =>
      call("conversation.resumeSessionElsewhere", agentId, session),
    signIn: (agentId, server) =>
      call("conversation.mcpSignIn", agentId, server),
    signInInput: (agentId, text) =>
      call("conversation.mcpSignInInput", agentId, text),
    cancelSignIn: (agentId) => call("conversation.mcpSignInCancel", agentId),
    dismissSignIn: (agentId) => call("conversation.mcpSignInDismiss", agentId),
    // An answer's files and pictures, read where the window reads them.
    resolvePaths: (agentId, cwd, paths) =>
      call("conversation.resolvePaths", agentId, cwd, paths),
    readEmbedFile: (agentId, path) =>
      call("conversation.readEmbedFile", agentId, path),
    embedSignature: (agentId, path) =>
      call("conversation.embedSignature", agentId, path),
    openFile: (agentId, path, range) =>
      openOnDesktop(path, range, () =>
        call("conversation.openFile", agentId, path, range),
      ),
  };

  const voice: VoiceApi = {
    status: () =>
      Promise.resolve({
        available: false,
        reason: "スマートフォンでは音声入力は使えません。",
      }),
    onStatus: () => () => undefined,
    setUp: () => Promise.reject(notOnThePhone("音声入力")),
    requestMicrophone: () => Promise.reject(notOnThePhone("音声入力")),
    warm: () => Promise.reject(notOnThePhone("音声入力")),
    begin: () => Promise.reject(notOnThePhone("音声入力")),
    audio: () => undefined,
    end: () => Promise.reject(notOnThePhone("音声入力")),
    cancel: () => Promise.reject(notOnThePhone("音声入力")),
    onUpdate: () => () => undefined,
  };

  const web: WebBrowserApi = {
    browser: (workspaceId) => call("browser.get", workspaceId),
    onBrowser: (workspaceId, listener) =>
      stream.on("web:browser-changed", (payload) => {
        const each = payload as {
          workspaceId: string;
          browser: BrowserChromeWire;
        };
        if (each.workspaceId === workspaceId) listener(each.browser);
      }),
    setBrowserMode: (workspaceId, mode) =>
      call("browser.setMode", workspaceId, mode),
    stopBrowser: (workspaceId) => call("browser.setMode", workspaceId, "off"),
  };

  const copy = async (text: string): Promise<void> => {
    await navigator.clipboard.writeText(text);
  };
  const never = () => () => undefined;

  return {
    raiseFailure: (error) => options.raiseFailure(error),
    // A phone that could not read DevHub's model is not DevHub failing to
    // start: it is said in the phone's own failure area, like any other.
    failedToStart: (error) => options.raiseFailure(error),
    onTheme: listen(channels.themeChanged),

    getSnapshot: async () => mine(await call<AppSnapshot>("getSnapshot")),
    replay: async (cursor) => {
      const replay = await call<ReplayWire>("replay", cursor);
      return { ...replay, snapshot: mine(replay.snapshot) };
    },
    onSnapshot: (listener) => {
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    dispatch: async (intent) => {
      const selected = select(intent);
      if (selected !== undefined) return selected;
      const outcome = await call<AppOutcome>("dispatch", intent);
      if (intent.type === "open_workspace_picker")
        ui.onDesktop(
          "デスクトップの DevHub でワークスペースピッカーを開きました。",
        );
      return { ...outcome, snapshot: mine(outcome.snapshot) };
    },

    getAppearance: () => call("getAppearance"),
    onAppearance: listen(channels.appearanceChanged),
    getRepositoryStatus: () => call("getRepositoryStatus"),
    onRepositoryStatus: listen(channels.repositoryStatusChanged),
    getUsageLimits: () => call("getUsageLimits"),
    onUsageLimits: listen(channels.usageLimitsChanged),
    getAgentProfiles: () => call("getAgentProfiles"),
    onAgentProfiles: listen(channels.agentProfilesChanged),
    getOrchestratorBoard: () => call("getOrchestratorBoard"),
    onOrchestratorBoard: listen(channels.orchestratorBoardChanged),
    agentActions: () => call("agentActions"),
    onAgentActions: listen(channels.agentActionsChanged),
    runAgentAction: async (agentId, actionId) => {
      const outcome = await call<AppOutcome>(
        "runAgentAction",
        agentId,
        actionId,
      );
      return { ...outcome, snapshot: mine(outcome.snapshot) };
    },

    // Pictures go as their bytes: `{ "$bytes": … }` on the wire (`webWire.ts`).
    answerEscalation: (id, markdown, choice, pictures) =>
      call("answerEscalation", id, markdown, choice, pictures),
    handleBugReport: (id, how) => call("handleBugReport", id, how),
    sendOrchestratorRequest: (text) => call("sendOrchestratorRequest", text),
    sendOrchestratorInstruction: (task, text, pictures) =>
      call("sendOrchestratorInstruction", task, text, pictures),
    setAgentDirect: (agentId, on) => call("setAgentDirect", agentId, on),
    // The questions being answered on the phone: held for the person, with
    // the window's own, while this page's stream is open.
    setEscalationDrafts: async (ids) => {
      await transport.call("setEscalationDrafts", [ids], {
        stream: await stream.id(),
      });
    },
    onOpenOrchestratorRequest: never,
    onFocusOrchestratorHalf: never,

    conversation,
    voice,
    web,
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
    copyDevhubLink: async (link, markdown) =>
      copy(await call<string>("devhubLinkText", link, markdown)),
    writeClipboardImage: async (png) => {
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/png": new Blob([png as Uint8Array<ArrayBuffer>], {
            type: "image/png",
          }),
        }),
      ]);
    },
    writeClipboardRich: async (content) => {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([content.text], { type: "text/plain" }),
          "text/html": new Blob([content.html], { type: "text/html" }),
        }),
      ]);
    },

    // A phone has no window menus, tooltips, pointer or popups over views:
    // what the window's pages tell main about themselves the phone keeps.
    onMenuCommand: never,
    onSidebarArea: never,
    onChordArmed: never,
    onCloseLightbox: never,
    showTooltip: () => undefined,
    hideTooltip: () => undefined,
    releaseTooltip: () => undefined,
    popupOpen: () => Promise.resolve(),
    lightboxOpen: () => Promise.resolve(),
    previewLayout: () => Promise.resolve(),
    focusSurface: () => Promise.resolve(),
    // A row's menu, drawn on the page (a long press opens it: `longPress.ts`).
    showContextMenu: (request) => ui.menu(request),
    // The floating Sidebar's pointer is the window's; the phone's Sidebar
    // does not float.
    sidebarPointer: () => Promise.reject(notOnThePhone("ポインター操作")),

    // Sheets and dialogs are the window's: shown on the desktop.
    openModal: (request) =>
      onDesktop(
        "デスクトップの DevHub で開きました。",
        call<string>("openModal", request),
      ),
    // A worktree with work in it is asked about on the desktop.
    closeWorkspace: (workspaceId) =>
      onDesktop(
        "デスクトップの DevHub でワークスペースを閉じます: 失われる作業があれば、そちらで確認します。",
        call("closeWorkspace", workspaceId),
      ),
    continueAgent: (agentId) => call("continueAgent", agentId),
    attachContainer: (workspaceId) =>
      onDesktop(
        "コンテナはデスクトップの DevHub で選びます。",
        call("attachContainer", workspaceId),
      ),
    restartOrchestrator: (clean) => call("restartOrchestrator", clean),
    resumeAgent: (agentId) => call("resumeAgent", agentId),
    startOrchestrator: () => call("startOrchestrator"),
    setOrchestratorMode: (mode) => call("setOrchestratorMode", mode),
    routeOrchestratorFork: (key) => call("routeOrchestratorFork", key),
    // The person's own words are asked about, in a dialog on the desktop.
    dropOrchestratorFork: (key) =>
      mayAskOnDesktop(
        "入力内容を破棄する前に、デスクトップで確認します。",
        call("dropOrchestratorFork", key),
      ),
    moveOrchestratorTask: (task, anchor, before) =>
      call("moveOrchestratorTask", task, anchor, before),
    setOrchestratorTaskPinned: (task, pinned) =>
      call("setOrchestratorTaskPinned", task, pinned),
    runTaskCommand: (task, repository, id) =>
      call("runTaskCommand", task, repository, id),
    openOrchestratorFile: (path, range) =>
      openOnDesktop(path, range, () =>
        call("openOrchestratorFile", path, range),
      ),
    openLinkedFile: (workspaceId, path, range) =>
      openOnDesktop(path, range, () =>
        call("openLinkedFile", workspaceId, path, range),
      ),
    devhubSessionAgent: (session) => call("devhubSessionAgent", session),
    // The desktop's browser, or the desktop's system browser: run there.
    openFileInBrowser: (path, where, target) =>
      onDesktop(
        where === "builtin"
          ? "デスクトップの内蔵ブラウザで開きました。"
          : "デスクトップのシステムブラウザで開きました。",
        call<void>("openFileInBrowser", path, where, target),
      ),
    saveSlidesPdf: (request) =>
      onDesktop(
        "スライドはデスクトップの DevHub から保存します。",
        call<string | undefined>("saveSlidesPdf", request),
      ),
    saveSlideImages: (request) =>
      onDesktop(
        "スライドはデスクトップの DevHub から保存します。",
        call<readonly string[]>("saveSlideImages", request),
      ),
    resolveEscalationPaths: (cwd, paths) =>
      call("resolveEscalationPaths", cwd, paths),
    readEscalationEmbed: (path) => call("readEscalationEmbed", path),
    escalationEmbedSignature: (path) => call("escalationEmbedSignature", path),
  };
}
