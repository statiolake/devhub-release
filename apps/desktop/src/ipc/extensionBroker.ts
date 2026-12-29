/**
 * Parts and the broker on the one RPC (`docs/extensions.md`, "The
 * broker", "Activation and processes"): the messages of `part/*` and
 * `ext/*`, between a part, its host, the broker in the UI host, main and
 * the Editor page. `RpcMethods` and `RpcNotifications`
 * (`extensionHost.ts`) extend the two tables here.
 *
 * Who sends what:
 *
 * - **main → the UI host** (control port): `broker/configure`, the
 *   extensions that may run and what each was approved and granted.
 * - **the UI host → main** (control port): `ext/deliver` (the extension's
 *   directory on a Workspace's place), `part/runUi` (start a `ui` part in
 *   the runner).
 * - **main → the broker** (control port): `ext/info` (an extension's parts
 *   and their states, for Settings ▸ Extensions) and `broker/retry` (a
 *   part down past the restart rule, started afresh).
 * - **the broker → a host or a `ui` part**: `part/start`, `part/stop`,
 *   `part/call` (another part's call, to a `handle`d method) and
 *   `part/event` (a `BROKER_MESSAGES` entry for a subscription).
 * - **a host or a `ui` part → the broker**: `ext/call`, `ext/notify`,
 *   `ext/unsubscribe` (a part's calls into DevHub), `part/call` (to another
 *   part) and `part/exited` (a part's process ended on its own).
 * - **the Editor page → the broker**: `ext/activate` (an activation
 *   event), `ext/info` and `ext/log` (the command line's info and log rows).
 * - **a page's surface (the Editor page, a Workspace's page host) ↔ the
 *   broker**: `page/open` and `page/event` from the surface,
 *   `page/render`, `page/badge` and `page/reveal` to it; the broker asks
 *   main for a Workspace's facts with `ext/workspace`. A page's web frames
 *  : `frame/read` (a file) and `frame/message` from the surface,
 *   `frame/post` to it.
 * - **the broker ↔ the Editor page**: a Workspace's `editor` —
 *   `editor/documents`, `editor/read`, `editor/edit`, `editor/listBuffer`,
 *   `editor/listAppend`, `editor/listClose` asked, `editor/decorations` and
 *   `editor/diagnostics` told, `editor/changed` from the page; the broker
 *   asks main which files a part reaches, and their names, with `ext/files`.
 *
 * A host speaks to a part's own process with the same messages, over Node
 * IPC (`part/activate`, `part/deactivate` beside them). The `extension`
 * and `role` a host or a part puts in a message are claims: the broker
 * believes a host only about the parts it started on that host's port, and
 * a `ui` part's port is its identity.
 *
 * Pure, with type-only imports, like `extensionHost.ts`.
 */

import type { WorkspaceId } from "../model/ids.js";
import type { StoredList, ListDrawn } from "../model/editorSessionFile.js";
import type { ProgramEnded } from "../model/endedWords.js";
import type { ApprovedCapabilities } from "../model/extensions/capabilities.js";
import type {
	ActiveEditor,
	Capability,
	CommandContext,
	Decoration,
	Diagnostic,
	DocumentInfo,
	PageNotice,
	PartRole,
	ServerLaunch,
	TextEdit,
	WorkspaceInfo,
	FrameSource,
	ServerLaunchOverride,
	ExtensionContext,
} from "../../../../packages/extension-api/devhub.js";
import type { JsonValue } from "../model/jsonValue.js";
import type { WorkspaceSide } from "../model/workspaceFile.js";
import type { LayerValues } from "../model/settingLayers.js";
import type { PartSettingsWire } from "../model/extensions/extensionSettings.js";
import type {
	ActivationEvent,
	ExtensionManifest,
	NodeFlags,
} from "../model/extensions/manifest.js";
import type { ExtensionCommandWire } from "./extensionCommands.js";
import type { LspServerStatus } from "./extensionHost.js";
import { HOUR_MS } from "../model/clock.js";

/**
 * Where a Workspace's host runs, told with its port (`UiHostConnect`): the
 * broker's only source for whether a part there is local or remote.
 */
export interface HostPlaceWire {
	readonly machine: WorkspaceInfo["machine"];
	/** The host runs in the Workspace's container (a toolchain host). */
	readonly container: boolean;
}

