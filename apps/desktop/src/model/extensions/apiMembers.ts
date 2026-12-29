/**
 * The API an extension is written against
 * (`packages/extension-api/devhub.d.ts`, `@devhub/api`) as messages: each
 * member with the capability it needs, and what the broker sends back. A
 * test holds the two together.
 */

import type { Capability } from "../../../../../packages/extension-api/devhub.js";

/** The one extension API this DevHub has (`@devhub/api`'s `apiVersion`). No shims. */
export const EXTENSION_API_VERSION = 5;

/**
 * How a member of `@devhub/api` travels:
 *
 * - `call`: a request to the broker, answered (a `void` member is answered
 *   too, so a refusal is seen);
 * - `notify`: a message to the broker with no answer (`ui.notify`,
 *   `log.*`, a decoration set); a refusal goes to the part's log;
 * - `subscribe`: a request that starts the broker sending the matching
 *   `BROKER_MESSAGES` entry until the `Disposable` ends it;
 * - `register`: a request that makes this part the one the broker sends
 *   the matching `BROKER_MESSAGES` entry to (a command, a link handler);
 * - `local`: answered in the part's own host, no message: a handle made
 *   (`part`, `decorations`), a handler kept (`handle`), or the settings the
 *   host holds (given at activation and with each `settings.didChange`).
 *
 * The wire form of a message is its name and the member's arguments, in
 * order, as JSON (a callback becomes the subscription; a `Uint8Array` is
 * base64; a Workspace's members carry the Workspace's id first, a page's
 * the page's, a list buffer's its own). `ipc/extensionHost.ts` carries a
 * member as `ext/call` or `ext/notify` with its name, and the broker's
 * messages back as `part/event`.
 */
export type ApiMemberKind =
  | "call"
  | "notify"
  | "subscribe"
  | "register"
  | "local";

/**
 * What an argument is: what the call log says of it (`broker/callLog.ts`),
 * and for the lists, what each item is read as (`arguments.ts`).
 */
export type ArgumentKind =
  /** The Workspace the member is of, by its id: the part's own, or any with `workspaces` (`workspaceRefusal`). */
  | "workspace"
  /** A Workspace the part serves, by its id, and no other: its own, or for a `ui` part one it has a page open in. */
  | "served"
  /** An Agent, by its id, of a Workspace the part serves. */
  | "agent"
  /** A file path or an id: logged as it is. */
  | "name"
  /** A URL: its origin alone. */
  | "origin"
  /** An argv: its program alone, and the count. */
  | "program"
  /** Text the person sees anyway (a notification, a question). */
  | "shown"
  /** A list of the API's own items, each read whole: its count alone. */
  | ListKind
  /** Anything else: its type and size. */
  | "size";

/** The lists of the API's own items: `TextEdit`s, `Decoration`s, `Diagnostic`s. */
export type ListKind = "edits" | "decorations" | "diagnostics";

export interface ApiMember {
  readonly kind: ApiMemberKind;
  /** What the broker checks; `null` for what a part may always do with its own extension. */
  readonly capability: Capability | null;
  /** Its arguments in order; one that is not here is a `size`. */
  readonly takes: readonly ArgumentKind[];
  /** Main answers it, given the caller's Workspace and the arguments as they came. */
  readonly byMain: boolean;
  /** It may have no answer: `null` on the wire, `undefined` for the part. */
  readonly maybe: boolean;
}

const m = (
  kind: ApiMemberKind,
  capability: Capability | null,
  takes: readonly ArgumentKind[] = [],
): ApiMember => ({ kind, capability, takes, byMain: false, maybe: false });

const main: typeof m = (...of) => ({ ...m(...of), byMain: true });

const maybe = (member: ApiMember): ApiMember => ({ ...member, maybe: true });

/**
 * Every member of `@devhub/api`, by its path: `ExtensionContext`'s
 * (`ui.notify`), a Workspace's (`workspace.editor.open`, whether reached as
 * `ctx.workspace` or through `workspaces.get`), and each handle's (`page.*`,
 * `part.call`, `decorations.set`, `diagnostics.set`, `listBuffer.*`,
 * `frame.*`). A WASM part kind's imports are exactly these.
 */
