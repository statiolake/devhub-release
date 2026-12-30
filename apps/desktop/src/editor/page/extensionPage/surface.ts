/**
 * A surface's extension pages: a page host's, on its port to the UI host's
 * broker (`extensionHost/broker/pages.ts`). Pure: no DOM, no bridge.
 */

import type { ExtensionKey } from "../../../model/page";
import type { WindowState } from "../frames";
import { fromBase64 } from "../../../model/base64";
import { clipboardFailed } from "../pageClipboard";
import { actionOf } from "./activation";
import type { DiffSide } from "./diffModel";
import type { Engine } from "../../core/engine";
import type { Key } from "../../core/types";
import { failureStack, failureText } from "../../../model/failure";
import { halfPage } from "../../../model/halfPage";
import { Listeners } from "../../../model/listeners";
import type { SearchCount } from "../../core/search";
import {
  PART_START_MS,
  type ExtensionCommandWire,
} from "../../../ipc/extensionCommands";
import type { JsonValue } from "../../../model/jsonValue";
import type {
  ActionItem,
  FrameSource,
  Json,
  PageNode,
  PageNotice as SaidNotice,
  RevealTarget,
} from "../../../../../../packages/extension-api/devhub";
import { COPY_DETAIL_LABEL, type Wording } from "../../../model/notice";
import type { PageNotice } from "../../../shell/pageNotices/registry";
import type { QuickPickRequestWire } from "../../../ipc/quickPick";
import {
  type FrameTheme,
  FRAME_GONE,
  type WebFrameReadWire,
  type WebFramesBridge,
} from "../../../ipc/webFrames";
import type {
  ExtensionInfoWire,
  PageEvent,
  PageEventParams,
} from "../../../ipc/extensionBroker";
import {
  isOpen,
  isRefused,
  type RpcMethods,
  type RpcPeer,
  UI_HOST_LABEL,
} from "../../../ipc/extensionHost";
import { failureWords } from "../../../shell/failure";
import type { BoundCommands } from "../../core/services";
import {
  activateRow,
  clickFormField,
  clickRow,
  clickView,
  clickTableHeading,
  clickTableRow,
  clickStrip,
  endComposer,
  endFilter,
  helpQuestion,
  initialPage,
  focusedRegion,
  pageKey,
  renderPage,
  revealRow,
  setFilter,
  tellWritten,
  typeIntoComposer,
  typeIntoField,
  typingIn,
  writtenAndGone,
  type PageEffect,
  typing,
  type Choice,
  type PageStep,
  type QuickPickQuestion,
  type ExtensionPageState,
  type ComposerEnd,
} from "./model";

export type PageStatus =
  | { readonly kind: "starting" }
  | { readonly kind: "ready" }
  /** No UI host, refused, or not approved. */
  | ({ readonly kind: "failed" } & Unopened);

/** That the page could not be opened is its page's to say. */
type Unopened = Pick<Wording, "detail" | "technical">;

/** The broker's refusal is a sentence; the rest is the program's. */
const unopened = (message: string, refused: boolean): Unopened =>
  refused ? { detail: message } : { technical: message };

export type KeyOutcome = "done" | "beep";

/** What a drawn `codeView` or `diffView` gives its page. */
export interface PageView {
  key(key: Key): KeyOutcome;
  /**
   * `f` with the engine of the side that has the keys: an act asked of the view
   * by no key.
   */
  does(f: (engine: Engine) => void): KeyOutcome;
  /**
   * Of the side with the keys, for a status line; no search while the line that
   * says it is open.
   */
  status(): ViewStatus | undefined;
}

export interface ViewStatus
  extends Pick<WindowState, "mode" | "line" | "column"> {
  /** A side by side diff's side. */
  readonly side?: DiffSide;
  readonly search?: SearchCount;
}

export interface PageFrame {
  readonly id: string;
  /** Give it the keys. */
  enter(): void;
  post(message: Json): void;
}

