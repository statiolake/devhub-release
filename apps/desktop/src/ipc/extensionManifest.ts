/**
 * An extension's manifest, its capabilities and the messages of its API
 * (`docs/editor-extensions.md`, "The extension mechanism").
 *
 * One file for the facts every side of the extension mechanism reads: main
 * (install, approval, settings' `hosts` grants), the broker in the UI host
 * (which capability a message needs, which grants a remote part has), the
 * hosts (which part an activation event starts) and the page (placement). The API an extension is written against is
 * `packages/extension-api/devhub.d.ts` (`@devhub/api`); `API_MEMBERS` is
 * the same surface as messages, and a test holds the two together.
 *
 * Everything here is pure: a manifest is validated as data, never run.
 */

import type { ExtensionCommandWire } from "./extensionBroker.js";

// ---- versions, roles, capabilities ----------------------------------------------------

/** The one extension API this DevHub has (`@devhub/api`'s `apiVersion`). No shims. */
export const EXTENSION_API_VERSION = 2;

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
	"settings.onDidChange": m("subscribe", null),
	"storage.get": m("call", null),
	"storage.set": m("call", null),
	"secrets.get": m("call", "secrets"),
	"secrets.set": m("call", "secrets"),
	"commands.register": m("register", null),
	"pages.onOpen": m("register", "page"),
	"pages.show": m("call", "page"),
	"frames.serve": m("call", null),
	"agents.beside": m("call", "ui.read"),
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

/** What starts a part (`docs/editor-extensions.md`, "Activation and processes"). */
export type ActivationEvent =
	| "page"
	| "command"
	| "startup"
	| `language:${string}`;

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
	/** Shown only in a Workspace where this holds (`FileKindManifest`); always when absent. */
	readonly when?: WhenManifest;
	/**
	 * `side`: a view of the right area's activity bar. `editor`: a split of
	 * the Editor, only for an Editor extension (`ExtensionManifest.editor`).
	 * Either way the person shows and hides it with the command
	 * `show_page:<owner/repo>`; the manifest names no key.
	 */
	readonly placement: "editor" | "side";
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
	 * popover) and the palette, run with the task's context
	 * (`TaskCommandContext`). Their ids share the subcommands' one namespace
	 * with `palette`'s.
	 */
	readonly task: readonly TaskEntryManifest[];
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

/** A `command.palette` entry: listed only where its `when` holds. */
export interface PaletteEntryManifest {
	readonly id: string;
	readonly title: string;
	readonly when?: WhenManifest;
}

/**
 * A file kind (`files.<kind>`): the files of a Workspace that make an
 * extension's page and commands worth showing there. DevHub's machine host
 * keeps the set of matching files, level-triggered: a file created or
 * deleted moves it (`extensionHost/files/tracker.ts`).
 */
export interface FileKindManifest {
	/** LSP globs (`**`, `*`, `?`, `{a,b}`, `[…]`), relative to the Workspace's folder. */
	readonly glob: readonly string[];
	/**
	 * Top-level keys, one of which the file must have (YAML or JSON, in its
	 * first `KEY_TEST_HEAD_BYTES`; `files/keys.ts`). Absent: the glob alone.
	 */
	readonly keys?: readonly string[];
}

/**
 * When a page or a palette entry is shown. One predicate today, an object
 * so that more can be added as keys: `workspaceHas` holds while the
 * Workspace has at least one file of that kind.
 */
