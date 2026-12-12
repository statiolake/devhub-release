/**
 * The settings tree's files, read and written (`SETTINGS_LAYERS` says which
 * there are and which is written; `model/workspaceSettings.ts` merges
 * them): the person's on this Mac, beside DevHub's `settings.toml`, and a
 * Workspace's in its folder on its machine.
 *
 * - **Read** when a Workspace's host starts (`host/configuration`), when an
 *   extension asks (`workspace.settings.get`), and after each write.
 * - **Written** only through the extension API (`workspace.settings.set`),
 *   and only to the layer `SETTINGS_LAYERS` marks `written`, edited in
 *   place (`tomlDocument.ts`: comments and order kept).
 * - **A change** is told to every listener: the Workspace's hosts (their
 *   servers' `workspace/didChangeConfiguration`) and the broker
 *   (`workspace.settings.onDidChange`). Each reader keeps what it was
 *   told and tells only a difference. A write DevHub makes is told at
 *   once; `editor-settings.toml` is watched as `settings.toml` is
 *   (`watchSettingsFile` calls `checkUser`), which reads what has no
 *   Workspace and every Workspace already told again; an edit of a
 *   Workspace's files by hand is read at the next read: the hosts' next
 *   start (`:lsp restart` does not re-read), or an extension's next `get`.
 * - **Person-only keys** (`TreeRules`: the settings that name a program
 *   to run) are taken from a Workspace's own files only when its folder
 *   is trusted (`trusted`); else they are left out and said, and
 *   `workspace.settings.set` refuses them. A change of trust re-reads
 *   (`trustChanged`).
 * - **What could not be taken** (`SettingsProblem`s: a file DevHub could
 *   not open or that is not JSON or TOML, a key that names no setting, a
 *   person-only key it left out) is said in main's log, in the Workspace's
 *   hosts' logs, and to the person as a standing condition of its scope
 *   (`said`), taken down when mended or when the Workspace closes
 *   (`keepOnly`). A file that does not read, or a folder not found, is
 *   what it last gave that did (as a refused `settings.toml` is), empty
 *   if it never did: the servers still start. A language override in VS
 *   Code's file is only logged: it is not wrong there.
 */

import { posix } from "node:path";
import {
	FILE_LAYERS,
	fileLayer,
	parseJsonc,
	personOnlyIn,
	personOnlyText,
	PROGRAM_SETTINGS,
	programTarget,
	programValues,
	inAnyFolder,
	RETIRED_LAYER_FILES,
	retiredLayerFileText,
	settingAt,
	settingsSection,
	settingsTree,
	USER_SETTINGS,
	workspaceSettings,
	withoutSetting,
	WRITTEN_LAYER,
	type FileLayer,
	type TreeRules,
	type SettingsTree,
	type SettingValue,
} from "../../model/workspaceSettings.js";
import {
	parseTomlValue,
	updateTomlDocument,
	type TomlValue,
} from "../../model/tomlDocument.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type { Runtime } from "../runtime/runtime.js";
import type { ProgramToolchain } from "../agent/folderTrust.js";

/**
 * What the extensions declare not read (`rules`): said as the person's,
 * since it is no Workspace's, by this name in the place of a file.
 */
export const RULES_UNREAD = "the installed extensions";

/**
 * A problem said as the person's (`said` with `null`): of their file or
 * the extensions' rules, but a program left out, which is the
 * Workspace's whose servers would run it (and only logged for the servers
 * of every Workspace).
 */
function personScope(problem: SettingsProblem): boolean {
	return (
		(problem.file === USER_SETTINGS || problem.file === RULES_UNREAD) &&
		problem.kind !== "program"
	);
}

/** No file of the tree is bigger than this. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/** Where a Workspace's settings are: its machine and its folder there. */
export interface SettingsPlace {
	readonly folder: string;
	/** The folder's machine: its files are read, and its trust asked, there. */
	readonly machine: Runtime;
	/**
	 * Where its servers run when that is a container (`ProgramToolchain`):
	 * a program setting is that place's path. `unknown`: it has a container
	 * that is not open now, so where a program is cannot be told.
	 */
	readonly toolchain?: ProgramToolchain | { readonly unknown: string };
}

/** A Workspace asked about is not open (`place` has none). */
export class WorkspaceNotOpen extends Error {}