export class ExtensionPage {
  #state: ExtensionPageState;
  readonly #views = new Map<string, PageView>();
  readonly #frames = new Map<string, PageFrame>();
  /** Why a frame's file could not be had, by its token. */
  readonly #frameFailures = new Map<string, string>();
  #status: PageStatus = { kind: "starting" };
  #badge: string | undefined;
  #notices: readonly PageNotice[] = [];
  #shown = false;
  /**
   * The part has drawn the page on the surface's port: it hears what happens on
   * it.
   */
  #drawn = false;
  #asking = false;
  /**
   * The page takes the keys back: from its web frame (`<Esc><Esc>`), from a
   * button of its own pressed. Set by where it is drawn; undrawn, there are no
   * keys to take.
   */
  takeKeys: () => void = () => undefined;
  readonly #listeners = new Listeners<() => void>();

  constructor(
    private readonly surface: PageSurface,
    readonly id: string,
    readonly repository: ExtensionKey,
  ) {
    this.#state = initialPage();
  }

  get state(): ExtensionPageState {
    return this.#state;
  }

  say(said: Wording): void {
    this.surface.say(said);
  }

  get commands(): BoundCommands {
    return this.surface.boundCommands;
  }

  get status(): PageStatus {
    return this.#status;
  }

  /** As its tab draws it. */
  get badge(): string | undefined {
    return this.#badge;
  }

  get notices(): readonly PageNotice[] {
    return this.#notices;
  }

  /** The quick pick is asking: the page waits. */
  get asking(): boolean {
    return this.#asking;
  }

  get shown(): boolean {
    return this.#shown;
  }

  get drawn(): boolean {
    return this.#drawn;
  }

