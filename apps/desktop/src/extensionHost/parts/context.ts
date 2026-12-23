/**
 * A part's `ExtensionContext` (`@devhub/api`), built over a transport to
 * the broker: every member is a message (`API_MEMBERS`), and what the
 * broker sends back (`BROKER_MESSAGES`) reaches the part's callbacks by
 * their subscription.
 *
 * Pure (no `node:`): a `machine` or `toolchain` part's process uses it over
 * Node IPC (`runner.ts`), and a `ui` part's Worker over its port.
 *
 * The wire form is `API_MEMBERS`' (`model/extensions/apiMembers.ts`): a member's
 * arguments in order, as JSON; a Workspace's members carry the Workspace's
 * id first, a page's the page's, a list buffer's its own; a `Uint8Array` is
 * base64; a callback is the subscription. An answer of `null` is
 * `undefined` for the members whose result may be absent.
 */

import { failureText } from "../../model/failure.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type {
  ActionItem,
  Disposable,
  Editor,
  ExtensionContext,
  FrameHandle,
  Json,
  Page,
  PageNode,
  PageNotice,
  PartRole,
  PickedElement,
  RevealTarget,
  ServerLaunch,
  Workspace,
  WorkspaceInfo,
} from "../../../../../packages/extension-api/devhub.js";
import type { PartInit } from "../../ipc/extensionBroker.js";
import { RPC_ERRORS, RpcError } from "../../ipc/extensionHost.js";
import { BROKER_MESSAGES } from "../../model/extensions/apiMembers.js";
import { isCapability } from "../../model/extensions/capabilities.js";
import type { PartSettingsWire } from "../../model/extensions/extensionSettings.js";
import { PermissionError } from "./api.js";

/** How a part's context reaches the broker. */
export interface PartTransport {
  call(
    member: string,
    args: readonly JsonValue[],
    subscription?: string,
  ): Promise<JsonValue>;
  notify(member: string, args: readonly JsonValue[]): void;
  unsubscribe(subscription: string): void;
  callPart(
    to: PartRole,
    method: string,
    args: readonly JsonValue[],
    workspace?: string,
  ): Promise<JsonValue>;
}

/**
 * How a part reads a file of a directory it served (`frames.serve`):
 * a process part's own `readConfined` under its permissions, base64. A
 * `ui` part has none (it serves nothing).
 */
export type ServedReader = (directory: string, path: string) => Promise<string>;

/** The members whose answer may be absent: `null` on the wire. */
const MAYBE_ABSENT = new Set([
  "storage.get",
  "workspace.storage.get",
  "workspace.settings.get",
  "secrets.get",
  "ui.ask",
  "ui.input",
  "ui.pick",
  "ui.active",
  "agents.beside",
]);

type Callback = (...args: never[]) => unknown;

/** A refusal from the broker, as the part sees it. */
export function partError(failure: unknown): unknown {
  if (failure instanceof RpcError && failure.code === RPC_ERRORS.permission) {
    const data = failure.data as
      | { capability?: unknown; hostsLine?: unknown }
      | undefined;
    const capability =
      typeof data?.capability === "string" && isCapability(data.capability)
        ? data.capability
        : undefined;
    if (capability !== undefined) {
      return new PermissionError(
        failure.message,
        capability,
        typeof data?.hostsLine === "string" ? data.hostsLine : undefined,
      );
    }
  }
  return failure;
}