export interface WorkspaceSettingsPorts {
	/**
	 * Where the Workspace's files are; `undefined`: it is not open. A
	 * failure to find it is its files not read.
	 */
	place(workspace: string): Promise<SettingsPlace | undefined>;
	/**
	 * `editor-settings.toml`'s text on this Mac (`undefined`: it is not
	 * there; a failure to read it throws). Absent: no user layer.
	 */
	user?(): Promise<string | undefined>;
	/**
	 * Write `editor-settings.toml` on this Mac (`--persist` and the Settings
	 * window, for an extension's setting). Absent: it is not written.
	 */
	writeUser?(text: string): Promise<void>;
	/**
	 * The folder at `place` is trusted (`main/agent/folderTrust.ts`), as
	 * granted now; nothing is asked. Its own files may then set the
	 * person-only keys (`TreeRules`). Asked of the place the files are read
	 * at, so the two cannot differ.
	 */
	trusted(place: SettingsPlace): Promise<boolean>;
	/**
	 * Why each program (`programTarget`, a path as the place that runs it
	 * names it) may not run, or `undefined` when it may
	 * (`FolderTrust.programsCovered`). `place` undefined: the person's tree,
	 * on this Mac, with no Workspace's folder. `delivered`: by index, a
	 * program DevHub delivered, judged only for being in the folder. A
	 * failure counts every one as in an untrusted folder.
	 */
	programsCovered(
		place: SettingsPlace | undefined,
		targets: readonly string[],
		delivered?: readonly boolean[],
	): Promise<readonly (string | undefined)[]>;
	/**
	 * What the installed extensions declare of the tree
	 * (`extensionTreeRules`): their `person` settings' and servers'
	 * person-only keys, and each setting's type. Asked at each read; one
	 * that throws (the extensions' lock not read) keeps what it last gave.
	 */
	extensionRules(): Omit<TreeRules, "trusted">;
	/**
	 * The `person_only` keys of `settings.toml`'s own servers
	 * (`[editor.language_servers.<name>]`): read at each read, apart from
	 * the extensions', so a lock that does not read never takes them away.
	 */
	settingsPersonOnly(): readonly string[];
	log(line: string): void;
	/**
	 * What of the settings could not be taken, for the person, as a
	 * standing condition of `scope` (`null`: the person's file; else the
	 * Workspace and its folder): called when it differs from what that
	 * scope last said, with none when it no longer holds. A language
	 * override in VS Code's file (`unhonoured`) is not one.
	 */
	said?(scope: SaidScope, problems: readonly SettingsProblem[]): void;
}

/** The tree as read, and what of it could not be read. */
export interface SettingsRead {
	readonly settings: SettingsTree;
	readonly problems: readonly SettingsProblem[];
}

/**
 * A Workspace's tree changed. `restart`: a value taken only because its
 * folder was trusted is no longer taken, so what started on it (its
 * servers) is started again rather than only told.
 */
export type SettingsListener = (
	workspace: string,
	settings: SettingsTree,
	restart: boolean,
) => void;

function isTree(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `raw` (a TOML document's value) with the setting `key` (dotted, an API's
 * name for it) set to `value`, or removed when `undefined`, in tables: a
 * TOML key is what TOML says, so the dots of `key` are its tables.
 */
export function withSetting(
	raw: Readonly<Record<string, unknown>>,
	key: string,
	value: TomlValue | undefined,
): Record<string, TomlValue> {
	const segments = key.split(".");
	if (segments.some((one) => one === ""))
		throw new Error(`${key} is not a setting's name`);
	if (segments.includes("__proto__"))
		throw new Error(
			`${key} has a part __proto__, which DevHub does not take as a setting's name`,
		);
	const place = (
		table: Readonly<Record<string, unknown>>,
		[first = "", ...deeper]: readonly string[],
	): Record<string, unknown> => {
		const out: Record<string, unknown> = { ...table };
		if (deeper.length === 0) {
			if (value === undefined) delete out[first];
			else out[first] = value;
			return out;
		}
		const inner = out[first];
		if (!isTree(inner)) {
			if (value === undefined) return out;
			out[first] = place({}, deeper);
			return out;
		}
		const placed = place(inner, deeper);
		if (Object.keys(placed).length === 0) delete out[first];
		else out[first] = placed;
		return out;
	};
	return place(raw, segments) as Record<string, TomlValue>;
}

export function tomlValue(value: SettingValue, key: string): TomlValue {
	if (value === null)
		throw new Error(
			`${key} cannot be set to null: TOML has none (set it to undefined to remove it)`,
		);
	if (Array.isArray(value))
		return value.map((one: SettingValue) => tomlValue(one, key));
	if (typeof value === "object") {
		const out: Record<string, TomlValue> = {};
		for (const [name, one] of Object.entries(value)) {
			if (name === "__proto__")
				throw new Error(
					`${key}.__proto__ is not a setting's name, so ${key} was not written`,
				);
			out[name] = tomlValue(one, `${key}.${name}`);
		}
		return out;
	}
	return value as TomlValue;
}

function failureText(failure: unknown): string {
	return failure instanceof Error ? failure.message : String(failure);
}

/** A file's text as read: `undefined` when it is not there. */
type FileRead =
	| { readonly text: string | undefined }
	| { readonly failure: string };

/**
 * `text` as `layer`'s file gives it (`SettingsLayer.format`: JSON with
 * comments, empty being nothing, or TOML); a file that is not that, or
 * not an object, throws why. Every read of a layer's file comes here:
 * the hosts' and `settings check`'s.
 */
export function parseLayer(
	layer: FileLayer,
	text: string,
): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed =
			layer.format === "jsonc"
				? text.trim() === ""
					? {}
					: parseJsonc(text)
				: parseTomlValue(text);
	} catch (failure: unknown) {
		throw new Error(`not read: ${failureText(failure)}`);
	}
	if (!isTree(parsed)) throw new Error("not read: it is not an object");
	return parsed;
}

/** What `settings check --file` reads a file as. */
export type SettingsFileKind =
	| { readonly kind: "settings" }
	| { readonly kind: "layer"; readonly layer: FileLayer };

/**
 * The names `settings check --as` takes: DevHub's own file
 * (`settingsName`, its file's name), then the tree's.
 */
export function settingsFileNames(settingsName: string): string[] {
	return [settingsName, ...FILE_LAYERS.map((layer) => layer.fileName)];
}