  subscribe(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /** Whether it beeped. */
  key(key: Key): boolean {
    // The quick pick has the keys while it asks.
    if (this.#asking) return false;
    return this.#does((state) => pageKey(state, key));
  }

  /**
   * With the engine of the view that has the page's keys; nothing where none
   * has.
   */
  inView(f: (engine: Engine) => void): void {
    const region = focusedRegion(this.#state);
    if (region !== undefined) this.#views.get(region.key)?.does(f);
  }

  filter(text: string): void {
    this.#set(setFilter(this.#state, text));
  }

  /** `<CR>` keeps the filter, `<Esc>` clears it. */
  endFilter(keep: boolean): void {
    this.#set(endFilter(this.#state, keep));
  }

  click(region: string, row: string): void {
    this.#does((state) => clickRow(state, region, row));
  }

  activate(region: string, row: string): void {
    this.#does((state) => activateRow(state, region, row));
  }

  pressField(region: string, index: number): void {
    if (typingIn(this.#state, region, index)) return;
    this.#does((state) => clickFormField(state, region, index));
  }

  typeField(text: string): void {
    this.#set(typeIntoField(this.#state, text));
  }

  writeComment(region: string, text: string): void {
    this.#set(typeIntoComposer(this.#state, region, text));
  }

  endComment(region: string, how: ComposerEnd): void {
    this.#take(endComposer(this.#state, region, how));
  }

  leaveField(): void {
    if (!this.#tell(true)) this.#sayUnheard();
  }

  /**
   * `held`: only the field's window lost the keys (another app is in front), so
   * the field has not been left: what is written so far is told, and typing
   * goes on when the window is back.
   */
  fieldBlurred(held: boolean): void {
    if (held) this.#tell(false);
    else this.leaveField();
  }

  clickView(region: string): void {
    if (this.#state.region === region) return;
    this.#does((state) => ({ state: clickView(state, region), effects: [] }));
  }

  clickTableRow(region: string, row: string): void {
    this.#does((state) => ({
      state: clickTableRow(state, region, row),
      effects: [],
    }));
  }

  sortTable(region: string, column: number): void {
    this.#does((state) => clickTableHeading(state, region, column));
  }

  pressStrip(region: string, index: number): void {
    this.#does((state) => clickStrip(state, region, index));
  }

  act(name: string, item: ActionItem): void {
    this.#does((state) => ({ state, effects: [actionOf(name, item)] }));
  }

  attachView(region: string, view: PageView): () => void {
    this.#views.set(region, view);
    return () => {
      if (this.#views.get(region) === view) this.#views.delete(region);
    };
  }

  viewStatus(region: string): ViewStatus | undefined {
    return this.#views.get(region)?.status();
  }

  /** What a view says of itself changed. */
  viewMoved(): void {
    this.surface.viewMoved();
  }

  attachFrame(region: string, frame: PageFrame): () => void {
    this.#frames.set(region, frame);
    return () => {
      if (this.#frames.get(region) === frame) this.#frames.delete(region);
    };
  }

  /** Answers the frame's token (`ipc/webFrames.ts`). */
  openFrame(source: FrameSource, theme: FrameTheme): Promise<string> {
    return this.surface.openFrame(this, source, theme);
  }

  closeFrame(token: string): void {
    this.surface.closeFrame(token);
    this.#frameFailures.delete(token);
  }

  frameFailure(token: string): string | undefined {
    return this.#frameFailures.get(token);
  }

  frameFailed(token: string, message: string): void {
    this.#frameFailures.set(token, message);
    this.#changed();
  }

  /** The frame's `devhub.post`. */
  frameMessage(frame: string, message: Json): void {
    this.surface.frameMessage(this, frame, message);
  }

  /** A part's `frame.post`, to each drawn frame of that id. */
  framePosted(frame: string, message: Json): void {
    for (const one of this.#frames.values()) {
      if (one.id === frame) one.post(message);
    }
  }

  /** The frame gave the keys back (`<Esc><Esc>`). */
  leaveFrame(region: string): void {
    this.clickView(region);
    this.takeKeys();
  }

  writeClipboard(text: string): void {
    this.surface.writeClipboard(text).catch((error: unknown) => {
      this.say(clipboardFailed("write", error));
    });
  }

  viewHelp(choices: readonly Choice[]): void {
    void this.#ask(helpQuestion(this.#state, choices));
  }

  setRowsInSight(rows: number): void {
    const half = halfPage(rows);
    if (half !== this.#state.halfPage) {
      this.#set({ ...this.#state, halfPage: half });
    }
  }

  setShown(shown: boolean): void {
    if (shown === this.#shown) return;
    this.#shown = shown;
    // Another tab in its place takes the keys without the field's leaving it.
    if (!shown) this.#tell(false);
    this.surface.event(this, { event: shown ? "show" : "hide" });
    this.#changed();
  }

  rendered(regions: readonly PageNode[]): void {
    this.#status = { kind: "ready" };
    this.#drawn = true;
    const state = renderPage(this.#state, regions);
    this.#take({ state, effects: writtenAndGone(this.#state, state) });
  }

  /** What is written in it is told, or given back to the person. */
  closing(): void {
    const { effects } = tellWritten(this.#state, false);
    if (this.#tell(false)) return;
    this.say({
      summary: this.#unheard("閉じたページで書いた文字"),
      detail: `${UI_HOST_LABEL}につながっていませんでした。書いた文字は「${COPY_DETAIL_LABEL}」で取り出せます。ページを開き直してから、もう一度入れてください。`,
      technical: effects
        .flatMap((effect) =>
          effect.type === "action" ? [String(effect.item.field?.value)] : [],
        )
        .join("\n\n"),
    });
  }

  failed(why: Unopened): void {
    this.#status = { kind: "failed", ...why };
    this.#drawn = false;
    this.#forgetSaid();
    this.#changed();
  }

  openAgain(): void {
    this.surface.openAgain(this);
  }

  /**
   * It is being opened, or waits for the port: what is written in it is kept
   * for its next drawing.
   */
  starting(): void {
    this.#drawn = false;
    this.#forgetSaid();
    if (this.#status.kind === "failed") this.#status = { kind: "starting" };
    this.#changed();
  }

  /** What the part said is its run's: a part that is gone says nothing. */
  #forgetSaid(): void {
    this.#notices = [];
    this.#badge = undefined;
  }

  setBadge(badge: string | undefined): void {
    this.#badge = badge;
    this.#changed();
  }

  setNotices(notices: readonly SaidNotice[]): void {
    this.#notices = notices.map(({ key, actions = [], close, ...words }) => ({
      ...words,
      key: `extension:${key}`,
      actions: actions.map(({ label, action }) => ({
        label,
        run: () => {
          this.act(action, {});
        },
      })),
      ...(close === undefined
        ? {}
        : {
            close: () => {
              this.act(close, {});
            },
          }),
    }));
    this.#changed();
  }

  /** Only the target is focused here: main shows the page (`BrokerPages`). */
  reveal(target: RevealTarget | undefined): void {
    if (target !== undefined && "row" in target) {
      this.#does((state) => ({
        state: revealRow(state, target.node, target.row),
        effects: [],
      }));
    }
  }

  /**
   * What was being written is told first, whatever is done next; untold, the
   * field is not left. Answers whether it beeped.
   */
  #does(does: (state: ExtensionPageState) => PageStep): boolean {
    if (!this.#tell(true) && typing(this.#state)) {
      this.#sayUnheard();
      return false;
    }
    return this.#take(does(this.#state));
  }

  /** False, and nothing done, when nobody hears it. */
  #tell(leave: boolean): boolean {
    const step = tellWritten(this.#state, leave);
    if (!this.#heard(step.effects)) return false;
    this.#take(step);
    return true;
  }

  #heard(effects: readonly PageEffect[]): boolean {
    return (
      this.surface.hears(this) ||
      !effects.some((effect) => effect.type === "action")
    );
  }

  #unheard(what: string): string {
    return `${what}は、拡張機能（${this.repository}）に届いていません。`;
  }

  #sayUnheard(): void {
    this.say({
      summary: this.#unheard("この操作"),
      detail: `${UI_HOST_LABEL}につながっていません。書いた文字はページに残っています。ページがつながり直してから、もう一度操作してください。`,
    });
  }

  /** Whether it beeped. A step the part cannot hear is not taken, and is said. */
  #take(step: PageStep): boolean {
    if (!this.#heard(step.effects)) {
      this.#sayUnheard();
      return false;
    }
    this.#set(step.state);
    return this.#carry(step.effects) || step.beep === true;
  }

