/**
 * A surface's extension pages: the Editor page's `page` buffers or a
 * right area's side tabs, on the surface's port to the UI host's broker
 * (`extensionHost/broker/pages.ts`). Each page is opened with `page/open`
 * (a long wait: the part may wait on the person's approval), drawn from
 * `page/render`, and tells the broker what happens on it (`page/event`).
 * A new port (the UI host started again) opens every page again, and the
 * part draws it again. Pure: no DOM, no bridge.
 */

import type {
  ActionItem,
  FrameSource,
  Json,
  PageNode,
  RevealTarget,
} from "../../../../../../packages/extension-api/devhub";
import type {
  QuickPickRequestWire,
  WebFrameReadWire,
  WebFramesBridge,
} from "../../../ipc/contract";
import type {
  ExtensionCommandWire,
  ExtensionInfoWire,
  PagePlacementWire,
} from "../../../ipc/extensionBroker";
import type { JsonValue, RpcPeer } from "../../../ipc/extensionHost";
import type { BoundCommands } from "../../core/execute";
import {
  clickFormField,
  clickRow,
  clickView,
  clickTableHeading,
  clickTableRow,
  endField,
  clickStrip,
  endFilter,
  helpQuestion,
  initialPage,
  pageKey,
  renderPage,
  revealRow,
  setFilter,
  typeIntoField,
  type PageEffect,
  type Choice,
  type PageKey,
  type Question,
  type PageState,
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
  | { readonly kind: "failed"; readonly message: string };

export interface SurfaceOptions {
  readonly placement: PagePlacementWire;
}

/** What a drawn `codeView` or `diffView` gives its page: its Monaco's part. */
export interface PageView {
  /** The selection's text, in the view's lines alone (no number, no mark). */
  selectedText(): string;
  /**
   * A key for the view's read-only Vim (`viewKeys.ts`): taken, a beep,
   * or the Editor's around the page (`CTRL-W`, `:` with nothing pending).
   */
  key(key: PageKey): "done" | "beep" | "editor";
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
  #state: PageState;
  readonly #views = new Map<string, PageView>();
  readonly #frames = new Map<string, PageFrame>();
  /** Why a frame's file could not be had, by its token. */
  readonly #frameFailures = new Map<string, string>();
  #status: PageStatus = { kind: "starting" };
  #badge: number | string | undefined;
  #shown = false;
  #asking = false;
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly surface: PageSurface,
    readonly id: string,
    readonly extension: string,
    placement: PagePlacementWire,
  ) {
    this.#state = initialPage(placement);
  }

  get state(): PageState {
    return this.#state;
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

  /** The quick pick is asking: the page waits. */
  get asking(): boolean {
    return this.#asking;
  }

  get shown(): boolean {
    return this.#shown;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * A key, the page having the keys: the Editor's keys come back
   * (`engine`) for the caller to give it; whether it beeped.
   */
  key(key: PageKey): { readonly engine: PageKey[]; readonly beep: boolean } {
    // The quick pick has the keys while it asks.
    if (this.#asking) return { engine: [], beep: false };
    const step = pageKey(this.#state, key);
    this.#set(step.state);
    const carried = this.#carry(step.effects);
    return {
      engine: carried.engine,
      beep: step.beep === true || carried.beep,
    };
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
    const step = clickRow(this.#state, region, row);
    this.#set(step.state);
    this.#carry(step.effects);
  }

  /** A form field clicked: pressed or entered as `<CR>` does. */
  pressField(region: string, index: number): void {
    const step = clickFormField(this.#state, region, index);
    this.#set(step.state);
    this.#carry(step.effects);
  }

  /** The form input's text, live. */
  typeField(text: string): void {
    this.#set(typeIntoField(this.#state, text));
  }

  /** `<Esc>` or `<CR>` in the form's input: leave it, a change reported. */
  leaveField(): void {
    const step = endField(this.#state);
    this.#set(step.state);
    this.#carry(step.effects);
  }

  /** A code or diff view pressed: it has the keys. */
  clickView(region: string): void {
    this.#set(clickView(this.#state, region));
  }

  /** A table row clicked. */
  clickTableRow(region: string, row: string): void {
    this.#set(clickTableRow(this.#state, region, row));
  }

  /** A table's heading clicked: sort by it. */
  sortTable(region: string, column: number): void {
    this.#set(clickTableHeading(this.#state, region, column).state);
  }

  /** A toolbar's or `empty`'s item pressed. */
  pressStrip(region: string, index: number): void {
    const step = clickStrip(this.#state, region, index);
    this.#set(step.state);
    this.#carry(step.effects);
  }

  /** A row double-clicked or a button pressed: its action. */
  act(name: string, item: ActionItem): void {
    this.surface.event(this, { event: "action", name, item });
  }

  /** A view drawn in `region`; the result is its going. */
  attachView(region: string, view: PageView): () => void {
    this.#views.set(region, view);
    return () => {
      if (this.#views.get(region) === view) this.#views.delete(region);
    };
  }

  /** A web frame drawn in `region`; the result is its going. */
  attachFrame(region: string, frame: PageFrame): () => void {
    this.#frames.set(region, frame);
    return () => {
      if (this.#frames.get(region) === frame) this.#frames.delete(region);
    };
  }

  /** A web frame's token, registered with main before its iframe loads. */
  openFrame(source: FrameSource): Promise<string> {
    return this.surface.openFrame(this, source);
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

  /** The frame gave the keys back (`<Esc><Esc>`, or `<C-w>` for the page). */
  leaveFrame(region: string, key: PageKey | undefined): void {
    this.clickView(region);
    this.surface.onLeaveFrame(this, key);
  }

  /** Text to the clipboard: a view's yank. */
  writeClipboard(text: string): void {
    void this.surface.writeClipboard(text);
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
    this.surface.event(this, { event: shown ? "show" : "hide" });
  }

  // ---- the surface's ----------------------------------------------------------------

  rendered(regions: readonly PageNode[]): void {
    this.#status = { kind: "ready" };
    this.#set(renderPage(this.#state, regions));
  }

  failed(message: string): void {
    this.#status = { kind: "failed", message };
    this.#changed();
  }

  starting(): void {
    if (this.#status.kind === "failed") {
      this.#status = { kind: "starting" };
      this.#changed();
    }
  }

  setBadge(badge: number | string | undefined): void {
    this.#badge = badge;
    this.#changed();
  }

  reveal(target: RevealTarget | undefined): void {
    if (target !== undefined && "row" in target) {
      this.#set(revealRow(this.#state, target.node, target.row));
    }
  }

  #carry(effects: readonly PageEffect[]): {
    readonly engine: PageKey[];
    readonly beep: boolean;
  } {
    const engine: PageKey[] = [];
    let beep = false;
    for (const effect of effects) {
      if (effect.type === "action") {
        this.act(effect.name, effect.item);
      } else if (effect.type === "engine") {
        engine.push(effect.key);
      } else if (effect.type === "ask") {
        void this.#ask(effect.question);
      } else if (effect.type === "copy") {
        const text = this.#views.get(effect.region)?.selectedText() ?? "";
        // Nothing selected leaves the clipboard as it was.
        if (text !== "") void this.surface.writeClipboard(text);
      } else if (effect.type === "view") {
        // A view not drawn yet (Monaco still loading) has no keys.
        const view = this.#views.get(effect.region);
        const out = view === undefined ? "beep" : view.key(effect.key);
        if (out === "editor") engine.push(effect.key);
        else if (out === "beep") beep = true;
      } else if (effect.type === "frame") {
        this.#frames.get(effect.region)?.enter();
      }
      // `filter`: the view gives its field the keys, seeing `filtering`.
    }
    return { engine, beep };
  }

  /** A row's menu, `g?` or a select's options in DevHub's quick pick; the choice's effect is then done. */
  async #ask(question: Question): Promise<void> {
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
      });
      // Cancelled is -1; a row not offered (`unavailable`) does nothing.
      const chosen =
        typeof answer === "number" ? question.choices[answer] : undefined;
      if (chosen?.effect !== undefined) this.#carry([chosen.effect]);
    } finally {
      this.#asking = false;
      this.#changed();
    }
  }

  #set(state: PageState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#changed();
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** A command waits for its part to start (the approval may wait on the person) and run. */
const COMMAND_TIMEOUT_MS = 10 * 60_000;

export class PageSurface {
  readonly #options: SurfaceOptions;
  readonly #pages = new Map<string, ExtensionPage>();
  #rpc: RpcPeer | undefined;
  /** Something wanted the UI host (a page, an Editor extension's command) before its port came. */
  #waiting: (() => void)[] = [];
  /**
   * DevHub's quick pick (a row's menu, `g?`): the Editor page's `askEditor`
   * and the right area's `askPage`. Set by the surface's owner.
   */
  ask: (request: QuickPickRequestWire) => Promise<number | string> = () =>
    Promise.reject(new Error("this surface cannot ask the quick pick"));
  /**
   * DevHub's commands for the bindings of its views' keys, run for the
   * Workspace the surface is in: the Editor page's `runBoundCommand`, or
   * the right area's. Set by the surface's owner.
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
   * The system clipboard (a view's `<D-c>`): the Editor page's, as `"+y`
   * writes it, or the right area's bridge. Set by the surface's owner.
   */
  writeClipboard: (text: string) => Promise<void> = () =>
    Promise.reject(new Error("this surface cannot write the clipboard"));
  /** Revealed: the surface shows the page (the Editor its window, the area its tab). */
  onReveal: (page: ExtensionPage) => void = () => undefined;
  /**
   * A web frame gave the keys back: the surface takes them, and
   * `key` (`<C-w>`) is given as if typed there. Set by the surface's owner.
   */
  onLeaveFrame: (page: ExtensionPage, key: PageKey | undefined) => void = () =>
    undefined;
  #frameBridge: WebFramesBridge | undefined;
  /** Each frame's token: its page and source. */
  readonly #frameTokens = new Map<
    string,
    { readonly page: ExtensionPage; readonly source: FrameSource }
  >();

  constructor(options: SurfaceOptions) {
    this.#options = options;
  }

  /** A new port to the UI host: every page is opened on it again. */
  connect(rpc: RpcPeer): void {
    this.#rpc = rpc;
    rpc.on("page/render", ({ pageId, regions }) => {
      this.#pages.get(pageId)?.rendered(regions as unknown as PageNode[]);
    });
    rpc.on("page/badge", ({ pageId, badge }) => {
      this.#pages.get(pageId)?.setBadge(badge ?? undefined);
    });
    rpc.on("frame/post", ({ pageId, frame, message }) => {
      this.#pages.get(pageId)?.framePosted(frame, message as Json);
    });
    rpc.on("page/reveal", ({ pageId, target }) => {
      const page = this.#pages.get(pageId);
      if (page === undefined) return;
      this.onReveal(page);
      page.reveal((target ?? undefined) as RevealTarget | undefined);
    });
    for (const page of this.#pages.values()) this.#open(page);
    for (const wake of this.#waiting.splice(0)) wake();
  }

  /** Main's side of the web frames (the page's bridge): the surface answers its reads. */
  useFrames(bridge: WebFramesBridge): void {
    this.#frameBridge = bridge;
    bridge.onRead((request) => {
      void this.#readFrame(bridge, request);
    });
  }

  async openFrame(page: ExtensionPage, source: FrameSource): Promise<string> {
    const bridge = this.#frameBridge;
    if (bridge === undefined) {
      throw new Error("this surface cannot draw web frames");
    }
    const token = crypto.randomUUID();
    this.#frameTokens.set(token, { page, source });
    await bridge.register(token);
    return token;
  }

  closeFrame(token: string): void {
    if (this.#frameTokens.delete(token)) this.#frameBridge?.unregister(token);
  }

  frameMessage(page: ExtensionPage, frame: string, message: Json): void {
    const rpc = this.#rpc;
    if (this.#pages.get(page.id) !== page || rpc === undefined || rpc.closed)
      return;
    rpc.notify("frame/message", {
      pageId: page.id,
      frame,
      message: message as JsonValue,
    });
  }

  async #readFrame(
    bridge: WebFramesBridge,
    { id, token, path }: WebFrameReadWire,
  ): Promise<void> {
    const frame = this.#frameTokens.get(token);
    try {
      if (frame === undefined) throw new Error(`frame ${token} is gone`);
      const rpc = await this.#port();
      const { bytes } = await rpc.request("frame/read", {
        pageId: frame.page.id,
        source: frame.source,
        path,
      });
      bridge.answer({ id, bytes: fromBase64(bytes) });
    } catch (failure: unknown) {
      const message =
        failure instanceof Error ? failure.message : String(failure);
      frame?.page.frameFailed(token, message);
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
    const page = new ExtensionPage(
      this,
      id,
      extension,
      this.#options.placement,
    );
    this.#pages.set(id, page);
    this.#open(page);
    return page;
  }

  /** The page is gone (its buffer wiped, its tab's extension removed). */
  close(id: string): void {
    const page = this.#pages.get(id);
    if (page === undefined) return;
    this.#pages.delete(id);
    this.#notify({ pageId: id, event: "close" });
  }

  /** An extension's facts (the command line's info, an Editor extension's command), from the broker; waits for the port. */
  async info(name: string): Promise<ExtensionInfoWire> {
    const rpc = await this.#port();
    return rpc.request("ext/info", { name });
  }

  /** An extension's log lines (the command line's log row), from the broker. */
  async log(name: string): Promise<readonly string[]> {
    const rpc = await this.#port();
    return (await rpc.request("ext/log", { name })).lines;
  }

  /** The enabled extensions' ex commands (the registry's `defineEx`s). */
  async commands(): Promise<readonly ExtensionCommandWire[]> {
    const rpc = await this.#port();
    return (await rpc.request("ext/commands", null)).commands;
  }

  /** `:{Ex} words…`: the command part started if need be, then run. */
  async run(extension: string, words: readonly string[]): Promise<void> {
    const rpc = await this.#port();
    await rpc.request("ext/run", { extension, words }, COMMAND_TIMEOUT_MS);
  }

  /** Tab after `:{Ex} words…`: the subcommand ids, then the part's own. */
  async complete(
    extension: string,
    words: readonly string[],
  ): Promise<readonly string[]> {
    const rpc = await this.#port();
    return (
      await rpc.request(
        "ext/complete",
        { extension, words },
        COMMAND_TIMEOUT_MS,
      )
    ).candidates;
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
        pageId: page.id,
        event: "action",
        name: event.name,
        item: event.item as unknown as JsonValue,
      });
      return;
    }
    this.#notify({ pageId: page.id, event: event.event });
  }

  #open(page: ExtensionPage): void {
    const rpc = this.#rpc;
    if (rpc === undefined || rpc.closed) return;
    page.starting();
    rpc
      .request(
        "page/open",
        {
          extension: page.extension,
          pageId: page.id,
          placement: this.#options.placement,
        },
        PAGE_OPEN_TIMEOUT_MS,
      )
      .then(
        () => {
          // Shown before the part was there: it hears so now.
          if (page.shown && this.#pages.get(page.id) === page) {
            this.#notify({ pageId: page.id, event: "show" });
          }
        },
        (failure: unknown) => {
          // A port replaced meanwhile opens it again on the new one.
          if (rpc !== this.#rpc || this.#pages.get(page.id) !== page) return;
          page.failed(
            failure instanceof Error ? failure.message : String(failure),
          );
        },
      );
  }

  #notify(
    params:
      | {
          readonly pageId: string;
          readonly event: "action";
          readonly name: string;
          readonly item: JsonValue;
        }
      | { readonly pageId: string; readonly event: "show" | "hide" | "close" },
  ): void {
    const rpc = this.#rpc;
    if (rpc === undefined || rpc.closed) return;
    rpc.notify("page/event", params);
  }

  #port(): Promise<RpcPeer> {
    const rpc = this.#rpc;
    if (rpc !== undefined && !rpc.closed) return Promise.resolve(rpc);
    return new Promise((resolve) => {
      this.#waiting.push(() => {
        resolve(this.#rpc as RpcPeer);
      });
    });
  }
}
