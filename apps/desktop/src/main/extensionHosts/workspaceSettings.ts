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
 *   Workspace and every Workspace already told again. A Workspace's files
 *   have no watch of their own: one the Editor saves, or sees changed
 *   while it has it open, is read again at once (`fileChanged`); an edit
 *   made elsewhere while it is not open there, at the next read: the
 *   hosts' next start (`:lsp restart` does not re-read), or an extension's
 *   next `get`.
 * - **Trust.** A Workspace's own files are read, and written, only when
 *   its folder is trusted (`trust`), whatever is in them: what a server
 *   does with a key is not DevHub's to know. Else a file that is there is
 *   left unopened. What else waits for the folder's trust asks it here
 *   (`whyUntrusted`: its language servers, its extensions' parts), and what
 *   the Workspace goes without is said as one (`untrusted`,
 *   `onDidChangeUntrusted`): what the person is shown, with the way to trust
 *   the folder. A change of trust re-reads (`trustChanged`).
 * - **What could not be taken** (`SettingsProblem`s: a file DevHub could
 *   not open or that is not JSON or TOML, a key that names no setting, a
 *   program it may not name) is said in main's log, in the Workspace's
 *   hosts' logs, and to the person as a standing condition of its scope
 *   (`said`), taken down when mended or when the Workspace closes
 *   (`keepOnly`). A file that does not read, or a folder not found, or
 *   whose trust cannot be told, is what it last gave that did (as a refused
 *   `settings.toml` is), empty if it never did or trust has changed since:
 *   the servers still start. A language override in VS
 *   Code's file is only logged: it is not wrong there.
 */

import type { WorkspaceSide } from "../../model/workspaceFile.js";
import { sameJson } from "../../model/jsonValue.js";
import type { WorkspaceId } from "../../model/ids.js";
import { withoutStop } from "../../model/cutText.js";
import { inTurn, type Turns } from "../../model/inTurn.js";
import { isTable } from "../../model/tomlValue.js";
import { failureText } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import type { JsonValue } from "../../model/jsonValue.js";
import { posix } from "node:path";
import { folderKey } from "../../model/location.js";
import {
	FILE_LAYERS,
	fileLayer,
	parseJsonc,
	PROGRAM_SETTINGS,
	programTarget,
	programValues,
	inAnyFolder,
	REPOSITORY_LAYERS,
	RETIRED_LAYER_FILES,
	retiredLayerFileText,
	settingsSection,
	settingsTree,
	untrustedText,
	waitsForTrustText,
	USER_SETTINGS,
	workspaceSettings,
	withoutSetting,
	WRITTEN_LAYER,
	type FileLayer,
	type TreeRules,
	type SettingsTree,
	type ProgramSetting,
	layerOfFile,
} from "../../model/workspaceSettings.js";
import { settingsFileHas } from "../../model/configTables/index.js";
import { parseTomlValue } from "../../model/tomlSource.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../model/settingsProblems.js";
import { type Runtime } from "../runtime/runtime.js";
import { readText, readWholeText, writeOver } from "../runtime/wholeText.js";
import { machineNote, machineWhere } from "../../model/machineName.js";
import {
	trustWords,
	type TrustOf,
	type ProgramToolchain,
} from "../trust/folderTrust.js";
import { TrustEpoch, whyNotRun } from "./trustGate.js";
import type { UntrustedFolder } from "../../model/trust.js";
import { type Reason, reasonIn, Refusal } from "../../model/refusal.js";
import { settingWritten } from "../../model/settingWritten.js";
import { failureReason } from "../failureReason.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import type { HeldFile } from "../shell/heldFile.js";
import { isAbsolutePath } from "../../model/pathNames.js";

/**
 * What the extensions declare not read (`rules`): said as the person's,
 * since it is no Workspace's, by this name in the place of a file.
 */
export const RULES_UNREAD = "インストールされた拡張機能";

/** What stands in the place of a file for a problem of the trust itself: it could not be judged. */
export const TRUST_CHECK = "信頼";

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

/** Where the servers of `place` run, when that is a container that is open. */
export function knownToolchain(
	place: SettingsPlace | undefined,
): ProgramToolchain | undefined {
	const toolchain = place?.toolchain;
	return toolchain === undefined || "unknown" in toolchain
		? undefined
		: toolchain;
}

export interface WorkspaceSettingsPorts {
	/**
	 * Where the Workspace's files are; `undefined`: it is not open. A
	 * failure to find it is its files not read.
	 */
	place(workspace: WorkspaceId): Promise<SettingsPlace | undefined>;
	/**
	 * `editor-settings.toml`'s text on this Mac (`undefined`: it is not
	 * there; a failure to read it throws). Absent: no user layer.
	 */
	user?(): Promise<string | undefined>;
	/**
	 * Write `editor-settings.toml` on this Mac (`--persist` and the Settings
	 * window, for an extension's setting). Absent: it is not written.
	 */
	readonly writeUser?: HeldFile["write"];
	/**
	 * Whether the folder at `place` is trusted (`FolderTrust.trustOf`), as granted
	 * now; nothing is asked. Its own files are read only when it is trusted.
	 * Asked of the place the files are read at, so the two cannot differ.
	 * `root`: whether another folder, where a server would start, is
	 * (`FolderTrust.trustOfRoot`), as the place that runs it names it (`place`
	 * has a toolchain when that is one).
	 */
	trust(
		place: SettingsPlace,
		root?: string,
	): Promise<TrustOf | { readonly trusted: true }>;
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
	 * (`extensionSettingDeclarations`): each setting's type. Asked at each read; one
	 * that throws (the extensions' lock not read) keeps what it last gave.
	 */
	extensionRules(): DeclaredRules;
	log(line: string): void;
	/**
	 * What of the settings could not be taken, for the person, as a
	 * standing condition of `scope` (`null`: the person's file; else the
	 * Workspace and its folder): called when it differs from what that
	 * scope last said, with none when it no longer holds. A language
	 * override in VS Code's file (`unhonoured`) is not one, nor is a file not
	 * read for want of trust (`untrusted`), which is `untrusted()`'s to say.
	 */
	said?(scope: SaidScope, problems: readonly SettingsProblem[]): void;
}

/** What the merge enforces of what the extensions declare. */
export type DeclaredRules = Pick<TreeRules, "declared">;

/** The tree as read, and what of it could not be read. */
export interface WorkspaceSettingsRead {
	readonly settings: SettingsTree;
	readonly problems: readonly SettingsProblem[];
}

/**
 * A Workspace's tree changed. `restart`: its folder's files are read that
 * were not for want of trust, or what was taken on its trust no longer is,
 * so what started on the settings before (its servers, some of which take
 * settings only as they start) is started again rather than only told.
 */
export type WorkspaceSettingsListener = (
	workspace: WorkspaceId,
	settings: SettingsTree,
	restart: boolean,
) => void;

/** `failureReason` as a part of a sentence that goes on after it. */
function reasonFor(failure: unknown, what: string): string {
	return withoutStop(failureReason(failure, `the settings: ${what}`));
}

/** Why what waits for `trust` does not run (`waitsForTrustText`). */
function waitsText(trust: UntrustedFolder["trust"]): Reason {
	return waitsForTrustText(trustWords(trust));
}

/** Whether a Workspace's folder is trusted: it is, `unit` is what is not, or it cannot be told. */
type FolderTrusted = { readonly trusted: true } | UntrustedFolder["trust"];

/**
 * Why nothing that can run a folder's code may start (`whyUntrusted`).
 * `other`: the folder is not the Workspace's own.
 */
export interface WhyUntrusted {
	readonly reason: Reason;
	readonly other?: OtherFolder;
}

/** What waits for the trust of a Workspace's folder, or of `other`. */
export interface WaitingForTrust
	extends Partial<Pick<UntrustedFolder, "servers" | "extensions">> {
	readonly other?: OtherFolder;
}

/** A folder a server of a Workspace would start for, as its host names it (`root`). */
export interface AskedRoot {
	readonly root: string;
	readonly where: WorkspaceSide;
}

/** A folder not trusted that a server would start for, other than the Workspace's own. */
interface OtherFolder extends Pick<UntrustedFolder, "folder" | "trust"> {
	readonly asked: AskedRoot;
}

/** What each file of settings says, by its keys written whole; absent: not read. */
type FlatLayers = { [id in FileLayer["id"]]?: Record<string, unknown> };

/** A Workspace's folder that is not trusted, with its own files that are there. */
type Distrusted = Pick<UntrustedFolder, "folder" | "files" | "trust">;

/** A file's text as read: `undefined` when it is not there. */
type SettingsFileRead =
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
		throw new Refusal(
			`読み込みません: ${failureText(failure)}`,
			"読み込みません: 書式が正しくありません。",
		);
	}
	if (!isTable(parsed))
		throw new Refusal("読み込みません: 中身がテーブルではありません");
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
		const layer = layerOfFile(name);
		return layer === undefined ? undefined : { kind: "layer", layer };
	};
	if (as !== undefined) {
		const kind = of(as);
		if (kind === undefined)
			throw new Refusal(
				`--as に指定できるのは ${settingsFileNames(settingsName).join(", ")} です (${as} ではありません)`,
			);
		return kind;
	}
	if (!isAbsolutePath(path))
		throw new Refusal(`${path} は絶対パスではありません`);
	const normal = posix.normalize(path);
	for (const old of Object.keys(RETIRED_LAYER_FILES))
		if (normal.endsWith(`/${old}`))
			throw new Refusal(`${path}: ${retiredLayerFileText(old)}`);
	for (const layer of REPOSITORY_LAYERS)
		if (normal.endsWith(`/${layer.fileName}`)) return { kind: "layer", layer };
	const kind = of(posix.basename(normal));
	if (kind !== undefined) return kind;
	throw new Refusal(
		`${path} は、DevHub が名前で判別できる設定ファイル (${settingsFileNames(settingsName).join(", ")}) ではありません。どれにあたるかを --as で指定してください`,
	);
}

