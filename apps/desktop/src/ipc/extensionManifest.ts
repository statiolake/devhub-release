/**
 * An extension's manifest, its capabilities and the messages of its API
 * (`docs/editor-extensions.md`, "The extension mechanism").
 *
 * One file for the facts every side of the extension mechanism reads: main
 * (install, approval, settings' `hosts` grants), the broker in the UI host
 * (which capability a message needs, which grants a remote part has), the
 * hosts (which part an activation event starts) and the page. The API an extension is written against is
 * `packages/extension-api/devhub.d.ts` (`@devhub/api`); `API_MEMBERS` is
 * the same surface as messages, and a test holds the two together.
 *
 * Everything here is pure: a manifest is validated as data, never run.
 */

import type { ExtensionCommandWire } from "./extensionBroker.js";
import { checkValue, sentence, type Schema } from "../model/schema.js";
import {
	LANGUAGE_SECTION,
	type FileValues,
	type SettingDeclaration,
	type SettingScope as ValueScope,
} from "../model/settingLayers.js";

// ---- versions, roles, capabilities ----------------------------------------------------

/** The one extension API this DevHub has (`@devhub/api`'s `apiVersion`). No shims. */
export const EXTENSION_API_VERSION = 4;

export const PART_ROLES = ["ui", "machine", "toolchain"] as const;

/** Where a part runs (`docs/editor-extensions.md`, "Roles"). */
export type PartRole = (typeof PART_ROLES)[number];

/**
 * Every capability, in the order of the design's table. The ones after
 * `browser.open`'s group that are host-sensitive are `HOST_SENSITIVE`.
 */
export const CAPABILITIES = [
	"ui.read",
	"ui.notify",
	"ui.ask",
	"page",
	"editor.read",
	"editor.write",
	"terminal",
	"layout",
	"languages",
	"clipboard.write",
	"browser.open",
	"links",
	"settings.read",
	"settings.write",
	"workspaces",
	"workspaces.attach",
	"agents.send",
	"links.open",
	"browser.pick",
	"clipboard.read",
	"secrets",
	"host.fs",
	"host.exec",
	"host.net",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * The capabilities that are the Mac's rather than the Workspace's: granted
 * to a local part at approval, and to a remote part only by a per-host
 * grant in settings (`[extensions."o/r".hosts]`).
 */
export const HOST_SENSITIVE: ReadonlySet<Capability> = new Set<Capability>([
	"workspaces",
	"workspaces.attach",
	"agents.send",
	"links.open",
	"browser.pick",
	"clipboard.read",
	"secrets",
	"host.fs",
	"host.exec",
	"host.net",
]);

/** Capabilities only a `ui` part may declare: it alone draws a page. */
export const UI_ONLY: ReadonlySet<Capability> = new Set<Capability>(["page"]);

export function isCapability(value: string): value is Capability {
	return (CAPABILITIES as readonly string[]).includes(value);
}

// ---- the API as messages ---------------------------------------------------------------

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
 * the page's, a list buffer's its own). the `src/ipc/extensionHost.ts`
 * carries them as `ext/<name>` and `part/<name>`.
 */
export type ApiMemberKind =
	| "call"
	| "notify"
	| "subscribe"
	| "register"
	| "local";

export interface ApiMember {
	readonly kind: ApiMemberKind;
	/** What the broker checks; `null` for what a part may always do with its own extension. */
	readonly capability: Capability | null;
}

const m = (kind: ApiMemberKind, capability: Capability | null): ApiMember => ({
	kind,
	capability,
});

/**
 * Every member of `@devhub/api`, by its path: `ExtensionContext`'s
 * (`ui.notify`), a Workspace's (`workspace.editor.open`, whether reached as
 * `ctx.workspace` or through `workspaces.get`), and each handle's (`page.*`,
 * `part.call`, `decorations.set`, `diagnostics.set`, `listBuffer.*`,
 * `frame.*`). A WASM part kind's imports are exactly these.
 */
export const API_MEMBERS = {
	"workspaces.list": m("call", "workspaces"),
	"workspaces.get": m("call", "workspaces"),
	"workspaces.onDidOpen": m("subscribe", "workspaces"),
	part: m("local", null),
	"part.call": m("call", null),
	handle: m("local", null),
	"settings.get": m("local", null),
	"settings.set": m("call", null),
	"settings.onDidChange": m("subscribe", null),
	"storage.get": m("call", null),
	"storage.set": m("call", null),
	"secrets.get": m("call", "secrets"),
	"secrets.set": m("call", "secrets"),
	"commands.register": m("register", null),
	"layout.pane": m("call", "layout"),
	"pages.onOpen": m("register", "page"),
	"pages.show": m("call", "page"),
	"frames.serve": m("call", null),
	"agents.beside": m("call", "ui.read"),
	"agents.list": m("call", "ui.read"),
	"agents.send": m("call", "agents.send"),
	"links.handleFile": m("register", "links"),
	"links.open": m("call", "links.open"),
	"ui.notify": m("notify", "ui.notify"),
	"ui.ask": m("call", "ui.ask"),
	"ui.input": m("call", "ui.ask"),
	"ui.pick": m("call", "ui.ask"),
	"ui.active": m("call", "ui.read"),
	"ui.onDidChangeActive": m("subscribe", "ui.read"),
	"ui.theme": m("call", "ui.read"),
	"ui.onDidChangeTheme": m("subscribe", "ui.read"),
	"clipboard.write": m("call", "clipboard.write"),
	"clipboard.read": m("call", "clipboard.read"),
	"browser.open": m("call", "browser.open"),
	"browser.pickElement": m("call", "browser.pick"),
	"host.readFile": m("call", "host.fs"),
	"host.writeFile": m("call", "host.fs"),
	"host.exec": m("call", "host.exec"),
	"host.fetch": m("call", "host.net"),
	"languages.sendRequest": m("call", "languages"),
	"languages.sendNotification": m("notify", "languages"),
	"languages.onRequest": m("register", "languages"),
	"languages.onNotification": m("subscribe", "languages"),
	"languages.middleware": m("register", "languages"),
	"languages.resolveLaunch": m("register", "languages"),
	"languages.setStatus": m("notify", "languages"),
	"languages.ignoreNotifications": m("notify", "languages"),
	"log.info": m("notify", null),
	"log.error": m("notify", null),
	"workspace.attachContainer": m("call", "workspaces.attach"),
	"workspace.storage.get": m("call", null),
	"workspace.storage.set": m("call", null),
	"workspace.settings.get": m("call", "settings.read"),
	"workspace.settings.set": m("call", "settings.write"),
	"workspace.settings.onDidChange": m("subscribe", "settings.read"),
	"workspace.terminal.run": m("call", "terminal"),
	"workspace.editor.open": m("call", "editor.write"),
	"workspace.editor.documents": m("call", "editor.read"),
	"workspace.editor.read": m("call", "editor.read"),
	"workspace.editor.edit": m("call", "editor.write"),
	"workspace.editor.onDidChange": m("subscribe", "editor.read"),
	"workspace.editor.decorations": m("local", null),
	"workspace.editor.diagnostics": m("local", null),
	"workspace.editor.listBuffer": m("call", "editor.write"),
	"decorations.set": m("notify", "editor.write"),
	"diagnostics.set": m("notify", "editor.write"),
	"listBuffer.append": m("notify", "editor.write"),
	"listBuffer.close": m("notify", "editor.write"),
	"page.render": m("notify", "page"),
	"page.onAction": m("subscribe", "page"),
	"page.onDidShow": m("subscribe", "page"),
	"page.onDidHide": m("subscribe", "page"),
	"page.onDidClose": m("subscribe", "page"),
	"page.setBadge": m("notify", "page"),
	"page.setNotices": m("notify", "page"),
	"page.reveal": m("notify", "page"),
	"page.frame": m("local", null),
	"frame.post": m("notify", "page"),
	"frame.onMessage": m("subscribe", "page"),
} as const satisfies Readonly<Record<string, ApiMember>>;

export type ApiMemberName = keyof typeof API_MEMBERS;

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

// ---- the manifest ----------------------------------------------------------------------

/**
 * What starts a part (`docs/editor-extensions.md`, "Activation and
 * processes"). `page` (its page opened) and `command` (one of its commands
 * run) are every extension's, implied; a manifest lists only what must
 * start it before it is used (`DeclaredActivationEvent`).
 */
export type ActivationEvent = "page" | "command" | DeclaredActivationEvent;

/**
 * What a manifest's `activation` lists: what starts an extension earlier
 * than its first use. None: it starts when its page is opened or one of
 * its commands runs, and not before.
 */
export type DeclaredActivationEvent = "startup" | `language:${string}`;