/** One extension the broker may run, as main has it installed. */
export interface BrokerExtension {
	/** `owner/repo`: the extension's key in every message. */
	readonly repository: string;
	readonly manifest: ExtensionManifest;
	/** The version's tag. */
	readonly tag: string;
	/**
	 * What the person allowed this version, by role (`lock.json`): an
	 * extension not allowed is not configured at all (Settings ▸
	 * Extensions' Allow).
	 */
	readonly approved: ApprovedCapabilities;
	/** `[extensions."o/r".hosts]`, as `[hostKey, capabilities]`. */
	readonly grants: readonly (readonly [string, readonly Capability[]])[];
	/** Its unpacked directory on this Mac (a `ui` part runs from it). */
	readonly directory: string;
	/** `secrets = { slot = "devhub://<namespace>/<name>" }`: each slot's secret reference (references, never values). */
	readonly secrets: Readonly<Record<string, string>>;
}

export interface BrokerConfig {
	readonly extensions: readonly BrokerExtension[];
}

/** The extension of `repository` among those that may run; undefined: none is. */
export const extensionOf = (
	config: BrokerConfig,
	repository: string,
): BrokerExtension | undefined =>
	config.extensions.find((one) => one.repository === repository);

/** A part's own facts, given to its `activate` (`ExtensionContext`'s). */
export interface PartInit {
	readonly extension: Pick<
		ExtensionContext["extension"],
		"name" | "version" | "directory"
	> & { readonly repository: string };
	readonly role: PartRole;
	/** The part's bundled file, absolute in its place. */
	readonly main: string;
	/** The Workspace's folder in the part's place; absent for a `ui` part. */
	readonly root?: string;
	/** The Workspace a `machine` or `toolchain` part serves. */
	readonly workspace?: OpenWorkspace;
	/** Its settings in effect (`extensionPartSettings`). */
	readonly settings: PartSettingsWire;
}

/** The broker to a host: start a part's process and activate it. */
export interface PartStartParams {
	readonly init: PartInit;
	/** Its seat belt (`machine` and `toolchain` parts). */
	readonly node: NodeFlags;
}

/** A part, by its extension and role. */
export interface PartAddress {
	readonly extension: string;
	readonly role: PartRole;
}

/** One word for a part, to keep it by. */
export const partKey = ({ extension, role }: PartAddress): string =>
	`${extension}\u0000${role}`;

/** One part's call to another's `handle`d method. */
export interface PartCallParams {
	readonly extension: string;
	readonly from: PartRole;
	readonly to: PartRole;
	readonly method: string;
	readonly args: readonly JsonValue[];
	/** The Workspace whose part a `ui` part reaches, as it named it (`part(role, { workspace })`). */
	readonly workspace?: string;
}

/** A part's call into DevHub: an `API_MEMBERS` member and its arguments. */
export interface ExtCallParams extends PartAddress {
	readonly member: string;
	readonly args: readonly JsonValue[];
	/**
	 * A `subscribe` or `register` member: the id the part's callbacks are
	 * known by, in the `part/event`s the broker sends for it.
	 */
	readonly subscription?: string;
}

/** An extension's list buffer to make (`editor.listBuffer`); `id` is the broker's. */
export interface NewListBuffer
	extends Pick<StoredList, "title" | "text">,
		ListDrawn {
	readonly id: string;
}

/** A `BROKER_MESSAGES` entry, to a part's subscription. */
export interface PartEventParams extends PartAddress {
	/** A key of `BROKER_MESSAGES`. */
	readonly message: string;
	readonly subscription: string;
	readonly args: readonly JsonValue[];
}

export interface PartExitedParams extends PartAddress, ProgramEnded {
	/** Its last lines of stderr. */
	readonly stderr: string;
}

/** The command line's info row (`ext/info`). */
export interface ExtensionInfoWire {
	readonly repository: string;
	readonly name: string;
	readonly title: string;
	readonly version: string;
	readonly tag: string;
	/** Its page's title. */
	readonly page: { readonly title: string } | null;
	readonly parts: readonly {
		readonly role: PartRole;
		readonly capabilities: readonly Capability[];
		readonly approved: readonly Capability[] | null;
		readonly node: NodeFlags | null;
		/** Each instance: where it runs and its state. */
		readonly instances: readonly {
			readonly workspace: WorkspaceId | null;
			readonly place: string;
			readonly state: PartStateWire;
			readonly message?: string;
		}[];
	}[];
	readonly grants: readonly (readonly [string, readonly Capability[]])[];
}