/**
 * Which file `path` (absolute) is, by its name: a repository's layer by its
 * path in the folder (`SettingsLayer.fileName`), the person's or DevHub's
 * own (`settingsName`) by their own name; or by `as`, one of
 * `settingsFileNames`, for a draft named otherwise. A name none of them
 * has is refused, not guessed.
 */
export function settingsFileKind(
	path: string,
	as: string | undefined,
	settingsName: string,
): SettingsFileKind {
	const of = (name: string): SettingsFileKind | undefined => {
		if (name === settingsName) return { kind: "settings" };
		const layer = FILE_LAYERS.find((one) => one.fileName === name);
		return layer === undefined ? undefined : { kind: "layer", layer };
	};
	if (as !== undefined) {
		const kind = of(as);
		if (kind === undefined)
			throw new Error(
				`--as takes ${settingsFileNames(settingsName).join(", ")}, not ${as}`,
			);
		return kind;
	}
	if (!posix.isAbsolute(path))
		throw new Error(`${path} is not an absolute path`);
	const normal = posix.normalize(path);
	for (const old of Object.keys(RETIRED_LAYER_FILES))
		if (normal.endsWith(`/${old}`))
			throw new Error(`${path}: ${retiredLayerFileText(old)}`);
	for (const layer of FILE_LAYERS)
		if (layer.owner === "repository" && normal.endsWith(`/${layer.fileName}`))
			return { kind: "layer", layer };
	const kind = of(posix.basename(normal));
	if (kind !== undefined) return kind;
	throw new Error(
		`${path} is not a settings file DevHub knows by its name (${settingsFileNames(settingsName).join(", ")}); say which it is with --as`,
	);
}

/**
 * What `text`, as `layer`'s file, gives that DevHub could not take (`settings
 * check`): what a read of it would say, under the same merge and `rules`
 * (the declared types, and the person-only keys under the trust given).
 */
export function layerFileProblems(
	layer: FileLayer,
	text: string,
	rules: TreeRules,
): SettingsProblem[] {
	let flat: Record<string, unknown>;
	try {
		flat = parseLayer(layer, text);
	} catch (failure: unknown) {
		return [
			{ file: layer.fileName, kind: "unread", message: failureText(failure) },
		];
	}
	const problems: SettingsProblem[] = [];
	workspaceSettings({ [layer.id]: flat }, problems, rules);
	return problems;
}

/** Whose problems `said` is about: the person's file, or one Workspace's. */
export type SaidScope = {
	readonly workspace: string;
	readonly folder: string;
} | null;

export class WorkspaceSettings {
	readonly #ports: WorkspaceSettingsPorts;
	readonly #told = new Map<string, string>();
	readonly #listeners = new Set<SettingsListener>();
	readonly #personListeners = new Set<(settings: SettingsTree) => void>();
	readonly #readListeners = new Set<
		(workspace: string | null, settings: SettingsTree) => void
	>();
	/** The person's tree as `personState` last told it; `undefined`: never asked. */
	#personTold: string | undefined;
	/** One write at a time per Workspace. */
	readonly #writing = new Map<string, Promise<unknown>>();
	/**
	 * What each file last gave that was read whole, by `#key`: what stands
	 * for it while it does not read.
	 */
	readonly #lastGood = new Map<string, Record<string, unknown>>();
	/** What each scope last said (`said`), by `#scopeKey`, with the scope. */
	readonly #said = new Map<
		string,
		{ readonly text: string; readonly scope: SaidScope }
	>();
	/** Each Workspace's folder as `place` last gave it. */
	readonly #folders = new Map<string, string>();
	/**
	 * Told one more each time trust changes (`trustChanged`): a read that
	 * saw it change while it ran is read again, so what it tells is never of
	 * the trust before.
	 */
	#trustGeneration = 0;
	/**
	 * Where each Workspace's files were last found (`#placeKey`): what is
	 * kept of its folder (its trust, its files' last good) is of that place,
	 * and goes when the Workspace is found elsewhere (relocated).
	 */
	readonly #placed = new Map<string, string>();
	/** What each Workspace's tree last took only because its folder is trusted (`SettingsListener`'s `restart`). */
	readonly #takenByTrust = new Map<string, readonly string[]>();
	/** What each Workspace's settings last left out, for its scope (`#sayWorkspace`). */
	readonly #settingsSaid = new Map<string, readonly SettingsProblem[]>();
	/** What each Workspace's hosts left out of their servers, by host (`serverProblems`). */
	readonly #serversSaid = new Map<
		string,
		Map<string, readonly SettingsProblem[]>
	>();
	/** One read at a time per Workspace (`state`), so the last told is the last read. */
	readonly #reading = new Map<string, Promise<unknown>>();

	constructor(ports: WorkspaceSettingsPorts) {
		this.#ports = ports;
	}

	onDidChange(listener: SettingsListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/**
	 * Every read's tree, told or not (`null`: what has no Workspace's):
	 * what the Editor pages are given of the extensions' settings follows
	 * each, a first read too.
	 */
	onDidRead(
		listener: (workspace: string | null, settings: SettingsTree) => void,
	): () => void {
		this.#readListeners.add(listener);
		return () => this.#readListeners.delete(listener);
	}

	/** The tree of what has no Workspace (`personState`) changed. */
	onDidChangePerson(listener: (settings: SettingsTree) => void): () => void {
		this.#personListeners.add(listener);
		return () => this.#personListeners.delete(listener);
	}

	static #key(workspace: string | null, file: string): string {
		return `${workspace ?? ""}\u0000${file}`;
	}

