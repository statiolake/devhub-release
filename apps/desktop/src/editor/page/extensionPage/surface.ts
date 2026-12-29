/**
 * A surface's extension pages: a page host's, on its port to the UI host's
 * broker
 * (`extensionHost/broker/pages.ts`). Each page is opened with `page/open`
 * (a long wait: the part may be starting), drawn from
 * `page/render`, and tells the broker what happens on it (`page/event`).
 * A new port (the UI host started again) opens every page again, and the
 * part draws it again. Pure: no DOM, no bridge.
 */

import { COPY_DETAIL_LABEL } from "../../../model/noticeWords";
import { fromBase64 } from "../../../model/base64";
import { clipboardFailed } from "../pageClipboard";
import type { DiffSide } from "./diffModel";
import type { Engine } from "../../core/engine";
import { failureStack, failureText } from "../../../model/failure";
import { Listeners } from "../../../model/listeners";
import type { Mode } from "../../core/types";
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
import type { Wording } from "../../../model/notice";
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
  PageEventParams,
} from "../../../ipc/extensionBroker";
import {
  isOpen,
  isRefused,
  type RpcMethods,
  type RpcPeer,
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
  type PageKey,
  type PageStep,
  type QuickPickQuestion,
  type ExtensionPageState,
} from "./model";

/**
 * How long opening a page may wait: its part's start, which can wait on
 * the person answering the approval question.
 */
export const PAGE_OPEN_TIMEOUT_MS = 30 * 60_000;

/** What a page shows before and besides its tree. */
export type PageStatus =
  | { readonly kind: "starting" }
  /** The part has rendered. */
  | { readonly kind: "ready" }
  /** It could not be opened (no UI host, refused, not approved): why. */
  | ({ readonly kind: "failed" } & Unopened);

/** Why a page could not be opened; that it could not is its page's to say. */
type Unopened = Pick<Wording, "detail" | "technical">;

/** The broker's refusal is a sentence; the rest is the program's. */
const unopened = (message: string, refused: boolean): Unopened =>
  refused ? { detail: message } : { technical: message };

const effectOf = (name: string, item: ActionItem): PageEffect => ({
  type: "action",
  name,
  item,
});

/** What a key did in a page: what it is for, or nothing. */
export type KeyOutcome = "done" | "beep";

/** What a drawn `codeView` or `diffView` gives its page: its Monaco's part. */
export interface PageView {
  /** A key for the view's read-only Vim (`viewKeys.ts`): taken, or a beep. */
  key(key: PageKey): KeyOutcome;
  /** `f` with the engine of the side that has the keys: an act asked of the view by no key. */
  does(f: (engine: Engine) => void): KeyOutcome;
  /** Where its cursor is and what it searches, for a status line. */
  status(): ViewStatus | undefined;
}

/** What a view says of itself, as an Editor's window does (`frames.ts`). */
export interface ViewStatus {
  readonly mode: Mode;
  readonly line: number;
  readonly column: number;
  /** A side by side diff's side. */
  readonly side?: DiffSide;
  readonly search?: SearchCount;
}

/** What a drawn web frame gives its page. */
export interface PageFrame {
  /** The `frame` node's id (`page.frame(id)`). */
  readonly id: string;
  /** Give it the keys (`<CR>` on its region). */
  enter(): void;
  /** A part's `frame.post`. */
  post(message: Json): void;
}

export class ExtensionPage {
  #state: ExtensionPageState;
  readonly #views = new Map<string, PageView>();
  readonly #frames = new Map<string, PageFrame>();
  /** Why a frame's file could not be had, by its token. */
  readonly #frameFailures = new Map<string, string>();
  #status: PageStatus = { kind: "starting" };
  #badge: number | string | undefined;
  /** The part's notices (`Page.setNotices`), their buttons its actions. */
  #notices: readonly PageNotice[] = [];
  #shown = false;
  /** The part has drawn the page on the surface's port: it hears what happens on it. */
  #drawn = false;
  #asking = false;
  /**
   * The page takes the keys back: from its web frame (`<Esc><Esc>`), from a
   * button of its own pressed. Set by where it is drawn; undrawn, there are
   * no keys to take.
   */
  takeKeys: () => void = () => undefined;
  readonly #listeners = new Listeners<() => void>();