/** JSON on the wire: `undefined` in a list is `null`, a trailing one goes. */
function wire(args: readonly unknown[]): JsonValue[] {
  const list = [...args];
  while (list.length > 0 && list[list.length - 1] === undefined) list.pop();
  return list.map((value) =>
    value === undefined ? null : (value as JsonValue),
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** The `BROKER_MESSAGES` that answer a member. */
function messagesFor(member: string): string[] {
  return Object.entries(BROKER_MESSAGES)
    .filter(([, entry]) => entry.for === member)
    .map(([message]) => message);
}

export class PartContext {
  readonly ctx: ExtensionContext;
  readonly #transport: PartTransport;
  readonly #handlers = new Map<
    string,
    (...args: Json[]) => Json | void | Promise<Json | void>
  >();
  readonly #subscriptions = new Map<string, Map<string, Callback>>();
  #settings: PartSettingsWire;
  #next = 1;
  /** `frames.serve` per directory: serving again answers the first. */
  readonly #served = new Map<string, Promise<never>>();

  readonly #readServed: ServedReader | undefined;

  constructor(
    init: PartInit,
    transport: PartTransport,
    readServed?: ServedReader,
  ) {
    this.#transport = transport;
    this.#readServed = readServed;
    this.#settings = init.settings;
    this.ctx = this.#build(init);
  }

  /** Another part's `part(role).call(method, …)`. */
  async callHandler(
    method: string,
    args: readonly JsonValue[],
  ): Promise<JsonValue> {
    const handler = this.#handlers.get(method);
    if (handler === undefined) {
      throw new Error(`no handler for "${method}": the part never handled it`);
    }
    const result = await handler(...(args as Json[]));
    return (result ?? null) as JsonValue;
  }

  /** A `BROKER_MESSAGES` entry for one of the part's subscriptions. */
  async event(
    message: string,
    subscription: string,
    args: readonly JsonValue[],
  ): Promise<JsonValue> {
    const listeners = this.#subscriptions.get(subscription);
    const listener = listeners?.get(message);
    if (listener === undefined) {
      throw new Error(
        `${message} for subscription ${subscription}, which this part does not hold`,
      );
    }
    if (message === "settings.didChange") {
      this.#settings = args[0] as unknown as PartSettingsWire;
    }
    const result = await (listener as (...a: unknown[]) => unknown)(
      ...this.#eventArgs(message, args),
    );
    return (result ?? null) as JsonValue;
  }

  // --- the members ----------------------------------------------------------

  async #call(member: string, args: readonly unknown[]): Promise<JsonValue> {
    try {
      return await this.#transport.call(member, wire(args));
    } catch (failure: unknown) {
      throw partError(failure);
    }
  }

  async #maybe<T>(member: string, args: readonly unknown[]): Promise<T> {
    const result = await this.#call(member, args);
    return (result === null && MAYBE_ABSENT.has(member)
      ? undefined
      : result) as unknown as T;
  }

  #notify(member: string, args: readonly unknown[]): void {
    this.#transport.notify(member, wire(args));
  }

  /**
   * A `subscribe` or `register` member: its callbacks kept by a new id;
   * a refusal goes to the part's log, since a `Disposable` is returned at
   * once.
   */
  #subscribe(
    member: string,
    args: readonly unknown[],
    callbacks: Callback | readonly (Callback | undefined)[],
  ): Disposable {
    const id = `s${String(this.#next++)}`;
    const messages = messagesFor(member);
    const list = typeof callbacks === "function" ? [callbacks] : callbacks;
    const listeners = new Map<string, Callback>();
    messages.forEach((message, index) => {
      const callback = list[index];
      if (callback !== undefined) listeners.set(message, callback);
    });
    this.#subscriptions.set(id, listeners);
    this.#transport.call(member, wire(args), id).catch((failure: unknown) => {
      this.#subscriptions.delete(id);
      const error = partError(failure);
      this.#notify("log.error", [
        `${member} was refused: ${failureText(error)}`,
      ]);
    });
    return {
      dispose: () => {
        if (this.#subscriptions.delete(id)) this.#transport.unsubscribe(id);
      },
    };
  }

  #eventArgs(message: string, args: readonly JsonValue[]): unknown[] {
    if (message === "pages.open") {
      const [pageId, workspace] = args as [string, WorkspaceInfo];
      return [this.#page(pageId), workspace];
    }
    if (message === "settings.didChange") return [];
    // No current window arrives as `null` and is `undefined` for the part.
    if (message === "ui.didChangeActive") return [args[0] ?? undefined];
    return [...args];
  }

  #page(id: string): Page {
    return {
      render: (regions: readonly PageNode[]) =>
        this.#notify("page.render", [id, regions]),
      onAction: (fn: (name: string, item: ActionItem) => void) =>
        this.#subscribe("page.onAction", [id], fn),
      onDidShow: (fn: () => void) =>
        this.#subscribe("page.onDidShow", [id], fn),
      onDidHide: (fn: () => void) =>
        this.#subscribe("page.onDidHide", [id], fn),
      onDidClose: (fn: () => void) =>
        this.#subscribe("page.onDidClose", [id], fn),
      setBadge: (badge: number | string | undefined) =>
        this.#notify("page.setBadge", [id, badge ?? null]),
      setNotices: (notices: readonly PageNotice[]) =>
        this.#notify("page.setNotices", [id, notices]),
      reveal: (target?: RevealTarget) =>
        this.#notify("page.reveal", [id, target]),
      frame: (frame: string): FrameHandle => ({
        post: (message: Json) =>
          this.#notify("frame.post", [id, frame, message]),
        onMessage: (fn: (message: Json) => void) =>
          this.#subscribe("frame.onMessage", [id, frame], fn),
      }),
    };
  }

  #workspace(info: WorkspaceInfo): Workspace {
    const id = info.id;
    const editor: Editor = {
      open: async (file, options) => {
        await this.#call("workspace.editor.open", [id, file, options]);
      },
      documents: async () =>
        (await this.#call("workspace.editor.documents", [id])) as never,
      read: async (file) =>
        (await this.#call("workspace.editor.read", [id, file])) as never,
      edit: async (file, edits, at) => {
        await this.#call("workspace.editor.edit", [id, file, edits, at]);
      },
      onDidChange: (fn) =>
        this.#subscribe("workspace.editor.onDidChange", [id], fn),
      decorations: (namespace) => ({
        set: (file, items) =>
          this.#notify("decorations.set", [id, namespace, file, items]),
      }),
      diagnostics: (source) => ({
        set: (file, items) =>
          this.#notify("diagnostics.set", [id, source, file, items]),
      }),
      listBuffer: async (title, text, options) => {
        const buffer = (await this.#call("workspace.editor.listBuffer", [
          id,
          title,
          text,
          options,
        ])) as string;
        return {
          append: (more: string) =>
            this.#notify("listBuffer.append", [buffer, more]),
          close: () => this.#notify("listBuffer.close", [buffer]),
        };
      },
    };
    return {
      info,
      editor,
      storage: {
        get: (key) => this.#maybe("workspace.storage.get", [id, key]),
        set: async (key, value) => {
          await this.#call("workspace.storage.set", [id, key, value]);
        },
      },
      settings: {
        get: (section) => this.#maybe("workspace.settings.get", [id, section]),
        set: async (key, value) => {
          // Removal is the value left out: `null` is a value, which TOML refuses.
          await this.#call(
            "workspace.settings.set",
            value === undefined ? [id, key] : [id, key, value],
          );
        },
        onDidChange: (fn) =>
          this.#subscribe("workspace.settings.onDidChange", [id], fn),
      },
      terminal: {
        run: async (argv, options) => {
          await this.#call("workspace.terminal.run", [id, argv, options]);
        },
      },
      attachContainer: async (ref) => {
        await this.#call("workspace.attachContainer", [id, ref]);
      },
    };
  }

  /** One `frames.serve` call: a subscription the broker asks for each file. */
  async #serve(directory: string): Promise<never> {
    const id = `s${String(this.#next++)}`;
    this.#subscriptions.set(
      id,
      new Map<string, Callback>([
        [
          "frames.read",
          ((path: string) => {
            if (this.#readServed === undefined) {
              throw new Error("this part cannot read files to serve");
            }
            return this.#readServed(directory, path);
          }) as Callback,
        ],
      ]),
    );
    try {
      return (await this.#transport.call(
        "frames.serve",
        wire([directory]),
        id,
      )) as never;
    } catch (failure: unknown) {
      this.#subscriptions.delete(id);
      throw partError(failure);
    }
  }

  #build(init: PartInit): ExtensionContext {
    const workspace =
      init.workspace === undefined
        ? undefined
        : this.#workspace({ ...init.workspace });
    return {
      extension: {
        name: init.extension.name,
        version: init.extension.version,
        directory: init.extension.directory,
      },
      place: {
        role: init.role,
        ...(init.root === undefined ? {} : { root: init.root }),
      },
      ...(workspace === undefined ? {} : { workspace }),
      workspaces: {
        list: async () => (await this.#call("workspaces.list", [])) as never,
        get: async (id) =>
          this.#workspace(
            (await this.#call("workspaces.get", [
              id,
            ])) as unknown as WorkspaceInfo,
          ),
        onDidOpen: (fn) => this.#subscribe("workspaces.onDidOpen", [], fn),
      },
      part: (role, options) => ({
        call: async (method: string, ...args: Json[]) => {
          try {
            return (await this.#transport.callPart(
              role,
              method,
              wire(args),
              options?.workspace,
            )) as never;
          } catch (failure: unknown) {
            throw partError(failure);
          }
        },
      }),
      handle: (method, fn) => {
        this.#handlers.set(method, fn);
        return {
          dispose: () => {
            if (this.#handlers.get(method) === fn)
              this.#handlers.delete(method);
          },
        };
      },
      settings: {
        // The language's value when it has one, else the global one: the
        // one resolver's order, its buffer scope the page's alone.
        get: <T extends Json>(
          name: string,
          at?: { readonly languageId: string },
        ): T => {
          const { global, languages } = this.#settings;
          if (!Object.hasOwn(global, name)) {
            throw new Error(
              `"${name}" is not a setting of ${init.extension.name}: its manifest declares ${Object.keys(global).join(", ") || "none"}`,
            );
          }
          const language =
            at === undefined ? undefined : languages[at.languageId];
          return (
            language !== undefined && Object.hasOwn(language, name)
              ? language[name]
              : global[name]
          ) as T;
        },
        set: async (name, value, at) => {
          await this.#call("settings.set", [
            name,
            value ?? null,
            at === undefined
              ? null
              : "file" in at
                ? { file: at.file }
                : { languageId: at.languageId },
          ]);
        },
        onDidChange: (fn) => this.#subscribe("settings.onDidChange", [], fn),
      },
      storage: {
        get: (key) => this.#maybe("storage.get", [key]),
        set: async (key, value) => {
          await this.#call("storage.set", [key, value]);
        },
      },
      secrets: {
        get: (slot) => this.#maybe("secrets.get", [slot]),
        set: async (slot, value) => {
          await this.#call("secrets.set", [slot, value]);
        },
      },
      commands: {
        // The title goes with the id: the command line lists both.
        register: (id, run, options) =>
          this.#subscribe(
            "commands.register",
            options?.title === undefined ? [id] : [id, options.title],
            [
              run,
              options?.complete === undefined
                ? undefined
                : (args: readonly string[]) => options.complete?.(args),
            ],
          ),
      },
      pages: {
        onOpen: (fn) => this.#subscribe("pages.onOpen", [], fn),
        show: async (workspace) => {
          await this.#call("pages.show", [workspace]);
        },
      },
      frames: {
        // A call that holds a subscription: the broker asks it for each
        // file a frame wants (`frames.read`).
        serve: (directory) => {
          // Idempotent per directory: a page opened again serves the same.
          const held = this.#served.get(directory);
          if (held !== undefined) return held;
          const serving = this.#serve(directory);
          this.#served.set(directory, serving);
          serving.catch(() => this.#served.delete(directory));
          return serving;
        },
      },
      agents: {
        beside: (id) => this.#maybe("agents.beside", [id]),
        list: async (id) => (await this.#call("agents.list", [id])) as never,
        send: async (agent, text) => {
          await this.#call("agents.send", [agent, text]);
        },
        onDidChange: (fn) => this.#subscribe("agents.onDidChange", [], fn),
      },
      links: {
        handleFile: (fn) => this.#subscribe("links.handleFile", [], fn),
        open: async (url) => {
          await this.#call("links.open", [url]);
        },
      },
      ui: {
        notify: (kind, text) => this.#notify("ui.notify", [kind, text]),
        ask: (question, answers) => this.#maybe("ui.ask", [question, answers]),
        input: (prompt, initial) => this.#maybe("ui.input", [prompt, initial]),
        pick: (items) => this.#maybe("ui.pick", [items]),
        active: () => this.#maybe("ui.active", []),
        onDidChangeActive: (fn) =>
          this.#subscribe("ui.onDidChangeActive", [], fn),
        theme: async () => (await this.#call("ui.theme", [])) as never,
        onDidChangeTheme: (fn) =>
          this.#subscribe("ui.onDidChangeTheme", [], fn),
      },
      layout: {
        pane: async (words) =>
          (await this.#call("layout.pane", [[...words]])) as {
            readonly message: string;
            readonly data: Json;
          },
      },
      clipboard: {
        write: async (text) => {
          await this.#call("clipboard.write", [text]);
        },
        read: async () => (await this.#call("clipboard.read", [])) as string,
      },
      browser: {
        open: async (url) => {
          await this.#call("browser.open", [url]);
        },
        pickElement: async (workspace) =>
          ((await this.#call("browser.pickElement", [workspace])) ??
            undefined) as PickedElement | undefined,
      },
      host: {
        readFile: async (path) =>
          fromBase64((await this.#call("host.readFile", [path])) as string),
        writeFile: async (path, bytes) => {
          await this.#call("host.writeFile", [path, toBase64(bytes)]);
        },
        exec: async (argv) => (await this.#call("host.exec", [argv])) as never,
        fetch: async (url, request) =>
          (await this.#call("host.fetch", [url, request])) as never,
      },
      languages: {
        sendRequest: async (server, method, params) =>
          (await this.#call("languages.sendRequest", [
            server,
            method,
            params,
          ])) as never,
        sendNotification: (server, method, params) =>
          this.#notify("languages.sendNotification", [server, method, params]),
        onRequest: (server, method, fn) =>
          this.#subscribe("languages.onRequest", [server, method], fn),
        onNotification: (server, method, fn) =>
          this.#subscribe("languages.onNotification", [server, method], fn),
        resolveLaunch: (server, fn) =>
          this.#subscribe(
            "languages.resolveLaunch",
            [server],
            async (launch: ServerLaunch) => (await fn(launch)) ?? null,
          ),
        setStatus: (server, status) => {
          this.#notify("languages.setStatus", [server, status ?? null]);
        },
        ignoreNotifications: (server, methods) => {
          this.#notify("languages.ignoreNotifications", [
            server,
            { ...methods },
          ]);
        },
        middleware: (server, methods, hooks) => {
          // `undefined` from a hook leaves the value as it was.
          const hook = (
            fn: ((method: string, value: Json) => unknown) | undefined,
          ) =>
            fn === undefined
              ? undefined
              : async (method: string, value: Json) => {
                  const out = await fn(method, value);
                  return out === undefined ? value : out;
                };
          return this.#subscribe(
            "languages.middleware",
            [
              server,
              [...methods],
              [
                ...(hooks.send ? ["send"] : []),
                ...(hooks.receive ? ["receive"] : []),
              ],
            ],
            [hook(hooks.send?.bind(hooks)), hook(hooks.receive?.bind(hooks))],
          );
        },
      },
      log: {
        info: (text) => this.#notify("log.info", [text]),
        error: (text) => this.#notify("log.error", [text]),
      },
    };
  }
}
