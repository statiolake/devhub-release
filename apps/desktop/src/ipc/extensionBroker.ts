/**
 * Parts and the broker on the one RPC (`docs/extensions.md`, "The broker",
 * "Activation and processes"): the messages of `part/*` and `ext/*`, between a
 * part, its host, the broker in the UI host, main and the Editor page.
 * `RpcMethods` and `RpcNotifications` (`extensionHost.ts`) extend the two
 * tables here. Each entry, or its message's type, says who sends it; a page's
 * surface is the Editor page or a Workspace's page host.
 *
 * A host speaks to a part's own process with the same messages, over Node
 * IPC (`part/activate`, `part/deactivate` beside them). The `extension`
 * and `role` a host or a part puts in a message are claims ("The broker's
 * messages").
 *
 * Pure, with type-only imports, like `extensionHost.ts`.
 */

import type { ExtensionKey } from "../model/extensionKey.js";
import type { RegisteredCommand } from "../model/registeredCommand.js";
import type { WorkspaceId } from "../model/ids.js";
import type { StoredList } from "../model/editorSessionFile.js";
import type { ProgramEnded } from "../model/endedWords.js";
import type { ApprovedCapabilities } from "../model/extensions/capabilities.js";
import type {
	Editor,
	ActiveEditor,
	Capability,
	BufferChange,
	CommandContext,
	Decoration,
	Diagnostic,
	DocumentInfo,
	ListBufferOptions,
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
import type {
	LayerValues,
	SettingGiven,
	SettingValue,
} from "../model/settingLayers.js";
import type { PartSettingsWire } from "../model/extensions/extensionSettings.js";
import type {
	ActivationEvent,
	ExtensionManifest,
	NodeFlags,
	ExtensionRelease,
} from "../model/extensions/manifest.js";
import type { ExtensionCommandWire } from "./extensionCommands.js";
import type { DocOpen, LspServerStatus } from "./extensionHost.js";
import { HOUR_MS } from "../model/clock.js";
import type { SettingsTree } from "../model/workspaceSettings.js";

/**
 * Where a Workspace's host runs, told with its port (`UiHostConnect`): the
 * broker's only source for whether a part there is local or remote.
 */
export interface HostPlaceWire {
	readonly machine: WorkspaceInfo["machine"];
	/** The host runs in the Workspace's container (a toolchain host). */
	readonly container: boolean;
}

export interface BrokerExtension extends ExtensionRelease {
	readonly manifest: ExtensionManifest;
	/**
	 * An extension the person has not allowed is not configured at all (Settings ▸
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

export const extensionOf = (
	config: BrokerConfig,
	repository: ExtensionKey,
): BrokerExtension | undefined =>
	config.extensions.find((one) => one.repository === repository);

/** A part's own facts, given to its `activate` (`ExtensionContext`'s). */
export interface PartInit {
	readonly extension: Pick<
		ExtensionContext["extension"],
		"name" | "version" | "directory"
	> & { readonly repository: ExtensionKey };
	readonly role: PartRole;
	/** The part's bundled file, absolute in its place. */
	readonly main: string;
	/**
	 * The Workspace's folder in the part's place; absent, as `workspace` is, for a
	 * `ui` part.
	 */
	readonly root?: string;
	readonly workspace?: OpenWorkspaceInfo;
	readonly settings: PartSettingsWire;
}

/** The broker to a host: start a part's process and activate it. */
export interface PartStartParams {
	readonly init: PartInit;
	readonly node: NodeFlags;
}

/** A part, by its extension (`repository`, its `owner/repo`) and role. */
export interface PartAddress {
	readonly repository: ExtensionKey;
	readonly role: PartRole;
}

export const partKey = ({ repository, role }: PartAddress): string =>
	`${repository}\u0000${role}`;

export interface PartCallParams {
	readonly repository: ExtensionKey;
	readonly from: PartRole;
	readonly to: PartRole;
	readonly method: string;
	readonly args: readonly JsonValue[];
	/**
	 * Whose part a `ui` part reaches, as it named it (`part(role, { workspace
	 * })`).
	 */
	readonly workspace?: string;
}

export interface ExtCallParams extends PartAddress {
	/** An `API_MEMBERS` path. */
	readonly member: string;
	readonly args: readonly JsonValue[];
	/**
	 * A `subscribe` or `register` member: the id the part's callbacks are
	 * known by, in the `part/event`s the broker sends for it.
	 */
	readonly subscription?: string;
}

/** `id` is the broker's. */
export interface NewListBuffer
	extends Pick<StoredList, "title" | "text">,
		ListBufferOptions {
	readonly id: string;
}

export interface PartEventParams extends PartAddress {
	/** A key of `BROKER_MESSAGES`. */
	readonly message: string;
	readonly subscription: string;
	readonly args: readonly JsonValue[];
}

export interface PartExitedParams extends PartAddress, ProgramEnded {
	readonly stderr: string;
}

interface CommandWords {
	readonly repository: ExtensionKey;
	readonly words: readonly string[];
}

export interface ExtensionInfoWire
	extends Pick<BrokerExtension, "repository" | "tag" | "grants">,
		Pick<ExtensionManifest, "name" | "title" | "version"> {
	readonly page: { readonly title: string } | null;
	readonly parts: readonly {
		readonly role: PartRole;
		readonly capabilities: readonly Capability[];
		readonly approved: readonly Capability[] | null;
		readonly node: NodeFlags | null;
		readonly instances: readonly (Pick<PlacedPart, "workspaceId"> & {
			readonly place: string;
			readonly state: PartStateWire;
			readonly message?: string;
		})[];
	}[];
}

export type EditorCommandWire = Required<
	Pick<ExtensionCommandWire, "repository" | "name" | "ex">
>;

// ---- pages -------------------------------------------------------------------------

/** `ui.active`, in the machine's paths. */
export interface ActiveEditorWire
	extends Omit<ActiveEditor, "workspace" | "settings"> {
	/**
	 * Every extension's, by its key in full (`<name>.<setting>`), its source in
	 * the API's English words (`sourceWords`). The broker gives each extension its
	 * own.
	 */
	readonly settings: ActiveEditor["settings"];
}

export type PartFile =
	/** Its name in the place asked for. */
	| { readonly kind: "within"; readonly file: string }
	/** Out of the part's reach. */
	| { readonly kind: "beyond"; readonly why: string };

/** What a `pane` line would do, as far as who may run it goes (`main/extensions/paneLine.ts`). */
export interface PaneLineWire {
	/** The Workspace it names, as it is written there; `null`: none. */
	readonly workspace: string | null;
	/** It is about the whole window: the questions waiting in it. */
	readonly wholeWindow: boolean;
	/** What its new pane starts, `program` `null` for an Agent; `null`: nothing. */
	readonly starts: { readonly program: string | null } | null;
}

export interface OpenWorkspaceInfo extends WorkspaceInfo {
	readonly id: WorkspaceId;
}

export interface PlacedPart extends PartAddress {
	/** The Workspace it serves; `null` for a `ui` part. */
	readonly workspaceId: WorkspaceId | null;
}

interface WorkspacePart extends PlacedPart {
	readonly workspaceId: WorkspaceId;
}

export type WorkspaceExtension = Omit<WorkspacePart, "role">;

/**
 * A member main answers (`ext/service`). `args` are the member's as a part sent
 * them, a Workspace member's first one the id (`page.reveal`'s too: the one its
 * page is open in).
 */
export interface MainServiceParams
	extends PlacedPart,
		Pick<ExtCallParams, "member" | "args"> {
	/**
	 * The Workspaces the caller serves: a host part's own; a `ui` part's,
	 * those it has a page open in. What acts on an Agent or a page of a
	 * Workspace goes by it (`API_MEMBERS`' `served` and `agent`).
	 */
	readonly reach: readonly WorkspaceId[];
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
 * `surfacePage` is the surface's, unique in it; the broker keys the page by its
 * port and this id.
 */
export interface PageOpenParams {
	readonly repository: ExtensionKey;
	readonly surfacePage: string;
}

/** Whose message the parts' `middleware` is given: DevHub's (`send`), or the server's (`receive`). */
export type HookWay = "send" | "receive";

/** What happened on a page; `Item`: what an action was done on, as DevHub's own page or the wire has it. */
export type PageEvent<Item> =
	| {
			readonly event: "action";
			readonly name: string;
			readonly item: Item;
	  }
	| { readonly event: "show" | "hide" | "close" };

export type PageEventParams = PageEvent<JsonValue> & {
	readonly surfacePage: string;
};

/** `regions` are `PageNode`s. */
export interface PageRenderParams {
	readonly surfacePage: string;
	readonly regions: readonly JsonValue[];
}

export interface PageBadgeParams {
	readonly surfacePage: string;
	/** As it is drawn (`model/pageBadge.ts`); null: none. */
	readonly badge: string | null;
}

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
	readonly repository: ExtensionKey;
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

/** A server a part has: `repository`'s, by its manifest `id`. */
export interface PartServer {
	readonly repository: ExtensionKey;
	readonly server: string;
}

export interface LspPartMessage extends PartServer {
	readonly method: string;
	readonly params: JsonValue;
}

/** LSP's own cancelling of a request, which no package exports a name of. */
export const CANCEL_REQUEST = "$/cancelRequest";

/** The messages no part's `middleware` sees: the lifecycle's. */
export const LSP_UNHOOKED: ReadonlySet<string> = new Set([
	"initialize",
	"initialized",
	"shutdown",
	"exit",
	CANCEL_REQUEST,
]);

/**
 * What the parts of `repository` hear, answer and hook of `server`, by
 * method: the broker's whole set, sent each time it changes.
 */
export interface LspPartHooks extends PartServer {
	readonly notifications: readonly string[];
	readonly requests: readonly string[];
	readonly send: readonly string[];
	readonly receive: readonly string[];
	/** `null`: its part says none. */
	readonly status: LspServerStatus | null;
	/** Each with why (`languages.ignoreNotifications`): one of these is no anomaly. */
	readonly ignored: { readonly [method: string]: string };
}

/**
 * For its `deactivate`; then its process is killed, or a `ui` part's Worker
 * terminated, whatever it is at.
 */
export const DEACTIVATE_MS = 5_000;

/** Whose names a part's files are told in: the machine's, or the part's own place's. */
export type FilesSide = "machine" | "place";

/** Either way: on a person (`ui.ask`) or a long build. */
export const PART_CALL_TIMEOUT_MS = HOUR_MS;

/**
 * The broker's requests, by method. `part/call` goes both ways: a host
 * asks the broker for another part, and the broker asks the target's host.
 */
export interface BrokerMethods {
	/** Main: the parts of `repository` that are down or did not activate are let go, to start afresh at their next event. */
	"broker/retry": {
		readonly params: { readonly repository: ExtensionKey };
		readonly result: null;
	};
	/**
	 * The broker asks main for the host of a part it is to start, where none
	 * has joined it: answered once that host is up, or with why it is not
	 * coming (`down`, in the person's words).
	 */
	"ext/host": {
		readonly params: Omit<WorkspacePart, "repository">;
		readonly result: { readonly down: string | null };
	};
	/** The broker asks main for the extension's directory on a Workspace's place. */
	"ext/deliver": {
		readonly params: WorkspacePart;
		readonly result:
			| {
					readonly kind: "delivered";
					readonly directory: string;
					readonly root: string;
					readonly workspace: OpenWorkspaceInfo;
					/** It may start because the folder is trusted: asked again when trust changes. */
					readonly byTrust: boolean;
			  }
			/** It can run the folder's code (`runsFolderCode`), and the folder is not trusted. */
			| { readonly kind: "untrusted"; readonly why: string };
	};
	/** The broker asks main to start a `ui` part in the runner. */
	"part/runUi": {
		readonly params: { readonly repository: ExtensionKey };
		readonly result: null;
	};
	"part/start": { readonly params: PartStartParams; readonly result: null };
	/** The broker to a host or a `ui` part, as `part/event`. */
	"part/stop": { readonly params: PartAddress; readonly result: null };
	"part/call": { readonly params: PartCallParams; readonly result: JsonValue };
	"part/event": {
		readonly params: PartEventParams;
		readonly result: JsonValue;
	};
	/** A part to the broker, as `ext/notify` and `ext/unsubscribe`. */
	"ext/call": { readonly params: ExtCallParams; readonly result: JsonValue };
	/** The Editor page to the broker: an activation event. */
	"ext/activate": {
		readonly params: { readonly event: ActivationEvent };
		readonly result: { readonly activated: readonly PartAddress[] };
	};
	/** Main (Settings ▸ Extensions) or the Editor page asks the broker: an extension's parts and their states. */
	"ext/info": {
		readonly params: { readonly name: string };
		readonly result: ExtensionInfoWire;
	};
	/** The Editor page asks the broker, as with the three after this one: the enabled extensions' ex commands. */
	"ext/commands": {
		readonly params: null;
		readonly result: { readonly commands: readonly ExtensionCommandWire[] };
	};
	/** `:{Ex} words…`: starts the command part if need be, then `commands.run`; the part's failure is the error. */
	"ext/run": {
		readonly params: CommandWords;
		readonly result: null;
	};
	/** Tab on the word after `words` of `:{Ex}`: with none, the subcommand ids; else the part's `complete`. */
	"ext/complete": {
		readonly params: CommandWords;
		readonly result: { readonly candidates: readonly string[] };
	};
	"ext/log": {
		readonly params: { readonly name: string };
		readonly result: { readonly lines: readonly string[] };
	};
	/** A surface opens a page: its part started and told; a long wait (a host starting). */
	"page/open": { readonly params: PageOpenParams; readonly result: null };
	/** From a surface. */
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
		readonly params: { readonly workspaceId: WorkspaceId | null };
		readonly result: SettingsTree;
	};
	/**
	 * The broker asks main to set a part's own setting for this run
	 * (`settings.set`).
	 */
	"broker/setSetting": {
		readonly params: { readonly setting: SettingGiven };
		readonly result: null;
	};
	/** The broker asks main for a Workspace's facts, for `pages.open`. */
	"ext/workspace": {
		readonly params: { readonly workspaceId: WorkspaceId };
		readonly result: OpenWorkspaceInfo;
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
		readonly params: WorkspaceExtension & {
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
		readonly params: WorkspaceExtension;
		readonly result: { readonly commands: readonly RegisteredCommand[] };
	};
	/**
	 * The broker asks main which of `files` a part of `role` reaches in the
	 * Workspace's Editor, and their names in the other place.
	 */
	"ext/files": {
		readonly params: Omit<WorkspacePart, "repository"> & {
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
			readonly buffer:
				| (Pick<DocOpen, "text" | "version"> &
						Pick<Awaited<ReturnType<Editor["read"]>>, "finalLineEnd">)
				| null;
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
	/**
	 * The broker to the Editor page: a new `list` buffer, below the current
	 * window.
	 */
	"editor/listBuffer": {
		readonly params: NewListBuffer;
		readonly result: null;
	};
	/** The broker to the Editor page: text added at a list buffer's end. */
	"editor/listAppend": {
		readonly params: Pick<NewListBuffer, "id" | "text">;
		readonly result: null;
	};
	/** The broker to the Editor page: a list buffer wiped. */
	"editor/listClose": {
		readonly params: Pick<NewListBuffer, "id">;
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
			readonly value: SettingValue | null;
		};
		readonly result: null;
	};
	/**
	 * Main offers the broker a file link followed beside an Agent of
	 * `workspace` (`links.handleFile`): `taken` when a handler took it.
	 */
	"link/file": {
		readonly params: {
			readonly workspaceId: WorkspaceId;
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
		readonly params: { readonly workspaceId: WorkspaceId };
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
	/** A host to the broker, through the parts' `middleware`. */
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
		readonly params: PartServer & { readonly launch: ServerLaunch };
		readonly result: ServerLaunchOverride | null;
	};
	"part/activate": { readonly params: PartInit; readonly result: null };
	"part/deactivate": { readonly params: null; readonly result: null };
}

export interface BrokerNotifications {
	/** Main to the broker: the extensions that may run, and what each was approved and granted. */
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
	"broker/agentsChanged": { readonly workspaceId: WorkspaceId };
	/**
	 * Main to the broker: `workspace` has been inactive for
	 * `INACTIVE_STOP_MS`: its `machine` and `toolchain` parts
	 * stop (`deactivate`, then the usual stop), remembered for `broker/resume`.
	 */
	"broker/suspend": { readonly workspaceId: WorkspaceId };
	/** Main to the broker: a Workspace's settings changed (`workspace.settings.onDidChange`). */
	"broker/workspaceSettings": {
		readonly workspaceId: WorkspaceId;
		readonly settings: SettingsTree;
	};
	/**
	 * Main to the broker: the person's settings tree changed (or is told for
	 * the first time): what a `ui` part's settings are read from.
	 */
	"broker/personSettings": {
		readonly settings: SettingsTree;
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
		"repository" | "role" | "subscription"
	>;
	/** A host or the runner to the broker: a part ended on its own. */
	"part/exited": PartExitedParams;
	/** The broker to a part's host: `languages.sendNotification`. */
	"lsp/part/notify": LspPartMessage;
	/** A host to the broker: the server's notification, for the parts' `onNotification`. */
	"lsp/part/notification": LspPartMessage;
	/** The broker to a part's host. */
	"lsp/part/hooks": LspPartHooks;
	/** A page's surface to the broker. */
	"page/event": PageEventParams;
	/** The broker to the page's surface, as with the four after this one. */
	"page/render": PageRenderParams;
	"page/badge": PageBadgeParams;
	"page/notices": PageNoticesParams;
	"page/failed": PageFailedParams;
	"page/reveal": PageRevealParams;
	/** A frame's `devhub.post`, from its surface. */
	"frame/message": FrameMessageParams;
	/** A part's `frame.post`, to the frame's surface. */
	"frame/post": FrameMessageParams;
	"editor/decorations": EditorMarksParams<Decoration>;
	"editor/diagnostics": EditorMarksParams<Diagnostic>;
	/** The Editor page to the broker: a buffer the hosts have changed (`editor.onDidChange`). */
	"editor/changed": BufferChange;
}
