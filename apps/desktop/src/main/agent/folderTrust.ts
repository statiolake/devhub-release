/**
 * Asking before a GUI Agent starts in a folder DevHub has not been told to
 * trust, and before it starts on project MCP servers the person has not
 * trusted.
 *
 * Trust is DevHub's decision, not any one CLI's: `claude -p` and the Agent
 * SDK connect a project's `.mcp.json` servers and run its hooks without
 * asking, even in a folder never trusted; Codex loads a project's
 * `.codex/config.toml` (MCP servers, hooks, rules) only for a project marked
 * trusted in the user's own config, and a GUI client does not see a prompt
 * for that; opencode connects the servers of a project's `opencode.json`
 * without any prompt; Cursor asks for its own approval of a project's
 * `.cursor/mcp.json`. Whatever each CLI does on its own, DevHub asks, the
 * same for every kind of Agent, about two things:
 *
 * - **The repository or folder** (`TrustUnitWire`). The unit of trust is the
 *   git repository the folder belongs to, identified by machine and the
 *   repository's common git directory, so trusting it covers its subfolders
 *   and every worktree of it. A folder in no repository is its own unit, and
 *   so is one inside a repository whose `HEAD` does not have it, and one on a
 *   machine without git (`folderIdentity.ts` says why each). It can be
 *   answered with a **parent grant** instead: everything whose real path
 *   (symlinks resolved) is under a folder above it, on that machine only.
 *   Trusting it is what covers the project's hooks and the rest of its CLI
 *   configuration. Answered yes, it is remembered.
 * - **Each MCP server** the Agent's CLI would connect from the project's
 *   files (`mcpServers.ts`), by its identity (`mcpIdentity.ts`): what it
 *   runs, pinned to what that resolves to now, never its name. A server
 *   trusted once is trusted wherever it appears on that machine, and asked
 *   about again when what it runs changes. It is remembered only together
 *   with the trust of its repository or folder.
 *
 * Whatever an Agent needs is asked in one question (`AskTrust`), which the
 * window batches with every other Agent's that is waiting
 * (`shell/trustBroker.ts`): a row for each. A repository or folder left
 * unchecked is a refusal (`FolderTrustRefused`): the Agent does not start,
 * and the refusal is that Agent's failure, read on its pane. An MCP server
 * left unchecked is **left out** of the start when the Agent's CLI can be
 * started on only some of its servers (`partial`; `withProjectTrust` says
 * how each does it), and a refusal otherwise (Cursor). Nothing is remembered
 * for a no.
 *
 * What is remembered is kept in `folder-trust.json` beside `state.json`, now
 * version 3. Version 1 kept one grant per machine and folder, version 2 one
 * approval per folder's whole MCP and hook configuration; both are read and
 * migrated without losing a grant: a version-1 folder grant is settled the
 * first time that machine answers for the folder (a main worktree's top
 * becomes the repository's grant, anything else stays exactly that folder),
 * and a configuration approval becomes one grant per server the first time
 * an Agent starts in that folder with the files as they were approved (every
 * server of every CLI's file there). Both wait for the machine because an SSH
 * host can be offline at launch. Asked at each open of an Agent's host (a
 * launch, or a DevHub restart finding the Agent again), not at each restart
 * of its CLI. Revoking (Settings ▸ Trust) applies to the next open: an Agent
 * already running keeps running.
 */

import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, basename } from "node:path";
import type {
	McpServerWire,
	TrustFolderReason,
	TrustGrantWire,
	TrustItemWire,
	TrustUnitWire,
} from "../../ipc/trust.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import type { FolderIdentity, WorkTree } from "./folderIdentity.js";
import { programPlaces, type PlacedDirectory } from "./programPlaces.js";
import type { PathMap } from "../runtime/pathMap.js";
import { failureText } from "../../model/wire.js";
import { identityLine, mcpIdentity, type McpProbe } from "./mcpIdentity.js";
import {
	CONFIG_MAX_BYTES,
	discoverMcpServers,
	isUnder,
	McpConfigUnreadable,
	selfAndAncestors,
	serversIn,
	type GuiCli,
	type McpServerConfig,
} from "./mcpServers.js";

const VERSION = 3;
/**
 * The files of a folder whose whole text a version-2 configuration approval
 * was a hash of, relative to the folder, and the CLI that reads each.
 */
export const PROJECT_CONFIG_FILES: readonly (readonly [string, GuiCli])[] = [
	[".mcp.json", "claude"],
	[".cursor/mcp.json", "cursor"],
	[".codex/config.toml", "codex"],
	["opencode.json", "opencode"],
	["opencode.jsonc", "opencode"],
	[".opencode/opencode.json", "opencode"],
	[".opencode/opencode.jsonc", "opencode"],
];

/** The person said no, or could not be asked. */
export class FolderTrustRefused extends Error {}

/** What one Agent needs answered before it starts. */
export interface TrustRequest {
	/** Who is asking: the Agent's name. */
	readonly requester: string;
	readonly items: readonly TrustItemWire[];
}

/** One row's answer: not trusted, trusted, or trusted as everything under `parent`. */
export interface TrustAnswer {
	readonly trusted: boolean;
	readonly parent?: string;
}

/** Put a request to the person; one answer per item. */
export type AskTrust = (
	request: TrustRequest,
) => Promise<readonly TrustAnswer[]>;

/** Which repository `root` on `machine` is in, by `folderIdentity.ts`. */
export type IdentifyFolder = (
	runtime: Runtime,
	machine: RuntimeId,
	root: string,
) => Promise<FolderIdentity>;