/** A command a part registers (`commands.register`): its id, and what it says it does. */
export interface RegisteredCommandWire {
	readonly id: string;
	readonly title?: string;
}

/** An Editor extension's ex command, as the Editor page defines it (`EditorStartWire.commands`). */
export type EditorCommandWire = Required<
	Pick<ExtensionCommandWire, "repository" | "name" | "ex">
>;

// ---- pages -------------------------------------------------------------------------

/** The Editor page's current window (`ui.active`), the machine's paths. */
export interface ActiveEditorWire
	extends Omit<ActiveEditor, "workspace" | "settings"> {
	/**
	 * Every extension's setting in effect for this document, by key
	 * (`<name>.<setting>`): its value and where it comes from, in `:set`'s
	 * words (`this buffer`, `markdown, editor-settings.toml`). The broker
	 * gives each extension its own, by name (`ActiveEditor.settings`).
	 */
	readonly settings: ActiveEditor["settings"];
}

/** A file as a part reaches it: its name in the place asked for, or why it is `beyond` the part's reach. */
export type PartFile = { readonly file: string } | { readonly beyond: string };

/** What a `pane` line would do, as far as who may run it goes (`main/extensions/paneLine.ts`). */
export interface PaneLineWire {
	/** The Workspace it names, as it is written there; `null`: none. */
	readonly workspace: string | null;
	/** It is about the whole window: the questions waiting in it. */
	readonly wholeWindow: boolean;
	/** What its new pane starts, `program` `null` for an Agent; `null`: nothing. */
	readonly starts: { readonly program: string | null } | null;
}

/** An open Workspace's facts, as the extension API has them, by DevHub's own id. */
export interface OpenWorkspace extends WorkspaceInfo {
	readonly id: WorkspaceId;
}

/** One part in one place. */
export interface PlacedPart {
	readonly repository: string;
	readonly role: PartRole;
	/** The Workspace it serves; `null` for a `ui` part. */
	readonly workspace: WorkspaceId | null;
}

/**
 * A member main answers (`ext/service`): the clipboard, the
 * browser, a Workspace's terminal, notifications and questions, secrets,
 * storage, Agents. `args` are the member's as a part sent them, a Workspace member's first one the id
 * (`page.reveal`'s too: the one its page is open in).
 */
export interface MainServiceParams extends PlacedPart {
	/**
	 * The Workspaces the caller serves: a host part's own; a `ui` part's,
	 * those it has a page open in. What acts on an Agent or a page of a
	 * Workspace goes by it (`API_MEMBERS`' `served` and `agent`).
	 */
	readonly reach: readonly WorkspaceId[];
	/** An `API_MEMBERS` path. */
	readonly member: string;
	readonly args: readonly JsonValue[];
}

/**
 * `workspace.terminal.run`'s arguments as the broker has read them. `in`: the
 * Workspace's machine, its toolchain (the machine when it has no container),
 * or its container and nowhere else.
 */
export type TerminalRunArgs = readonly [
	workspace: WorkspaceId,
	argv: readonly string[],
	options: {
		readonly in: WorkspaceSide | "container";
		readonly title?: string;
	},
];

/**
 * A surface opens an extension's page (`page/open`): the broker starts its
 * `ui` part (a long wait) and sends it `pages.open`.
 * `surfacePage` is the surface's, unique in it; the broker keys the page by its
 * port and this id.
 */
export interface PageOpenParams {
	readonly extension: string;
	readonly surfacePage: string;
}

/** Whose message the parts' `middleware` is given: DevHub's (`send`), or the server's (`receive`). */
export type HookWay = "send" | "receive";

/** What happened on a page, from its surface (`page/event`). */
export type PageEventParams =
	| {
			readonly surfacePage: string;
			readonly event: "action";
			readonly name: string;
			readonly item: JsonValue;
	  }
	| { readonly surfacePage: string; readonly event: "show" | "hide" | "close" };

/** The page's tree, to its surface (`page/render`); `regions` are `PageNode`s. */
export interface PageRenderParams {
	readonly surfacePage: string;
	readonly regions: readonly JsonValue[];
}