/**
 * The seat belt of a `machine` or `toolchain` part's Node process. Paths
 * may start with `${root}` (the Workspace's folder in the part's place) or
 * `${extension}` (the extension's directory there). `fs.read` may also
 * hold `${git}` as a whole entry: the git directories of the repository
 * the folder is in, found by the host when it starts the part (`flags.ts`,
 * `gitReadPaths`), a linked worktree's common directory included.
 */
export interface NodeFlags {
	readonly fs: {
		readonly read: readonly string[];
		readonly write: readonly string[];
	};
	/** Programs it runs: `--allow-child-process` when not empty. Shown, not enforced. */
	readonly exec: readonly string[];
	/** `--allow-worker`. */
	readonly worker: boolean;
	/** Shown, not enforced: Node 24 has no `--allow-net`, and DevHub never passes it. */
	readonly net: boolean;
}

/**
 * What a part may reach on this Mac through `host.*`: the declared paths
 * (absolute, or under `~/`), programs and origins (`https://host[:port]`).
 */
export interface HostDeclarations {
	readonly fs: {
		readonly read: readonly string[];
		readonly write: readonly string[];
	};
	readonly exec: readonly string[];
	readonly net: readonly string[];
}

/** A JSON value a manifest carries as data (a server's options). */
export type ManifestJson =
	| string
	| number
	| boolean
	| null
	| readonly ManifestJson[]
	| { readonly [key: string]: ManifestJson };

/**
 * The variables a server's `initializationOptions` and `settings` may name
 * in their strings, filled by main: DevHub's version and the extension's
 * (its manifest's `version`). Copilot's `editorInfo` is DevHub's.
 */
export const SERVER_OPTION_VARIABLES = [
	"devhub.version",
	"extension.version",
] as const;

/** A language server a part declares; it runs in the part's place. */
export interface ServerDeclaration {
	readonly id: string;
	/**
	 * The argv; with `package`, its first word names one of the package's
	 * bins (or it is empty when the package has one), as the settings' do.
	 */
	readonly command: readonly string[];
	readonly languages: readonly string[];
	/**
	 * A mason-registry package DevHub installs and delivers for it (decision
	 * 23), as a settings server's `package`; a `machine` or `toolchain`
	 * part's server only.
	 */
	readonly package?: string;
	/** The package's version; absent, the lock's, else the registry's. */
	readonly version?: string;
	/** The section of the Workspace's settings it takes as `initializationOptions`; `""` all of them. */
	readonly initOptionsSection?: string;
	/**
	 * `initialize`'s `initializationOptions`' defaults: the lowest layer of
	 * `initOptionsSection` (the settings tree over them), or all of them
	 * without one.
	 */
	readonly initializationOptions: { readonly [key: string]: ManifestJson };
	/**
	 * Answers `workspace/configuration` and is pushed as
	 * `workspace/didChangeConfiguration` after `initialized`, as
	 * `[editor.language_servers.*] settings` is.
	 */
	readonly settings: { readonly [key: string]: ManifestJson };
	/**
	 * Keys of the settings tree this server reads that only the person sets
	 * (`SettingScope` `person`): one that names a program, an address or a
	 * proxy, such as `http.proxy`. A key covers what is under it.
	 */
	readonly personOnly: readonly string[];
	/**
	 * A boolean setting of this extension's (`settings`, by its name there)
	 * that gates serving: DevHub gives the server a document only while
	 * that setting's value in effect for the document is `true`
	 * (`LspServerConfigWire.enabledBy`, `docs/editor-extensions.md`
	 * "Serving per document").
	 */
	readonly enabledBy?: string;
	/**
	 * One of this extension's `command.palette` ids: the server's word in
	 * the Editor's status bar runs it when clicked (Copilot's opens its
	 * dashboard). Without one the word is not a button.
	 */
	readonly statusCommand?: string;
	/**
	 * `true`: a click on the server's word opens the extension's page
	 * (`page`) in a card hung over the word, above the status bar, instead
	 * of running a command: the same page as its pane, drawn on the same
	 * port, at the card's one size (`docs/design-language.md`, "Status
	 * bar"). One or the other of `statusCommand` and `statusPage`, never
	 * both; an extension with no page cannot declare it.
	 */
	readonly statusPage?: true;
}

export interface PartManifest {
	/** The bundled file, relative to the extension's directory. */
	readonly main: string;
	readonly capabilities: readonly Capability[];
	/** `machine` and `toolchain` parts only. */
	readonly node?: NodeFlags;
	readonly host?: HostDeclarations;
	readonly servers: readonly ServerDeclaration[];
}

export interface PageManifest {
	readonly title: string;
	readonly icon?: string;
}

export interface CommandManifest {
	/**
	 * The ex command, a Vim user command's name: an upper-case letter first.
	 * Only an Editor extension (`ExtensionManifest.editor`) may add one
	 *; every other extension's commands are `palette` entries.
	 */
	readonly ex?: string;
	/** The part that registers the subcommands, which `command` activates. */
	readonly part: PartRole;
	readonly palette: readonly PaletteEntryManifest[];
	/**
	 * `command.task`: entries in a task's action area (the Orchestrator's
	 * popover) and the command line, run with the task's context
	 * (`TaskCommandContext`). Their ids share the subcommands' one namespace
	 * with `palette`'s.
	 */
	readonly task: readonly TaskEntryManifest[];
	/**
	 * `command.fileTree`: entries of the file tree's right-click menu, run
	 * with the paths it was opened on (`FileTreeCommandContextWire`). Their
	 * ids share the one namespace too.
	 */
	readonly fileTree: readonly FileTreeEntryManifest[];
}

/** What the row a `command.fileTree` entry is offered on must be. */
export const FILE_TREE_PATH_IS = ["file", "folder"] as const;
export type FileTreePathIs = (typeof FILE_TREE_PATH_IS)[number];

/** A `command.fileTree` entry: offered on a row its `when` holds for, hidden (not greyed) otherwise. */
export interface FileTreeEntryManifest {
	readonly id: string;
	readonly title: string;
	readonly when?: { readonly pathIs: FileTreePathIs };
}

/** One enabled extension's file tree entries, as the Editor page offers them. */
export interface FileTreeCommandsWire {
	readonly repository: string;
	readonly entries: readonly FileTreeEntryManifest[];
}

/**
 * What a `command.fileTree` entry's subcommand runs with
 * (`@devhub/api`'s `FileTreeCommandContext`): the tree's root and the paths
 * it was chosen on, absolute on the Workspace's machine.
 */
export interface FileTreeCommandContextWire {
	readonly fileTree: {
		readonly root: string;
		readonly paths: readonly string[];
	};
}

/** What an entry of DevHub's UI runs its subcommand with: a task's, or the file tree's. */
export type CommandContextWire =
	| TaskCommandContextWire
	| FileTreeCommandContextWire;

/** Whether a `command.fileTree` entry is offered on a row (a folder or not). */
export function fileTreeEntryHolds(
	entry: FileTreeEntryManifest,
	folder: boolean,
): boolean {
	const is = entry.when?.pathIs;
	return is === undefined || (is === "folder") === folder;
}

/**
 * What a task must have for a `command.task` entry to be offered on it:
 * a Workspace (one of its Agents' is open) or a pull request.
 */
export const TASK_HAS = ["workspace", "pr"] as const;
export type TaskHas = (typeof TASK_HAS)[number];

/**
 * The keys a task's action area holds itself (`t`: its Workspace), which an
 * entry's `key` may not take.
 */
export const RESERVED_TASK_KEYS: readonly string[] = ["t"];

/** A `command.task` entry: offered only on a task its `when` holds for, hidden (not greyed) otherwise. */
export interface TaskEntryManifest {
	readonly id: string;
	readonly title: string;
	/** One lower-case letter or digit, pressed in the task's action area. */
	readonly key?: string;
	readonly when?: { readonly taskHas: TaskHas };
}

/** One enabled extension's task entries, as the shell offers them. */
export interface TaskCommandsWire {
	readonly repository: string;
	readonly entries: readonly TaskEntryManifest[];
}

/** An Issue or a pull request of a task, as a task entry is told it. */
export interface TaskItemWire {
	/** `owner/name`. */
	readonly repo: string;
	readonly number: number;
	readonly url: string;
}

/**
 * What a `command.task` entry's subcommand runs with
 * (`@devhub/api`'s `CommandContext`): the task it was chosen on. Only its
 * ids: what the entry needs beyond them, it asks with its capabilities.
 */
export interface TaskCommandContextWire {
	readonly task: {
		readonly id: number;
		/** The Workspace of its first Agent with one open, if any. */
		readonly workspace?: string;
		readonly issue?: TaskItemWire;
		readonly prs: readonly TaskItemWire[];
	};
}