/** How the Agent asking will start. */
export interface TrustStart {
	readonly cli: GuiCli;
	/**
	 * Whether it can be started on only the servers trusted
	 * (`canStartWithout`): an untrusted one is then left out, not a refusal.
	 */
	readonly partial: boolean;
}

/** What a start may go on with. */
export interface TrustOutcome {
	/** The project's servers this start found. */
	readonly servers: readonly McpServerWire[];
	/** Those not trusted, which the start must leave out. */
	readonly leftOut: readonly McpServerWire[];
	/**
	 * The folder a CLI that keys its own trust by project is told is trusted:
	 * the repository's top, or the folder outside one (Codex keys it by the
	 * repository's top).
	 */
	readonly projectRoot: string;
}

type UnitGrant = {
	readonly unit: TrustUnitWire;
	readonly grantedAt: string | null;
	/** A version-1 folder grant not yet looked at with git. */
	readonly fromVersion1?: true;
};

interface ServerGrant {
	readonly machine: RuntimeId;
	readonly key: string;
	readonly server: McpServerWire;
	readonly grantedAt: string | null;
}

/** A version-2 approval of a folder's whole configuration, not yet expanded. */
interface LegacyConfigGrant {
	readonly machine: RuntimeId;
	readonly folder: string;
	readonly digest: string;
	readonly files: readonly string[] | null;
	readonly servers:
		| readonly {
				readonly name: string;
				readonly target: string;
				readonly file: string;
		  }[]
		| null;
	readonly grantedAt: string | null;
}

/** What a unit is remembered by. */
export function unitKey(unit: TrustUnitWire): string {
	switch (unit.kind) {
		case "repository":
			return `repository\0${unit.machine}\0${unit.commonDir}`;
		case "folder":
			return `folder\0${unit.machine}\0${unit.path}`;
		case "parent":
			return `parent\0${unit.machine}\0${unit.path}`;
	}
}

function serverId(machine: RuntimeId, key: string): string {
	return `server\0${machine}\0${key}`;
}

function configKey(machine: RuntimeId, folder: string): string {
	return `config\0${machine}\0${folder}`;
}

/** The repository's folder, for a person: the main worktree's, unless bare. */
function repositoryFolder(commonDir: string): string {
	return basename(commonDir) === ".git" ? dirname(commonDir) : commonDir;
}

/**
 * The unit `root` is trusted as, by what git said about it. Never wider than
 * what git vouches for: a folder below a worktree's top that `HEAD` does not
 * have is its own unit.
 */
export function trustUnitOf(
	machine: RuntimeId,
	root: string,
	identity: FolderIdentity,
): TrustUnitWire {
	if (identity.kind === "none") {
		return { kind: "folder", machine, path: root, reason: identity.reason };
	}
	if (!identity.tracked) {
		return { kind: "folder", machine, path: root, reason: "untracked" };
	}
	return {
		kind: "repository",
		machine,
		commonDir: identity.commonDir,
		worktree: repositoryFolder(identity.commonDir),
	};
}

/** The folders a parent grant for `realFolder` can name, nearest first, never `/`. */
export function parentChoices(realFolder: string): readonly string[] {
	return selfAndAncestors(realFolder)
		.slice(1)
		.filter((path) => path !== "/");
}

/** The work tree a directory on `machine` is in, by `folderIdentity.ts`'s `readWorkTree`. */
export type WorkTreeOf = (
	runtime: Runtime,
	machine: RuntimeId,
	directory: string,
) => Promise<WorkTree>;

/**
 * Where a Workspace's servers run when that is not its machine: a
 * container, its folder there, and its mounts (`PathMap`).
 */
export interface ProgramToolchain {
	readonly runtime: Pick<Runtime, "exec" | "where">;
	readonly folder: string;
	readonly paths: PathMap;
}

export interface FolderTrustOptions {
	readonly ask: AskTrust;
	readonly identify: IdentifyFolder;
	readonly workTree: WorkTreeOf;
	/** What resolving server identities asks of a machine (`mcpProbe.ts`). */
	readonly probe: (runtime: Runtime, machine: RuntimeId) => McpProbe;
	readonly now?: () => Date;
}

export class FolderTrust {
	readonly #path: string;
	readonly #ask: AskTrust;
	readonly #identify: IdentifyFolder;
	readonly #workTree: WorkTreeOf;
	readonly #probe: (runtime: Runtime, machine: RuntimeId) => McpProbe;
	readonly #now: () => Date;
	readonly #units: Map<string, UnitGrant>;
	readonly #servers: Map<string, ServerGrant>;
	readonly #legacy: Map<string, LegacyConfigGrant>;
	/** What hidden values are hashed with: this file's own, never leaving it. */
	readonly #salt: string;
	readonly #listeners = new Set<() => void>();
	/** One check at a time per folder and CLI: a second asker waits for the first's answer. */
	readonly #inFlight = new Map<string, Promise<TrustOutcome>>();

	private constructor(path: string, options: FolderTrustOptions, state: State) {
		this.#path = path;
		this.#ask = options.ask;
		this.#identify = options.identify;
		this.#workTree = options.workTree;
		this.#probe = options.probe;
		this.#now = options.now ?? (() => new Date());
		this.#units = state.units;
		this.#servers = state.servers;
		this.#legacy = state.legacy;
		this.#salt = state.salt;
	}