/** The page's badge (`page/badge`); `null` clears it. */
export interface PageBadgeParams {
	readonly surfacePage: string;
	readonly badge: number | string | null;
}

/** The page's whole set of notices (`page/notices`); `[]` resolves them. */
export interface PageNoticesParams {
	readonly surfacePage: string;
	readonly notices: readonly PageNotice[];
}

/**
 * The page's part failed as it was told of the page, before it drew it
 * (`page/failed`): why. `refused`: the message is a sentence of DevHub's; else
 * it is the program's.
 */
export interface PageFailedParams {
	readonly surfacePage: string;
	readonly message: string;
	readonly refused: boolean;
}

/** Move the page's focus (`page/reveal`), which main has shown; `target` is a `RevealTarget`, or null. */
export interface PageRevealParams {
	readonly surfacePage: string;
	readonly target: JsonValue;
}

/**
 * A file of a page's frame (`frame/read`): `path` is under the source's
 * directory (the extension's own `page/`, or the one a part served, by the
 * broker's id); the answer is the bytes, base64.
 */
export interface FrameReadParams {
	readonly surfacePage: string;
	readonly source: FrameSource;
	readonly path: string;
}

/** A frame's message (`devhub.post` there; `frame/message`), or one to it (`frame.post`; `frame/post`). */
export interface FrameMessageParams {
	readonly surfacePage: string;
	/** The `frame` node's id. */
	readonly frame: string;
	readonly message: JsonValue;
}

/**
 * The broker to the Editor page: an extension's decorations or diagnostics
 * of a file replace what it had there under `name` (a namespace, a source);
 * `[]` clears.
 */
export interface EditorMarksParams<T> {
	readonly extension: string;
	readonly name: string;
	readonly file: string;
	readonly items: readonly T[];
}

/**
 * A part instance: `starting` (asked for, `activate` not done), `running`,
 * `stopped` (deactivated, its host gone), `crashed` (died, restarting
 * under the rule; or its `activate` threw, and the next event starts it
 * afresh), `down` (died more often than the rule allows). An instance with
 * no host there to start in is not kept.
 */
export type PartStateWire =
	| "starting"
	| "running"
	| "stopped"
	| "crashed"
	| "down";

/**
 * A part's message to or from one of its own servers (
 * `languages`), between the broker and the host that runs both: the
 * server by its manifest `id`, of `extension`'s part there.
 */
export interface LspPartMessage {
	readonly extension: string;
	readonly server: string;
	readonly method: string;
	readonly params: JsonValue;
}

/** The messages no part's `middleware` sees: the lifecycle's. */
export const LSP_UNHOOKED: ReadonlySet<string> = new Set([
	"initialize",
	"initialized",
	"shutdown",
	"exit",
	"$/cancelRequest",
]);

/**
 * What the parts of `extension` hear, answer and hook of `server`, by
 * method: the broker's whole set, sent each time it changes.
 */
export interface LspPartHooks {
	readonly extension: string;
	readonly server: string;
	readonly notifications: readonly string[];
	readonly requests: readonly string[];
	readonly send: readonly string[];
	readonly receive: readonly string[];
	/** What its part says of it (`languages.setStatus`); `null` nothing. */
	readonly status: LspServerStatus | null;
	/**
	 * The notifications its parts deliberately do not hear, each with why
	 * (`languages.ignoreNotifications`): heard, so no anomaly.
	 */
	readonly ignored: { readonly [method: string]: string };
}

/**
 * How long a part that is stopped has for its `deactivate`: then its process
 * is killed, or a `ui` part's Worker terminated, whatever it is at.
 */
export const DEACTIVATE_MS = 5_000;

/** Whose names a part's files are told in: the machine's, or the part's own place's. */
export type FilesSide = "machine" | "place";

/** How long a part's calls wait, either way: on a person (`ui.ask`) or a long build. */
export const PART_CALL_TIMEOUT_MS = HOUR_MS;

/**
 * The broker's requests, by method. `part/call` goes both ways: a host
 * asks the broker for another part, and the broker asks the target's host.
 */