/** A `command.palette` entry: listed wherever the extension runs. */
export interface PaletteEntryManifest {
	readonly id: string;
	readonly title: string;
}

export interface SecretManifest {
	readonly slot: string;
	readonly description: string;
	readonly part: PartRole;
}

/**
 * Whose a setting is (required: there is no default): `person`, only the
 * person's `editor-settings.toml` sets it, or a Workspace's own files when
 * its folder is trusted (an address, a proxy, a program: what a cloned
 * repository must not choose); `workspace`, any layer of the settings tree.
 */
export type SettingScope = "person" | "workspace";

/**
 * An extension's setting, its type in the one schema language
 * (`model/schema.ts`), as the Editor's settings and the commands'
 * arguments are. The manifest spells the type as `type`:
 * `string`, `integer`, `number` or `boolean` (`settingSchema`).
 */
export interface SettingManifest {
	readonly scope: SettingScope;
	/**
	 * The scopes its value may be held at, as a DevHub setting's
	 * (`model/settingCommands.ts`), widest first: `global` always, and
	 * `language` and `buffer` when declared (`"scopes"` in the manifest;
	 * absent, `["global"]`).
	 */
	readonly scopes: readonly ValueScope[];
	readonly schema: Schema;
	readonly default: string | number | boolean;
	readonly description: string;
}

export interface ExtensionManifest {
	/** Its name in the command line's info and log rows: lower case, digits and `-`. */
	readonly name: string;
	readonly title: string;
	readonly version: string;
	readonly apiVersion: typeof EXTENSION_API_VERSION;
	/** What starts it before its first use; absent in the manifest: none. */
	readonly activation: readonly DeclaredActivationEvent[];
	/**
	 * An Editor extension: its page works on the Editor's own buffers and
	 * windows. Only such an extension's page may be placed in the Editor.
	 */
	readonly editor?: true;
	readonly command?: CommandManifest;
	readonly page?: PageManifest;
	readonly parts: Readonly<Partial<Record<PartRole, PartManifest>>>;
	readonly secrets: readonly SecretManifest[];
	readonly settings: Readonly<Record<string, SettingManifest>>;
}

/**
 * A setting's key in the settings tree: under the extension's name, as a
 * VS Code extension's settings are under its prefix (`docker.interval`,
 * `[docker] interval = 5000` in `editor-settings.toml`).
 */
export function extensionSettingKey(
	manifest: Pick<ExtensionManifest, "name">,
	setting: string,
): string {
	return `${manifest.name}.${setting}`;
}

/**
 * What the extensions declare of the settings tree, for the merge to
 * enforce (`model/workspaceSettings.ts`, `TreeRules`): the keys only the
 * person sets (a `person` setting's, a server's `personOnly`) and each
 * setting's type.
 */
export function extensionTreeRules(manifests: readonly ExtensionManifest[]): {
	readonly personOnly: readonly string[];
	readonly declared: readonly {
		readonly key: string;
		readonly schema: Schema;
		readonly language: boolean;
	}[];
} {
	const personOnly: string[] = [];
	const declared: { key: string; schema: Schema; language: boolean }[] = [];
	for (const manifest of manifests) {
		for (const [name, setting] of Object.entries(manifest.settings)) {
			const key = extensionSettingKey(manifest, name);
			declared.push({
				key,
				schema: setting.schema,
				language: setting.scopes.includes("language"),
			});
			if (setting.scope === "person") personOnly.push(key);
		}
		for (const part of Object.values(manifest.parts))
			for (const server of part?.servers ?? [])
				personOnly.push(...server.personOnly);
	}
	return { personOnly, declared };
}

/**
 * An extension's settings as its parts read them (`ctx.settings`): each
 * declared setting's value in effect at the global scope (this run's over
 * the tree's, else the manifest's default) and, for one that admits the
 * language scope, at each language that has a value of its own (this
 * run's over the tree's). The tree is the one its part is answered from
 * (its Workspace's, or the person's for a `ui` part), its values checked
 * against the types where it was merged; `run` is DevHub's run-time
 * layer, every extension's keys.
 */
export interface PartSettingsWire {
	readonly global: { readonly [name: string]: ManifestJson };
	readonly languages: {
		readonly [language: string]: { readonly [name: string]: ManifestJson };
	};
}

export function extensionPartSettings(
	manifest: Pick<ExtensionManifest, "name" | "settings">,
	tree: { readonly [key: string]: unknown },
	run: FileValues,
): PartSettingsWire {
	const file = extensionSettingValues([manifest], tree);
	const global: Record<string, ManifestJson> = {};
	const languages: Record<string, Record<string, ManifestJson>> = {};
	const ids = new Set([
		...Object.keys(file.languages),
		...Object.keys(run.languages),
	]);
	for (const [name, setting] of Object.entries(manifest.settings)) {
		const key = extensionSettingKey(manifest, name);
		global[name] = run.global[key] ?? file.global[key] ?? setting.default;
		if (!setting.scopes.includes("language")) continue;
		for (const id of ids) {
			const value = run.languages[id]?.[key] ?? file.languages[id]?.[key];
			if (value !== undefined) (languages[id] ??= {})[name] = value;
		}
	}
	return { global, languages };
}

/**
 * The extensions' settings as declarations of the one kind DevHub's own
 * are (`model/settingCommands.ts`): keyed `<name>.<setting>`, so `:set`
 * and its kind, completion, the language scope and the Settings window
 * take them as they take DevHub's.
 */
export function extensionSettingDeclarations(
	manifests: readonly Pick<ExtensionManifest, "name" | "settings">[],
): SettingDeclaration[] {
	return manifests.flatMap((manifest) =>
		Object.entries(manifest.settings).map(([name, setting]) => ({
			key: extensionSettingKey(manifest, name),
			schema: setting.schema,
			default: setting.default,
			scopes: setting.scopes,
			description: setting.description,
		})),
	);
}

/**
 * The file layer of the extensions' settings in a settings tree (merged,
 * its values checked against the types there): each declared setting's
 * value at its key, and at `language.<id>.<key>` for one that admits the
 * language scope.
 */
export function extensionSettingValues(
	manifests: readonly Pick<ExtensionManifest, "name" | "settings">[],
	tree: { readonly [key: string]: unknown },
): FileValues {
	const at = (from: unknown, path: readonly string[]): unknown => {
		let value = from;
		for (const part of path)
			value =
				typeof value === "object" &&
				value !== null &&
				!Array.isArray(value) &&
				Object.hasOwn(value, part)
					? (value as Record<string, unknown>)[part]
					: undefined;
		return value;
	};
	const scalar = (value: unknown): value is boolean | number | string =>
		typeof value === "boolean" ||
		typeof value === "number" ||
		typeof value === "string";
	const global: Record<string, boolean | number | string> = {};
	const languages: Record<
		string,
		Record<string, boolean | number | string>
	> = {};
	const sections = at(tree, [LANGUAGE_SECTION]);
	const ids =
		typeof sections === "object" && sections !== null
			? Object.keys(sections)
			: [];
	for (const declaration of extensionSettingDeclarations(manifests)) {
		const path = declaration.key.split(".");
		const value = at(tree, path);
		if (scalar(value)) global[declaration.key] = value;
		if (!declaration.scopes.includes("language")) continue;
		for (const id of ids) {
			const one = at(tree, [LANGUAGE_SECTION, id, ...path]);
			if (scalar(one)) (languages[id] ??= {})[declaration.key] = one;
		}
	}
	return { global, languages };
}

/** One reason a manifest is refused, at a JSON path (`parts.ui.node`). */
export interface ManifestProblem {
	readonly path: string;
	readonly message: string;
	/** The extension API it is written for, when that is not this DevHub's. */
	readonly api?: number;
}

export type ManifestResult =
	| { readonly ok: true; readonly manifest: ExtensionManifest }
	| { readonly ok: false; readonly problems: readonly ManifestProblem[] };

/**
 * Among `problems`: the manifest is written for another extension API,
 * that problem; what else is wrong is of that API, so it is not said.
 */
export function otherApi(
	problems: readonly ManifestProblem[],
): ManifestProblem | undefined {
	return problems.find((problem) => problem.path === "apiVersion");
}

/**
 * What is wrong with `subject`'s manifest (`owner/repo v1.2.0`), in words the
 * person reads: written for another extension API, that alone, one sentence
 * in Japanese (what else is wrong is of that API); else each problem.
 */
export function manifestRefusal(
	problems: readonly ManifestProblem[],
	subject: string,
): string {
	const api = otherApi(problems);
	if (api?.api !== undefined) return otherApiSentence(subject, api.api);
	return `${subject}: ${describeProblems(api === undefined ? problems : [api])}`;
}