export const API_MEMBERS = {
  "workspaces.list": main("call", "workspaces"),
  "workspaces.get": main("call", "workspaces", ["name"]),
  "workspaces.onDidOpen": m("subscribe", "workspaces"),
  part: m("local", null),
  "part.call": m("call", null),
  handle: m("local", null),
  "settings.get": m("local", null),
  "settings.set": m("call", null),
  "settings.onDidChange": m("subscribe", null),
  "storage.get": maybe(main("call", null, ["name"])),
  "storage.set": main("call", null, ["name"]),
  "secrets.get": maybe(m("call", "secrets", ["name"])),
  "secrets.set": m("call", "secrets", ["name"]),
  "commands.register": m("register", null, ["name", "shown"]),
  "layout.pane": m("call", "layout"),
  "pages.onOpen": m("register", "page"),
  "pages.show": main("call", "page", ["workspace"]),
  "frames.serve": m("call", null, ["name"]),
  "agents.beside": maybe(main("call", "ui.read", ["served"])),
  "agents.list": main("call", "ui.read", ["served"]),
  "agents.send": main("call", "agents.send", ["agent"]),
  "agents.onDidChange": m("subscribe", "ui.read"),
  "links.handleFile": m("register", "links"),
  "links.open": main("call", "links.open", ["name"]),
  "ui.notify": main("notify", "ui.notify", ["name", "shown"]),
  "ui.ask": maybe(main("call", "ui.ask", ["shown"])),
  "ui.input": maybe(main("call", "ui.ask", ["shown"])),
  "ui.pick": maybe(main("call", "ui.ask")),
  "ui.active": maybe(m("call", "ui.read")),
  "ui.onDidChangeActive": m("subscribe", "ui.read"),
  "ui.theme": main("call", "ui.read"),
  "ui.onDidChangeTheme": m("subscribe", "ui.read"),
  "clipboard.write": main("call", "clipboard.write"),
  "clipboard.read": main("call", "clipboard.read"),
  "browser.open": main("call", "browser.open", ["origin"]),
  "browser.pickElement": maybe(main("call", "browser.pick", ["served"])),
  "host.readFile": m("call", "host.fs", ["name"]),
  "host.writeFile": m("call", "host.fs", ["name"]),
  "host.exec": m("call", "host.exec", ["program"]),
  "host.fetch": m("call", "host.net", ["origin"]),
  "languages.sendRequest": m("call", "languages", ["name", "name"]),
  "languages.sendNotification": m("notify", "languages", ["name", "name"]),
  "languages.onRequest": m("register", "languages", ["name", "name"]),
  "languages.onNotification": m("subscribe", "languages", ["name", "name"]),
  "languages.middleware": m("register", "languages", ["name"]),
  "languages.resolveLaunch": m("register", "languages", ["name"]),
  "languages.setStatus": m("notify", "languages", ["name"]),
  "languages.ignoreNotifications": m("notify", "languages", ["name"]),
  "log.info": m("notify", null),
  "log.error": m("notify", null),
  "workspace.attachContainer": main("call", "workspaces.attach", ["workspace"]),
  "workspace.storage.get": maybe(main("call", null, ["workspace", "name"])),
  "workspace.storage.set": main("call", null, ["workspace", "name"]),
  "workspace.settings.get": maybe(
    main("call", "settings.read", ["workspace", "name"]),
  ),
  "workspace.settings.set": main("call", "settings.write", [
    "workspace",
    "name",
  ]),
  "workspace.settings.onDidChange": m("subscribe", "settings.read", [
    "workspace",
  ]),
  "workspace.terminal.run": m("call", "terminal", ["workspace", "program"]),
  "workspace.editor.open": m("call", "editor.write", ["workspace", "name"]),
  "workspace.editor.documents": m("call", "editor.read", ["workspace"]),
  "workspace.editor.read": m("call", "editor.read", ["workspace", "name"]),
  "workspace.editor.edit": m("call", "editor.write", [
    "workspace",
    "name",
    "edits",
  ]),
  "workspace.editor.onDidChange": m("subscribe", "editor.read", ["workspace"]),
  "workspace.editor.decorations": m("local", null),
  "workspace.editor.diagnostics": m("local", null),
  "workspace.editor.listBuffer": m("call", "editor.write", [
    "workspace",
    "shown",
  ]),
  "decorations.set": m("notify", "editor.write", [
    "workspace",
    "name",
    "name",
    "decorations",
  ]),
  "diagnostics.set": m("notify", "editor.write", [
    "workspace",
    "name",
    "name",
    "diagnostics",
  ]),
  "listBuffer.append": m("notify", "editor.write", ["name"]),
  "listBuffer.close": m("notify", "editor.write", ["name"]),
  "page.render": m("notify", "page", ["name"]),
  "page.onAction": m("subscribe", "page", ["name"]),
  "page.onDidShow": m("subscribe", "page", ["name"]),
  "page.onDidHide": m("subscribe", "page", ["name"]),
  "page.onDidClose": m("subscribe", "page", ["name"]),
  "page.setBadge": m("notify", "page", ["name", "shown"]),
  "page.setNotices": m("notify", "page", ["name"]),
  "page.reveal": m("notify", "page", ["name"]),
  "page.frame": m("local", null),
  "frame.post": m("notify", "page", ["name", "name"]),
  "frame.onMessage": m("subscribe", "page", ["name", "name"]),
} as const satisfies Readonly<Record<string, ApiMember>>;