export interface BrokerMethods {
	/** Main: the parts of `repository` that are down or did not activate are let go, to start afresh at their next event. */
	"broker/retry": {
		readonly params: { readonly repository: string };
		readonly result: null;
	};
	/**
	 * The broker asks main for the host of a part it is to start, where none
	 * has joined it: answered once that host is up, or with why it is not
	 * coming (`down`, in the person's words).
	 */
	"ext/host": {
		readonly params: {
			readonly workspace: WorkspaceId;
			readonly role: PartRole;
		};
		readonly result: { readonly down: string | null };
	};
	"ext/deliver": {
		readonly params: Omit<PlacedPart, "workspace"> & {
			readonly workspace: WorkspaceId;
		};
		readonly result:
			| {
					readonly directory: string;
					readonly root: string;
					readonly workspace: OpenWorkspace;
					/** It may start because the folder is trusted: asked again when trust changes. */
					readonly byTrust: boolean;
			  }
			/** It can run the folder's code (`runsFolderCode`), and the folder is not trusted: why it does not start. */
			| { readonly untrusted: string };
	};
	"part/runUi": {
		readonly params: { readonly repository: string };
		readonly result: null;
	};
	"part/start": { readonly params: PartStartParams; readonly result: null };
	"part/stop": { readonly params: PartAddress; readonly result: null };
	"part/call": { readonly params: PartCallParams; readonly result: JsonValue };
	"part/event": {
		readonly params: PartEventParams;
		readonly result: JsonValue;
	};
	"ext/call": { readonly params: ExtCallParams; readonly result: JsonValue };
	"ext/activate": {
		readonly params: { readonly event: ActivationEvent };
		readonly result: { readonly activated: readonly PartAddress[] };
	};
	"ext/info": {
		readonly params: { readonly name: string };
		readonly result: ExtensionInfoWire;
	};
	/** The enabled extensions' ex commands. */
	"ext/commands": {
		readonly params: null;
		readonly result: { readonly commands: readonly ExtensionCommandWire[] };
	};
	/** `:{Ex} words…`: starts the command part if need be, then `commands.run`; the part's failure is the error. */
	"ext/run": {
		readonly params: {
			readonly extension: string;
			readonly words: readonly string[];
		};
		readonly result: null;
	};
	/** Tab on the word after `words` of `:{Ex}`: with none, the subcommand ids; else the part's `complete`. */
	"ext/complete": {
		readonly params: {
			readonly extension: string;
			readonly words: readonly string[];
		};
		readonly result: { readonly candidates: readonly string[] };
	};
	"ext/log": {
		readonly params: { readonly name: string };
		readonly result: { readonly lines: readonly string[] };
	};
	/** A surface opens a page: its part started and told; a long wait (a host starting). */
	"page/open": { readonly params: PageOpenParams; readonly result: null };
	/** A surface asks for a file of a page's frame: its bytes, base64. */
	"frame/read": {
		readonly params: FrameReadParams;
		readonly result: { readonly bytes: string };
	};
	/**
	 * The broker asks main for a settings tree it has not been told
	 * (`workspace`'s; `null`: the person's), before it gives a part its
	 * settings from it.
	 */
	"broker/settingsTree": {
		readonly params: { readonly workspace: WorkspaceId | null };
		readonly result: { readonly [key: string]: JsonValue };
	};
	/**
	 * The broker asks main to set a part's own setting for this run
	 * (`settings.set`): `key` is `<name>.<setting>`, `language` the
	 * language's value (`null`: the global one), `value` `null` drops it.
	 */
	"broker/setSetting": {
		readonly params: {
			readonly key: string;
			readonly value: boolean | number | string | null;
			readonly language: string | null;
		};
		readonly result: null;
	};
	/** The broker asks main for a Workspace's facts, for `pages.open`. */
	"ext/workspace": {
		readonly params: { readonly workspace: WorkspaceId };
		readonly result: OpenWorkspace;
	};
	/** The broker asks main what a `pane` line of a part's would do; `null`: it does not read. */
	"ext/paneLine": {
		readonly params: { readonly words: readonly string[] };
		readonly result: PaneLineWire | null;
	};
	/** The broker asks main to answer a member it does not hold itself. */
	"ext/service": {
		readonly params: MainServiceParams;
		readonly result: JsonValue;
	};
	/**
	 * Main runs a palette entry: the extension's command `id`
	 * for `workspace`, as `ext/run` does for the Editor page; the part's own
	 * failure is the error.
	 */
	"command/run": {
		readonly params: {
			readonly workspace: WorkspaceId;
			readonly extension: string;
			readonly id: string;
			/** The words after the id: a key binding's `args` (`model/keybindings.ts`). */
			readonly args?: readonly string[];
			/** A `command.task` entry's task, or a `command.fileTree` entry's paths. */
			readonly context?: CommandContext;
		};
		readonly result: null;
	};
	/**
	 * Main asks the commands an extension's part registers
	 * (`commands.register`: the id, and the title it gives) for `workspace`,
	 * starting it as a command would: the command line's `user:` entries
	 * (`model/commandLineEntries.ts`).
	 */
	"command/list": {
		readonly params: {
			readonly workspace: WorkspaceId;
			readonly extension: string;
		};
		readonly result: { readonly commands: readonly RegisteredCommandWire[] };
	};
	/**
	 * The broker asks main which of `files` a part of `role` reaches in the
	 * Workspace's Editor, and their names in the other place: the part's own
	 * as the machine's (`to: "machine"`), or the machine's as the part's
	 * (`to: "place"`).
	 */
	"ext/files": {
		readonly params: {
			readonly workspace: WorkspaceId;
			readonly role: PartRole;
			readonly files: readonly string[];
			readonly to: FilesSide;
		};
		readonly result: { readonly files: readonly PartFile[] };
	};
	/** The broker to the Editor page: its file buffers, those the hosts have. */
	"editor/documents": {
		readonly params: null;
		readonly result: { readonly documents: readonly DocumentInfo[] };
	};
	/** The broker to the Editor page: a file's buffer text and version; `null` when none is loaded. */
	"editor/read": {
		readonly params: { readonly file: string };
		readonly result: {
			readonly buffer: {
				readonly text: string;
				readonly version: number;
			} | null;
		};
	};
	/** The broker to the Editor page: `edits` to a loaded file's buffer at `version`, one undo step; refused in words. */
	"editor/edit": {
		readonly params: {
			readonly file: string;
			readonly edits: readonly TextEdit[];
			readonly version: number;
		};
		readonly result: null;
	};
	/** The broker to the Editor page: a new `list` buffer, below the current window; `id` is the broker's. */
	"editor/listBuffer": {
		readonly params: NewListBuffer;
		readonly result: null;
	};
	/** The broker to the Editor page: text added at a list buffer's end. */
	"editor/listAppend": {
		readonly params: { readonly id: string; readonly text: string };
		readonly result: null;
	};
	/** The broker to the Editor page: a list buffer wiped. */
	"editor/listClose": {
		readonly params: { readonly id: string };
		readonly result: null;
	};
	/**
	 * The broker to the Editor page: an extension's setting's own value in
	 * a file's buffer (`key` in full, `<extension>.<setting>`; `null`
	 * drops it), as `:setbuffer` there; refused in words.
	 */
	"editor/setBufferSetting": {
		readonly params: {
			readonly file: string;
			readonly key: string;
			readonly value: boolean | number | string | null;
		};
		readonly result: null;
	};
	/**
	 * Main offers the broker a file link followed beside an Agent of
	 * `workspace` (`links.handleFile`): `taken` when a handler took it.
	 */
	"link/file": {
		readonly params: {
			readonly workspace: WorkspaceId;
			readonly file: string;
			readonly line?: number;
		};
		readonly result: { readonly taken: boolean };
	};
	/**
	 * Main to the broker: `workspace` is active again: the
	 * parts `broker/suspend` stopped start again, and those of its `startup`;
	 * `failures` says each that did not.
	 */
	"broker/resume": {
		readonly params: { readonly workspace: WorkspaceId };
		readonly result: { readonly failures: readonly string[] };
	};
	/** The broker to a part's host: its request to its server (`languages.sendRequest`). */
	"lsp/part/request": {
		readonly params: LspPartMessage;
		readonly result: JsonValue;
	};
	/** A host to the broker: the server's request, for the part's `onRequest`. */
	"lsp/part/asked": {
		readonly params: LspPartMessage;
		readonly result: JsonValue;
	};
	/** A host to the broker: DevHub's message (`send`) or the server's (`receive`), through the parts' `middleware`. */
	"lsp/part/hook": {
		readonly params: LspPartMessage & { readonly hook: HookWay };
		readonly result: JsonValue;
	};
	/**
	 * A host to the broker, before each start of a part's server (decision
	 * 23): the broker starts the declaring part (its `activate` run, so its
	 * `languages.resolveLaunch` is held), runs its hooks, and answers the
	 * launch to use, or `null` to keep the one given.
	 */
	"lsp/part/launch": {
		readonly params: {
			readonly extension: string;
			readonly server: string;
			readonly launch: ServerLaunch;
		};
		readonly result: ServerLaunchOverride | null;
	};
	/** A host to a part's process (Node IPC): run `activate`. */
	"part/activate": { readonly params: PartInit; readonly result: null };
	/** A host to a part's process: run `deactivate`. */
	"part/deactivate": { readonly params: null; readonly result: null };
}