/**
 * What `text`, as `layer`'s file, gives that DevHub could not take (`settings
 * check`): what a read of it would say, under the same merge and `rules`
 * (the declared types).
 */
export function layerFileProblems(
	layer: FileLayer,
	text: string,
	rules: DeclaredRules,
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
	workspaceSettings({ [layer.id]: flat }, problems, {
		...rules,
		own: settingsFileHas,
	});
	return problems;
}

/** Whose problems `said` is about: the person's file, or one Workspace's. */
export type SaidScope = {
	readonly workspace: WorkspaceId;
	readonly folder: string;
} | null;

const noFolder = (workspace: WorkspaceId, failure: unknown): string =>
	reasonFor(failure, `the folder of ${workspace} was not found`);

function folderNotFound(why: string): string {
	return `フォルダが見つかりませんでした: ${why}`;
}

/** Why where a program is cannot be judged. */
function placeUnknown(why: string): string {
	return `場所を判断できません（${why}）`;
}

export class WorkspaceSettings {
	readonly #ports: WorkspaceSettingsPorts;
	/** The tree last told, as JSON, by Workspace; `null`: the person's (`personState`). */
	readonly #told = new Map<WorkspaceId | null, string>();
	readonly #listeners = new Listeners<WorkspaceSettingsListener>();
	readonly #personListeners = new Listeners<(settings: SettingsTree) => void>();
	readonly #readListeners = new Listeners<
		(workspace: WorkspaceId | null, settings: SettingsTree) => void
	>();
	/** One write at a time per Workspace. */
	readonly #writing: Turns<string> = new Map();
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
	readonly #folders = new Map<WorkspaceId, string>();
	/** What a read took is of the trust it was read under (`#state`). */
	readonly #epoch = new TrustEpoch();
	/**
	 * Where each Workspace's files were last found (`#placeKey`): what is
	 * kept of its folder (its trust, its files' last good) is of that place,
	 * and goes when the Workspace is found elsewhere (relocated).
	 */
	readonly #placed = new Map<WorkspaceId, string>();
	/** What each Workspace's tree last took on trust: its folder's files, and programs (`WorkspaceSettingsListener`'s `restart`). */
	readonly #takenByTrust = new Map<WorkspaceId, readonly string[]>();
	/** Each Workspace whose folder was not trusted, as last read, with its own files left unread. */
	readonly #distrusted = new Map<WorkspaceId, Distrusted>();
	/** What of each Workspace wanted to run and waits for its folder's trust (`waitsForTrust`). */
	readonly #waiting = new Map<
		WorkspaceId,
		{ readonly servers: Set<string>; readonly extensions: Set<string> }
	>();
	/** The other folders servers of each Workspace wait for the trust of, by `OtherFolder.folder`. */
	readonly #elsewhere = new Map<
		WorkspaceId,
		Map<string, OtherFolder & { readonly servers: Set<string> }>
	>();
	/** What each Workspace was last said to go without for its own folder (`untrusted`). */
	readonly #untrusted = new Map<WorkspaceId, UntrustedFolder>();
	readonly #untrustedListeners = new Listeners<
		(workspace: WorkspaceId, untrusted: UntrustedFolder | undefined) => void
	>();
	/** What each Workspace's settings last left out, for its scope (`#sayWorkspace`). */
	readonly #settingsSaid = new Map<WorkspaceId, readonly SettingsProblem[]>();
	/** What each Workspace's hosts left out of their servers, by host (`serverProblems`). */
	readonly #serversSaid = new Map<
		WorkspaceId,
		Map<string, readonly SettingsProblem[]>
	>();
	/** The Workspaces open now, once told (`keepOnly`). */
	#open: ReadonlySet<WorkspaceId> | undefined;
	/** One read at a time per Workspace (`state`), so the last told is the last read. */
	readonly #reading: Turns<WorkspaceId> = new Map();