/** An extension written for API `api`, as the person is told it. */
export function otherApiSentence(subject: string, api: number): string {
	return api < EXTENSION_API_VERSION
		? `${subject} は拡張 API ${String(api)} 向けです。この DevHub は API ${String(EXTENSION_API_VERSION)} です。API ${String(EXTENSION_API_VERSION)} 向けの版に上げてください。`
		: `${subject} は拡張 API ${String(api)} 向けです。この DevHub は API ${String(EXTENSION_API_VERSION)} です。DevHub を更新してください。`;
}

// ---- validation ------------------------------------------------------------------------

const NAME = /^[a-z][a-z0-9-]*$/u;
const EX = /^[A-Z][A-Za-z0-9]*$/u;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const ID = /^[A-Za-z][A-Za-z0-9._-]*$/u;
/** A task entry's key: one lower-case letter or digit. */
const TASK_KEY = /^[a-z0-9]$/u;
const VARIABLE = /\$\{([^}]*)\}/gu;
const PLACE_VARIABLES = new Set(["root", "extension"]);
const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/u;

type Json = unknown;

class Checker {
	readonly problems: ManifestProblem[] = [];

	refuse(path: string, message: string, api?: number): void {
		this.problems.push({
			path,
			message,
			...(api === undefined ? {} : { api }),
		});
	}

	/** An object with only `allowed` keys, else a problem per stray key. */
	object(
		value: Json,
		path: string,
		allowed: readonly string[],
	): Record<string, Json> | undefined {
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			this.refuse(path, "オブジェクトにしてください");
			return undefined;
		}
		const record = value as Record<string, Json>;
		for (const key of Object.keys(record)) {
			if (!allowed.includes(key)) {
				this.refuse(
					join(path, key),
					`ここに置けるキーではありません（置けるキー: ${allowed.join(", ")}）`,
				);
			}
		}
		return record;
	}

	string(
		value: Json,
		path: string,
		pattern?: RegExp,
		what?: string,
	): string | undefined {
		if (typeof value !== "string" || value.length === 0) {
			this.refuse(path, "空でない文字列にしてください");
			return undefined;
		}
		if (pattern && !pattern.test(value)) {
			this.refuse(
				path,
				sentence(what ?? `${pattern.source} に合う文字列`, "にしてください"),
			);
			return undefined;
		}
		return value;
	}

	strings(
		value: Json,
		path: string,
		each?: (item: string, path: string) => boolean,
	): string[] {
		if (!Array.isArray(value)) {
			this.refuse(path, "文字列のリストにしてください");
			return [];
		}
		const out: string[] = [];
		value.forEach((item, index) => {
			const at = `${path}[${index}]`;
			const text = this.string(item, at);
			if (text === undefined) return;
			if (each && !each(text, at)) return;
			if (out.includes(text)) {
				this.refuse(at, `"${text}" が重複しています`);
				return;
			}
			out.push(text);
		});
		return out;
	}

	boolean(value: Json, path: string): boolean {
		if (typeof value !== "boolean") {
			this.refuse(path, "true か false にしてください");
			return false;
		}
		return value;
	}
}

function join(path: string, key: string): string {
	return path === "" ? key : `${path}.${key}`;
}

/** `main` and every packaged path: relative, inside the extension's directory. */
function packagePath(
	checker: Checker,
	value: Json,
	path: string,
): string | undefined {
	const text = checker.string(value, path);
	if (text === undefined) return undefined;
	if (text.startsWith("/") || text.split(/[\\/]/u).includes("..")) {
		checker.refuse(
			path,
			"拡張機能の中のパスにしてください（`..` は使えません）",
		);
		return undefined;
	}
	return text;
}

/** `fs.read`'s whole entry for the folder's git directories (`NodeFlags`). */
export const GIT_DIRECTORIES = "${git}";

/** A path in the part's place: absolute, or starting with `${root}` or `${extension}`. */
function placePath(checker: Checker, text: string, path: string): boolean {
	if (text.includes(GIT_DIRECTORIES)) {
		if (text === GIT_DIRECTORIES && /\.fs\.read\[\d+\]$/u.test(path))
			return true;
		checker.refuse(
			path,
			"${git} は node.fs.read の 1 項目全体としてだけ使えます",
		);
		return false;
	}
	for (const match of text.matchAll(VARIABLE)) {
		if (!PLACE_VARIABLES.has(match[1] ?? "")) {
			checker.refuse(
				path,
				`\${${match[1]}} は使えません。使えるのは \${root} と \${extension} です`,
			);
			return false;
		}
	}
	if (
		!text.startsWith("/") &&
		!text.startsWith("${root}") &&
		!text.startsWith("${extension}")
	) {
		checker.refuse(
			path,
			"絶対パスにするか、${root} か ${extension} で始めてください",
		);
		return false;
	}
	return true;
}

/** A program a part runs: a name looked up on PATH, or a place path. */
function program(checker: Checker, text: string, path: string): boolean {
	if (!text.includes("/") && !text.includes("$")) return true;
	return placePath(checker, text, path);
}

/** A path on this Mac: absolute or under `~/`; no variables. */
function macPath(checker: Checker, text: string, path: string): boolean {
	if (text.includes("${") || !(text.startsWith("/") || text.startsWith("~/"))) {
		checker.refuse(path, "この Mac のパス（絶対パスか ~/ の下）にしてください");
		return false;
	}
	return true;
}

function fsLists(
	checker: Checker,
	value: Json,
	path: string,
	each: (text: string, path: string) => boolean,
): { read: string[]; write: string[] } {
	if (value === undefined) return { read: [], write: [] };
	const record = checker.object(value, path, ["read", "write"]);
	if (!record) return { read: [], write: [] };
	return {
		read:
			record.read === undefined
				? []
				: checker.strings(record.read, join(path, "read"), each),
		write:
			record.write === undefined
				? []
				: checker.strings(record.write, join(path, "write"), each),
	};
}

function nodeFlags(
	checker: Checker,
	value: Json,
	path: string,
): NodeFlags | undefined {
	const record = checker.object(value, path, ["fs", "exec", "worker", "net"]);
	if (!record) return undefined;
	const place = (text: string, at: string) => placePath(checker, text, at);
	return {
		fs: fsLists(checker, record.fs, join(path, "fs"), place),
		exec:
			record.exec === undefined
				? []
				: checker.strings(record.exec, join(path, "exec"), (text, at) =>
						program(checker, text, at),
					),
		worker:
			record.worker === undefined
				? false
				: checker.boolean(record.worker, join(path, "worker")),
		net:
			record.net === undefined
				? false
				: checker.boolean(record.net, join(path, "net")),
	};
}

function hostDeclarations(
	checker: Checker,
	value: Json,
	path: string,
): HostDeclarations | undefined {
	const record = checker.object(value, path, ["fs", "exec", "net"]);
	if (!record) return undefined;
	const mac = (text: string, at: string) => macPath(checker, text, at);
	return {
		fs: fsLists(checker, record.fs, join(path, "fs"), mac),
		exec:
			record.exec === undefined
				? []
				: checker.strings(record.exec, join(path, "exec"), (text, at) =>
						text.includes("/") ? mac(text, at) : true,
					),
		net:
			record.net === undefined
				? []
				: checker.strings(record.net, join(path, "net"), (text, at) => {
						if (ORIGIN.test(text)) return true;
						checker.refuse(
							at,
							"https://api.github.com のようなオリジンにしてください",
						);
						return false;
					}),
	};
}