  /** Whether one beeped. */
  #carry(effects: readonly PageEffect[]): boolean {
    let beep = false;
    for (const effect of effects) {
      if (effect.type === "action") {
        const { name, item } = effect;
        this.surface.event(this, {
          event: "action",
          name,
          item,
        });
      } else if (effect.type === "ask") {
        void this.#ask(effect.question);
      } else if (effect.type === "view") {
        // A view not drawn yet (Monaco still loading) has no keys.
        const view = this.#views.get(effect.region);
        if ((view?.key(effect.key) ?? "beep") === "beep") beep = true;
      } else if (effect.type === "frame") {
        this.#frames.get(effect.region)?.enter();
      }
      // `filter`: the view gives its field the keys, seeing `filtering`.
    }
    return beep;
  }

  async #ask(question: QuickPickQuestion): Promise<void> {
    this.#asking = true;
    try {
      const answer = await this.surface.ask({
        title: this.repository,
        question: question.question,
        rows: question.choices.map((choice) => ({
          label: choice.label,
          ...(choice.detail === undefined ? {} : { detail: choice.detail }),
          ...(choice.unavailable === undefined
            ? {}
            : { unavailable: choice.unavailable }),
        })),
        own: true,
      });
      // Cancelled is -1; a row not offered (`unavailable`) does nothing.
      const chosen =
        typeof answer === "number" ? question.choices[answer] : undefined;
      if (chosen?.effect !== undefined)
        this.#take({ state: this.#state, effects: [chosen.effect] });
    } finally {
      this.#asking = false;
      this.#changed();
    }
  }

  #set(state: ExtensionPageState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#changed();
  }

  #changed(): void {
    this.#listeners.tell();
  }
}