	constructor(ports: WorkspaceSettingsPorts) {
		this.#ports = ports;
	}

	onDidChange(listener: WorkspaceSettingsListener): () => void {
		return this.#listeners.add(listener);
	}

	/**
	 * Every read's tree, told or not (`null`: what has no Workspace's):
	 * what the Editor pages are given of the extensions' settings follows
	 * each, a first read too.
	 */
	onDidRead(
		listener: (workspace: WorkspaceId | null, settings: SettingsTree) => void,
	): () => void {
		return this.#readListeners.add(listener);
	}

	/** What the Workspaces go without for want of a folder's trust: their own files, servers, extensions. */
	untrusted(): readonly UntrustedFolder[] {
		return [
			...this.#untrusted.values(),
			...[...this.#elsewhere].flatMap(([workspace, others]) =>
				[...others.values()].map(({ folder, trust, servers }) => ({
					workspace,
					folder,
					own: false,
					trust,
					files: [],
					servers: [...servers].sort(),
					extensions: [],
				})),
			),
		];
	}

	/** What `untrusted` says of a Workspace changed, with what it says of its own folder; `undefined`: nothing. */
	onDidChangeUntrusted(
		listener: (
			workspace: WorkspaceId,
			untrusted: UntrustedFolder | undefined,
		) => void,
	): () => void {
		return this.#untrustedListeners.add(listener);
	}