function servers(
	checker: Checker,
	value: Json,
	path: string,
): ServerDeclaration[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		checker.refuse(path, "サーバーのリストにしてください");
		return [];
	}
	const out: ServerDeclaration[] = [];
	value.forEach((item, index) => {
		const at = `${path}[${index}]`;
		const record = checker.object(item, at, [
			"id",
			"command",
			"languages",
			"package",
			"version",
			"initOptionsSection",
			"initializationOptions",
			"settings",
			"personOnly",
			"enabledBy",
			"statusCommand",
			"statusPage",
		]);
		if (!record) return;
		const enabledBy =
			record.enabledBy === undefined
				? undefined
				: checker.string(record.enabledBy, join(at, "enabledBy"));
		const statusCommand =
			record.statusCommand === undefined
				? undefined
				: checker.string(record.statusCommand, join(at, "statusCommand"));
		const statusPage =
			record.statusPage === undefined
				? false
				: checker.boolean(record.statusPage, join(at, "statusPage"));
		const pkg =
			record.package === undefined
				? undefined
				: checker.string(record.package, join(at, "package"));
		const version =
			record.version === undefined
				? undefined
				: checker.string(record.version, join(at, "version"));
		if (version !== undefined && record.package === undefined)
			checker.refuse(join(at, "version"), "package も指定してください");
		const section = record.initOptionsSection;
		if (section !== undefined && typeof section !== "string")
			checker.refuse(join(at, "initOptionsSection"), "文字列にしてください");
		const id = checker.string(
			record.id,
			join(at, "id"),
			ID,
			"id（英字で始まり、英字・数字・`.`・`_`・`-` が続くもの）",
		);
		const command =
			record.command === undefined && pkg !== undefined
				? []
				: checker.strings(record.command, join(at, "command"));
		if (
			command.length === 0 &&
			Array.isArray(record.command) &&
			pkg === undefined
		) {
			checker.refuse(
				join(at, "command"),
				"実行するプログラムを指定してください",
			);
		}
		// A word in the extension's directory is DevHub's own
		// (`extensionWords`): one that climbs out of it is not.
		command.forEach((word, index) => {
			if (word.startsWith("${extension}") && word.split("/").includes(".."))
				checker.refuse(
					`${join(at, "command")}[${String(index)}]`,
					"${extension} に `..` を付けています。拡張機能のディレクトリの外に出るおそれがあります",
				);
		});
		const languages = checker.strings(record.languages, join(at, "languages"));
		if (languages.length === 0 && Array.isArray(record.languages)) {
			checker.refuse(join(at, "languages"), "言語を 1 つ以上指定してください");
		}
		const initializationOptions = serverOptions(
			checker,
			record.initializationOptions,
			join(at, "initializationOptions"),
		);
		const settings = serverOptions(
			checker,
			record.settings,
			join(at, "settings"),
		);
		const personOnly =
			record.personOnly === undefined
				? []
				: checker.strings(record.personOnly, join(at, "personOnly"));
		personOnly.forEach((key, index) => {
			if (key.split(".").some((part) => part === ""))
				checker.refuse(
					`${join(at, "personOnly")}[${index}]`,
					"設定のキー（ドット区切りで、空の部分がないもの）にしてください",
				);
		});
		if (id !== undefined)
			out.push({
				id,
				command,
				languages,
				initializationOptions,
				settings,
				personOnly,
				...(pkg === undefined ? {} : { package: pkg }),
				...(version === undefined ? {} : { version }),
				...(typeof section === "string" ? { initOptionsSection: section } : {}),
				...(enabledBy === undefined ? {} : { enabledBy }),
				...(statusCommand === undefined ? {} : { statusCommand }),
				...(statusPage ? { statusPage: true as const } : {}),
			});
	});
	return out;
}

const SERVER_VARIABLES: ReadonlySet<string> = new Set(SERVER_OPTION_VARIABLES);

/**
 * A server's options: an object of JSON (absent: `{}`), whose strings may
 * name only `SERVER_OPTION_VARIABLES`.
 */
function serverOptions(
	checker: Checker,
	value: Json,
	path: string,
): { readonly [key: string]: ManifestJson } {
	if (value === undefined) return {};
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		checker.refuse(path, "オブジェクトにしてください");
		return {};
	}
	return manifestJson(checker, value, path) as {
		readonly [key: string]: ManifestJson;
	};
}

function manifestJson(
	checker: Checker,
	value: Json,
	path: string,
): ManifestJson | undefined {
	if (value === null || typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (Number.isFinite(value)) return value;
		checker.refuse(path, "有限の数にしてください");
		return undefined;
	}
	if (typeof value === "string") {
		for (const match of value.matchAll(VARIABLE)) {
			if (!SERVER_VARIABLES.has(match[1] ?? "")) {
				checker.refuse(
					path,
					`\${${match[1]}} は使えません。使えるのは ${SERVER_OPTION_VARIABLES.map((one) => `\${${one}}`).join(" と ")} です`,
				);
				return undefined;
			}
		}
		return value;
	}
	if (Array.isArray(value)) {
		const items: ManifestJson[] = [];
		value.forEach((one, index) => {
			const checked = manifestJson(checker, one, `${path}[${index}]`);
			if (checked !== undefined) items.push(checked);
		});
		return items;
	}
	if (typeof value === "object") {
		const out: { [key: string]: ManifestJson } = {};
		for (const [key, one] of Object.entries(value as Record<string, Json>)) {
			const checked = manifestJson(checker, one, join(path, key));
			if (checked !== undefined) out[key] = checked;
		}
		return out;
	}
	checker.refuse(path, "JSON にしてください");
	return undefined;
}

function part(
	checker: Checker,
	role: PartRole,
	value: Json,
	path: string,
): PartManifest | undefined {
	const record = checker.object(value, path, [
		"main",
		"capabilities",
		"node",
		"host",
		"servers",
	]);
	if (!record) return undefined;
	const main = packagePath(checker, record.main, join(path, "main"));
	const capabilities: Capability[] = [];
	if (record.capabilities !== undefined) {
		for (const [index, name] of checker
			.strings(record.capabilities, join(path, "capabilities"))
			.entries()) {
			const at = `${join(path, "capabilities")}[${index}]`;
			if (!isCapability(name)) {
				checker.refuse(at, `"${name}" という capability はありません`);
			} else if (UI_ONLY.has(name) && role !== "ui") {
				checker.refuse(at, `"${name}" は ui パートだけが宣言できます`);
			} else {
				capabilities.push(name);
			}
		}
	}
	let node: NodeFlags | undefined;
	if (record.node !== undefined) {
		if (role === "ui") {
			checker.refuse(
				join(path, "node"),
				"ui パートは Node を持たない Worker のため、node は書けません",
			);
		} else {
			node = nodeFlags(checker, record.node, join(path, "node"));
		}
	}
	const host =
		record.host === undefined
			? undefined
			: hostDeclarations(checker, record.host, join(path, "host"));
	const declared = servers(checker, record.servers, join(path, "servers"));
	const reaches: [Capability, "fs" | "exec" | "net", boolean][] = [
		[
			"host.fs",
			"fs",
			host !== undefined && host.fs.read.length + host.fs.write.length > 0,
		],
		["host.exec", "exec", host !== undefined && host.exec.length > 0],
		["host.net", "net", host !== undefined && host.net.length > 0],
	];
	for (const [capability, key, has] of reaches) {
		const at = join(join(path, "host"), key);
		if (capabilities.includes(capability) && !has) {
			checker.refuse(
				at,
				`"${capability}" が届くのはここで宣言したものだけですが、何も宣言されていません`,
			);
		} else if (!capabilities.includes(capability) && has) {
			checker.refuse(
				at,
				`"${capability}" が届く先を宣言していますが、このパートは "${capability}" を宣言していません`,
			);
		}
	}
	if (capabilities.includes("languages") && declared.length === 0) {
		checker.refuse(
			join(path, "capabilities"),
			`"languages" が届くのはこのパート自身のサーバーですが、サーバーを 1 つも宣言していません`,
		);
	}
	if (main === undefined) return undefined;
	return {
		main,
		capabilities,
		...(node ? { node } : {}),
		...(host ? { host } : {}),
		servers: declared,
	};
}

/**
 * What the person decides now, a manifest no longer: whether a page or a
 * palette entry is shown (`when`, and the file kinds it named). Refused,
 * naming the fix.
 */
const NO_WHEN =
	"マニフェストにはもう書けません。ページは人が開いたときに表示され（show_page:<owner/repo>、専用のペーン）、パレットの項目は拡張機能が動く場所ならどこでも並びます。削除してください";

/**
 * Where a page goes is no manifest's either: it is a pane's page, one
 * placement for every extension (`docs/decisions/layout.md`).
 */
const NO_PLACEMENT =
	"マニフェストにはもう書けません。ページの置き場所は専用のペーン 1 つだけで、show_page:<owner/repo>（または拡張機能の ex コマンド）でフォーカス中のペーンの右に開きます。削除してください";

function activation(
	checker: Checker,
	value: Json,
	path: string,
): DeclaredActivationEvent[] {
	if (value === undefined) return [];
	return checker.strings(value, path, (text, at) => {
		if (text === "startup") return true;
		if (/^language:[A-Za-z0-9._+-]+$/u.test(text)) return true;
		if (text === "page" || text === "command") {
			checker.refuse(
				at,
				`"${text}" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください（activation に書くのは、それより早く起動させるもの: startup、language:<id>）`,
			);
			return false;
		}
		checker.refuse(
			at,
			`"${text}" は activation のイベントではありません（使えるもの: startup、language:<id>）`,
		);
		return false;
	}) as DeclaredActivationEvent[];
}