export interface BrokerNotifications {
	"broker/configure": BrokerConfig;
	/**
	 * Main to the broker: which folders are trusted changed. Each part that
	 * runs because its folder was is asked for again (`ext/deliver`) and
	 * stopped when refused; those an event would have started start.
	 */
	"broker/trustChanged": null;
	/** The broker to main: a part started, stopped or failed: `ext/info` says how they stand. */
	"broker/partsChanged": null;
	/** Main to the broker: the theme changed (`ui.onDidChangeTheme`). */
	"broker/themeChanged": null;
	/** Main to the broker: a Workspace's Agents, or the one beside it, changed (`agents.onDidChange`). */
	"broker/agentsChanged": { readonly workspace: WorkspaceId };
	/**
	 * Main to the broker: `workspace` has been inactive for
	 * `INACTIVE_STOP_MS`: its `machine` and `toolchain` parts
	 * stop (`deactivate`, then the usual stop), remembered for `broker/resume`.
	 */
	"broker/suspend": { readonly workspace: WorkspaceId };
	/** Main to the broker: a Workspace's settings changed (`workspace.settings.onDidChange`). */
	"broker/workspaceSettings": {
		readonly workspace: WorkspaceId;
		readonly settings: { readonly [key: string]: JsonValue };
	};
	/**
	 * Main to the broker: the person's settings tree changed (or is told for
	 * the first time): what a `ui` part's settings are read from.
	 */
	"broker/personSettings": {
		readonly settings: { readonly [key: string]: JsonValue };
	};
	/**
	 * Main to the broker: the settings' run-time layer (`:setglobal`,
	 * `:setlanguage`, a part's `settings.set`), with its configuration and
	 * on each change: over the trees, what a part's settings are.
	 */
	"broker/runSettings": { readonly run: LayerValues };
	/** The Editor page to the broker: its current window changed (`ui.active`); `null` for none. */
	"ui/active": { readonly active: ActiveEditorWire | null };
	"ext/notify": ExtCallParams;
	"ext/unsubscribe": Pick<
		PartEventParams,
		"extension" | "role" | "subscription"
	>;
	"part/exited": PartExitedParams;
	/** The broker to a part's host: `languages.sendNotification`. */
	"lsp/part/notify": LspPartMessage;
	/** A host to the broker: the server's notification, for the parts' `onNotification`. */
	"lsp/part/notification": LspPartMessage;
	/** The broker to a part's host: what its parts hear, answer and hook of a server, all of it. */
	"lsp/part/hooks": LspPartHooks;
	"page/event": PageEventParams;
	"page/render": PageRenderParams;
	"page/badge": PageBadgeParams;
	"page/notices": PageNoticesParams;
	"page/failed": PageFailedParams;
	"page/reveal": PageRevealParams;
	/** A frame's `devhub.post`, from its surface. */
	"frame/message": FrameMessageParams;
	/** A part's `frame.post`, to the frame's surface. */
	"frame/post": FrameMessageParams;
	/** The broker to the Editor page: an extension's decorations of a file. */
	"editor/decorations": EditorMarksParams<Decoration>;
	/** The broker to the Editor page: an extension's diagnostics of a file, `name` the source. */
	"editor/diagnostics": EditorMarksParams<Diagnostic>;
	/** The Editor page to the broker: a buffer the hosts have changed (`editor.onDidChange`). */
	"editor/changed": {
		readonly file: string;
		readonly version: number;
		readonly changes: readonly TextEdit[];
	};
}