export type ApiMemberName = keyof typeof API_MEMBERS;

export function isApiMember(name: string): name is ApiMemberName {
  return Object.hasOwn(API_MEMBERS, name);
}

/** The member a part named, when there is one. */
export function memberNamed(name: string): ApiMember | undefined {
  return isApiMember(name) ? API_MEMBERS[name] : undefined;
}

/**
 * What the broker sends a part: the other direction of the API, each
 * answering a registration or a subscription above (`for`), or the
 * lifecycle. A part kind's exports are exactly these.
 */
export const BROKER_MESSAGES = {
  /** `activate`, with the place, the Workspace's facts and the settings. */
  activate: { for: null },
  deactivate: { for: null },
  /** Another part's `part(role).call`, to a `handle`d method. */
  "part.call": { for: "handle" },
  "settings.didChange": { for: "settings.onDidChange" },
  "workspaces.didOpen": { for: "workspaces.onDidOpen" },
  /** `:{Ex} {id} args…`. */
  "commands.run": { for: "commands.register" },
  /** Tab after `:{Ex} {id}`. */
  "commands.complete": { for: "commands.register" },
  "pages.open": { for: "pages.onOpen" },
  "page.action": { for: "page.onAction" },
  "page.show": { for: "page.onDidShow" },
  "page.hide": { for: "page.onDidHide" },
  "page.close": { for: "page.onDidClose" },
  "frame.message": { for: "frame.onMessage" },
  /** A resource of a served directory, asked for by a frame. */
  "frames.read": { for: "frames.serve" },
  "agents.didChange": { for: "agents.onDidChange" },
  "links.file": { for: "links.handleFile" },
  "ui.didChangeActive": { for: "ui.onDidChangeActive" },
  "ui.didChangeTheme": { for: "ui.onDidChangeTheme" },
  "languages.notification": { for: "languages.onNotification" },
  /** The server's request, to `onRequest`: its answer. */
  "languages.serverRequest": { for: "languages.onRequest" },
  /** DevHub's message to the server, to `middleware`'s `send`: the params to send. */
  "languages.send": { for: "languages.middleware" },
  /** What came from the server, to `middleware`'s `receive`: what DevHub reads. */
  "languages.receive": { for: "languages.middleware" },
  /** Before its server starts: the launch, to `resolveLaunch`'s hook: the launch to use. */
  "languages.launch": { for: "languages.resolveLaunch" },
  "workspace.settings.didChange": { for: "workspace.settings.onDidChange" },
  "editor.didChange": { for: "workspace.editor.onDidChange" },
} as const satisfies Readonly<
  Record<string, { readonly for: ApiMemberName | null }>
>;

/** The messages that answer `member`. */
export function messagesFor(member: ApiMemberName): readonly string[] {
  return Object.entries(BROKER_MESSAGES)
    .filter(([, message]) => message.for === member)
    .map(([name]) => name);
}