  constructor(
    private readonly surface: PageSurface,
    readonly id: string,
    readonly extension: string,
  ) {
    this.#state = initialPage();
  }

  get state(): ExtensionPageState {
    return this.#state;
  }

  /** What a view tells the person (`PageSurface.say`). */
  say(said: Wording): void {
    this.surface.say(said);
  }

  /** DevHub's commands for its views' bindings (`PageSurface.boundCommands`). */
  get commands(): BoundCommands {
    return this.surface.boundCommands;
  }

  get status(): PageStatus {
    return this.#status;
  }

  get badge(): number | string | undefined {
    return this.#badge;
  }

  /** What the part says is wrong with the page, drawn among its page notices. */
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

  /** A key, the page having the keys: whether it beeped. */
  key(key: PageKey): boolean {
    // The quick pick has the keys while it asks.
    if (this.#asking) return false;
    return this.#does((state) => pageKey(state, key));
  }

  /** `f` with the engine of the view that has the page's keys, as `PageView.does`; nothing where none has. */
  inView(f: (engine: Engine) => void): void {
    const region = focusedRegion(this.#state);
    if (region !== undefined) this.#views.get(region.key)?.does(f);
  }

  /** The filter's text (`/`), live. */
  filter(text: string): void {
    this.#set(setFilter(this.#state, text));
  }

  /** The filter's field is done: `<CR>` keeps the filter, `<Esc>` clears it. */
  endFilter(keep: boolean): void {
    this.#set(endFilter(this.#state, keep));
  }

  /** A row clicked. */
  click(region: string, row: string): void {
    this.#does((state) => clickRow(state, region, row));
  }

  /** A row double-clicked. */
  activate(region: string, row: string): void {
    this.#does((state) => activateRow(state, region, row));
  }

  /** A form field clicked: pressed or entered as `<CR>` does. */
  pressField(region: string, index: number): void {
    if (typingIn(this.#state, region, index)) return;
    this.#does((state) => clickFormField(state, region, index));
  }

  /** The form input's text, live. */
  typeField(text: string): void {
    this.#set(typeIntoField(this.#state, text));
  }

  /** The text of `region`'s comment being written, live. */
  writeComment(region: string, text: string): void {
    this.#set(typeIntoComposer(this.#state, region, text));
  }

  /** `region`'s comment submitted or cancelled. */
  endComment(region: string, how: "submit" | "cancel"): void {
    this.#take(endComposer(this.#state, region, how));
  }

  /** A field left (`<Esc>`, `<CR>` in a one-line one, a press elsewhere): what was written in it told. */
  leaveField(): void {
    if (!this.#tell(true)) this.#sayUnheard();
  }

  /**
   * A field's input lost the keys. `held`: only its window did (another app
   * is in front), so the field has not been left: what is written so far is
   * told, and typing goes on when the window is back.
   */
  fieldBlurred(held: boolean): void {
    if (held) this.#tell(false);
    else this.leaveField();
  }

  /** A code or diff view pressed: it has the keys. */
  clickView(region: string): void {
    if (this.#state.region === region) return;
    this.#does((state) => ({ state: clickView(state, region), effects: [] }));
  }

  /** A table row clicked. */
  clickTableRow(region: string, row: string): void {
    this.#does((state) => ({
      state: clickTableRow(state, region, row),
      effects: [],
    }));
  }

  /** A table's heading clicked: sort by it. */
  sortTable(region: string, column: number): void {
    this.#does((state) => clickTableHeading(state, region, column));
  }

  /** A toolbar's or `empty`'s item pressed. */
  pressStrip(region: string, index: number): void {
    this.#does((state) => clickStrip(state, region, index));
  }

  /** A button pressed: its action. */
  act(name: string, item: ActionItem): void {
    this.#does((state) => ({ state, effects: [effectOf(name, item)] }));
  }

  /** A view drawn in `region`; the result is its going. */
  attachView(region: string, view: PageView): () => void {
    this.#views.set(region, view);
    return () => {
      if (this.#views.get(region) === view) this.#views.delete(region);
    };
  }

  /** What the view in `region` says of itself, while one is drawn. */
  viewStatus(region: string): ViewStatus | undefined {
    return this.#views.get(region)?.status();
  }

  /** What a view says of itself is not what it was. */
  viewMoved(): void {
    this.surface.viewMoved();
  }

  /** A web frame drawn in `region`; the result is its going. */
  attachFrame(region: string, frame: PageFrame): () => void {
    this.#frames.set(region, frame);
    return () => {
      if (this.#frames.get(region) === frame) this.#frames.delete(region);
    };
  }

  /** A web frame's token, registered with main before its iframe loads. */
  openFrame(source: FrameSource, theme: FrameTheme): Promise<string> {
    return this.surface.openFrame(this, source, theme);
  }

  closeFrame(token: string): void {
    this.surface.closeFrame(token);
    this.#frameFailures.delete(token);
  }

  /** Why a file of frame `token` could not be had, if one could not. */
  frameFailure(token: string): string | undefined {
    return this.#frameFailures.get(token);
  }

  frameFailed(token: string, message: string): void {
    this.#frameFailures.set(token, message);
    this.#changed();
  }

  /** A frame's `devhub.post`. */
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

  /** Text to the clipboard: a view's yank. */
  writeClipboard(text: string): void {
    this.surface.writeClipboard(text).catch((error: unknown) => {
      this.say(clipboardFailed("write", error));
    });
  }

  /** `g?` in a view: its own keys (`viewKeys.ts`), then the page's around it. */
  viewHelp(choices: readonly Choice[]): void {
    void this.#ask(helpQuestion(this.#state, choices));
  }

  /** How many rows half the region shows (`<C-d>`). */
  setHalfPage(rows: number): void {
    const halfPage = Math.max(1, Math.floor(rows));
    if (halfPage !== this.#state.halfPage) {
      this.#set({ ...this.#state, halfPage });
    }
  }

  /** On screen, or not: `onDidShow`/`onDidHide`, once per change. */
  setShown(shown: boolean): void {
    if (shown === this.#shown) return;
    this.#shown = shown;
    // Another tab in its place takes the keys without the field's leaving it.
    if (!shown) this.#tell(false);
    this.surface.event(this, { event: shown ? "show" : "hide" });
    this.#changed();
  }

  // ---- the surface's ----------------------------------------------------------------

  rendered(regions: readonly PageNode[]): void {
    this.#status = { kind: "ready" };
    this.#drawn = true;
    const state = renderPage(this.#state, regions);
    this.#take({ state, effects: writtenAndGone(this.#state, state) });
  }

  /** The page is closing: what is written in it is told, or given back to the person. */
  closing(): void {
    const { effects } = tellWritten(this.#state, false);
    if (this.#tell(false)) return;
    this.say({
      summary: `閉じたページで書いた文字は、拡張機能（${this.extension}）に届いていません。`,
      detail: `拡張機能を動かす UI ホストにつながっていませんでした。書いた文字は「${COPY_DETAIL_LABEL}」で取り出せます。ページを開き直してから、もう一度入れてください。`,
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
    // What the part said is its run's: a part that is gone says nothing.
    this.#notices = [];
    this.#changed();
  }

  /** 再試行, where the page says it could not be opened: it is opened as at first. */
  openAgain(): void {
    this.surface.openAgain(this);
  }

  /** It is being opened, or waits for the port: what is written in it is kept for its next drawing. */
  starting(): void {
    this.#drawn = false;
    if (this.#status.kind === "failed") {
      this.#status = { kind: "starting" };
      this.#changed();
    }
  }

  setBadge(badge: number | string | undefined): void {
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

  /** `page.reveal`'s target focused; the page is shown by main (`BrokerPages`). */
  reveal(target: RevealTarget | undefined): void {
    if (target !== undefined && "row" in target) {
      this.#does((state) => ({
        state: revealRow(state, target.node, target.row),
        effects: [],
      }));
    }
  }

  /**
   * What is done on the page: what was being written is told first, whatever
   * is done next. Untold, the field is not left. Whether it beeped.
   */
  #does(does: (state: ExtensionPageState) => PageStep): boolean {
    if (!this.#tell(true) && typing(this.#state)) {
      this.#sayUnheard();
      return false;
    }
    return this.#take(does(this.#state));
  }

  /** What was written told (`tellWritten`), or nothing done and `false` when nobody hears it. */
  #tell(leave: boolean): boolean {
    const step = tellWritten(this.#state, leave);
    if (!this.#heard(step.effects)) return false;
    this.#take(step);
    return true;
  }

  /** Whether the part hears the actions among `effects`. */
  #heard(effects: readonly PageEffect[]): boolean {
    return (
      this.surface.hears(this) ||
      !effects.some((effect) => effect.type === "action")
    );
  }

  /** The person did something the part does not hear of: nothing was done. */
  #sayUnheard(): void {
    this.say({
      summary: `この操作は、拡張機能（${this.extension}）に届いていません。`,
      detail:
        "拡張機能を動かす UI ホストにつながっていません。書いた文字はページに残っています。ページがつながり直してから、もう一度操作してください。",
    });
  }

  /** A step's state, then its effects; whether it beeped. One the part cannot hear is not taken, and is said. */
  #take(step: PageStep): boolean {
    if (!this.#heard(step.effects)) {
      this.#sayUnheard();
      return false;
    }
    this.#set(step.state);
    return this.#carry(step.effects) || step.beep === true;
  }

  /** The effects done; whether one beeped. */
  #carry(effects: readonly PageEffect[]): boolean {
    let beep = false;
    for (const effect of effects) {
      if (effect.type === "action") {
        const { name, item } = effect;
        this.surface.event(this, { event: "action", name, item });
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

  /** A row's menu, `g?` or a select's options in DevHub's quick pick; the choice's effect is then done. */
  async #ask(question: QuickPickQuestion): Promise<void> {
    this.#asking = true;
    try {
      const answer = await this.surface.ask({
        title: this.extension,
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
  /** Why no port will come: the UI host is down, and stays so until it is asked for (`askForPort`). */
  #down: string | undefined;
  /** Something wanted the UI host (a page, an Editor extension's command) before its port came. */
  #waiting: (() => void)[] = [];
  /**
   * DevHub's quick pick (a row's menu, `g?`): the Editor page's `askEditor`
   * and the page host's `askPage`. Set by the surface's owner.
   */
  ask: (request: QuickPickRequestWire) => Promise<number | string> = () =>
    Promise.reject(new Error("this surface cannot ask the quick pick"));
  /**
   * What a view tells the person (a search that went round, a change a
   * read-only view refuses): DevHub's notice, the one way it says
   * anything. Set by the surface's owner.
   */
  say: (said: Wording) => void = () => {
    throw new Error("this surface cannot tell the person anything");
  };
  /**
   * DevHub's commands for the bindings of its views' keys, run for the
   * Workspace the surface is in: the Editor page's `runBoundCommand`, or
   * the page host's. Set by the surface's owner.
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
  /**
   * The system clipboard (a view's copy and yank): the Editor page's, as `"+y`
   * writes it, or the page host's bridge. Set by the surface's owner.
   */
  writeClipboard: (text: string) => Promise<void> = () =>
    Promise.reject(new Error("this surface cannot write the clipboard"));
  /** The port asked for again, a UI host that is down started for it. Set by the surface's owner. */
  askForPort: () => void = () => {
    throw new Error("this surface cannot ask for the UI host's port");
  };
  /** A view's `status` changed. Set by an owner that says it. */
  viewMoved: () => void = () => undefined;
  #frameBridge: WebFramesBridge | undefined;
  /**
   * Every web frame of the document, by token: its surface, page and
   * source. A document holds a surface per Workspace (`PageHostPages.tsx`)
   * and main asks the document, not a surface, for a frame's file: so the
   * tokens are the document's, and one listener per bridge hands each read
   * to the surface whose frame it is (`useFrames`). A listener per surface
   * had each surface answer every read, and the first answer won — another
   * Workspace's surface saying the frame was gone before its own surface
   * read the file.
   */
  static readonly #frames = new Map<
    string,
    {
      readonly surface: PageSurface;
      readonly page: ExtensionPage;
      readonly source: FrameSource;
    }
  >();
  /** The bridges the document's listener is on: one each. */
  static readonly #heard = new WeakSet<WebFramesBridge>();

  /** A new port to the UI host: every page is opened on it again. */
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

  /** The UI host is down, and is not started again by itself: every page says why. */
  hostDown(message: string): void {
    this.#down = message;
    for (const page of this.#pages.values()) page.failed({ detail: message });
  }

  /** Main's side of the web frames (the page's bridge): the surface answers its reads. */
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

  frameMessage(page: ExtensionPage, frame: string, message: Json): void {
    const rpc = this.#rpc;
    if (this.#pages.get(page.id) !== page || !isOpen(rpc)) return;
    rpc.notify("frame/message", {
      surfacePage: page.id,
      frame,
      message: message as JsonValue,
    });
  }

  /** A file of frame `token`, read by its own surface; closed, said so. */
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

  /** The page `id` of `extension`: the one open, or opened now. */
  open(id: string, extension: string): ExtensionPage {
    const there = this.#pages.get(id);
    if (there !== undefined && there.extension === extension) return there;
    if (there !== undefined) this.close(id);
    const page = new ExtensionPage(this, id, extension);
    this.#pages.set(id, page);
    this.#open(page);
    return page;
  }

  /** `page`, which could not be opened, opened again; the keys the press took are its again. */
  openAgain(page: ExtensionPage): void {
    if (this.#pages.get(page.id) !== page) return;
    if (!isOpen(this.#rpc)) {
      // They wait for the one port, which opens them all as it comes.
      this.#down = undefined;
      for (const each of this.#pages.values()) each.starting();
      this.askForPort();
    } else {
      // An open given up on (`PAGE_OPEN_TIMEOUT_MS`) may be there still.
      this.#notify({ surfacePage: page.id, event: "close" });
      this.#open(page);
    }
    page.takeKeys();
  }

  /** The page is gone (its buffer wiped, its tab's extension removed). */
  close(id: string): void {
    const page = this.#pages.get(id);
    if (page === undefined) return;
    page.closing();
    this.#pages.delete(id);
    this.#notify({ surfacePage: id, event: "close" });
  }

  /** An extension's facts (the command line's info, an Editor extension's command), from the broker; waits for the port. */
  async info(name: string): Promise<ExtensionInfoWire> {
    return this.#ask("ext/info", { name });
  }

  /** An extension's log lines (the command line's log row), from the broker. */
  async log(name: string): Promise<readonly string[]> {
    return (await this.#ask("ext/log", { name })).lines;
  }

  /** The enabled extensions' ex commands (the registry's `defineEx`s). */
  async commands(): Promise<readonly ExtensionCommandWire[]> {
    return (await this.#ask("ext/commands", null)).commands;
  }

  /** `:{Ex} words…`: the command part started if need be, then run. */
  async run(extension: string, words: readonly string[]): Promise<void> {
    await this.#ask("ext/run", { extension, words }, PART_START_MS);
  }

  /** Tab after `:{Ex} words…`: the subcommand ids, then the part's own. */
  async complete(
    extension: string,
    words: readonly string[],
  ): Promise<readonly string[]> {
    return (
      await this.#ask("ext/complete", { extension, words }, PART_START_MS)
    ).candidates;
  }

  /** Whether `page`'s part hears what happens on it now. */
  hears(page: ExtensionPage): boolean {
    return isOpen(this.#rpc) && page.drawn;
  }

  event(
    page: ExtensionPage,
    event:
      | { readonly event: "show" | "hide" }
      | {
          readonly event: "action";
          readonly name: string;
          readonly item: ActionItem;
        },
  ): void {
    if (this.#pages.get(page.id) !== page) return;
    if (event.event === "action") {
      this.#notify({
        surfacePage: page.id,
        event: "action",
        name: event.name,
        item: event.item as unknown as JsonValue,
      });
      return;
    }
    this.#notify({ surfacePage: page.id, event: event.event });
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
          extension: page.extension,
          surfacePage: page.id,
        },
        PAGE_OPEN_TIMEOUT_MS,
      )
      .then(
        () => {
          // Shown before the part was there: it hears so now.
          if (page.shown && this.#pages.get(page.id) === page) {
            this.#notify({ surfacePage: page.id, event: "show" });
          }
        },
        (failure: unknown) => {
          // A port replaced meanwhile opens it again on the new one.
          if (rpc !== this.#rpc || this.#pages.get(page.id) !== page) return;
          page.failed(unopened(failureText(failure), isRefused(failure)));
        },
      );
  }

  #notify(params: PageEventParams): void {
    const rpc = this.#rpc;
    if (!isOpen(rpc)) return;
    rpc.notify("page/event", params);
  }

  /** A request, once there is a port. */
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

/** What a node's view is drawn with, in the region the node is. */
export interface NodeViewProps<N, F = boolean> {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: N;
  /** The page has the keys and they act on this view; of a toolbar, the item with the accent then. */
  readonly focused: F;
}