export interface WhenManifest {
	readonly workspaceHas: string;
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

export type SettingManifest = { readonly scope: SettingScope } & (
	| {
			readonly type: "string";
			readonly default: string;
			readonly description: string;
	  }
	| {
			readonly type: "integer" | "number";
			readonly default: number;
			readonly description: string;
	  }
	| {
			readonly type: "boolean";
			readonly default: boolean;
			readonly description: string;
	  }
);

export interface ExtensionManifest {
	/** Its name in the palette's info and log rows: lower case, digits and `-`. */
	readonly name: string;
	readonly title: string;
	readonly version: string;
	readonly apiVersion: typeof EXTENSION_API_VERSION;
	readonly activation: readonly ActivationEvent[];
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
	/** The file kinds its `when`s name, by kind name. */
	readonly files: Readonly<Record<string, FileKindManifest>>;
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
		readonly type: SettingManifest["type"];
	}[];
} {
	const personOnly: string[] = [];
	const declared: { key: string; type: SettingManifest["type"] }[] = [];
	for (const manifest of manifests) {
		for (const [name, setting] of Object.entries(manifest.settings)) {
			const key = extensionSettingKey(manifest, name);
			declared.push({ key, type: setting.type });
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
 * declared setting's value in `tree` (the settings tree its part is
 * answered from: its Workspace's, or the person's for a `ui` part), else
 * the manifest's default. The tree's values were checked against the
 * types where it was merged.
 */
export function extensionSettingsFrom(
	manifest: Pick<ExtensionManifest, "name" | "settings">,
	tree: { readonly [key: string]: unknown },
): Record<string, ManifestJson> {
	const out: Record<string, ManifestJson> = {};
	for (const [name, setting] of Object.entries(manifest.settings)) {
		let value: unknown = tree;
		for (const part of extensionSettingKey(manifest, name).split(".")) {
			value =
				typeof value === "object" &&
				value !== null &&
				!Array.isArray(value) &&
				Object.hasOwn(value, part)
					? (value as Record<string, unknown>)[part]
					: undefined;
		}
		out[name] =
			value === undefined || value === null
				? setting.default
				: (value as ManifestJson);
	}
	return out;
}

/** One reason a manifest is refused, at a JSON path (`parts.ui.node`). */
export interface ManifestProblem {
	readonly path: string;
	readonly message: string;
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

/** What is wrong with a manifest, as one sentence: its API alone when that is another. */
export function manifestRefusal(problems: readonly ManifestProblem[]): string {
	const api = otherApi(problems);
	return describeProblems(api === undefined ? problems : [api]);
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

	refuse(path: string, message: string): void {
		this.problems.push({ path, message });
	}

	/** An object with only `allowed` keys, else a problem per stray key. */
	object(
		value: Json,
		path: string,
		allowed: readonly string[],
	): Record<string, Json> | undefined {
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			this.refuse(path, "must be an object");
			return undefined;
		}
		const record = value as Record<string, Json>;
		for (const key of Object.keys(record)) {
			if (!allowed.includes(key)) {
				this.refuse(
					join(path, key),
					`is not a key here (${allowed.join(", ")})`,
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
			this.refuse(path, "must be a non-empty string");
			return undefined;
		}
		if (pattern && !pattern.test(value)) {
			this.refuse(path, `must be ${what ?? `like ${pattern.source}`}`);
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
			this.refuse(path, "must be a list of strings");
			return [];
		}
		const out: string[] = [];
		value.forEach((item, index) => {
			const at = `${path}[${index}]`;
			const text = this.string(item, at);
			if (text === undefined) return;
			if (each && !each(text, at)) return;
			if (out.includes(text)) {
				this.refuse(at, `repeats "${text}"`);
				return;
			}
			out.push(text);
		});
		return out;
	}

	boolean(value: Json, path: string): boolean {
		if (typeof value !== "boolean") {
			this.refuse(path, "must be true or false");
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
		checker.refuse(path, "must be a path inside the extension, without `..`");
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
		checker.refuse(path, "${git} is only a whole entry of node.fs.read");
		return false;
	}
	for (const match of text.matchAll(VARIABLE)) {
		if (!PLACE_VARIABLES.has(match[1] ?? "")) {
			checker.refuse(
				path,
				`names \${${match[1]}}; only \${root} and \${extension} are known`,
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
			"must be absolute, or start with ${root} or ${extension}",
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
		checker.refuse(path, "must be a path on this Mac: absolute, or under ~/");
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
						checker.refuse(at, "must be an origin, as https://api.github.com");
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
		checker.refuse(path, "must be a list of servers");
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
		]);
		if (!record) return;
		const pkg =
			record.package === undefined
				? undefined
				: checker.string(record.package, join(at, "package"));
		const version =
			record.version === undefined
				? undefined
				: checker.string(record.version, join(at, "version"));
		if (version !== undefined && record.package === undefined)
			checker.refuse(join(at, "version"), "needs a package");
		const section = record.initOptionsSection;
		if (section !== undefined && typeof section !== "string")
			checker.refuse(join(at, "initOptionsSection"), "must be a string");
		const id = checker.string(
			record.id,
			join(at, "id"),
			ID,
			"an id (a letter, then letters, digits, `.`, `_`, `-`)",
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
			checker.refuse(join(at, "command"), "must name the program to run");
		}
		// A word in the extension's directory is DevHub's own
		// (`extensionWords`): one that climbs out of it is not.
		command.forEach((word, index) => {
			if (word.startsWith("${extension}") && word.split("/").includes(".."))
				checker.refuse(
					`${join(at, "command")}[${String(index)}]`,
					"names ${extension} with a `..`, which may leave the extension's directory",
				);
		});
		const languages = checker.strings(record.languages, join(at, "languages"));
		if (languages.length === 0 && Array.isArray(record.languages)) {
			checker.refuse(join(at, "languages"), "must name at least one language");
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
					"must be a settings key (dotted, no empty part)",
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
		checker.refuse(path, "must be an object");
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
		checker.refuse(path, "must be a finite number");
		return undefined;
	}
	if (typeof value === "string") {
		for (const match of value.matchAll(VARIABLE)) {
			if (!SERVER_VARIABLES.has(match[1] ?? "")) {
				checker.refuse(
					path,
					`names \${${match[1]}}; only ${SERVER_OPTION_VARIABLES.map((one) => `\${${one}}`).join(" and ")} are known`,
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
	checker.refuse(path, "must be JSON");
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
				checker.refuse(at, `"${name}" is not a capability`);
			} else if (UI_ONLY.has(name) && role !== "ui") {
				checker.refuse(at, `"${name}" is a ui part's only`);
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
				"a ui part has no Node: it is a Worker with no node flags",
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
				`"${capability}" reaches only what is declared here, and nothing is`,
			);
		} else if (!capabilities.includes(capability) && has) {
			checker.refuse(
				at,
				`declares what "${capability}" reaches, and the part does not declare "${capability}"`,
			);
		}
	}
	if (capabilities.includes("languages") && declared.length === 0) {
		checker.refuse(
			join(path, "capabilities"),
			`"languages" reaches the part's own servers, and it declares none`,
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

/** A key `keys` may name: a YAML or JSON key without quotes, colons or line breaks. */
const KEY = /^[^\s:"'#{}[\],]+$/u;

function fileKinds(
	checker: Checker,
	value: Json,
	path: string,
): Record<string, FileKindManifest> {
	const out: Record<string, FileKindManifest> = {};
	if (value === undefined) return out;
	const record = checker.object(
		value,
		path,
		typeof value === "object" && value !== null ? Object.keys(value) : [],
	);
	for (const [kind, entry] of Object.entries(record ?? {})) {
		const at = join(path, kind);
		if (!ID.test(kind)) {
			checker.refuse(at, "must be named by an id");
			continue;
		}
		const fields = checker.object(entry, at, ["glob", "keys"]);
		if (!fields) continue;
		const glob = checker.strings(fields.glob, join(at, "glob"), (text, g) => {
			if (text.startsWith("/") || text.split("/").includes("..")) {
				checker.refuse(
					g,
					"must be relative to the Workspace's folder, without `..`",
				);
				return false;
			}
			return true;
		});
		if (glob.length === 0 && Array.isArray(fields.glob))
			checker.refuse(join(at, "glob"), "must name at least one glob");
		let keys: string[] | undefined;
		if (fields.keys !== undefined) {
			keys = checker.strings(fields.keys, join(at, "keys"), (text, k) => {
				if (KEY.test(text)) return true;
				checker.refuse(
					k,
					"must be a plain key: no spaces, quotes, `:` or brackets",
				);
				return false;
			});
			if (keys.length === 0 && Array.isArray(fields.keys))
				checker.refuse(
					join(at, "keys"),
					"must name at least one key, or be left out",
				);
		}
		if (glob.length > 0)
			out[kind] = { glob, ...(keys === undefined ? {} : { keys }) };
	}
	return out;
}

function when(
	checker: Checker,
	value: Json,
	path: string,
	kinds: Readonly<Record<string, FileKindManifest>>,
	declared: readonly string[],
): WhenManifest | undefined {
	const record = checker.object(value, path, ["workspaceHas"]);
	if (!record) return undefined;
	const kind = checker.string(record.workspaceHas, join(path, "workspaceHas"));
	if (kind === undefined) return undefined;
	if (kinds[kind] === undefined) {
		// A kind refused for its own problems is said there, not twice.
		if (!declared.includes(kind))
			checker.refuse(
				join(path, "workspaceHas"),
				`names the file kind "${kind}", and files declares no such kind`,
			);
		return undefined;
	}
	return { workspaceHas: kind };
}

function activation(
	checker: Checker,
	value: Json,
	path: string,
): ActivationEvent[] {
	return checker.strings(value, path, (text, at) => {
		if (text === "page" || text === "command" || text === "startup")
			return true;
		if (/^language:[A-Za-z0-9._+-]+$/u.test(text)) return true;
		checker.refuse(
			at,
			`"${text}" is not an activation event (page, command, startup, language:<id>)`,
		);
		return false;
	}) as ActivationEvent[];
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
			"must be person or workspace: whether only the person sets it, or a Workspace's own files may too",
		);
		return undefined;
	}
	const type = record.type;
	const fallback = record.default;
	const at = join(path, "default");
	if (description === undefined) return undefined;
	switch (type) {
		case "string":
			if (typeof fallback !== "string") break;
			return { scope, type, default: fallback, description };
		case "boolean":
			if (typeof fallback !== "boolean") break;
			return { scope, type, default: fallback, description };
		case "number":
			if (typeof fallback !== "number" || !Number.isFinite(fallback)) break;
			return { scope, type, default: fallback, description };
		case "integer":
			if (!Number.isInteger(fallback)) break;
			return { scope, type, default: fallback as number, description };
		default:
			checker.refuse(
				join(path, "type"),
				"must be string, integer, number or boolean",
			);
			return undefined;
	}
	checker.refuse(at, `must be a ${type}`);
	return undefined;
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
	const files = fileKinds(checker, record.files, "files");
	const declaredKinds =
		typeof record.files === "object" && record.files !== null
			? Object.keys(record.files)
			: [];
	const name = checker.string(
		record.name,
		"name",
		NAME,
		"lower case letters, digits and `-`, a letter first",
	);
	if (record.apiVersion !== EXTENSION_API_VERSION) {
		const needs =
			typeof record.apiVersion === "number"
				? record.apiVersion
				: JSON.stringify(record.apiVersion);
		checker.refuse(
			"apiVersion",
			`"${name ?? "this extension"}" is written for DevHub's extension API ${needs}, and this DevHub has API ${EXTENSION_API_VERSION}: it needs a release written for API ${EXTENSION_API_VERSION}`,
		);
	}
	const title = checker.string(record.title, "title");
	const version = checker.string(
		record.version,
		"version",
		VERSION,
		"a version, as 1.2.0",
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
			checker.refuse("parts", "must have at least one part");
	}
	const has = (role: PartRole) => partsRecord?.[role] !== undefined;

	const serverIds = new Map<string, PartRole>();
	for (const role of PART_ROLES) {
		for (const server of parts[role]?.servers ?? []) {
			const other = serverIds.get(server.id);
			if (other) {
				checker.refuse(
					join(join("parts", role), "servers"),
					`server "${server.id}" is declared by the ${other} part too`,
				);
			}
			serverIds.set(server.id, role);
		}
	}

	let editor = false;
	if (record.editor !== undefined) {
		if (typeof record.editor === "boolean") editor = record.editor;
		else checker.refuse("editor", "must be true or false");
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
			const pageWhen =
				pageRecord.when === undefined
					? undefined
					: when(checker, pageRecord.when, "page.when", files, declaredKinds);
			const placement = pageRecord.placement ?? (editor ? "editor" : "side");
			if (placement !== "editor" && placement !== "side") {
				checker.refuse("page.placement", "must be editor or side");
			} else if (placement === "editor" && !editor) {
				checker.refuse(
					"page.placement",
					'only an Editor extension (`"editor": true`) may place its page in the Editor',
				);
			}
			if (!has("ui"))
				checker.refuse(
					"page",
					"a page is drawn by a ui part, and there is none",
				);
			else if (!parts.ui?.capabilities.includes("page") && parts.ui) {
				checker.refuse(
					"parts.ui.capabilities",
					`the page needs the ui part's "page" capability`,
				);
			}
			if (
				pageTitle !== undefined &&
				(placement === "editor" || placement === "side")
			) {
				page = {
					title: pageTitle,
					...(icon !== undefined ? { icon } : {}),
					...(pageWhen !== undefined ? { when: pageWhen } : {}),
					placement,
				};
			}
		}
	} else if (parts.ui?.capabilities.includes("page")) {
		checker.refuse(
			"parts.ui.capabilities",
			`"page" is declared, and the manifest has no page`,
		);
	}

	let command: CommandManifest | undefined;
	if (record.command !== undefined) {
		const commandRecord = checker.object(record.command, "command", [
			"ex",
			"part",
			"palette",
			"task",
		]);
		if (commandRecord) {
			let ex: string | undefined;
			if (commandRecord.ex !== undefined) {
				ex = checker.string(
					commandRecord.ex,
					"command.ex",
					EX,
					"an ex command's name: an upper-case letter, then letters and digits",
				);
				if (ex !== undefined && !editor) {
					checker.refuse(
						"command.ex",
						'only an Editor extension ("editor": true) may add an ex command; use command.palette',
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
				checker.refuse("command.part", "must be ui, machine or toolchain");
			} else if (!has(owner as PartRole)) {
				checker.refuse(
					"command.part",
					`names the ${owner} part, and there is none`,
				);
			}
			const palette: PaletteEntryManifest[] = [];
			if (commandRecord.palette !== undefined) {
				if (!Array.isArray(commandRecord.palette)) {
					checker.refuse("command.palette", "must be a list of { id, title }");
				} else {
					commandRecord.palette.forEach((item, index) => {
						const at = `command.palette[${index}]`;
						const entry = checker.object(item, at, ["id", "title", "when"]);
						if (!entry) return;
						const entryWhen =
							entry.when === undefined
								? undefined
								: when(
										checker,
										entry.when,
										join(at, "when"),
										files,
										declaredKinds,
									);
						const id = checker.string(
							entry.id,
							join(at, "id"),
							ID,
							"a subcommand id",
						);
						const entryTitle = checker.string(entry.title, join(at, "title"));
						if (id !== undefined && entryTitle !== undefined)
							palette.push({
								id,
								title: entryTitle,
								...(entryWhen !== undefined ? { when: entryWhen } : {}),
							});
					});
				}
			}
			const task: TaskEntryManifest[] = [];
			if (commandRecord.task !== undefined) {
				if (!Array.isArray(commandRecord.task)) {
					checker.refuse(
						"command.task",
						"must be a list of { id, title, key?, when? }",
					);
				} else {
					const ids = new Set(palette.map((entry) => entry.id));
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
							"a subcommand id",
						);
						if (id !== undefined && ids.has(id)) {
							checker.refuse(
								join(at, "id"),
								`${id} is already a subcommand of this manifest's command.palette or command.task: one id runs one subcommand`,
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
								"one lower-case letter or digit",
							);
							if (key !== undefined && RESERVED_TASK_KEYS.includes(key)) {
								checker.refuse(
									join(at, "key"),
									`${key} is the task action area's own key`,
								);
								key = undefined;
							} else if (key !== undefined && keys.has(key)) {
								checker.refuse(
									join(at, "key"),
									`${key} is already another command.task entry's key`,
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
										`must be ${TASK_HAS.join(" or ")}`,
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
				};
			}
		}
	}

	const events = activation(checker, record.activation, "activation");
	events.forEach((event, index) => {
		const at = `activation[${index}]`;
		if (event === "page" && record.page === undefined)
			checker.refuse(at, "the manifest has no page");
		if (event === "command" && record.command === undefined)
			checker.refuse(at, "the manifest has no command");
	});

	const secrets: SecretManifest[] = [];
	const slots = new Set<string>();
	if (record.secrets !== undefined) {
		if (!Array.isArray(record.secrets)) {
			checker.refuse(
				"secrets",
				"must be a list of { slot, description, part }",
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
					"a slot name",
				);
				const description = checker.string(
					entry.description,
					join(at, "description"),
				);
				const owner = entry.part;
				if (typeof owner !== "string" || !has(owner as PartRole)) {
					checker.refuse(
						join(at, "part"),
						"must name one of the extension's parts",
					);
					return;
				}
				if (
					!parts[owner as PartRole]?.capabilities.includes("secrets") &&
					parts[owner as PartRole]
				) {
					checker.refuse(
						join(at, "part"),
						`the ${owner} part does not declare "secrets"`,
					);
				}
				if (slot !== undefined && slots.has(slot)) {
					checker.refuse(join(at, "slot"), `repeats "${slot}"`);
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
				`"secrets" is declared, and no slot names the ${role} part`,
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
				checker.refuse(join("settings", key), "must be named by an id");
				continue;
			}
			const read = setting(checker, entry, join("settings", key));
			if (read) settings[key] = read;
		}
	}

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
			files,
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
				{ path: "", message: `is not JSON: ${(error as Error).message}` },
			],
		};
	}
	return validateManifest(value);
}

/** The problems as one message per line, `path: message`. */
export function describeProblems(problems: readonly ManifestProblem[]): string {
	return problems
		.map((p) =>
			p.path === "" ? `manifest ${p.message}` : `${p.path}: ${p.message}`,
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
 * The parts an activation event starts: `page` the ui part; `command` the
 * command's part; `language:<id>` the parts whose servers take that
 * language, else every part; `startup` every part.
 */
export function partsForEvent(
	manifest: ExtensionManifest,
	event: ActivationEvent,
): readonly PartRole[] {
	const present = PART_ROLES.filter(
		(role) => manifest.parts[role] !== undefined,
	);
	if (!manifest.activation.includes(event)) return [];
	if (event === "page") return manifest.page && manifest.parts.ui ? ["ui"] : [];
	if (event === "command")
		return manifest.command ? [manifest.command.part] : [];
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
				"must be a host's name, or <name>/toolchain for its containers",
			);
			continue;
		}
		if (key === "local") {
			checker.refuse(
				path,
				"parts on this Mac have their capabilities at approval; local/toolchain names its containers",
			);
			continue;
		}
		const capabilities: Capability[] = [];
		for (const [index, name] of checker.strings(list, path).entries()) {
			if (isCapability(name)) capabilities.push(name);
			else checker.refuse(`${path}[${index}]`, `"${name}" is not a capability`);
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
					message: `"${capability}" is granted at approval; a host grants only host-sensitive capabilities`,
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
					message: `no ${roles.join(" or ")} part of "${manifest.name}" declares "${capability}"; it grants nothing`,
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

/** An extension's commands as the broker and the shell list them (`ext/commands`, the palette): none without a `command`. */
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
	};
}