	static #placeKey(place: SettingsPlace): string {
		return `${place.machine.id}\u0000${place.folder}`;
	}

	/**
	 * The Workspace's files are at `place` now: what was kept of another
	 * place (its files' last good) is dropped, so a folder is never taken
	 * under what another gave. Trust is not kept at all: each read asks it
	 * of the place read (`#trust`).
	 */
	#at(workspace: string, place: SettingsPlace): void {
		const key = WorkspaceSettings.#placeKey(place);
		const was = this.#placed.get(workspace);
		if (was === key) return;
		this.#placed.set(workspace, key);
		if (was === undefined) return;
		for (const layer of FILE_LAYERS)
			this.#lastGood.delete(WorkspaceSettings.#key(workspace, layer.fileName));
		this.#ports.log(
			`${workspace} is found at ${place.folder}${place.machine.where} now, so what its other folder's files last gave is dropped`,
		);
	}

	static #scopeKey(scope: SaidScope): string {
		return scope === null ? "" : `w:${scope.workspace}`;
	}

	/**
	 * A layer's file parsed (`parseLayer`), or, when it could not be read or
	 * parsed, what it last gave that was (said in `problems` with which it
	 * is). `undefined` text: the file is not there, and nothing stands for
	 * it. `keep`: what is read is kept as its last good; a look that only
	 * inspects (`inspect`) keeps nothing.
	 */
	#layer(
		workspace: string | null,
		layer: FileLayer,
		read: FileRead,
		problems: SettingsProblem[],
		keep: boolean,
	): Record<string, unknown> | undefined {
		const key = WorkspaceSettings.#key(workspace, layer.fileName);
		const fallBack = (why: string): Record<string, unknown> | undefined => {
			const last = this.#lastGood.get(key);
			problems.push({
				file: layer.fileName,
				kind: "unread",
				message:
					why +
					(last === undefined
						? "; it counts as empty until it reads"
						: "; what it last gave stays in effect until it reads"),
			});
			return last;
		};
		if ("failure" in read) return fallBack(`could not be read${read.failure}`);
		if (read.text === undefined) {
			if (keep) this.#lastGood.delete(key);
			return undefined;
		}
		let parsed: Record<string, unknown>;
		try {
			parsed = parseLayer(layer, read.text);
		} catch (failure: unknown) {
			return fallBack(failureText(failure));
		}
		if (keep) this.#lastGood.set(key, parsed);
		return parsed;
	}

	async #text(place: SettingsPlace, relative: string): Promise<FileRead> {
		const path = posix.join(place.folder, relative);
		try {
			if ((await place.machine.stat(path)) !== "file")
				return { text: undefined };
			return {
				text: await place.machine.readTextFile(path, MAX_SETTINGS_BYTES),
			};
		} catch (failure: unknown) {
			return { failure: `${place.machine.where}: ${failureText(failure)}` };
		}
	}

	/** `editor-settings.toml` read now, parsed; what is wrong with it in `problems`. */
	async #user(
		problems: SettingsProblem[],
		keep: boolean,
	): Promise<Record<string, unknown> | undefined> {
		let read: FileRead;
		if (this.#ports.user === undefined) read = { text: undefined };
		else
			try {
				read = { text: await this.#ports.user() };
			} catch (failure: unknown) {
				read = { failure: `: ${failureText(failure)}` };
			}
		return this.#layer(null, fileLayer(USER_SETTINGS), read, problems, keep);
	}

	/**
	 * `problems` for the person, when they are not what `scope` last said:
	 * none left takes what it said down (`said` with none).
	 */
	#say(scope: SaidScope, problems: readonly SettingsProblem[]): void {
		const shown = problems.filter((one) => one.kind !== "unhonoured");
		const key = WorkspaceSettings.#scopeKey(scope);
		const text = shown.map(settingsProblemText).join("\n");
		if ((this.#said.get(key)?.text ?? "") === text) return;
		if (text === "") this.#said.delete(key);
		else this.#said.set(key, { text, scope });
		this.#ports.said?.(scope, shown);
	}

	/**
	 * The Workspace's tree from every layer, with what could not be taken.
	 * Its folder not found is each of its files not read (what they last
	 * gave stands); whether it is trusted not told counts as not trusted.
	 * A Workspace that is not open throws.
	 */
	async #compute(
		workspace: string,
		keep: boolean,
		unsettled?: string,
	): Promise<
		SettingsRead & {
			readonly folder: string | undefined;
			readonly takenByTrust: readonly string[];
		}
	> {
		const problems: SettingsProblem[] = [];
		const flat: { [id in FileLayer["id"]]?: Record<string, unknown> } = {};
		flat.person = await this.#user(problems, keep);
		let place: SettingsPlace | undefined;
		let placeFailure: string | undefined;
		try {
			place = await this.#ports.place(workspace);
			if (place === undefined)
				throw new WorkspaceNotOpen(
					`the workspace ${workspace} is no longer open`,
				);
		} catch (failure: unknown) {
			if (failure instanceof WorkspaceNotOpen) throw failure;
			placeFailure = `: its folder could not be found: ${failureText(failure)}`;
		}
		if (place !== undefined) this.#at(workspace, place);
		for (const layer of FILE_LAYERS) {
			if (layer.owner !== "repository") continue;
			const read: FileRead =
				place === undefined
					? { failure: placeFailure ?? "" }
					: await this.#text(place, layer.fileName);
			flat[layer.id] = this.#layer(workspace, layer, read, problems, keep);
		}
		// A file left at a layer's old name is said, not passed over.
		if (place !== undefined)
			for (const old of Object.keys(RETIRED_LAYER_FILES)) {
				const path = posix.join(place.folder, old);
				let kind: string;
				try {
					kind = await place.machine.stat(path);
				} catch (failure: unknown) {
					problems.push({
						file: old,
						kind: "unread",
						message: `could not be looked for${place.machine.where}: ${failureText(failure)}`,
					});
					continue;
				}
				if (kind !== "absent")
					problems.push({
						file: old,
						kind: "unread",
						message: retiredLayerFileText(old),
					});
			}
		// Trust that will not hold still (`unsettled`): read as untrusted,
		// and no program named at all, whoever's file names it.
		const trusted = unsettled === undefined && (await this.#trust(place));
		const programCovered =
			unsettled === undefined
				? await this.#programsCovered(
						place === undefined
							? {
									unknown: `its folder could not be found${placeFailure ?? ""}`,
								}
							: place,
						flat,
					)
				: () => unsettled;
		const takenByTrust: string[] = [];
		let settings = workspaceSettings(
			flat,
			problems,
			{
				...this.rules(problems),
				trusted,
				programCovered,
			},
			takenByTrust,
		);
		if (unsettled !== undefined) {
			for (const key of PROGRAM_SETTINGS)
				settings = withoutSetting(settings, key);
			problems.push({
				file: "the trust",
				kind: "program",
				message: `${unsettled}, so the settings are read as untrusted, with no program named`,
			});
		}
		return {
			settings,
			problems,
			folder: place?.folder,
			takenByTrust: [...new Set(takenByTrust)].sort(),
		};
	}

	/**
	 * Why each `PROGRAM_SETTINGS` value of `flat`'s layers may not run
	 * there (`programsCovered`), as `TreeRules.programCovered` asks it: the
	 * program it names as the place that runs it names it (`programTarget`,
	 * resolved in its folder there). `place` undefined: the person's tree,
	 * whose servers serve every Workspace, so a relative value names no
	 * program. What cannot be told counts as not allowed, with why.
	 */
	async #programsCovered(
		place: SettingsPlace | { readonly unknown: string } | undefined,
		flat: { readonly [id in FileLayer["id"]]?: Record<string, unknown> },
	): Promise<(key: string, value: string) => string | undefined> {
		const asked: { key: string; value: string }[] = [];
		for (const layer of FILE_LAYERS) {
			const one = flat[layer.id];
			if (one === undefined) continue;
			const tree = settingsTree(one, [], layer);
			for (const key of PROGRAM_SETTINGS)
				for (const value of programValues(tree, key))
					if (!asked.some((was) => was.key === key && was.value === value))
						asked.push({ key, value });
		}
		const answers = new Map<string, string | undefined>();
		const id = (key: string, value: string): string => `${key}\u0000${value}`;
		const judged = (key: string, value: string): string | undefined =>
			answers.has(id(key, value))
				? answers.get(id(key, value))
				: "it was not looked at";
		if (asked.length === 0) return judged;
		if (place !== undefined && "unknown" in place) {
			for (const { key, value } of asked)
				answers.set(
					id(key, value),
					`where it is cannot be told: ${place.unknown}`,
				);
			return judged;
		}
		if (
			place !== undefined &&
			place.toolchain !== undefined &&
			"unknown" in place.toolchain
		) {
			for (const { key, value } of asked)
				answers.set(
					id(key, value),
					`where it is cannot be told: ${place.toolchain.unknown}`,
				);
			return judged;
		}
		const folder =
			place === undefined
				? undefined
				: ((place.toolchain as ProgramToolchain | undefined)?.folder ??
					place.folder);
		const targets: string[] = [];
		const of: { key: string; value: string }[] = [];
		for (const { key, value } of asked) {
			if (folder === undefined && inAnyFolder(value)) {
				answers.set(
					id(key, value),
					"the servers of every Workspace have no folder for it to be in",
				);
				continue;
			}
			of.push({ key, value });
			targets.push(programTarget(key, value, folder ?? "/"));
		}
		let covered: readonly (string | undefined)[] = [];
		if (targets.length > 0)
			try {
				covered = await this.#ports.programsCovered(place, targets);
				if (covered.length !== targets.length)
					throw new Error(
						`${String(covered.length)} answers came for ${String(targets.length)} programs`,
					);
			} catch (failure: unknown) {
				const why = `where it is could not be told, so it counts as in an untrusted folder: ${failureText(failure)}`;
				covered = targets.map(() => why);
			}
		of.forEach(({ key, value }, at) =>
			answers.set(id(key, value), covered[at]),
		);
		return judged;
	}

	/** What `extensionRules` last gave (none before it gave anything). */
	#lastRules: Omit<TreeRules, "trusted"> = { personOnly: [], declared: [] };

	/**
	 * What the merge enforces but trust: DevHub's program settings,
	 * `settings.toml`'s servers' `person_only` (read each time) and what the
	 * extensions declare (`settings check` holds a file to it too). The
	 * extensions' not read keeps what they last gave (the parts it was told
	 * for may still run), and is a problem in `problems` (said once, as the
	 * person's: `RULES_UNREAD`).
	 */
	rules(problems?: SettingsProblem[]): Omit<TreeRules, "trusted"> {
		let extensions: Omit<TreeRules, "trusted">;
		try {
			extensions = this.#ports.extensionRules();
			this.#lastRules = extensions;
		} catch (failure: unknown) {
			extensions = this.#lastRules;
			const problem: SettingsProblem = {
				file: RULES_UNREAD,
				kind: "unread",
				message: `what the installed extensions declare of the settings could not be read, so what was last read stands: ${failureText(failure)}`,
			};
			// Said with a read's problems; else (a write, a check) logged.
			if (problems !== undefined) problems.push(problem);
			else this.#ports.log(settingsProblemText(problem));
		}
		return {
			personOnly: [
				...PROGRAM_SETTINGS,
				...this.#ports.settingsPersonOnly(),
				...extensions.personOnly,
			],
			declared: extensions.declared,
		};
	}

	/**
	 * Whether the Workspace's folder at `place` is trusted, asked at each
	 * read (one git run on its machine), never kept: a change of it a read
	 * sees (its repository, a grant) is what that read takes, and a value
	 * that goes with it restarts the servers (`SettingsListener`). One not
	 * told is `unknown`.
	 */
	async #trust(
		place: SettingsPlace | undefined,
	): Promise<TreeRules["trusted"]> {
		if (place === undefined)
			return { unknown: "its folder could not be found" };
		try {
			return await this.#ports.trusted(place);
		} catch (failure: unknown) {
			return { unknown: failureText(failure) };
		}
	}

	/** What the Workspace's settings and its hosts' servers left out, said for it. */
	#sayWorkspace(workspace: string): void {
		this.#say(
			{
				workspace,
				folder: this.#folders.get(workspace) ?? workspace,
			},
			[
				...(this.#settingsSaid.get(workspace) ?? []),
				...[...(this.#serversSaid.get(workspace)?.values() ?? [])].flat(),
			],
		);
	}

	/**
	 * Why each program a server of `workspace` would run may not
	 * (`programsCovered`, the port): `targets` as the place that runs it
	 * names them, its machine or its container (`where`). Where the
	 * Workspace is, or its container, not known: every one, with why.
	 */
	async programsCovered(
		workspace: string | undefined,
		targets: readonly string[],
		where: "machine" | "toolchain",
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		const all = (why: string) => targets.map(() => why);
		const covered = async (
			place: SettingsPlace | undefined,
		): Promise<readonly (string | undefined)[]> => {
			try {
				return await this.#ports.programsCovered(place, targets, delivered);
			} catch (failure: unknown) {
				return all(
					`where it is could not be told, so it counts as in an untrusted folder: ${failureText(failure)}`,
				);
			}
		};
		// The UI host's: on this Mac, in no folder.
		if (workspace === undefined) return covered(undefined);
		let place: SettingsPlace | undefined;
		try {
			place = await this.#ports.place(workspace);
		} catch (failure: unknown) {
			return all(
				`where it is cannot be told: its folder could not be found: ${failureText(failure)}`,
			);
		}
		if (place === undefined)
			return all(`where it is cannot be told: ${workspace} is no longer open`);
		if (where === "machine")
			return covered({ folder: place.folder, machine: place.machine });
		// A container's paths with no container known to take them through.
		if (place.toolchain === undefined)
			return all(
				`where it is cannot be told: ${workspace}'s servers run in a container, and no container is known for it`,
			);
		if ("unknown" in place.toolchain)
			return all(`where it is cannot be told: ${place.toolchain.unknown}`);
		return covered(place);
	}

	/** What `source` (one of the Workspace's hosts) left out of its servers: said for the Workspace. */
	serverProblems(
		workspace: string,
		source: string,
		problems: readonly SettingsProblem[],
	): void {
		let bySource = this.#serversSaid.get(workspace);
		if (bySource === undefined) {
			if (problems.length === 0) return;
			bySource = new Map();
			this.#serversSaid.set(workspace, bySource);
		}
		if (problems.length === 0) bySource.delete(source);
		else bySource.set(source, problems);
		if (bySource.size === 0) this.#serversSaid.delete(workspace);
		for (const problem of problems)
			this.#ports.log(
				`the servers of ${workspace} (${source}): ${settingsProblemText(problem)}`,
			);
		this.#sayWorkspace(workspace);
	}

	/**
	 * The Workspace's settings now, as one tree, with what could not be
	 * taken; a change since last told is told, and what could not be taken
	 * is said (`said`) when it differs from what was.
	 */
	state(workspace: string): Promise<SettingsRead> {
		const before = this.#reading.get(workspace) ?? Promise.resolve();
		const done = before
			.catch(() => undefined)
			.then(() => this.#state(workspace));
		this.#reading.set(workspace, done);
		const forget = (): void => {
			if (this.#reading.get(workspace) === done)
				this.#reading.delete(workspace);
		};
		done.then(forget, forget);
		return done;
	}

	async #state(workspace: string): Promise<SettingsRead> {
		let read: SettingsRead & {
			readonly folder: string | undefined;
			readonly takenByTrust: readonly string[];
		};
		for (let tries = 1; ; tries += 1) {
			const generation = this.#trustGeneration;
			read = await this.#compute(workspace, true);
			if (generation === this.#trustGeneration) break;
			// Trust changed while it was read: what was read may be of the
			// trust before, so it is read again (the change's own re-read
			// follows this one, so a last change is never missed).
			if (tries === 3) {
				// What it would be under no settled trust; the read that
				// follows the last change tells what it is.
				read = await this.#compute(
					workspace,
					true,
					`which folders are trusted changed each time they were read (${String(tries)} times)`,
				);
				break;
			}
		}
		const { settings, problems, folder, takenByTrust } = read;
		const before = this.#takenByTrust.get(workspace) ?? [];
		this.#takenByTrust.set(workspace, takenByTrust);
		const restart = before.some((key) => !takenByTrust.includes(key));
		if (folder !== undefined) this.#folders.set(workspace, folder);
		const shownFolder = folder ?? this.#folders.get(workspace) ?? workspace;
		for (const problem of problems)
			this.#ports.log(
				`the settings of ${workspace} (${shownFolder}): ${settingsProblemText(problem)}`,
			);
		// A program left out is this Workspace's to say, whichever file set
		// it: it is its folder's trust, or its servers, that keep it out.
		this.#say(null, problems.filter(personScope));
		this.#settingsSaid.set(
			workspace,
			problems.filter((one) => !personScope(one)),
		);
		this.#sayWorkspace(workspace);
		for (const listener of this.#readListeners) listener(workspace, settings);
		const json = JSON.stringify(settings);
		const told = this.#told.get(workspace);
		this.#told.set(workspace, json);
		if (told !== undefined && (told !== json || restart))
			for (const listener of this.#listeners)
				listener(workspace, settings, restart);
		return { settings, problems };
	}

	/**
	 * The Workspace's settings as `state` would read them, with nothing
	 * done: nothing said, told, logged or kept (`settings check --workspace`).
	 */
	async inspect(workspace: string): Promise<SettingsRead> {
		const { settings, problems } = await this.#compute(workspace, false);
		return { settings, problems };
	}

	/** The Workspace's settings now, as one tree; a change since last told is told. */
	async read(workspace: string): Promise<SettingsTree> {
		return (await this.state(workspace)).settings;
	}

	/**
	 * `editor-settings.toml`'s watch fired: what has no Workspace
	 * (`personState`) and every Workspace already told are read again, each
	 * telling its listeners only what differs from what it told them.
	 */
	async checkUser(): Promise<void> {
		if (this.#ports.user === undefined) return;
		await this.personState();
		await this.#readToldAgain(`${USER_SETTINGS} changed`);
	}

	/**
	 * Which folders are trusted changed (Settings ▸ Trust, or an Agent's
	 * question answered): every Workspace already told is read again, since
	 * what its own files may set is what changed.
	 */
	async trustChanged(): Promise<void> {
		this.#trustGeneration += 1;
		await this.#readToldAgain(
			"which folders are trusted changed",
			// One being read for the first time is read again too: what it
			// will tell is of the trust before.
			[...this.#reading.keys()],
		);
	}

	/**
	 * What the extensions declare changed (one installed, removed, enabled
	 * or updated): what has no Workspace and every Workspace already told
	 * are read again under it.
	 */
	async rulesChanged(): Promise<void> {
		await this.personState();
		await this.#readToldAgain("what the extensions declare changed");
	}

	async #readToldAgain(
		after: string,
		also: readonly string[] = [],
	): Promise<void> {
		for (const workspace of new Set([...this.#told.keys(), ...also])) {
			try {
				await this.state(workspace);
			} catch (failure: unknown) {
				if (!(failure instanceof WorkspaceNotOpen)) throw failure;
				this.#ports.log(
					`the settings of ${workspace} were not read again after ${after}: ${failure.message}`,
				);
				this.#forget(workspace);
			}
		}
	}

	/**
	 * The Workspaces open now: what is kept of any other (what it was told,
	 * said and last read) goes, and what was said of it is taken down.
	 */
	keepOnly(open: readonly string[]): void {
		const kept = new Set(open);
		const known = new Set([
			...this.#told.keys(),
			...this.#folders.keys(),
			...[...this.#said.values()].flatMap(({ scope }) =>
				scope === null ? [] : [scope.workspace],
			),
		]);
		for (const workspace of known)
			if (!kept.has(workspace)) this.#forget(workspace);
	}

	#forget(workspace: string): void {
		this.#told.delete(workspace);
		this.#folders.delete(workspace);
		this.#placed.delete(workspace);
		this.#takenByTrust.delete(workspace);
		this.#settingsSaid.delete(workspace);
		this.#serversSaid.delete(workspace);
		for (const layer of FILE_LAYERS)
			this.#lastGood.delete(WorkspaceSettings.#key(workspace, layer.fileName));
		const said = this.#said.get(`w:${workspace}`);
		if (said !== undefined) this.#say(said.scope, []);
	}

	/**
	 * The tree of what has no Workspace — the UI host's servers, which serve
	 * every one: the layers up to the person's (`SETTINGS_LAYERS`), with what
	 * could not be taken, which is said; a change since last asked is told
	 * (`onDidChangePerson`).
	 */
	async personState(): Promise<SettingsRead> {
		const problems: SettingsProblem[] = [];
		const person = await this.#user(problems, true);
		// No repository's layer is read, so whose folder is trusted does not count.
		const settings = workspaceSettings({ person }, problems, {
			...this.rules(problems),
			programCovered: await this.#programsCovered(undefined, { person }),
			trusted: false,
		});
		for (const problem of problems)
			this.#ports.log(`the settings: ${settingsProblemText(problem)}`);
		// A program left out of the servers of every Workspace is in the
		// log only: no Workspace of the person's is at fault.
		this.#say(null, problems.filter(personScope));
		for (const listener of this.#readListeners) listener(null, settings);
		const json = JSON.stringify(settings);
		const told = this.#personTold;
		this.#personTold = json;
		if (told !== undefined && told !== json)
			for (const listener of this.#personListeners) listener(settings);
		return { settings, problems };
	}

	/** A section of `read`, or all of it. */
	async get(
		workspace: string,
		section: string | undefined,
	): Promise<SettingValue> {
		return settingsSection(await this.read(workspace), section);
	}

	/**
	 * Set `key` (dotted) in the written layer (`WRITTEN_LAYER`) to `value`, or remove it
	 * when `undefined`; the merged settings after, told to the listeners.
	 */
	set(
		workspace: string,
		key: string,
		value: SettingValue | undefined,
	): Promise<SettingsTree> {
		const before = this.#writing.get(workspace) ?? Promise.resolve();
		const done = before
			.catch(() => undefined)
			.then(() => this.#set(workspace, key, value));
		this.#writing.set(workspace, done);
		return done;
	}

	async #set(
		workspace: string,
		key: string,
		value: SettingValue | undefined,
	): Promise<SettingsTree> {
		const file = WRITTEN_LAYER.fileName;
		// What the listeners have, so the write's change is told to them.
		if (!this.#told.has(workspace)) await this.read(workspace);
		const place = await this.#ports.place(workspace);
		if (place === undefined)
			throw new WorkspaceNotOpen(
				`the workspace ${workspace} is no longer open, so ${key} was not written`,
			);
		// Its trust is of the folder written to.
		this.#at(workspace, place);
		if (value !== undefined) {
			const refused = personOnlyIn(
				settingAt(key, value),
				this.rules().personOnly,
			);
			if (refused.length > 0) {
				const trusted = await this.#trust(place);
				if (trusted !== true)
					throw new Error(
						`${key} was not written to ${file}: ${refused.map((one) => personOnlyText(one, trusted)).join("; ")}`,
					);
			}
		}
		const path = posix.join(place.folder, file);
		const kind = await place.machine.stat(path);
		const source =
			kind === "file"
				? await place.machine.readTextFile(path, MAX_SETTINGS_BYTES)
				: "";
		let raw: Record<string, unknown>;
		try {
			raw = parseTomlValue(source);
		} catch (failure: unknown) {
			throw new Error(
				`${file} is not TOML, so ${key} was not written: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
		const desired = withSetting(
			raw,
			key,
			value === undefined ? undefined : tomlValue(value, key),
		);
		const text = updateTomlDocument(source, desired);
		if (kind === "absent") {
			const made = await place.machine.exec({
				argv: ["/bin/sh", "-c", 'mkdir -p -- "$1"', "sh", posix.dirname(path)],
				deadline: OperationDeadline.in(30_000),
				cancel: new CancellationToken(),
				limits: {
					stdoutBytes: 4096,
					stderrBytes: 4096,
					overflow: { kind: "truncate" },
				},
			});
			if (made.code !== 0)
				throw new Error(
					`${posix.dirname(path)} could not be made${place.machine.where}: ${made.stderr.toString("utf8").trim() || `exit ${String(made.code)}`}`,
				);
		}
		await place.machine.writeTextFile(path, text, 0o644);
		// `read` tells the listeners, since it differs from what was read first.
		return this.read(workspace);
	}

	/**
	 * Set `key` (dotted) in the person's `editor-settings.toml` to `value`,
	 * or remove it when `undefined`, edited in place (comments and layout
	 * kept); then every tree is read again (`checkUser`), as when the file
	 * is edited by hand.
	 */
	setPerson(key: string, value: SettingValue | undefined): Promise<void> {
		const before = this.#writing.get(PERSON_WRITE) ?? Promise.resolve();
		const done = before
			.catch(() => undefined)
			.then(() => this.#setPerson(key, value));
		this.#writing.set(PERSON_WRITE, done);
		return done;
	}

	async #setPerson(
		key: string,
		value: SettingValue | undefined,
	): Promise<void> {
		const file = USER_SETTINGS;
		const { user, writeUser } = this.#ports;
		if (user === undefined || writeUser === undefined)
			throw new Error(`${file} is not written here, so ${key} was not`);
		const source = (await user()) ?? "";
		let raw: Record<string, unknown>;
		try {
			raw = parseTomlValue(source);
		} catch (failure: unknown) {
			throw new Error(
				`${file} is not TOML, so ${key} was not written: ${failure instanceof Error ? failure.message : String(failure)}`,
			);
		}
		const desired = withSetting(
			raw,
			key,
			value === undefined ? undefined : tomlValue(value, key),
		);
		await writeUser(updateTomlDocument(source, desired));
		await this.checkUser();
	}
}

/** The person's file's writes, one at a time, by this key of `#writing`. */
const PERSON_WRITE = "\u0000person";