function setting(
	checker: Checker,
	value: Json,
	path: string,
): SettingManifest | undefined {
	const record = checker.object(value, path, [
		"type",
		"default",
		"description",
		"scope",
		"scopes",
	]);
	if (!record) return undefined;
	const description = checker.string(
		record.description,
		join(path, "description"),
	);
	const scope = record.scope;
	if (scope !== "person" && scope !== "workspace") {
		checker.refuse(
			join(path, "scope"),
			"person か workspace にしてください（人だけが設定するか、ワークスペース自身のファイルでも設定できるか）",
		);
		return undefined;
	}
	const type = record.type;
	const fallback = record.default;
	const at = join(path, "default");
	if (description === undefined) return undefined;
	const schema = settingSchema(type, description);
	if (schema === undefined) {
		checker.refuse(
			join(path, "type"),
			"string、integer、number、boolean のどれかにしてください",
		);
		return undefined;
	}
	if (
		typeof fallback !== "string" &&
		typeof fallback !== "number" &&
		typeof fallback !== "boolean"
	) {
		checker.refuse(at, sentence(String(type), "にしてください"));
		return undefined;
	}
	if ("error" in checkValue(schema, fallback)) {
		checker.refuse(at, sentence(String(type), "にしてください"));
		return undefined;
	}
	const scopes = valueScopes(checker, record.scopes, join(path, "scopes"));
	if (scopes === undefined) return undefined;
	return { scope, scopes, schema, default: fallback, description };
}

/** The value scopes an extension's setting may declare, widest first (no `window`: an extension has none of its own). */
const EXTENSION_VALUE_SCOPES: readonly ValueScope[] = [
	"global",
	"language",
	"buffer",
];

/** A setting's `scopes`: absent, `["global"]`; else some of `EXTENSION_VALUE_SCOPES`, `global` among them, put widest first. */
function valueScopes(
	checker: Checker,
	value: Json,
	path: string,
): ValueScope[] | undefined {
	if (value === undefined) return ["global"];
	const names = checker.strings(value, path);
	const words = EXTENSION_VALUE_SCOPES.join(", ");
	for (const name of names)
		if (!(EXTENSION_VALUE_SCOPES as readonly string[]).includes(name)) {
			checker.refuse(
				path,
				`${JSON.stringify(name)} は範囲ではありません（使える範囲: ${words}）`,
			);
			return undefined;
		}
	if (new Set(names).size !== names.length) {
		checker.refuse(path, "同じ範囲を 2 回指定しています");
		return undefined;
	}
	if (!names.includes("global")) {
		checker.refuse(
			path,
			"global を含めてください。どの設定も設定ファイルに値を持ちます",
		);
		return undefined;
	}
	return EXTENSION_VALUE_SCOPES.filter((one) => names.includes(one));
}

/** A manifest's `type` as a schema of the one language. */
function settingSchema(type: unknown, description: string): Schema | undefined {
	switch (type) {
		case "string":
			return { type: "string", description };
		case "boolean":
			return { type: "boolean", description };
		case "number":
			return { type: "number", description };
		case "integer":
			return { type: "number", integer: true, description };
		default:
			return undefined;
	}
}

/**
 * A manifest as data: the extension's `manifest.json`, parsed. Every
 * problem is reported, not only the first.
 */