	/**
	 * What is remembered at `path`, nothing when there is no file yet. A
	 * version-1 or -2 file is migrated and written back as version 3 at once.
	 * A file that does not read is moved aside to `<path>.corrupt` and
	 * everything is asked again; `refused` says so, for the caller to tell
	 * the person.
	 */
	static load(
		path: string,
		options: FolderTrustOptions,
	): { readonly trust: FolderTrust; readonly refused: string | undefined } {
		if (!existsSync(path)) {
			return {
				trust: new FolderTrust(path, options, emptyState()),
				refused: undefined,
			};
		}
		try {
			const decoded = decode(readFileSync(path, "utf8"));
			const trust = new FolderTrust(path, options, decoded);
			if (decoded.migrated) trust.#write();
			return { trust, refused: undefined };
		} catch (error: unknown) {
			if (
				!(error instanceof SyntaxError || error instanceof FolderTrustRefused)
			)
				throw error;
			const aside = `${path}.corrupt`;
			renameSync(path, aside);
			return {
				trust: new FolderTrust(path, options, emptyState()),
				refused: `${path} could not be read (${error.message}); it was moved to ${aside}, and every folder is asked about again.`,
			};
		}
	}

	/**
	 * Return once `root` on `machine` may start a GUI Agent: its repository or
	 * folder trusted already or just now, with which of the project's MCP
	 * servers to leave out. Throws `FolderTrustRefused` when the person said no
	 * to something the start cannot go without.
	 */
	check(
		runtime: Runtime,
		machine: RuntimeId,
		root: string,
		requester: string,
		start: TrustStart,
	): Promise<TrustOutcome> {
		const key = `${machine}\0${root}\0${start.cli}\0${String(start.partial)}`;
		const running = this.#inFlight.get(key);
		if (running !== undefined) return running;
		const run = this.#check(runtime, machine, root, requester, start).finally(
			() => this.#inFlight.delete(key),
		);
		this.#inFlight.set(key, run);
		return run;
	}

	async #check(
		runtime: Runtime,
		machine: RuntimeId,
		root: string,
		requester: string,
		start: TrustStart,
	): Promise<TrustOutcome> {
		const identity = await this.#identify(runtime, machine, root);
		const unit = trustUnitOf(machine, root, identity);
		this.#migrate(machine, root, identity, unit);
		const realFolder = await runtime.realpath(root);
		const toplevel =
			identity.kind === "repository" ? identity.toplevel : undefined;
		const probe = this.#probe(runtime, machine);

		let configs: readonly McpServerConfig[];
		try {
			configs = await discoverMcpServers(runtime, start.cli, root, toplevel);
		} catch (error: unknown) {
			if (error instanceof McpConfigUnreadable)
				throw new FolderTrustRefused(error.message);
			throw error;
		}
		const found = await Promise.all(
			configs.map(async (config) => {
				const { identity: id, key } = await mcpIdentity(
					machine,
					config,
					root,
					probe,
					this.#salt,
				);
				return {
					key,
					server: { name: config.name, file: config.file, identity: id },
				};
			}),
		);
		await this.#expandLegacy(runtime, machine, root, probe);

		const items: TrustItemWire[] = [];
		if (this.#covering(unit, root, realFolder) === undefined) {
			items.push({
				kind: "unit",
				key: unitKey(unit),
				unit,
				folder: root,
				realFolder,
				ancestors: parentChoices(realFolder),
			});
		}
		const asked = new Set<string>();
		for (const { key, server } of found) {
			if (this.#servers.has(serverId(machine, key)) || asked.has(key)) continue;
			asked.add(key);
			items.push({
				kind: "mcp-server",
				key: serverId(machine, key),
				machine,
				folder: root,
				server,
				changed: [...this.#servers.values()].some(
					(grant) =>
						grant.machine === machine &&
						grant.server.name === server.name &&
						grant.server.file === server.file,
				),
				required: !start.partial,
			});
		}
		const outcome = (): TrustOutcome => ({
			servers: found.map((each) => each.server),
			leftOut: found
				.filter((each) => !this.#servers.has(serverId(machine, each.key)))
				.map((each) => each.server),
			projectRoot: this.#projectRoot(unit, root, realFolder, toplevel),
		});
		if (items.length === 0) return outcome();

		const answers = await this.#ask({ requester, items });
		if (answers.length !== items.length) {
			throw new Error(
				`the trust question answered ${String(answers.length)} of ${String(items.length)} items`,
			);
		}
		const refused: string[] = [];
		const grantedAt = this.#now().toISOString();
		items.forEach((item, index) => {
			if (item.kind !== "unit") return;
			const answer = answers[index]!;
			if (!answer.trusted) {
				refused.push(describeUnit(item.unit));
			} else if (answer.parent !== undefined) {
				if (!item.ancestors.includes(answer.parent)) {
					throw new Error(
						`${answer.parent} is not a folder above ${item.realFolder}, so it cannot be trusted for it`,
					);
				}
				const parent: TrustUnitWire = {
					kind: "parent",
					machine,
					path: answer.parent,
				};
				if (!this.#units.has(unitKey(parent)))
					this.#units.set(unitKey(parent), { unit: parent, grantedAt });
			} else {
				this.#units.set(item.key, { unit: item.unit, grantedAt });
			}
		});
		const unitTrusted = this.#covering(unit, root, realFolder) !== undefined;
		items.forEach((item, index) => {
			if (item.kind !== "mcp-server") return;
			// Remembered only with its folder's trust: a server of a folder that
			// is not trusted is never remembered as trusted.
			if (answers[index]!.trusted && unitTrusted) {
				const key = item.key.slice(`server\0${machine}\0`.length);
				this.#servers.set(item.key, {
					machine,
					key,
					server: item.server,
					grantedAt,
				});
			} else if (!start.partial) {
				refused.push(
					`the MCP server ${item.server.name} (${item.server.file})`,
				);
			}
		});
		this.#write();
		if (refused.length > 0) {
			throw new FolderTrustRefused(
				`${refused.join(" and ")} ${refused.length === 1 ? "is" : "are"} not trusted, so no Agent was started in ${root}. Open the Agent again to be asked once more.`,
			);
		}
		return outcome();
	}

	/**
	 * What a CLI that keys its own trust by project is told: the repository's
	 * top only when what covers this start covers the top too (the
	 * repository's grant, or a parent grant above the top), since that CLI
	 * then loads the top's configuration (Codex: its hooks and rules); the
	 * folder itself otherwise (an untracked folder trusted alone).
	 */
	#projectRoot(
		unit: TrustUnitWire,
		root: string,
		realFolder: string,
		toplevel: string | undefined,
	): string {
		if (toplevel === undefined) return root;
		const covering = this.#covering(unit, root, realFolder);
		const grant =
			covering === undefined ? undefined : this.#units.get(covering);
		if (grant?.unit.kind === "repository") return toplevel;
		if (grant?.unit.kind === "parent" && isUnder(toplevel, grant.unit.path))
			return toplevel;
		return root;
	}

	/** The grant that covers `unit`, found at `realFolder`; undefined when none does. */
	#covering(
		unit: TrustUnitWire,
		root: string,
		realFolder: string,
	): string | undefined {
		const own = unitKey(unit);
		if (this.#units.has(own)) return own;
		const exact = unitKey({
			kind: "folder",
			machine: unit.machine,
			path: root,
			reason: "granted-before",
		});
		if (this.#units.has(exact)) return exact;
		for (const [id, grant] of this.#units) {
			if (
				grant.unit.kind === "parent" &&
				grant.unit.machine === unit.machine &&
				isUnder(realFolder, grant.unit.path)
			)
				return id;
		}
		return undefined;
	}

	/** The version-1 grant of `root`, if it has one, settled now git has answered. */
	#migrate(
		machine: RuntimeId,
		root: string,
		identity: FolderIdentity,
		unit: TrustUnitWire,
	): void {
		const exact = unitKey({
			kind: "folder",
			machine,
			path: root,
			reason: "granted-before",
		});
		const grant = this.#units.get(exact);
		if (grant?.fromVersion1 !== true) return;
		const mainWorktreeTop =
			identity.kind === "repository" &&
			identity.top &&
			identity.gitDir === identity.commonDir;
		if (mainWorktreeTop) {
			this.#units.delete(exact);
			if (!this.#units.has(unitKey(unit))) {
				this.#units.set(unitKey(unit), { unit, grantedAt: grant.grantedAt });
			}
		} else {
			this.#units.set(exact, { unit: grant.unit, grantedAt: grant.grantedAt });
		}
		this.#write();
	}

	/**
	 * A version-2 approval of `root`'s configuration, as one grant per server
	 * of every CLI's file there, when the files are still as approved. Until
	 * they are, it stays as it was (and approves nothing on its own).
	 */
	async #expandLegacy(
		runtime: Runtime,
		machine: RuntimeId,
		root: string,
		probe: McpProbe,
	): Promise<void> {
		const legacy = this.#legacy.get(configKey(machine, root));
		if (legacy === undefined) return;
		const base = root.replace(/\/+$/u, "");
		const texts: (readonly [string, GuiCli, string])[] = [];
		for (const [name, cli] of PROJECT_CONFIG_FILES) {
			const file = `${base}/${name}`;
			if ((await runtime.stat(file)) === "file") {
				texts.push([
					file,
					cli,
					await runtime.readTextFile(file, CONFIG_MAX_BYTES),
				]);
			}
		}
		const hash = createHash("sha256");
		for (const [file, , text] of texts)
			hash.update(`${file.slice(base.length + 1)}\0${text}\0`);
		if (hash.digest("hex") !== legacy.digest) return;
		for (const [file, cli, text] of texts) {
			let configs: readonly McpServerConfig[];
			try {
				configs = serversIn(cli, file, text);
			} catch (error: unknown) {
				if (error instanceof McpConfigUnreadable) continue;
				throw error;
			}
			for (const config of configs) {
				const { identity, key } = await mcpIdentity(
					machine,
					config,
					root,
					probe,
					this.#salt,
				);
				const id = serverId(machine, key);
				if (!this.#servers.has(id))
					this.#servers.set(id, {
						machine,
						key,
						server: { name: config.name, file, identity },
						grantedAt: legacy.grantedAt,
					});
			}
		}
		this.#legacy.delete(configKey(machine, root));
		this.#write();
	}

	/**
	 * Whether `root` on `machine` is trusted now, by a grant already made
	 * (its repository's, its own, or a parent's); nothing is asked. A
	 * Workspace's settings read its own files' person-only keys by it
	 * (`model/workspaceSettings.ts`, `TreeRules`).
	 */
	async trusted(
		runtime: Runtime,
		machine: RuntimeId,
		root: string,
	): Promise<boolean> {
		const identity = await this.#identify(runtime, machine, root);
		const unit = trustUnitOf(machine, root, identity);
		const realFolder = await runtime.realpath(root);
		return this.#covering(unit, root, realFolder) !== undefined;
	}

	/**
	 * For each program `targets` names (absolute, as the place that runs it
	 * names them), the untrusted unit it is in: why it may not run, or
	 * `undefined` when it may. The one place that is decided
	 * (`docs/editor-extensions.md`, "A program in the folder"):
	 *
	 * - a program in the Workspace's `folder` (by `[ -ef ]`,
	 *   `programPlaces.ts`), when that folder is not trusted;
	 * - a program in a repository's work tree (git's `--show-toplevel`,
	 *   tracked or not), when that repository is not trusted — another
	 *   clone, the rest of a monorepo, a clone inside a trusted folder;
	 * - a program under a parent grant is trusted, and one in no repository
	 *   outside the folder is the machine's own.
	 *
	 * `folder` undefined: no Workspace (the person's tree, for the servers of
	 * every Workspace). `toolchain`: the servers run in a container; its
	 * paths are looked at there, and taken to the machine through its binds.
	 * A path under no mount is the container's own; one under a mount that
	 * is not a bind of the machine's cannot be told. What cannot be looked
	 * at or told counts as in an untrusted unit, with why.
	 */
	async programsCovered(
		runtime: Runtime,
		machine: RuntimeId,
		folder: string | undefined,
		targets: readonly string[],
		toolchain?: ProgramToolchain,
		delivered: readonly boolean[] = [],
	): Promise<readonly (string | undefined)[]> {
		if (targets.length === 0) return [];
		let workspaceTrusted = false;
		let trustUnknown: string | undefined;
		if (folder !== undefined)
			try {
				workspaceTrusted = await this.trusted(runtime, machine, folder);
			} catch (failure: unknown) {
				trustUnknown = failureText(failure);
			}
		const frame = toolchain ?? { runtime, folder: folder ?? "" };
		let places;
		try {
			places = await programPlaces(frame.runtime, frame.folder, targets);
		} catch (failure: unknown) {
			const why = `where it is could not be looked at${frame.runtime.where}, so it counts as in an untrusted folder: ${failureText(failure)}`;
			return targets.map(() => why);
		}
		const trees = new Map<string, Promise<WorkTree>>();
		const treeOf = (directory: string): Promise<WorkTree> => {
			let tree = trees.get(directory);
			if (tree === undefined) {
				tree = this.#workTree(runtime, machine, directory);
				trees.set(directory, tree);
			}
			return tree;
		};
		const own =
			folder === undefined ? undefined : treeOf(folder).catch(() => undefined);
		const judge = async (
			place: PlacedDirectory,
			ownOnly: boolean,
		): Promise<string | undefined> => {
			if ("failed" in place)
				return `${place.failed}${frame.runtime.where}, so it counts as in an untrusted folder`;
			if (place.inFolder && !workspaceTrusted)
				return trustUnknown === undefined
					? `it is in the Workspace's folder ${folder ?? ""}, which is not trusted (Settings ▸ Trust)`
					: `it is in the Workspace's folder ${folder ?? ""}, and whether that is trusted could not be told (${trustUnknown})`;
			// DevHub's own, delivered: only whether it is in the folder.
			if (ownOnly) return undefined;
			let directory = place.directory;
			if (toolchain !== undefined) {
				const mapped = toolchain.paths.toMachine(place.directory);
				if (mapped === undefined) {
					const mounted = (toolchain.paths.mounts ?? []).some((mount) =>
						isUnder(place.directory, mount.destination),
					);
					return mounted
						? `${place.directory} is under a mount of the container that is not a folder of the machine, so whose it is cannot be told`
						: undefined;
				}
				directory = mapped;
			}
			if (this.#parentGranted(machine, directory)) return undefined;
			let tree: WorkTree;
			try {
				tree = await treeOf(directory);
			} catch (failure: unknown) {
				return `which repository ${directory} is in could not be told${runtime.where}, so it counts as untrusted: ${failureText(failure)}`;
			}
			if (tree.kind === "none") {
				if (tree.reason === "not-a-repository") return undefined;
				return place.inFolder
					? undefined
					: `git is not there${runtime.where}, so which repository ${directory} is in cannot be told, and it counts as untrusted`;
			}
			if (this.#repositoryGranted(machine, tree)) return undefined;
			// In the trusted folder, and its repository the folder's own
			// (not a clone inside it): the folder's trust covers it.
			const folderTree = await own;
			if (
				place.inFolder &&
				folderTree?.kind === "repository" &&
				folderTree.toplevel === tree.toplevel &&
				folderTree.commonDir === tree.commonDir
			)
				return undefined;
			return place.inFolder
				? `it is in the repository at ${tree.toplevel}, which is not trusted (Settings ▸ Trust)`
				: `it is in the repository at ${tree.toplevel}, which is not trusted: trusting ${tree.toplevel} (Settings ▸ Trust, a parent folder) runs it`;
		};
		return Promise.all(
			places.map(async (three, at) => {
				for (const place of three) {
					const why = await judge(place, delivered[at] === true);
					if (why !== undefined) return why;
				}
				return undefined;
			}),
		);
	}

	/** A parent grant on `machine` covers `path`. */
	#parentGranted(machine: RuntimeId, path: string): boolean {
		for (const grant of this.#units.values())
			if (
				grant.unit.kind === "parent" &&
				grant.unit.machine === machine &&
				isUnder(path, grant.unit.path)
			)
				return true;
		return false;
	}

	/** The repository of `tree` is trusted: its own grant, its top's, or a parent's. */
	#repositoryGranted(
		machine: RuntimeId,
		tree: Extract<WorkTree, { kind: "repository" }>,
	): boolean {
		return (
			this.#units.has(
				unitKey({
					kind: "repository",
					machine,
					commonDir: tree.commonDir,
					worktree: repositoryFolder(tree.commonDir),
				}),
			) ||
			this.#units.has(
				unitKey({
					kind: "folder",
					machine,
					path: tree.toplevel,
					reason: "granted-before",
				}),
			) ||
			this.#parentGranted(machine, tree.toplevel)
		);
	}

	/**
	 * Trust everything under `path` on `machine`, from Settings: its real path,
	 * which must be a folder, and not `/`.
	 */
	async trustParent(
		runtime: Runtime,
		machine: RuntimeId,
		path: string,
	): Promise<void> {
		if (!path.startsWith("/"))
			throw new Error(`${path} is not an absolute path`);
		const real = await runtime.realpath(path);
		if (real === "/")
			throw new Error(
				"trusting everything on a machine is not offered: choose a folder below /",
			);
		if ((await runtime.stat(real)) !== "directory")
			throw new Error(`${real}${runtime.where} is not a folder`);
		const unit: TrustUnitWire = { kind: "parent", machine, path: real };
		if (this.#units.has(unitKey(unit))) return;
		this.#units.set(unitKey(unit), {
			unit,
			grantedAt: this.#now().toISOString(),
		});
		this.#write();
	}

	/** Every remembered decision, for Settings ▸ Trust. */
	grants(): readonly TrustGrantWire[] {
		return [
			...[...this.#units].map(
				([id, grant]): TrustGrantWire => ({
					kind: "unit",
					id,
					unit: grant.unit,
					grantedAt: grant.grantedAt,
				}),
			),
			...[...this.#servers].map(
				([id, grant]): TrustGrantWire => ({
					kind: "mcp-server",
					id,
					machine: grant.machine,
					server: grant.server,
					grantedAt: grant.grantedAt,
				}),
			),
			...[...this.#legacy].map(
				([id, grant]): TrustGrantWire => ({
					kind: "project-config",
					id,
					machine: grant.machine,
					folder: grant.folder,
					files: grant.files,
					servers: grant.servers,
					grantedAt: grant.grantedAt,
				}),
			),
		];
	}

	/**
	 * Forget one decision. The next open of an Agent's host it covered asks
	 * again; Agents already running keep running. An id that is not there
	 * throws: a revoke that found nothing to take back is not a success.
	 */
	revoke(id: string): void {
		if (
			!this.#units.delete(id) &&
			!this.#servers.delete(id) &&
			!this.#legacy.delete(id)
		) {
			throw new Error(
				`there is no trust decision ${JSON.stringify(id)} to revoke`,
			);
		}
		this.#write();
	}

	/** Told whenever what is remembered changes. */
	onChanged(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#changed(): void {
		for (const listener of this.#listeners) listener();
	}

	#write(): void {
		mkdirSync(dirname(this.#path), { recursive: true });
		const body = {
			version: VERSION,
			salt: this.#salt,
			units: [...this.#units.values()],
			servers: [...this.#servers.values()],
			legacyConfigs: [...this.#legacy.values()],
		};
		const temporary = `${this.#path}.tmp`;
		writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, {
			mode: 0o600,
		});
		renameSync(temporary, this.#path);
		this.#changed();
	}
}

/** A unit in words, with its machine. */
export function describeUnit(unit: TrustUnitWire): string {
	const on = unit.machine === "local" ? "" : ` on ${unit.machine}`;
	switch (unit.kind) {
		case "repository":
			return `the repository ${unit.worktree}${on}`;
		case "folder":
			return `the folder ${unit.path}${on}`;
		case "parent":
			return `everything under ${unit.path}${on}`;
	}
}

/** A server in words: its name and what it runs, never a hidden value. */
export function describeServer(server: McpServerWire): string {
	return `${server.name} (${identityLine(server.identity)})`;
}

interface State {
	readonly units: Map<string, UnitGrant>;
	readonly servers: Map<string, ServerGrant>;
	readonly legacy: Map<string, LegacyConfigGrant>;
	readonly salt: string;
}

function emptyState(): State {
	return {
		units: new Map(),
		servers: new Map(),
		legacy: new Map(),
		salt: randomBytes(32).toString("hex"),
	};
}

const MACHINE = /^(local|ssh:.+)$/u;

function decode(text: string): State & { readonly migrated: boolean } {
	const body = JSON.parse(text) as Record<string, unknown>;
	if (body["version"] === 1) return { ...decodeVersion1(body), migrated: true };
	if (body["version"] === 2) {
		const { units, configs } = body;
		if (!Array.isArray(units) || !Array.isArray(configs)) {
			throw new FolderTrustRefused("it has no units and configs lists");
		}
		return {
			...emptyState(),
			units: unitMap(units),
			legacy: legacyMap(configs),
			migrated: true,
		};
	}
	if (body["version"] !== VERSION) {
		throw new FolderTrustRefused(
			`it is not a version 1, 2 or ${String(VERSION)} folder-trust file`,
		);
	}
	const { units, servers, legacyConfigs, salt } = body;
	if (
		!Array.isArray(units) ||
		!Array.isArray(servers) ||
		!Array.isArray(legacyConfigs) ||
		typeof salt !== "string" ||
		salt.length < 32
	) {
		throw new FolderTrustRefused(
			"it has no salt, or no units, servers and legacyConfigs lists",
		);
	}
	const serverMap = new Map<string, ServerGrant>();
	for (const entry of servers as unknown[]) {
		const grant = serverGrant(entry);
		serverMap.set(serverId(grant.machine, grant.key), grant);
	}
	return {
		units: unitMap(units),
		servers: serverMap,
		legacy: legacyMap(legacyConfigs),
		salt,
		migrated: false,
	};
}

function unitMap(entries: unknown[]): Map<string, UnitGrant> {
	const map = new Map<string, UnitGrant>();
	for (const entry of entries) {
		const grant = unitGrant(entry);
		map.set(unitKey(grant.unit), grant);
	}
	return map;
}

function legacyMap(entries: unknown[]): Map<string, LegacyConfigGrant> {
	const map = new Map<string, LegacyConfigGrant>();
	for (const entry of entries) {
		const grant = legacyGrant(entry);
		map.set(configKey(grant.machine, grant.folder), grant);
	}
	return map;
}

function decodeVersion1(body: Record<string, unknown>): State {
	const folders = body["folders"];
	if (typeof folders !== "object" || folders === null) {
		throw new FolderTrustRefused("it is a version 1 file with no folders");
	}
	const state = emptyState();
	for (const [key, value] of Object.entries(folders)) {
		const split = key.indexOf("\0");
		const machine = key.slice(0, split);
		const path = key.slice(split + 1);
		const config = (value as { config?: unknown } | null)?.config;
		if (
			split <= 0 ||
			!MACHINE.test(machine) ||
			!path.startsWith("/") ||
			typeof value !== "object" ||
			value === null ||
			!(config === undefined || typeof config === "string")
		) {
			throw new FolderTrustRefused(
				`the version 1 entry ${JSON.stringify(key)} is not a record`,
			);
		}
		const unit: TrustUnitWire = {
			kind: "folder",
			machine: machine as RuntimeId,
			path,
			reason: "granted-before",
		};
		state.units.set(unitKey(unit), {
			unit,
			grantedAt: null,
			fromVersion1: true,
		});
		if (config !== undefined) {
			state.legacy.set(configKey(unit.machine, path), {
				machine: unit.machine,
				folder: path,
				digest: config,
				files: null,
				servers: null,
				grantedAt: null,
			});
		}
	}
	return state;
}

function isString(value: unknown): value is string {
	return typeof value === "string";
}

function isMachine(value: unknown): value is RuntimeId {
	return isString(value) && MACHINE.test(value);
}

function grantedAtOf(value: unknown): string | null {
	if (value === null) return null;
	if (isString(value) && !Number.isNaN(Date.parse(value))) return value;
	throw new FolderTrustRefused(`${JSON.stringify(value)} is not a time`);
}

const REASONS: readonly string[] = [
	"not-a-repository",
	"untracked",
	"git-unavailable",
	"granted-before",
];

function unitGrant(entry: unknown): UnitGrant {
	const grant = entry as {
		unit?: Record<string, unknown>;
		grantedAt?: unknown;
		fromVersion1?: unknown;
	} | null;
	const unit = grant?.unit;
	if (
		typeof unit !== "object" ||
		unit === null ||
		!isMachine(unit["machine"])
	) {
		throw new FolderTrustRefused(
			`${JSON.stringify(entry)} is not a trust grant`,
		);
	}
	const grantedAt = grantedAtOf(grant?.grantedAt);
	const fromVersion1 =
		grant?.fromVersion1 === true ? { fromVersion1: true as const } : {};
	const machine = unit["machine"];
	if (
		unit["kind"] === "repository" &&
		isString(unit["commonDir"]) &&
		isString(unit["worktree"])
	) {
		return {
			unit: {
				kind: "repository",
				machine,
				commonDir: unit["commonDir"],
				worktree: unit["worktree"],
			},
			grantedAt,
			...fromVersion1,
		};
	}
	if (
		unit["kind"] === "folder" &&
		isString(unit["path"]) &&
		isString(unit["reason"]) &&
		REASONS.includes(unit["reason"])
	) {
		return {
			unit: {
				kind: "folder",
				machine,
				path: unit["path"],
				reason: unit["reason"] as TrustFolderReason,
			},
			grantedAt,
			...fromVersion1,
		};
	}
	if (
		unit["kind"] === "parent" &&
		isString(unit["path"]) &&
		unit["path"].startsWith("/") &&
		unit["path"] !== "/"
	) {
		return { unit: { kind: "parent", machine, path: unit["path"] }, grantedAt };
	}
	throw new FolderTrustRefused(`${JSON.stringify(entry)} is not a trust grant`);
}

function serverGrant(entry: unknown): ServerGrant {
	const grant = entry as Record<string, unknown> | null;
	const server = grant?.["server"] as Record<string, unknown> | undefined;
	const identity = server?.["identity"] as Record<string, unknown> | undefined;
	if (
		typeof grant !== "object" ||
		grant === null ||
		!isMachine(grant["machine"]) ||
		!isString(grant["key"]) ||
		typeof server !== "object" ||
		!isString(server["name"]) ||
		!isString(server["file"]) ||
		typeof identity !== "object" ||
		identity === null ||
		!(identity["transport"] === "stdio" || identity["transport"] === "http")
	) {
		throw new FolderTrustRefused(
			`${JSON.stringify(entry)} is not an MCP server grant`,
		);
	}
	return {
		machine: grant["machine"],
		key: grant["key"],
		server: server as unknown as McpServerWire,
		grantedAt: grantedAtOf(grant["grantedAt"]),
	};
}

function legacyGrant(entry: unknown): LegacyConfigGrant {
	const grant = entry as Record<string, unknown> | null;
	const files = grant?.["files"];
	const servers = grant?.["servers"];
	if (
		typeof grant !== "object" ||
		grant === null ||
		!isMachine(grant["machine"]) ||
		!isString(grant["folder"]) ||
		!isString(grant["digest"]) ||
		!(files === null || (Array.isArray(files) && files.every(isString))) ||
		!(
			servers === null ||
			(Array.isArray(servers) &&
				servers.every(
					(server: unknown) =>
						typeof server === "object" &&
						server !== null &&
						isString((server as Record<string, unknown>)["name"]) &&
						isString((server as Record<string, unknown>)["target"]) &&
						isString((server as Record<string, unknown>)["file"]),
				))
		)
	) {
		throw new FolderTrustRefused(
			`${JSON.stringify(entry)} is not a configuration approval`,
		);
	}
	return {
		machine: grant["machine"],
		folder: grant["folder"],
		digest: grant["digest"],
		files: files as readonly string[] | null,
		servers: servers as LegacyConfigGrant["servers"],
		grantedAt: grantedAtOf(grant["grantedAt"]),
	};
}

/** The profile shape the start's arguments are made from. */
interface StartProfile {
	readonly kind: string;
	readonly args: readonly string[];
	readonly env: ReadonlyMap<string, string>;
}

/** Claude's `--settings` value in `args`, and where, if it has one. */
function claudeSettings(
	args: readonly string[],
):
	| { readonly at: number; readonly inline: boolean; readonly value: string }
	| undefined {
	for (let at = args.length - 1; at >= 0; at -= 1) {
		const word = args[at]!;
		if (word === "--settings" && at + 1 < args.length)
			return { at, inline: false, value: args[at + 1]! };
		if (word.startsWith("--settings="))
			return { at, inline: true, value: word.slice("--settings=".length) };
	}
	return undefined;
}

function jsonObject(text: string): Record<string, unknown> | undefined {
	try {
		const parsed = JSON.parse(text) as unknown;
		return typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether `profile`'s CLI can be started on only the servers trusted
 * (`withProjectTrust` says how): Claude, unless its arguments already name
 * a settings file (Claude keeps only the last `--settings`, and a file is not
 * DevHub's to rewrite); Codex; opencode, unless its environment already
 * carries an `OPENCODE_CONFIG_CONTENT` that is not a JSON object. Cursor
 * cannot: it approves a project's servers all at once or not at all.
 */
export function canStartWithout(profile: StartProfile): boolean {
	switch (profile.kind) {
		case "claude": {
			const settings = claudeSettings(profile.args);
			return settings === undefined || jsonObject(settings.value) !== undefined;
		}
		case "codex":
			return true;
		case "opencode": {
			const content = profile.env.get("OPENCODE_CONFIG_CONTENT");
			return content === undefined || jsonObject(content) !== undefined;
		}
		default:
			return false;
	}
}

/**
 * The profile of an Agent whose start the person has just trusted, with that
 * trust given to the CLI too:
 *
 * - DevHub's answer is the person's one answer, so a CLI that asks for its
 *   own before loading a project's configuration is told it: Codex's project
 *   is marked trusted for this run (`-c projects={…}`, keyed by the
 *   repository's top, as Codex keys it; one inline table, because `-c`
 *   splits a dotted key at every `.`), Cursor gets `--trust --approve-mcps`
 *   (only ever with every server trusted).
 * - The servers left out are turned off for this start only, the way each
 *   CLI documents (each checked on the CLI): Claude
 *   `--settings {"disabledMcpjsonServers":[…]}`, merged into a `--settings`
 *   object the profile already passes (`--strict-mcp-config` is not used: it
 *   drops the person's own user and local servers too); Codex
 *   `-c mcp_servers={"<name>"={enabled=false}}`; opencode
 *   `OPENCODE_CONFIG_CONTENT={"mcp":{"<name>":{"enabled":false}}}`, merged
 *   into one the profile already sets.
 */
export function withProjectTrust<T extends StartProfile>(
	profile: T,
	outcome: TrustOutcome,
): T {
	const names = [...new Set(outcome.leftOut.map((server) => server.name))];
	switch (profile.kind) {
		case "codex":
			return {
				...profile,
				args: [
					...profile.args,
					"-c",
					`projects={${JSON.stringify(outcome.projectRoot)}={trust_level="trusted"}}`,
					...(names.length === 0
						? []
						: [
								"-c",
								`mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`,
							]),
				],
			};
		case "cursor":
			if (names.length > 0)
				throw new Error(
					"a Cursor Agent cannot be started without some of its servers",
				);
			return {
				...profile,
				args: [...profile.args, "--trust", "--approve-mcps"],
			};
		case "claude": {
			if (names.length === 0) return profile;
			const settings = claudeSettings(profile.args);
			const before = settings === undefined ? {} : jsonObject(settings.value);
			if (before === undefined)
				throw new Error(
					"a Claude Agent whose --settings is a file cannot be started without some of its servers",
				);
			const disabled = Array.isArray(before["disabledMcpjsonServers"])
				? (before["disabledMcpjsonServers"] as unknown[]).filter(
						(name): name is string => typeof name === "string",
					)
				: [];
			const value = JSON.stringify({
				...before,
				disabledMcpjsonServers: [...new Set([...disabled, ...names])],
			});
			const args = [...profile.args];
			if (settings === undefined) args.push("--settings", value);
			else if (settings.inline) args[settings.at] = `--settings=${value}`;
			else args[settings.at + 1] = value;
			return { ...profile, args };
		}
		case "opencode": {
			if (names.length === 0) return profile;
			const content = profile.env.get("OPENCODE_CONFIG_CONTENT");
			const before = content === undefined ? {} : jsonObject(content);
			if (before === undefined)
				throw new Error(
					"an opencode Agent whose OPENCODE_CONFIG_CONTENT is not a JSON object cannot be started without some of its servers",
				);
			const mcp =
				typeof before["mcp"] === "object" && before["mcp"] !== null
					? (before["mcp"] as Record<string, unknown>)
					: {};
			const merged = { ...mcp };
			for (const name of names) {
				const each =
					typeof merged[name] === "object" && merged[name] !== null
						? (merged[name] as Record<string, unknown>)
						: {};
				merged[name] = { ...each, enabled: false };
			}
			const env = new Map(profile.env);
			env.set(
				"OPENCODE_CONFIG_CONTENT",
				JSON.stringify({ ...before, mcp: merged }),
			);
			return { ...profile, env };
		}
		default:
			return profile;
	}
}