	/**
	 * Why nothing that can run the folder's code may start for `workspace`:
	 * its folder is not trusted, or that cannot be told; `undefined` when it
	 * is trusted. The one check its language servers and its extensions'
	 * parts ask (`docs/language-servers.md`, "In a folder that is not
	 * trusted"), by the folder on its machine, wherever they run. A server
	 * that would start for another folder (`asked`) needs that one's trust
	 * too.
	 */
	async whyUntrusted(
		workspace: WorkspaceId,
		asked?: AskedRoot,
	): Promise<WhyUntrusted | undefined> {
		const own = await this.#ownTrust(workspace);
		if (!("trusted" in own)) return { reason: waitsText(own) };
		if (asked === undefined) return undefined;
		const place = await this.#placeOf(workspace, asked.where);
		const toolchain = "unknown" in place ? undefined : knownToolchain(place);
		const folder = toolchain?.paths.toMachine(asked.root) ?? asked.root;
		const trust =
			"unknown" in place ? place : await this.#trust(place, asked.root);
		if ("trusted" in trust) return undefined;
		return { reason: waitsText(trust), other: { folder, trust, asked } };
	}

	/** Whether the folder of `workspace` is trusted, as it is now. */
	async #ownTrust(workspace: WorkspaceId): Promise<FolderTrusted> {
		const place = await this.#placeOf(workspace, "machine");
		return "unknown" in place ? place : this.#trust(place);
	}

	/**
	 * These of `workspace` would have started and wait for its folder's
	 * trust: said with its files; or (`other`) for another folder's, said by
	 * itself.
	 */
	waitsForTrust(
		workspace: WorkspaceId,
		{ servers = [], extensions = [], other }: WaitingForTrust,
	): void {
		if (this.#closed(workspace)) return;
		if (other !== undefined) {
			const others = this.#elsewhere.get(workspace) ?? new Map();
			this.#elsewhere.set(workspace, others);
			const known = others.get(other.folder)?.servers ?? [];
			others.set(other.folder, {
				...other,
				servers: new Set([...known, ...servers]),
			});
			this.#tellUntrusted(workspace);
			return;
		}
		let waiting = this.#waiting.get(workspace);
		if (waiting === undefined) {
			waiting = { servers: new Set(), extensions: new Set() };
			this.#waiting.set(workspace, waiting);
		}
		for (const one of servers) waiting.servers.add(one);
		for (const one of extensions) waiting.extensions.add(one);
		this.#sayUntrusted(workspace);
	}

	/** What `workspace` goes without for want of trust, told when it changed. */
	#sayUntrusted(workspace: WorkspaceId): void {
		const distrusted = this.#distrusted.get(workspace);
		const waiting = this.#waiting.get(workspace);
		const servers = [...(waiting?.servers ?? [])].sort();
		const extensions = [...(waiting?.extensions ?? [])].sort();
		const now: UntrustedFolder | undefined =
			distrusted === undefined ||
			distrusted.files.length + servers.length + extensions.length === 0
				? undefined
				: { workspace, own: true, ...distrusted, servers, extensions };
		const before = this.#untrusted.get(workspace);
		if (sameJson(before, now)) return;
		if (now === undefined) this.#untrusted.delete(workspace);
		else this.#untrusted.set(workspace, now);
		this.#tellUntrusted(workspace);
	}

	#tellUntrusted(workspace: WorkspaceId): void {
		const own = this.#untrusted.get(workspace);
		this.#untrustedListeners.tell(workspace, own);
	}

	/** The other folders servers of `workspace` waited for, asked again: one that is trusted now is no longer waited for. */
	async #askElsewhere(workspace: WorkspaceId): Promise<void> {
		for (const one of [...(this.#elsewhere.get(workspace)?.values() ?? [])]) {
			const still = await this.whyUntrusted(workspace, one.asked);
			// The Workspace's own folder is what waits now, or nothing does.
			if (still?.other !== undefined) continue;
			if (this.#elsewhere.get(workspace)?.delete(one.folder) === true)
				this.#tellUntrusted(workspace);
		}
	}

	/** The tree of what has no Workspace (`personState`) changed. */
	onDidChangePerson(listener: (settings: SettingsTree) => void): () => void {
		return this.#personListeners.add(listener);
	}

	static #key(workspace: WorkspaceId | null, file: string): string {
		return `${workspace ?? ""}\u0000${file}`;
	}

	static #placeKey(place: SettingsPlace): string {
		return folderKey(place.machine.id, place.folder);
	}

	/**
	 * The Workspace's files are at `place` now: what was kept of another
	 * place (its files' last good) is dropped, so a folder is never taken
	 * under what another gave. Trust is not kept at all: each read asks it
	 * of the place read (`#trust`).
	 */
	#at(workspace: WorkspaceId, place: SettingsPlace): void {
		const key = WorkspaceSettings.#placeKey(place);
		const was = this.#placed.get(workspace);
		if (was === key) return;
		this.#placed.set(workspace, key);
		if (was === undefined) return;
		this.#dropLastGood(workspace);
		this.#ports.log(
			`${workspace} is found at ${place.folder}${machineWhere(place.machine.names)} now, so what its other folder's files last gave is dropped`,
		);
	}

	#dropLastGood(workspace: WorkspaceId): void {
		for (const layer of FILE_LAYERS)
			this.#lastGood.delete(WorkspaceSettings.#key(workspace, layer.fileName));
	}

	static #scopeKey(scope: { readonly workspace: WorkspaceId } | null): string {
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
		workspace: WorkspaceId | null,
		layer: FileLayer,
		read: SettingsFileRead,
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
						? "。読めるまでは空として扱います"
						: "。読めるまでは、前回読んだ内容を使います"),
			});
			return last;
		};
		if ("failure" in read) return fallBack(`読めませんでした${read.failure}`);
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

	async #text(
		place: SettingsPlace,
		relative: string,
	): Promise<SettingsFileRead> {
		const path = posix.join(place.folder, relative);
		try {
			return {
				text: await readText(place.machine, path, MAX_SETTINGS_BYTES),
			};
		} catch (failure: unknown) {
			return {
				failure: `${machineNote(place.machine.names)}: ${reasonFor(failure, `${path} was not read`)}`,
			};
		}
	}

	/** `relative` is in the folder at `place`, by a look that does not open it; one that fails counts as there. */
	async #there(place: SettingsPlace, relative: string): Promise<boolean> {
		try {
			return (
				(await place.machine.stat(posix.join(place.folder, relative))) ===
				"file"
			);
		} catch {
			return true;
		}
	}

	/** `editor-settings.toml` read now, parsed; what is wrong with it in `problems`. */
	async #user(
		problems: SettingsProblem[],
		keep: boolean,
	): Promise<Record<string, unknown> | undefined> {
		let read: SettingsFileRead;
		if (this.#ports.user === undefined) read = { text: undefined };
		else
			try {
				read = { text: await this.#ports.user() };
			} catch (failure: unknown) {
				read = {
					failure: `: ${reasonFor(failure, `${USER_SETTINGS} was not read`)}`,
				};
			}
		return this.#layer(null, fileLayer(USER_SETTINGS), read, problems, keep);
	}

	/**
	 * `problems` for the person, when they are not what `scope` last said:
	 * none left takes what it said down (`said` with none).
	 */
	#say(scope: SaidScope, problems: readonly SettingsProblem[]): void {
		const shown = problems.filter(
			(one) => one.kind !== "unhonoured" && one.kind !== "untrusted",
		);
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
	 * gave stands). Its own files are opened only when it is trusted: not
	 * trusted, one that is there is left unread; whether it is not told, too,
	 * and what it last gave, which was trusted then, stands (none once trust
	 * has changed: `trustChanged`). A Workspace that is not open throws.
	 */
	async #compute(
		workspace: WorkspaceId,
		keep: boolean,
		unsettled?: string,
	): Promise<
		WorkspaceSettingsRead & {
			readonly folder: string | undefined;
			readonly takenByTrust: readonly string[];
			readonly distrusted: Distrusted | undefined;
		}
	> {
		const problems: SettingsProblem[] = [];
		const flat: FlatLayers = {};
		flat.person = await this.#user(problems, keep);
		let place: SettingsPlace | undefined;
		let placeFailure: string | undefined;
		try {
			place = await this.#ports.place(workspace);
			if (place === undefined) throw new WorkspaceNotOpen(workspace);
		} catch (failure: unknown) {
			if (failure instanceof WorkspaceNotOpen) throw failure;
			placeFailure = noFolder(workspace, failure);
		}
		if (place !== undefined) this.#at(workspace, place);
		// Trust that will not hold still (`unsettled`) is none, and no
		// program is named at all, whoever's file names it.
		const trust: FolderTrusted | undefined =
			place === undefined
				? undefined
				: unsettled === undefined
					? await this.#trust(place)
					: { unknown: unsettled };
		const takenByTrust: string[] = [];
		const left: string[] = [];
		for (const layer of REPOSITORY_LAYERS) {
			if (place === undefined || trust === undefined) {
				flat[layer.id] = this.#layer(
					workspace,
					layer,
					{
						failure: `: ${folderNotFound(placeFailure ?? "")}`,
					},
					problems,
					keep,
				);
			} else if ("trusted" in trust) {
				const read = await this.#text(place, layer.fileName);
				flat[layer.id] = this.#layer(workspace, layer, read, problems, keep);
			} else {
				const key = WorkspaceSettings.#key(workspace, layer.fileName);
				if ("unit" in trust && keep) this.#lastGood.delete(key);
				const last = "unknown" in trust ? this.#lastGood.get(key) : undefined;
				if (last === undefined && !(await this.#there(place, layer.fileName)))
					continue;
				flat[layer.id] = last;
				if (last === undefined) left.push(layer.fileName);
				problems.push({
					file: layer.fileName,
					kind: "untrusted",
					message: `読んでいません。${untrustedText(trustWords(trust)).message}${last === undefined ? "" : "。わかるまでは、前回読んだ内容を使います"}`,
				});
			}
			if (flat[layer.id] !== undefined) takenByTrust.push(layer.fileName);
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
						message: `探せませんでした${machineNote(place.machine.names)}: ${reasonFor(failure, `${path} was not looked for`)}`,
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
		const programCovered =
			unsettled === undefined
				? await this.#programsCovered(
						place === undefined
							? {
									unknown: folderNotFound(placeFailure ?? ""),
								}
							: place,
						flat,
					)
				: () => unsettled;
		let settings = workspaceSettings(
			flat,
			problems,
			{
				...this.rules(problems),
				own: settingsFileHas,
				programCovered,
			},
			takenByTrust,
		);
		if (unsettled !== undefined) {
			for (const key of PROGRAM_SETTINGS)
				settings = withoutSetting(settings, key);
			problems.push({
				file: TRUST_CHECK,
				kind: "program",
				message: `${unsettled}。そのため設定は信頼されていないものとして読み、プログラムは指定しません`,
			});
		}
		return {
			settings,
			problems,
			folder: place?.folder,
			takenByTrust: [...new Set(takenByTrust)].sort(),
			distrusted:
				place === undefined || trust === undefined || "trusted" in trust
					? undefined
					: { folder: place.folder, files: left, trust },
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
		flat: Readonly<FlatLayers>,
	): Promise<(setting: ProgramSetting) => string | undefined> {
		const asked: ProgramSetting[] = [];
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
		const id = (setting: ProgramSetting): string =>
			`${setting.key}\u0000${setting.value}`;
		const judged = (setting: ProgramSetting): string | undefined =>
			answers.has(id(setting)) ? answers.get(id(setting)) : "確認していません";
		if (asked.length === 0) return judged;
		if (place !== undefined && "unknown" in place) {
			for (const one of asked)
				answers.set(id(one), placeUnknown(place.unknown));
			return judged;
		}
		if (
			place !== undefined &&
			place.toolchain !== undefined &&
			"unknown" in place.toolchain
		) {
			for (const one of asked)
				answers.set(id(one), placeUnknown(place.toolchain.unknown));
			return judged;
		}
		const folder =
			place === undefined
				? undefined
				: (knownToolchain(place)?.folder ?? place.folder);
		const targets: string[] = [];
		const of: ProgramSetting[] = [];
		for (const one of asked) {
			if (folder === undefined && inAnyFolder(one.value)) {
				answers.set(
					id(one),
					"すべてのワークスペースに共通のサーバーには、そのプログラムを置くフォルダがありません",
				);
				continue;
			}
			of.push(one);
			targets.push(programTarget(one, folder ?? "/"));
		}
		const covered = await whyNotRun(targets, () =>
			this.#ports.programsCovered(place, targets),
		);
		of.forEach((one, at) => answers.set(id(one), covered[at]));
		return judged;
	}

	/** What `extensionRules` last gave (none before it gave anything). */
	#lastRules: DeclaredRules = { declared: [] };

	/**
	 * What the extensions declare, which the merge enforces (`settings check`
	 * holds a file to it too). Not read, it is what they last gave (the
	 * parts it was told for may still run), and a problem in `problems` (said
	 * once, as the person's: `RULES_UNREAD`).
	 */
	rules(problems?: SettingsProblem[]): DeclaredRules {
		try {
			this.#lastRules = this.#ports.extensionRules();
		} catch (failure: unknown) {
			const problem: SettingsProblem = {
				file: RULES_UNREAD,
				kind: "unread",
				message: `宣言する設定を読めませんでした。前回読んだ内容を使います: ${reasonFor(failure, "what the extensions declare was not read")}`,
			};
			// Said with a read's problems; else (a write, a check) logged.
			if (problems !== undefined) problems.push(problem);
			else this.#ports.log(settingsProblemText(problem));
		}
		return this.#lastRules;
	}

	/**
	 * Whether the Workspace's folder at `place` is trusted, asked at each
	 * read (one git run on its machine), never kept: a change of it a read
	 * sees (its repository, a grant) is what that read takes, and what comes
	 * or goes with it restarts the servers (`WorkspaceSettingsListener`). One not
	 * told is `unknown`. `root`: another folder's, where a server would start.
	 */
	async #trust(place: SettingsPlace, root?: string): Promise<FolderTrusted> {
		try {
			const standing = await this.#ports.trust(place, root);
			return standing.trusted
				? { trusted: true }
				: { unit: standing.unit, realFolder: standing.realFolder };
		} catch (failure: unknown) {
			return {
				unknown: reasonFor(
					failure,
					`the trust of ${root ?? place.folder} was not told`,
				),
			};
		}
	}

	/**
	 * What the Workspace's settings and its hosts' servers left out, said for
	 * it. A program its settings name that may not run is not said while its
	 * folder is not trusted: no server that would run it starts there, which
	 * is what is said (`untrusted`).
	 */
	#sayWorkspace(workspace: WorkspaceId): void {
		const trust = this.#distrusted.get(workspace)?.trust;
		const untrusted = trust !== undefined && "unit" in trust;
		this.#say(
			{
				workspace,
				folder: this.#folders.get(workspace) ?? workspace,
			},
			[
				...(this.#settingsSaid.get(workspace) ?? []).filter(
					(one) => one.kind !== "program" || !untrusted,
				),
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
		workspace: WorkspaceId | undefined,
		targets: readonly string[],
		where: WorkspaceSide,
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		const covered = (place: SettingsPlace | undefined) =>
			whyNotRun(targets, () =>
				this.#ports.programsCovered(place, targets, delivered),
			);
		// The UI host's: on this Mac, in no folder.
		if (workspace === undefined) return covered(undefined);
		const place = await this.#placeOf(workspace, where);
		return "unknown" in place
			? targets.map(() => placeUnknown(place.unknown))
			: covered(place);
	}

	/** Where `workspace`'s folder is, for paths as its machine or its container (`where`) names them; or why that is not known. */
	async #placeOf(
		workspace: WorkspaceId,
		where: WorkspaceSide,
	): Promise<SettingsPlace | { readonly unknown: string }> {
		let place: SettingsPlace | undefined;
		try {
			place = await this.#ports.place(workspace);
		} catch (failure: unknown) {
			return {
				unknown: folderNotFound(noFolder(workspace, failure)),
			};
		}
		if (place === undefined)
			return { unknown: new WorkspaceNotOpen(workspace).message };
		if (where === "machine")
			return { folder: place.folder, machine: place.machine };
		// A container's paths with no container known to take them through.
		if (place.toolchain === undefined)
			return {
				unknown: `${workspace} のサーバーはコンテナで動きますが、そのコンテナがわかりません`,
			};
		if ("unknown" in place.toolchain) return place.toolchain;
		return place;
	}

	/** What `source` (one of the Workspace's hosts) left out of its servers: said for the Workspace. */
	serverProblems(
		workspace: WorkspaceId,
		source: string,
		problems: readonly SettingsProblem[],
	): void {
		if (this.#closed(workspace)) return;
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
	state(workspace: WorkspaceId): Promise<WorkspaceSettingsRead> {
		return inTurn(this.#reading, workspace, () => this.#state(workspace));
	}

	async #state(workspace: WorkspaceId): Promise<WorkspaceSettingsRead> {
		// What was read under a trust that changed may be of the one before:
		// it is read again (the change's own re-read follows this one, so a
		// last change is never missed).
		const asked = await this.#epoch.settled(
			() => this.#compute(workspace, true),
			() => this.#dropLastGood(workspace),
		);
		// What it would be under no settled trust; the read that follows the
		// last change tells what it is.
		const read =
			"value" in asked
				? asked.value
				: await this.#compute(workspace, true, asked.unsettled);
		if (this.#closed(workspace)) {
			this.#forget(workspace);
			throw new WorkspaceNotOpen(workspace);
		}
		const { settings, problems, folder, takenByTrust, distrusted } = read;
		const before = this.#takenByTrust.get(workspace) ?? [];
		this.#takenByTrust.set(workspace, takenByTrust);
		const wasUnread = this.#distrusted.get(workspace)?.files ?? [];
		const restart =
			before.some((key) => !takenByTrust.includes(key)) ||
			wasUnread.some((file) => takenByTrust.includes(file));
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
		if (distrusted === undefined) {
			this.#distrusted.delete(workspace);
			this.#waiting.delete(workspace);
		} else this.#distrusted.set(workspace, distrusted);
		this.#sayWorkspace(workspace);
		this.#sayUntrusted(workspace);
		await this.#askElsewhere(workspace);
		const since = this.#read(workspace, settings);
		if (since === "changed" || (since === "same" && restart))
			this.#listeners.tell(workspace, settings, restart);
		return { settings, problems };
	}

	/**
	 * The Workspace's settings as `state` would read them, with nothing
	 * done: nothing said, told, logged or kept (`settings check --workspace`).
	 */
	async inspect(workspace: WorkspaceId): Promise<WorkspaceSettingsRead> {
		const { settings, problems } = await this.#compute(workspace, false);
		return { settings, problems };
	}

	/** The Workspace's settings now, as one tree; a change since last told is told. */
	async read(workspace: WorkspaceId): Promise<SettingsTree> {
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
	 * whether its own files are read is what changed. What they last gave was
	 * given under the trust before, so it stands for nothing now.
	 */
	async trustChanged(): Promise<void> {
		this.#epoch.changed();
		for (const workspace of this.#placed.keys()) this.#dropLastGood(workspace);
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

	/**
	 * The Editor of `workspace` saved `path`, on its folder's machine, or saw
	 * it changed: one of its settings' files is read again, so what is wrong
	 * in it, or mended, is said now.
	 */
	async fileChanged(workspace: WorkspaceId, path: string): Promise<void> {
		const folder = this.#folders.get(workspace);
		if (folder === undefined) return;
		const layer = REPOSITORY_LAYERS.find(
			(one) => posix.join(folder, one.fileName) === path,
		);
		if (layer !== undefined)
			await this.#readAgain([workspace], `${layer.fileName} changed`);
	}

	#readToldAgain(
		after: string,
		also: readonly WorkspaceId[] = [],
	): Promise<void> {
		return this.#readAgain(
			new Set([...this.#readWorkspaces(), ...also]),
			after,
		);
	}

	async #readAgain(
		workspaces: Iterable<WorkspaceId>,
		after: string,
	): Promise<void> {
		for (const workspace of workspaces) {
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
	keepOnly(open: readonly WorkspaceId[]): void {
		const kept = new Set(open);
		this.#open = kept;
		const known = new Set([
			...this.#readWorkspaces(),
			...this.#folders.keys(),
			...[...this.#said.values()].flatMap(({ scope }) =>
				scope === null ? [] : [scope.workspace],
			),
		]);
		for (const workspace of known)
			if (!kept.has(workspace)) this.#forget(workspace);
	}

	/**
	 * `workspace` was closed, while what is about to be said or kept of it was
	 * waited for: nothing would take that down again.
	 */
	#closed(workspace: WorkspaceId): boolean {
		return this.#open?.has(workspace) === false;
	}

	/** `settings` were read, for `whose` (`null`: the person): said, and how they stand to what was read last. */
	#read(
		whose: WorkspaceId | null,
		settings: SettingsTree,
	): "first" | "same" | "changed" {
		this.#readListeners.tell(whose, settings);
		const json = JSON.stringify(settings);
		const told = this.#told.get(whose);
		this.#told.set(whose, json);
		if (told === undefined) return "first";
		return told === json ? "same" : "changed";
	}

	/** The Workspaces whose settings were read. */
	#readWorkspaces(): WorkspaceId[] {
		return [...this.#told.keys()].filter((one) => one !== null);
	}

	#forget(workspace: WorkspaceId): void {
		this.#told.delete(workspace);
		this.#folders.delete(workspace);
		this.#placed.delete(workspace);
		this.#takenByTrust.delete(workspace);
		this.#settingsSaid.delete(workspace);
		this.#serversSaid.delete(workspace);
		this.#dropLastGood(workspace);
		this.#distrusted.delete(workspace);
		this.#waiting.delete(workspace);
		if (this.#elsewhere.delete(workspace)) this.#tellUntrusted(workspace);
		this.#sayUntrusted(workspace);
		const said = this.#said.get(WorkspaceSettings.#scopeKey({ workspace }));
		if (said !== undefined) this.#say(said.scope, []);
	}

	/**
	 * The tree of what has no Workspace — the UI host's servers, which serve
	 * every one: the layers up to the person's (`SETTINGS_LAYERS`), with what
	 * could not be taken, which is said; a change since last asked is told
	 * (`onDidChangePerson`).
	 */
	async personState(): Promise<WorkspaceSettingsRead> {
		const problems: SettingsProblem[] = [];
		const person = await this.#user(problems, true);
		const settings = workspaceSettings({ person }, problems, {
			...this.rules(problems),
			own: settingsFileHas,
			programCovered: await this.#programsCovered(undefined, { person }),
		});
		for (const problem of problems)
			this.#ports.log(`the settings: ${settingsProblemText(problem)}`);
		// A program left out of the servers of every Workspace is in the
		// log only: no Workspace of the person's is at fault.
		this.#say(null, problems.filter(personScope));
		if (this.#read(null, settings) === "changed")
			this.#personListeners.tell(settings);
		return { settings, problems };
	}

	/** A section of `read`, or all of it. */
	async get(
		workspace: WorkspaceId,
		section: string | undefined,
	): Promise<JsonValue> {
		return settingsSection(await this.read(workspace), section);
	}

	/**
	 * Set `key` (dotted) in the written layer (`WRITTEN_LAYER`) to `value`, or remove it
	 * when `undefined`; the merged settings after, told to the listeners.
	 */
	set(
		workspace: WorkspaceId,
		key: string,
		value: JsonValue | undefined,
	): Promise<SettingsTree> {
		return inTurn(this.#writing, workspace, () =>
			this.#set(workspace, key, value),
		);
	}

	async #set(
		workspace: WorkspaceId,
		key: string,
		value: JsonValue | undefined,
	): Promise<SettingsTree> {
		const file = WRITTEN_LAYER.fileName;
		// What the listeners have, so the write's change is told to them.
		if (!this.#told.has(workspace)) await this.read(workspace);
		const place = await this.#ports.place(workspace);
		if (place === undefined)
			throw new WorkspaceNotOpen(workspace, {
				undone: `${key} を書き込みませんでした`,
			});
		// Its trust is of the folder written to.
		this.#at(workspace, place);
		const trust = await this.#trust(place);
		if (!("trusted" in trust)) {
			const { message, shown } = reasonIn(
				untrustedText(trustWords(trust)),
				(why) => `${key} を ${file} に書き込みませんでした: ${why}`,
			);
			throw new Refusal(message, shown);
		}
		const path = posix.join(place.folder, file);
		// A failure to read it, or to write over what was read, names the file.
		const forKey = (failure: unknown): never => {
			throw new Refusal(
				`${key} の設定: ${reasonFor(failure, `${key} was not set in ${path}`)}`,
			);
		};
		const read = await readWholeText(
			place.machine,
			path,
			MAX_SETTINGS_BYTES,
		).catch(forKey);
		const text = settingWritten(read?.text ?? "", file, key, value);
		try {
			if (read === undefined)
				await place.machine.makeDirectory(posix.dirname(path));
			await writeOver(place.machine, path, read, text);
		} catch (failure: unknown) {
			forKey(failure);
		}
		// `read` tells the listeners, since it differs from what was read first.
		return this.read(workspace);
	}

	/**
	 * Set `key` (dotted) in the person's `editor-settings.toml` to `value`,
	 * or remove it when `undefined`, edited in place (comments and layout
	 * kept); then every tree is read again (`checkUser`), as when the file
	 * is edited by hand.
	 */
	setPerson(key: string, value: JsonValue | undefined): Promise<void> {
		return inTurn(this.#writing, PERSON_WRITE, () =>
			this.#setPerson(key, value),
		);
	}

	async #setPerson(key: string, value: JsonValue | undefined): Promise<void> {
		const file = USER_SETTINGS;
		const { user, writeUser } = this.#ports;
		if (user === undefined || writeUser === undefined)
			throw new Refusal(
				`${file} はここでは書き込まないため、${key} を書き込みませんでした`,
			);
		await writeUser(settingWritten((await user()) ?? "", file, key, value));
		await this.checkUser();
	}
}

/** The person's file's writes, one at a time, by this key of `#writing`. */
const PERSON_WRITE = "\u0000person";