export function validateManifest(value: unknown): ManifestResult {
	const checker = new Checker();
	const record = checker.object(value, "", [
		"name",
		"title",
		"version",
		"apiVersion",
		"activation",
		"editor",
		"command",
		"page",
		"parts",
		"secrets",
		"settings",
		"files",
	]);
	if (!record) return { ok: false, problems: checker.problems };
	if (record.files !== undefined) checker.refuse("files", NO_WHEN);
	const name = checker.string(
		record.name,
		"name",
		NAME,
		"英小文字・数字・`-`（先頭は英字）",
	);
	if (record.apiVersion !== EXTENSION_API_VERSION) {
		const needs =
			typeof record.apiVersion === "number"
				? record.apiVersion
				: JSON.stringify(record.apiVersion);
		checker.refuse(
			"apiVersion",
			`"${name ?? "この拡張機能"}" は DevHub の拡張 API ${needs} 向けです。この DevHub は API ${EXTENSION_API_VERSION} のため、API ${EXTENSION_API_VERSION} 向けの版が必要です`,
			typeof record.apiVersion === "number" ? record.apiVersion : undefined,
		);
	}
	const title = checker.string(record.title, "title");
	const version = checker.string(
		record.version,
		"version",
		VERSION,
		"1.2.0 のようなバージョン",
	);

	const parts: Partial<Record<PartRole, PartManifest>> = {};
	const partsRecord = checker.object(record.parts, "parts", PART_ROLES);
	if (partsRecord) {
		for (const role of PART_ROLES) {
			if (partsRecord[role] === undefined) continue;
			const read = part(checker, role, partsRecord[role], join("parts", role));
			if (read) parts[role] = read;
		}
		if (Object.keys(partsRecord).length === 0)
			checker.refuse("parts", "パートを 1 つ以上書いてください");
	}
	const has = (role: PartRole) => partsRecord?.[role] !== undefined;

	const serverIds = new Map<string, PartRole>();
	for (const role of PART_ROLES) {
		for (const server of parts[role]?.servers ?? []) {
			const other = serverIds.get(server.id);
			if (other) {
				checker.refuse(
					join(join("parts", role), "servers"),
					`サーバー "${server.id}" は ${other} パートでも宣言されています`,
				);
			}
			serverIds.set(server.id, role);
		}
	}

	let editor = false;
	if (record.editor !== undefined) {
		if (typeof record.editor === "boolean") editor = record.editor;
		else checker.refuse("editor", "true か false にしてください");
	}
	let page: PageManifest | undefined;
	if (record.page !== undefined) {
		const pageRecord = checker.object(record.page, "page", [
			"title",
			"icon",
			"placement",
			"when",
		]);
		if (pageRecord) {
			const pageTitle = checker.string(pageRecord.title, "page.title");
			const icon =
				pageRecord.icon === undefined
					? undefined
					: checker.string(pageRecord.icon, "page.icon");
			if (pageRecord.when !== undefined) checker.refuse("page.when", NO_WHEN);
			if (pageRecord.placement !== undefined)
				checker.refuse("page.placement", NO_PLACEMENT);
			if (!has("ui"))
				checker.refuse(
					"page",
					"ページを描くのは ui パートですが、ui パートがありません",
				);
			else if (!parts.ui?.capabilities.includes("page") && parts.ui) {
				checker.refuse(
					"parts.ui.capabilities",
					`ページには ui パートの "page" capability が必要です`,
				);
			}
			if (pageTitle !== undefined) {
				page = {
					title: pageTitle,
					...(icon !== undefined ? { icon } : {}),
				};
			}
		}
	} else if (parts.ui?.capabilities.includes("page")) {
		checker.refuse(
			"parts.ui.capabilities",
			`"page" を宣言していますが、マニフェストに page がありません`,
		);
	}

	let command: CommandManifest | undefined;
	if (record.command !== undefined) {
		const commandRecord = checker.object(record.command, "command", [
			"ex",
			"part",
			"palette",
			"task",
			"fileTree",
		]);
		if (commandRecord) {
			let ex: string | undefined;
			if (commandRecord.ex !== undefined) {
				ex = checker.string(
					commandRecord.ex,
					"command.ex",
					EX,
					"ex コマンドの名前（英大文字で始まり、英字と数字が続くもの）",
				);
				if (ex !== undefined && !editor) {
					checker.refuse(
						"command.ex",
						'ex コマンドを足せるのはエディタの拡張機能（"editor": true）だけです。command.palette を使ってください',
					);
					ex = undefined;
				}
			}
			const owner =
				commandRecord.part ?? (has("ui") ? "ui" : PART_ROLES.find(has));
			if (
				typeof owner !== "string" ||
				!(PART_ROLES as readonly string[]).includes(owner)
			) {
				checker.refuse(
					"command.part",
					"ui、machine、toolchain のどれかにしてください",
				);
			} else if (!has(owner as PartRole)) {
				checker.refuse(
					"command.part",
					`${owner} パートを指定していますが、そのパートはありません`,
				);
			}
			const palette: PaletteEntryManifest[] = [];
			if (commandRecord.palette !== undefined) {
				if (!Array.isArray(commandRecord.palette)) {
					checker.refuse(
						"command.palette",
						"{ id, title } のリストにしてください",
					);
				} else {
					commandRecord.palette.forEach((item, index) => {
						const at = `command.palette[${index}]`;
						const entry = checker.object(item, at, ["id", "title", "when"]);
						if (!entry) return;
						if (entry.when !== undefined)
							checker.refuse(join(at, "when"), NO_WHEN);
						const id = checker.string(
							entry.id,
							join(at, "id"),
							ID,
							"サブコマンドの id",
						);
						const entryTitle = checker.string(entry.title, join(at, "title"));
						if (id !== undefined && entryTitle !== undefined)
							palette.push({ id, title: entryTitle });
					});
				}
			}
			const ids = new Set(palette.map((entry) => entry.id));
			const task: TaskEntryManifest[] = [];
			if (commandRecord.task !== undefined) {
				if (!Array.isArray(commandRecord.task)) {
					checker.refuse(
						"command.task",
						"{ id, title, key?, when? } のリストにしてください",
					);
				} else {
					const keys = new Set<string>();
					commandRecord.task.forEach((item, index) => {
						const at = `command.task[${index}]`;
						const entry = checker.object(item, at, [
							"id",
							"title",
							"key",
							"when",
						]);
						if (!entry) return;
						const id = checker.string(
							entry.id,
							join(at, "id"),
							ID,
							"サブコマンドの id",
						);
						if (id !== undefined && ids.has(id)) {
							checker.refuse(
								join(at, "id"),
								`${id} はこのマニフェストの command.palette か command.task で既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです`,
							);
							return;
						}
						if (id !== undefined) ids.add(id);
						const entryTitle = checker.string(entry.title, join(at, "title"));
						let key: string | undefined;
						if (entry.key !== undefined) {
							key = checker.string(
								entry.key,
								join(at, "key"),
								TASK_KEY,
								"英小文字か数字 1 文字",
							);
							if (key !== undefined && RESERVED_TASK_KEYS.includes(key)) {
								checker.refuse(
									join(at, "key"),
									`${key} はタスクの操作欄が使うキーです`,
								);
								key = undefined;
							} else if (key !== undefined && keys.has(key)) {
								checker.refuse(
									join(at, "key"),
									`${key} は既に別の command.task の項目のキーです`,
								);
								key = undefined;
							}
							if (key !== undefined) keys.add(key);
						}
						let taskWhen: { readonly taskHas: TaskHas } | undefined;
						if (entry.when !== undefined) {
							const whenRecord = checker.object(entry.when, join(at, "when"), [
								"taskHas",
							]);
							if (whenRecord) {
								const has = whenRecord.taskHas;
								if (
									typeof has !== "string" ||
									!(TASK_HAS as readonly string[]).includes(has)
								) {
									checker.refuse(
										join(at, "when.taskHas"),
										sentence(TASK_HAS.join(" か "), "にしてください"),
									);
								} else {
									taskWhen = { taskHas: has as TaskHas };
								}
							}
						}
						if (
							id !== undefined &&
							entryTitle !== undefined &&
							(entry.key === undefined || key !== undefined) &&
							(entry.when === undefined || taskWhen !== undefined)
						)
							task.push({
								id,
								title: entryTitle,
								...(key === undefined ? {} : { key }),
								...(taskWhen === undefined ? {} : { when: taskWhen }),
							});
					});
				}
			}
			const fileTree: FileTreeEntryManifest[] = [];
			if (commandRecord.fileTree !== undefined) {
				if (!Array.isArray(commandRecord.fileTree)) {
					checker.refuse(
						"command.fileTree",
						"{ id, title, when? } のリストにしてください",
					);
				} else {
					commandRecord.fileTree.forEach((item, index) => {
						const at = `command.fileTree[${index}]`;
						const entry = checker.object(item, at, ["id", "title", "when"]);
						if (!entry) return;
						const id = checker.string(
							entry.id,
							join(at, "id"),
							ID,
							"サブコマンドの id",
						);
						if (id !== undefined && ids.has(id)) {
							checker.refuse(
								join(at, "id"),
								`${id} はこのマニフェストの command.palette、command.task か command.fileTree で既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです`,
							);
							return;
						}
						if (id !== undefined) ids.add(id);
						const entryTitle = checker.string(entry.title, join(at, "title"));
						let pathIs: FileTreePathIs | undefined;
						if (entry.when !== undefined) {
							const whenRecord = checker.object(entry.when, join(at, "when"), [
								"pathIs",
							]);
							if (whenRecord) {
								const is = whenRecord.pathIs;
								if (
									typeof is !== "string" ||
									!(FILE_TREE_PATH_IS as readonly string[]).includes(is)
								) {
									checker.refuse(
										join(at, "when.pathIs"),
										sentence(FILE_TREE_PATH_IS.join(" か "), "にしてください"),
									);
								} else {
									pathIs = is as FileTreePathIs;
								}
							}
						}
						if (
							id !== undefined &&
							entryTitle !== undefined &&
							(entry.when === undefined || pathIs !== undefined)
						)
							fileTree.push({
								id,
								title: entryTitle,
								...(pathIs === undefined ? {} : { when: { pathIs } }),
							});
					});
				}
			}
			if (
				typeof owner === "string" &&
				has(owner as PartRole) &&
				(commandRecord.ex === undefined || ex !== undefined)
			) {
				command = {
					...(ex === undefined ? {} : { ex }),
					part: owner as PartRole,
					palette,
					task,
					fileTree,
				};
			}
		}
	}

	const events = activation(checker, record.activation, "activation");

	const secrets: SecretManifest[] = [];
	const slots = new Set<string>();
	if (record.secrets !== undefined) {
		if (!Array.isArray(record.secrets)) {
			checker.refuse(
				"secrets",
				"{ slot, description, part } のリストにしてください",
			);
		} else {
			record.secrets.forEach((item, index) => {
				const at = `secrets[${index}]`;
				const entry = checker.object(item, at, ["slot", "description", "part"]);
				if (!entry) return;
				const slot = checker.string(
					entry.slot,
					join(at, "slot"),
					ID,
					"スロット名",
				);
				const description = checker.string(
					entry.description,
					join(at, "description"),
				);
				const owner = entry.part;
				if (typeof owner !== "string" || !has(owner as PartRole)) {
					checker.refuse(
						join(at, "part"),
						"拡張機能のパートのどれかを指定してください",
					);
					return;
				}
				if (
					!parts[owner as PartRole]?.capabilities.includes("secrets") &&
					parts[owner as PartRole]
				) {
					checker.refuse(
						join(at, "part"),
						`${owner} パートは "secrets" を宣言していません`,
					);
				}
				if (slot !== undefined && slots.has(slot)) {
					checker.refuse(join(at, "slot"), `"${slot}" が重複しています`);
					return;
				}
				if (slot !== undefined && description !== undefined) {
					slots.add(slot);
					secrets.push({ slot, description, part: owner as PartRole });
				}
			});
		}
	}
	for (const role of PART_ROLES) {
		if (
			parts[role]?.capabilities.includes("secrets") &&
			!secrets.some((s) => s.part === role)
		) {
			checker.refuse(
				join(join("parts", role), "capabilities"),
				`"secrets" を宣言していますが、${role} パートを指定するスロットがありません`,
			);
		}
	}

	const settings: Record<string, SettingManifest> = {};
	if (record.settings !== undefined) {
		const settingsRecord = checker.object(
			record.settings,
			"settings",
			Object.keys(record.settings ?? {}),
		);
		for (const [key, entry] of Object.entries(settingsRecord ?? {})) {
			if (!ID.test(key)) {
				checker.refuse(join("settings", key), "設定名は id の形にしてください");
				continue;
			}
			const read = setting(checker, entry, join("settings", key));
			if (read) settings[key] = read;
		}
	}
	// A server's gate names one of the extension's own boolean settings.
	for (const role of PART_ROLES)
		parts[role]?.servers.forEach((server, index) => {
			if (server.enabledBy === undefined) return;
			const at = `parts.${role}.servers[${String(index)}].enabledBy`;
			const gate = settings[server.enabledBy];
			if (gate === undefined)
				checker.refuse(
					at,
					`${JSON.stringify(server.enabledBy)} を指定していますが、この拡張機能の設定ではありません`,
				);
			else if (gate.schema.type !== "boolean")
				checker.refuse(
					at,
					`${server.enabledBy} を指定していますが、boolean の設定ではありません`,
				);
		});
	// A server's status command is one of the extension's palette entries.
	const paletteIds = new Set(command?.palette.map((entry) => entry.id) ?? []);
	for (const role of PART_ROLES)
		parts[role]?.servers.forEach((server, index) => {
			if (server.statusCommand === undefined) return;
			if (!paletteIds.has(server.statusCommand))
				checker.refuse(
					`parts.${role}.servers[${String(index)}].statusCommand`,
					`${JSON.stringify(server.statusCommand)} を指定していますが、この拡張機能の command.palette の id ではありません`,
				);
		});
	// A server's word opens the extension's page, or runs a command: one.
	for (const role of PART_ROLES)
		parts[role]?.servers.forEach((server, index) => {
			if (server.statusPage !== true) return;
			const at = `parts.${role}.servers[${String(index)}].statusPage`;
			if (server.statusCommand !== undefined)
				checker.refuse(
					at,
					"statusCommand と同時には指定できません。ステータスバーの語を押したときの動作はどちらか 1 つです",
				);
			if (page === undefined)
				checker.refuse(
					at,
					"この拡張機能には page がありません。ステータスバーの上に開くページを page で宣言してください",
				);
		});

	if (
		checker.problems.length > 0 ||
		name === undefined ||
		title === undefined ||
		version === undefined
	) {
		return { ok: false, problems: checker.problems };
	}
	return {
		ok: true,
		manifest: {
			name,
			title,
			version,
			apiVersion: EXTENSION_API_VERSION,
			activation: events,
			...(editor ? { editor } : {}),
			...(command ? { command } : {}),
			...(page ? { page } : {}),
			parts,
			secrets,
			settings,
		},
	};
}