export class PageSurface {
  readonly #pages = new Map<string, ExtensionPage>();
  #rpc: RpcPeer | undefined;
  /**
   * Why no port will come: the UI host is down, and stays so until it is asked
   * for (`askForPort`).
   */
  #down: string | undefined;
  /** What wanted the UI host before its port came. */
  #waiting: (() => void)[] = [];
  /** DevHub's quick pick. Set by the surface's owner, as what follows is. */
  ask: (request: QuickPickRequestWire) => Promise<number | string> = () =>
    Promise.reject(new Error("this surface cannot ask the quick pick"));
  /** A notice of DevHub's. */
  say: (said: Wording) => void = () => {
    throw new Error("this surface cannot tell the person anything");
  };
  /**
   * DevHub's commands for the bindings of its views' keys, run for the
   * Workspace the surface is in.
   */
  boundCommands: BoundCommands = {
    run: (command) => ({
      server: "DevHub",
      what: command,
      settled: Promise.reject(
        new Error(`${command}: this surface cannot run DevHub's commands`),
      ),
      cancel: () => undefined,
    }),
  };
  /** The system clipboard, for a view's copy and yank. */
  writeClipboard: (text: string) => Promise<void> = () =>
    Promise.reject(new Error("this surface cannot write the clipboard"));
  /** Asks for the port again; a UI host that is down is started for it. */
  askForPort: () => void = () => {
    throw new Error("this surface cannot ask for the UI host's port");
  };
  /** A view's `status` changed. */
  viewMoved: () => void = () => undefined;
  #frameBridge: WebFramesBridge | undefined;
  /**
   * Every web frame of the document, by token: a document holds a surface per
   * Workspace, and main asks the document for a frame's file.
   */
  static readonly #frames = new Map<
    string,
    {
      readonly surface: PageSurface;
      readonly page: ExtensionPage;
      readonly source: FrameSource;
    }
  >();
  /** One listener of the document's on each bridge. */
  static readonly #heard = new WeakSet<WebFramesBridge>();

  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    this.#down = undefined;
    rpc.on("page/render", ({ surfacePage, regions }) => {
      this.#pages.get(surfacePage)?.rendered(regions as unknown as PageNode[]);
    });
    rpc.on("page/failed", ({ surfacePage, message, refused }) => {
      const page = this.#pages.get(surfacePage);
      if (page?.status.kind === "starting")
        page.failed(unopened(message, refused));
    });
    rpc.on("page/badge", ({ surfacePage, badge }) => {
      this.#pages.get(surfacePage)?.setBadge(badge ?? undefined);
    });
    rpc.on("page/notices", ({ surfacePage, notices }) => {
      this.#pages.get(surfacePage)?.setNotices(notices);
    });
    rpc.on("frame/post", ({ surfacePage, frame, message }) => {
      this.#pages.get(surfacePage)?.framePosted(frame, message as Json);
    });
    rpc.on("page/reveal", ({ surfacePage, target }) => {
      this.#pages
        .get(surfacePage)
        ?.reveal((target ?? undefined) as RevealTarget | undefined);
    });
    for (const page of this.#pages.values()) this.#open(page);
    for (const wake of this.#waiting.splice(0)) wake();
  }

  /** It is not started again by itself. */
  hostDown(message: string): void {
    this.#down = message;
    for (const page of this.#pages.values()) page.failed({ detail: message });
  }

  useFrames(bridge: WebFramesBridge): void {
    this.#frameBridge = bridge;
    if (PageSurface.#heard.has(bridge)) return;
    PageSurface.#heard.add(bridge);
    bridge.onRead((request) => {
      void PageSurface.#readFrame(bridge, request);
    });
  }

  async openFrame(
    page: ExtensionPage,
    source: FrameSource,
    theme: FrameTheme,
  ): Promise<string> {
    const bridge = this.#frameBridge;
    if (bridge === undefined) {
      throw new Error("this surface cannot draw web frames");
    }
    const token = crypto.randomUUID();
    PageSurface.#frames.set(token, { surface: this, page, source });
    await bridge.register(token, theme);
    return token;
  }

  closeFrame(token: string): void {
    if (PageSurface.#frames.get(token)?.surface !== this) return;
    PageSurface.#frames.delete(token);
    this.#frameBridge?.unregister(token);
  }

  /** Whether `page` is the open one of its id still. */
  #holds(page: ExtensionPage): boolean {
    return this.#pages.get(page.id) === page;
  }

  frameMessage(page: ExtensionPage, frame: string, message: Json): void {
    const rpc = this.#rpc;
    if (!this.#holds(page) || !isOpen(rpc)) return;
    rpc.notify("frame/message", {
      surfacePage: page.id,
      frame,
      message: message as JsonValue,
    });
  }

  static async #readFrame(
    bridge: WebFramesBridge,
    { id, token, path }: WebFrameReadWire,
  ): Promise<void> {
    const frame = PageSurface.#frames.get(token);
    try {
      if (frame === undefined) throw new Error(FRAME_GONE);
      const { bytes } = await frame.surface.#ask("frame/read", {
        surfacePage: frame.page.id,
        source: frame.source,
        path,
      });
      bridge.answer({ id, bytes: fromBase64(bytes) });
    } catch (failure: unknown) {
      const message = failureText(failure);
      // The page draws the broker's refusal; anything else is the program's,
      // and on this page's console.
      const refused = isRefused(failure);
      if (!refused)
        console.error(
          `[devhub] ${path} of a frame was not read:`,
          failureStack(failure),
        );
      frame?.page.frameFailed(token, refused ? message : failureWords(failure));
      bridge.answer({ id, error: message });
    }
  }

  get pages(): ReadonlyMap<string, ExtensionPage> {
    return this.#pages;
  }

  open(id: string, repository: ExtensionKey): ExtensionPage {
    const there = this.#pages.get(id);
    if (there !== undefined && there.repository === repository) return there;
    if (there !== undefined) this.close(id);
    const page = new ExtensionPage(this, id, repository);
    this.#pages.set(id, page);
    this.#open(page);
    return page;
  }

  /** The keys the press took are the page's again. */
  openAgain(page: ExtensionPage): void {
    if (!this.#holds(page)) return;
    if (!isOpen(this.#rpc)) {
      // They wait for the one port, which opens them all as it comes.
      this.#down = undefined;
      for (const each of this.#pages.values()) each.starting();
      this.askForPort();
    } else {
      // An open given up on (`PART_START_MS`) may be there still.
      this.#notify({ surfacePage: page.id, event: "close" });
      this.#open(page);
    }
    page.takeKeys();
  }

  /** Its buffer was wiped, or its tab's extension removed. */
  close(id: string): void {
    const page = this.#pages.get(id);
    if (page === undefined) return;
    page.closing();
    this.#pages.delete(id);
    this.#notify({ surfacePage: id, event: "close" });
  }

  async info(name: string): Promise<ExtensionInfoWire> {
    return this.#ask("ext/info", { name });
  }

  async log(name: string): Promise<readonly string[]> {
    return (await this.#ask("ext/log", { name })).lines;
  }

  async commands(): Promise<readonly ExtensionCommandWire[]> {
    return (await this.#ask("ext/commands", null)).commands;
  }

  /** `:{Ex} words…`. */
  async run(repository: ExtensionKey, words: readonly string[]): Promise<void> {
    await this.#ask("ext/run", { repository, words }, PART_START_MS);
  }

  /** Tab after `:{Ex} words…`. */
  async complete(
    repository: ExtensionKey,
    words: readonly string[],
  ): Promise<readonly string[]> {
    return (
      await this.#ask("ext/complete", { repository, words }, PART_START_MS)
    ).candidates;
  }

  /** Whether `page`'s part hears what happens on it now. */
  hears(page: ExtensionPage): boolean {
    return isOpen(this.#rpc) && page.drawn;
  }

  event(page: ExtensionPage, event: PageEvent<ActionItem>): void {
    if (this.#holds(page))
      this.#notify({ surfacePage: page.id, ...event } as PageEventParams);
  }

  #open(page: ExtensionPage): void {
    const rpc = this.#rpc;
    if (!isOpen(rpc)) {
      if (this.#down !== undefined) page.failed({ detail: this.#down });
      return;
    }
    page.starting();
    rpc
      .request(
        "page/open",
        {
          repository: page.repository,
          surfacePage: page.id,
        },
        PART_START_MS,
      )
      .then(
        () => {
          // Shown before the part was there: it hears so now.
          if (page.shown && this.#holds(page)) {
            this.#notify({ surfacePage: page.id, event: "show" });
          }
        },
        (failure: unknown) => {
          // A port replaced meanwhile opens it again on the new one.
          if (rpc !== this.#rpc || !this.#holds(page)) return;
          page.failed(unopened(failureText(failure), isRefused(failure)));
        },
      );
  }

  #notify(params: PageEventParams): void {
    const rpc = this.#rpc;
    if (!isOpen(rpc)) return;
    rpc.notify("page/event", params);
  }

  /** Waits until there is a port. */
  async #ask<M extends Exclude<keyof RpcMethods, "lsp/request">>(
    method: M,
    params: RpcMethods[M]["params"],
    timeoutMs?: number,
  ): Promise<RpcMethods[M]["result"]> {
    return (await this.#port()).request(method, params, timeoutMs);
  }

  #port(): Promise<RpcPeer> {
    const rpc = this.#rpc;
    if (isOpen(rpc)) return Promise.resolve(rpc);
    return new Promise((resolve) => {
      this.#waiting.push(() => {
        resolve(this.#rpc as RpcPeer);
      });
    });
  }
}

export interface NodeViewProps<N, F = boolean> {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: N;
  /**
   * The page has the keys and they act on this view; of a toolbar, the item
   * with the accent then.
   */
  readonly focused: F;
}