/** `manifest.json`'s text, as `validateManifest` takes it. */
export function parseManifest(text: string): ManifestResult {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		return {
			ok: false,
			problems: [
				{
					path: "",
					message: `JSON として読めません: ${(error as Error).message}`,
				},
			],
		};
	}
	return validateManifest(value);
}

/** The problems as one message per line, `path: message`. */
export function describeProblems(problems: readonly ManifestProblem[]): string {
	return problems
		.map((p) =>
			p.path === "" ? `マニフェスト: ${p.message}` : `${p.path}: ${p.message}`,
		)
		.join("\n");
}

// ---- what a manifest means --------------------------------------------------------------

/**
 * The capabilities a part is approved and checked for: its declared ones,
 * plus `host.exec` for a `ui` part that declares a server (the UI host
 * starts it on this Mac, with the Mac's files and network). The approval
 * shows that one with the server's command.
 */
export function effectiveCapabilities(
	role: PartRole,
	part: PartManifest,
): readonly Capability[] {
	if (
		role === "ui" &&
		part.servers.length > 0 &&
		!part.capabilities.includes("host.exec")
	) {
		return [...part.capabilities, "host.exec"];
	}
	return part.capabilities;
}

/**
 * The parts an activation event starts: `page` the ui part, of every
 * extension with a page; `command` the command's part, of every extension
 * with a command; `language:<id>` the parts whose servers take that
 * language, else every part, and `startup` every part, of an extension
 * whose manifest lists that event.
 */
export function partsForEvent(
	manifest: ExtensionManifest,
	event: ActivationEvent,
): readonly PartRole[] {
	const present = PART_ROLES.filter(
		(role) => manifest.parts[role] !== undefined,
	);
	if (event === "page") return manifest.page && manifest.parts.ui ? ["ui"] : [];
	if (event === "command")
		return manifest.command ? [manifest.command.part] : [];
	if (!manifest.activation.includes(event)) return [];
	if (event === "startup") return present;
	const language = event.slice("language:".length);
	const serving = present.filter((role) =>
		manifest.parts[role]?.servers.some((server) =>
			server.languages.includes(language),
		),
	);
	return serving.length > 0 ? serving : present;
}

// ---- per-host grants --------------------------------------------------------------------

/**
 * Where a part runs, as the broker knows it from the port its call came in
 * on: `local` (a ui part, or a machine part on this Mac's Workspace) or
 * remote (a part on an SSH host, or any toolchain part in a container,
 * this Mac's Docker included).
 */
export type PartPlace =
	| { readonly kind: "local" }
	| { readonly kind: "remote"; readonly hostKey: string };

/**
 * The place of a part of a Workspace. A toolchain part of a Workspace
 * with no container runs in the machine host, so it is the machine's
 * place; in a container it is `<machine>/toolchain` (`local/toolchain` for
 * this Mac's Docker).
 */
export function partPlace(
	role: PartRole,
	machine:
		| { readonly kind: "local" }
		| { readonly kind: "ssh"; readonly host: string },
	hasContainer: boolean,
): PartPlace {
	const name = machine.kind === "local" ? "local" : machine.host;
	if (role === "toolchain" && hasContainer)
		return { kind: "remote", hostKey: `${name}/toolchain` };
	if (role === "ui" || machine.kind === "local") return { kind: "local" };
	return { kind: "remote", hostKey: name };
}

/** `[extensions."o/r".hosts]`: a host key to the host-sensitive capabilities granted there. */
export type HostGrants = ReadonlyMap<string, readonly Capability[]>;

/**
 * Reads the `hosts` table's shape (`model/config.ts` gives it the table as
 * TOML parsed it): keys are an SSH host's DevHub name, `<name>/toolchain`
 * for its containers, or `local/toolchain` for this Mac's. `local` alone is
 * refused: a part on this Mac has its capabilities at approval.
 */
export function parseHostGrants(value: unknown): {
	readonly grants: HostGrants;
	readonly problems: readonly ManifestProblem[];
} {
	const checker = new Checker();
	const grants = new Map<string, Capability[]>();
	const record =
		value === undefined
			? {}
			: checker.object(
					value,
					"hosts",
					Object.keys((value as object | null) ?? {}),
				);
	for (const [key, list] of Object.entries(record ?? {})) {
		const path = join("hosts", JSON.stringify(key));
		const [host, suffix, ...rest] = key.split("/");
		if (
			host === undefined ||
			host === "" ||
			rest.length > 0 ||
			(suffix !== undefined && suffix !== "toolchain")
		) {
			checker.refuse(
				path,
				"ホスト名にするか、そのコンテナなら <name>/toolchain にしてください",
			);
			continue;
		}
		if (key === "local") {
			checker.refuse(
				path,
				"この Mac のパートの capability は許可のときに決まります。コンテナには local/toolchain を使ってください",
			);
			continue;
		}
		const capabilities: Capability[] = [];
		for (const [index, name] of checker.strings(list, path).entries()) {
			if (isCapability(name)) capabilities.push(name);
			else
				checker.refuse(
					`${path}[${index}]`,
					`"${name}" という capability はありません`,
				);
		}
		grants.set(key, capabilities);
	}
	return { grants, problems: checker.problems };
}

/**
 * The grants checked against the installed manifest: a capability that is
 * not host-sensitive is granted at approval already, and one no part that
 * can run at that key declares grants nothing. Each is a diagnostic.
 */
export function checkHostGrants(
	manifest: ExtensionManifest,
	grants: HostGrants,
): readonly ManifestProblem[] {
	const problems: ManifestProblem[] = [];
	for (const [key, capabilities] of grants) {
		// A `/toolchain` key is a container's: only the toolchain part runs
		// there. A host's own key is its machine host, where the machine
		// part runs, and the toolchain part of a Workspace with no container.
		const roles: PartRole[] = key.endsWith("/toolchain")
			? ["toolchain"]
			: ["machine", "toolchain"];
		capabilities.forEach((capability, index) => {
			const path = `hosts.${JSON.stringify(key)}[${index}]`;
			if (!HOST_SENSITIVE.has(capability)) {
				problems.push({
					path,
					message: `"${capability}" は許可のときに与えられます。ホストごとに与えるのは、ホストによって変わる capability だけです`,
				});
				return;
			}
			const declared = roles.some((role) => {
				const part = manifest.parts[role];
				return (
					part !== undefined &&
					effectiveCapabilities(role, part).includes(capability)
				);
			});
			if (!declared) {
				problems.push({
					path,
					message: `"${manifest.name}" の ${roles.join(" か ")} パートは "${capability}" を宣言していないため、何も与えません`,
				});
			}
		});
	}
	return problems;
}

/**
 * Whether a part at `place` has `capability`: it must be declared (and
 * approved, which the lock records per version: the caller's to check); a
 * remote part needs a host grant for a host-sensitive one, and never has
 * `page`.
 */
export function grantedAt(
	role: PartRole,
	part: PartManifest,
	capability: Capability,
	place: PartPlace,
	grants: HostGrants,
):
	| { readonly granted: true }
	| { readonly granted: false; readonly hostsLine?: string } {
	if (!effectiveCapabilities(role, part).includes(capability))
		return { granted: false };
	if (place.kind === "local") return { granted: true };
	if (UI_ONLY.has(capability)) return { granted: false };
	if (!HOST_SENSITIVE.has(capability)) return { granted: true };
	if (grants.get(place.hostKey)?.includes(capability)) return { granted: true };
	return {
		granted: false,
		hostsLine: `${JSON.stringify(place.hostKey)} = [${JSON.stringify(capability)}]`,
	};
}

/** An extension's commands as the broker and the shell list them (`ext/commands`, the command line): none without a `command`. */
export function extensionCommandWire(extension: {
	readonly repository: string;
	readonly manifest: ExtensionManifest;
}): ExtensionCommandWire | undefined {
	const { command, name } = extension.manifest;
	if (command === undefined) return undefined;
	return {
		repository: extension.repository,
		name,
		...(command.ex === undefined ? {} : { ex: command.ex }),
		palette: command.palette,
		task: command.task,
		fileTree: command.fileTree,
	};
}
