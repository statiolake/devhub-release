/**
 * What the person has said DevHub may run the code of (`docs/agent-gui.md`,
 * "Folder trust"): the one place it is asked, remembered and answered. Whatever
 * would run what a folder names asks here: a GUI Agent's start (`check`), a
 * Workspace's own settings and its language servers (`trustOf`, `trustOfRoot`,
 * `programsCovered`), DevHub's git (`shell/gitTrust.ts`), the build of a dev
 * container (`shell/workspaceContainers.ts`).
 */

import { ok } from "../../model/result.js";
import { notAFolder } from "../../model/failure.js";
import { mainCheckout } from "../../model/worktrees.js";
import { namesOfMachine, type MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import type { UntrustedWords } from "../../model/settingsProblems.js";
import {
	type ProjectMcpServer,
	identityTarget,
} from "../../model/mcpIdentity.js";
import {
	type TrustPlace,
	type UntrustedFolder,
	type TrustAsker,
	type TrustBecause,
	type TrustGrant,
	type TrustItem,
	type TrustUnit,
	canBeParent,
	coveringParents,
	serverId,
	unitKey,
	unitKind,
	unitPath,
} from "../../model/trust.js";
import type { Runtime } from "../runtime/runtime.js";
import { machineNote, machinePrefix } from "../../model/machineName.js";
import { joined } from "../../model/japaneseSpacing.js";
import type { FolderIdentity, WorkTree } from "./folderIdentity.js";
import { programPlaces, type PlacedDirectory } from "./programPlaces.js";
import type { PathMap } from "../runtime/pathMap.js";
import { CancellationToken } from "../terminal/ports.js";
import { settingsPath } from "../../model/menuPath.js";
import { mcpIdentity, type McpProbe } from "./mcpIdentity.js";
import {
	discoverMcpServers,
	McpConfigUnreadable,
	type McpServerConfig,
} from "./mcpServers.js";
import {
	readFolderTrust,
	type TrustRemembered,
	writeFolderTrust,
	type FolderTrustRead,
} from "../storage/folderTrustFile.js";
import {
	type CodeAbove,
	codeAbove,
	type NamedProgram,
	type RunAbove,
} from "./codeAbove.js";
import { type LookAtProject, lookAtProject } from "./projectFiles.js";
import type { OwnFoldersIn } from "./ownFolders.js";
import {
	type GuiAgentKind,
	AGENT_KIND_NAMES,
} from "../../model/agentProfile.js";
import { Declined, Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import { type Unanswered, whyUnanswered } from "../questions/questions.js";
import { isMissing } from "../../model/isMissing.js";
import { isWithin } from "../../model/pathWithin.js";
import { selfAndAncestors, isAbsolutePath } from "../../model/pathNames.js";

/** How a program whose place could not be told is held. */
export const HELD_UNTRUSTED =
	"信頼されていないフォルダにあるものとして扱います";

/** The log's reason when `trustOf` failed and said none. */
export const TRUST_NOT_TOLD = "whether a folder is trusted was not told";

const ASKED_NEXT_TIME = "再試行すると、また確認します。";

interface SaidItem extends Pick<TrustAnswer, "trusted"> {
	readonly item: TrustItem;
}

export interface TrustRequest {
	readonly asker: TrustAsker;
	readonly items: readonly TrustItem[];
	/** It was closed: the question goes unanswered. */
	readonly gone?: CancellationToken;
}

/** `parent`: trusted as everything under it. */
export interface TrustAnswer {
	readonly trusted: boolean;
	readonly parent?: string;
}

/** `undefined`: an item whose row was not before them as they answered. */
export type TrustReply =
	| {
			readonly kind: "answered";
			readonly answers: readonly (TrustAnswer | undefined)[];
	  }
	| Unanswered;

export type AskTrust = (request: TrustRequest) => Promise<TrustReply>;

interface Found extends TrustPlace {
	/** The top of its repository's work tree. */
	readonly toplevel: string | undefined;
	readonly servers: readonly Pick<
		Extract<TrustGrant, { kind: "mcp-server" }>,
		"key" | "server"
	>[];
	readonly above: readonly (CodeAbove & { readonly unit: TrustUnit })[];
	readonly own: readonly string[];
}

type UnitItem = Extract<TrustItem, { kind: "unit" }>;

/** Of one repository, or folder, above the one it is in. */
interface Above {
	readonly item: UnitItem;
	readonly runs: readonly RunAbove[];
	/** Undefined: it cannot start without all of it. */
	readonly without: readonly NamedProgram[] | undefined;
}

export type IdentifyFolder = (
	runtime: Runtime,
	root: string,
) => Promise<FolderIdentity>;

export interface TrustStart {
	readonly cli: GuiAgentKind;
	/**
	 * It can start on only the servers trusted (`canStartWithout`): an untrusted
	 * one is then left out, not a refusal.
	 */
	readonly partial: boolean;
	/**
	 * Whether its CLI can be told to write everywhere in the folder but in one of
	 * those below it.
	 */
	readonly keepsOut: () => Promise<boolean>;
	/** Secrets apart. */
	readonly env: Readonly<Record<string, string>>;
}

export interface TrustOutcome {
	readonly servers: readonly ProjectMcpServer[];
	/** Not trusted: the start leaves them out. */
	readonly leftOut: readonly ProjectMcpServer[];
	/** Of folders above that are not trusted: the start turns them off. */
	readonly programsOff: readonly NamedProgram[];
	/**
	 * DevHub's own folders in this one, where the start tells its CLI not to
	 * write.
	 */
	readonly keepOut: readonly string[];
	/**
	 * What a CLI that keys its own trust by project is told is trusted
	 * (`#projectRoot`).
	 */
	readonly projectRoot: string;
}

export interface TrustOf extends TrustPlace {
	readonly trusted: boolean;
}

/** Named for a person by the main worktree's folder, unless bare. */
function repositoryUnit(machine: MachineId, commonDir: string): TrustUnit {
	return {
		kind: "repository",
		machine,
		commonDir,
		worktree: mainCheckout(commonDir) ?? commonDir,
	};
}

/** Never wider than what git vouches for. `root`: real. */
export function trustUnitOf(
	machine: MachineId,
	root: string,
	identity: FolderIdentity,
): TrustUnit {
	if (identity.kind === "none") {
		return { kind: "folder", machine, path: root, reason: identity.reason };
	}
	if (!identity.tracked) {
		return { kind: "folder", machine, path: root, reason: "untracked" };
	}
	return repositoryUnit(machine, identity.commonDir);
}

/** Nearest first, never `/`. */
export function parentChoices(realFolder: string): readonly string[] {
	return selfAndAncestors(realFolder).slice(1).filter(canBeParent);
}

function unitItem(place: TrustPlace, folder: string): UnitItem {
	return {
		kind: "unit",
		key: unitKey(place.unit),
		unit: place.unit,
		folder,
		realFolder: place.realFolder,
		ancestors: parentChoices(place.realFolder),
	};
}

function ownBecause(own: readonly string[]): TrustBecause {
	return {
		reach: {
			says: `この中には DevHub 自身のフォルダ（${own.join("、")}）があり、エージェントは DevHub の設定、与えた許可、記録を書き換えられます。`,
			facts: [],
		},
	};
}

/** One for each repository or folder they are. */
function untrustedAbove(
	found: Found["above"],
	covered: (place: TrustPlace) => boolean,
	{ cli, partial }: TrustStart,
): readonly Above[] {
	const units = new Map<string, Found["above"]>();
	for (const each of found) {
		if (covered({ unit: each.unit, realFolder: each.folder })) continue;
		const key = unitKey(each.unit);
		units.set(key, [...(units.get(key) ?? []), each]);
	}
	return [...units.values()].map((folders): Above => {
		// The outermost: what is trusted above it is above each of them.
		const { unit, folder } = folders.at(-1)!;
		const runs = folders.flatMap((each) => each.runs);
		const off = runs.flatMap((run) => (run.off === undefined ? [] : [run.off]));
		const without = partial && off.length === runs.length ? off : undefined;
		return {
			item: {
				...unitItem({ unit, realFolder: folder }, unitPath(unit)),
				because: [
					{
						purpose: `${AGENT_KIND_NAMES[cli]} は、開くフォルダより上にあるここのファイルも読み込みます。${without === undefined ? "信頼しなければ、エージェントは起動しません。" : "信頼しなければ、これらを使わずに起動します。"}`,
						reach: {
							says: "エージェントが、あなたの権限で実行できるようになるもの",
							facts: runs.map(({ what, file, runs: line }) => ({
								label: what,
								values: line === undefined ? [file] : [line, file],
							})),
						},
					},
				],
			},
			runs,
			without,
		};
	});
}

/** `folderIdentity.ts`'s `readWorkTree`. */
export type WorkTreeOf = (
	runtime: Runtime,
	directory: string,
) => Promise<WorkTree>;

/**
 * Where a Workspace's servers run when that is not its machine: a container.
 */
export interface ProgramToolchain {
	readonly runtime: Pick<Runtime, "exec" | "names" | "realpath">;
	readonly folder: string;
	readonly paths: PathMap;
}

export interface FolderTrustOptions {
	readonly ask: AskTrust;
	readonly identify: IdentifyFolder;
	readonly workTree: WorkTreeOf;
	/** `mcpProbe.ts`. */
	readonly probe: (runtime: Runtime) => McpProbe;
	readonly ownFolders: OwnFoldersIn;
	/** The machine's own where absent. */
	readonly look?: LookAtProject;
	readonly now?: () => Date;
}

export async function mustBeFolder(
	runtime: Pick<Runtime, "stat" | "names">,
	real: string,
): Promise<void> {
	if ((await runtime.stat(real)) !== "directory")
		throw new Refusal(notAFolder(`${machinePrefix(runtime.names)}${real}`));
}

/** Told of as they gave `grant`. */
function toldOf(grant: TrustGrant | undefined): readonly string[] {
	return grant?.kind === "unit" ? (grant.told ?? []) : [];
}

function wasTold(grant: TrustGrant, told: readonly string[]): boolean {
	return told.every((folder) => toldOf(grant).includes(folder));
}

export class FolderTrust {
	readonly #path: string;
	readonly #ask: AskTrust;
	readonly #identify: IdentifyFolder;
	readonly #workTree: WorkTreeOf;
	readonly #probe: FolderTrustOptions["probe"];
	readonly #lookAt: LookAtProject;
	readonly #ownFolders: OwnFoldersIn;
	readonly #now: () => Date;
	/** By id (`unitKey`, `serverId`). */
	readonly #grants: Map<string, TrustGrant>;
	readonly #salt: string;
	readonly #listeners = new Listeners<() => void>();
	/** One at a time per folder and CLI, for all who start there at once. */
	readonly #looks = new Map<string, Promise<Found>>();

	private constructor(
		path: string,
		options: FolderTrustOptions,
		remembered: TrustRemembered,
	) {
		this.#path = path;
		this.#ask = options.ask;
		this.#identify = options.identify;
		this.#workTree = options.workTree;
		this.#probe = options.probe;
		this.#ownFolders = options.ownFolders;
		this.#lookAt = options.look ?? lookAtProject;
		this.#now = options.now ?? (() => new Date());
		this.#grants = new Map(remembered.grants.map((one) => [one.id, one]));
		this.#salt = remembered.salt;
	}

	static load(
		path: string,
		options: FolderTrustOptions,
	): Omit<FolderTrustRead, "remembered"> & { readonly trust: FolderTrust } {
		const { remembered, ...said } = readFolderTrust(path);
		return { trust: new FolderTrust(path, options, remembered), ...said };
	}

	/**
	 * Returns once `root` may start a GUI Agent, with which servers to leave out.
	 * Throws `Declined` when the person said no to something the start cannot go
	 * without, and another `Refusal` when nobody answered. Each Agent asks for
	 * itself, so that who waits is known. What an answer does not settle (a row
	 * that was not on the sheet, a place picked for another Agent that does not
	 * cover this folder) is asked again.
	 */
	async check(
		runtime: Runtime,
		root: string,
		asker: Extract<TrustAsker, { kind: "agent" }>,
		start: TrustStart,
		/** Its Agent was closed. */
		gone?: CancellationToken,
	): Promise<TrustOutcome> {
		const looked = await this.#lookOnce(runtime, root, start);
		const { unit, realFolder, toplevel, servers: found, above, own } = looked;
		// A folder that is one of them is opened to be written in.
		const below = own.filter((folder) => folder !== realFolder);
		const keepOut = below.length > 0 && (await start.keepsOut()) ? below : [];
		const told = own.filter((folder) => !keepOut.includes(folder));
		/** The person's word on what is not remembered as trusted, by the row's key. */
		const said = new Map<string, SaidItem>();
		const untrusted = (): readonly Above[] =>
			untrustedAbove(above, (place) => this.#covers(place), start);
		for (;;) {
			const covered = this.#covers(looked, told);
			// Remembered only with its folder's trust: a server of a folder that
			// is not trusted is never remembered as trusted.
			if (covered && this.#rememberServers(said)) this.#write();
			const items: TrustItem[] = [];
			if (!covered)
				items.push({
					...unitItem(looked, root),
					...(told.length === 0 ? {} : { because: [ownBecause(told)] }),
				});
			const asked = new Set(said.keys());
			for (const { item } of untrusted())
				if (!asked.has(item.key) && items[0]?.key !== item.key)
					items.push(item);
			for (const { key, server } of found) {
				const id = serverId(runtime.id, key);
				if (this.#grants.has(id) || asked.has(id)) continue;
				asked.add(id);
				const was = [...this.#grants.values()]
					.filter((grant) => grant.kind === "mcp-server")
					.filter(
						(grant) =>
							grant.machine === runtime.id &&
							grant.server.name === server.name &&
							grant.server.file === server.file,
					)
					.at(-1)?.server.identity;
				items.push({
					kind: "mcp-server",
					key: id,
					machine: runtime.id,
					identityKey: key,
					folder: root,
					server,
					...(was === undefined ? {} : { was }),
					required: !start.partial,
				});
			}
			if (items.length === 0) break;

			const reply = await this.#ask({
				asker,
				items,
				...(gone === undefined ? {} : { gone }),
			});
			if (reply.kind === "unanswered")
				throw new Refusal(
					`${whyUnanswered(reply)}ので、${root} ではエージェントを始めませんでした。信頼しないという答えがあったわけではありません。${ASKED_NEXT_TIME}`,
				);
			const { answers } = reply;
			if (answers.length !== items.length) {
				throw new Error(
					`the trust question answered ${String(answers.length)} of ${String(items.length)} items`,
				);
			}
			items.forEach((item, index) => {
				const answer = answers[index];
				if (answer === undefined) return;
				if (item.kind === "unit" && answer.trusted) {
					this.#grantUnit(
						item,
						answer.parent,
						item.key === unitKey(unit) ? told : [],
					);
				} else {
					said.set(item.key, { item, trusted: answer.trusted });
				}
			});
			const aboveNow = untrusted();
			/** The files above that keep it from starting. */
			const needed = new Set<string>();
			const refused = [...said.values()].flatMap(({ item, trusted }) => {
				if (trusted) return [];
				if (item.kind === "unit") {
					if (item.key !== unitKey(unit)) {
						const one = aboveNow.find((each) => each.item.key === item.key);
						if (one === undefined || one.without !== undefined) return [];
						for (const { file } of one.runs) needed.add(file);
					}
					return [describeUnit(item.unit)];
				}
				return item.required
					? [`MCP サーバー ${item.server.name}（${item.server.file}）`]
					: [];
			});
			if (refused.length > 0) {
				// What was trusted beside it stays so.
				if (this.#covers(looked) && this.#rememberServers(said)) this.#write();
				throw new Declined(
					`${joined(refused.join("、"), "を信頼しなかったため")}、${root} ではエージェントを始めませんでした。${needed.size === 0 ? "" : `${AGENT_KIND_NAMES[start.cli]} は、上のフォルダにある ${[...needed].join("、")} も読み込み、これらを除いて始める方法がありません。信頼できないなら、別の場所へ移してから始めてください。`}${ASKED_NEXT_TIME}`,
				);
			}
		}
		return {
			servers: found.map((each) => each.server),
			leftOut: found
				.filter((each) => !this.#grants.has(serverId(runtime.id, each.key)))
				.map((each) => each.server),
			programsOff: untrusted().flatMap(({ without }) => without ?? []),
			keepOut,
			projectRoot: this.#projectRoot(unit, root, toplevel),
		};
	}

	/**
	 * The question an Agent's start asks, with the folder's row alone. A no, or
	 * nobody's answer, leaves it as it stands. `because`: what is done there once
	 * it is trusted.
	 */
	async askFolder(
		place: TrustPlace,
		folder: string,
		asker: TrustAsker,
		because?: TrustBecause,
	): Promise<void> {
		if (this.#covers(place)) return;
		const item = {
			...unitItem(place, folder),
			...(because === undefined ? {} : { because: [because] }),
		};
		const reply = await this.#ask({ asker, items: [item] });
		if (reply.kind === "unanswered") return;
		const answer = reply.answers[0];
		if (answer?.trusted === true) this.#grantUnit(item, answer.parent);
	}

	/**
	 * By the person's word: in Settings, or having been `told` of DevHub's own
	 * folders in it.
	 */
	trustUnit(unit: TrustUnit, told: readonly string[] = []): void {
		const id = unitKey(unit);
		const before = this.#grants.get(id);
		if (before !== undefined && wasTold(before, told)) return;
		const all = [...new Set([...toldOf(before), ...told])];
		this.#grants.set(id, {
			kind: "unit",
			id,
			unit,
			...(all.length === 0 ? {} : { told: all }),
			grantedAt: this.#now().toISOString(),
		});
		this.#write();
	}

	/**
	 * A `parent` that does not cover the folder (it was picked on a row shared
	 * with an Agent that starts elsewhere in the repository) is no trust of this
	 * one, and grants nothing for it.
	 */
	#grantUnit(
		item: UnitItem,
		parent: string | undefined,
		told: readonly string[] = [],
	): void {
		if (parent !== undefined && !isWithin(item.realFolder, parent)) return;
		this.trustUnit(
			parent === undefined
				? item.unit
				: { kind: "parent", machine: item.unit.machine, path: parent },
			told,
		);
	}

	/** Whether any was not yet. */
	#rememberServers(said: ReadonlyMap<string, SaidItem>): boolean {
		let more = false;
		for (const [id, { item, trusted }] of said) {
			if (item.kind !== "mcp-server" || !trusted || this.#grants.has(id))
				continue;
			this.#grants.set(id, {
				kind: "mcp-server",
				id,
				machine: item.machine,
				key: item.identityKey,
				server: item.server,
				grantedAt: this.#now().toISOString(),
			});
			more = true;
		}
		return more;
	}

	#lookOnce(runtime: Runtime, root: string, start: TrustStart): Promise<Found> {
		const key = JSON.stringify([runtime.id, root, start.cli, start.env]);
		const underWay = this.#looks.get(key);
		if (underWay !== undefined) return underWay;
		const look = this.#look(runtime, root, start).finally(() => {
			this.#looks.delete(key);
		});
		this.#looks.set(key, look);
		return look;
	}

	/** Asked of the real place, so that both answers are of one folder. */
	async #place(
		runtime: Runtime,
		root: string,
	): Promise<Pick<Found, "unit" | "realFolder" | "toplevel">> {
		const realFolder = await runtime.realpath(root);
		const identity = await this.#identify(runtime, realFolder);
		return {
			unit: trustUnitOf(runtime.id, realFolder, identity),
			realFolder,
			toplevel: identity.kind === "repository" ? identity.toplevel : undefined,
		};
	}

	async #look(
		runtime: Runtime,
		root: string,
		{ cli, env }: TrustStart,
	): Promise<Found> {
		const { unit, realFolder, toplevel } = await this.#place(runtime, root);
		const probe = this.#probe(runtime);
		let configs: readonly McpServerConfig[];
		let code: readonly CodeAbove[];
		let home: string;
		try {
			const look = await this.#lookAt(runtime, {
				cli,
				folder: realFolder,
				toplevel,
				env,
			});
			home = look.home ?? (await runtime.home());
			configs = discoverMcpServers(cli, look);
			code = codeAbove(cli, realFolder, look);
		} catch (error: unknown) {
			if (error instanceof McpConfigUnreadable)
				throw new Refusal(error.message, error.shown);
			throw error;
		}
		const servers = Promise.all(
			configs.map(async (config) => {
				const { identity: id, key } = await mcpIdentity(
					runtime.id,
					config,
					realFolder,
					probe,
					this.#salt,
				);
				return {
					key,
					server: { name: config.name, file: config.file, identity: id },
				};
			}),
		);
		const own = this.#ownFolders(runtime, { folder: realFolder, home });
		const above = Promise.all(
			code.map(async (each) => ({
				...each,
				unit: trustUnitOf(
					runtime.id,
					each.folder,
					await this.#identify(runtime, each.folder),
				),
			})),
		);
		// None needs another's answer: a machine far away is waited for once.
		const [serversFound, ownThere, unitsAbove] = await Promise.all([
			servers,
			own,
			above,
		]);
		return {
			unit,
			realFolder,
			toplevel,
			servers: serversFound,
			own: ownThere,
			above: unitsAbove,
		};
	}

	/**
	 * The repository's top only when what covers this start covers the top too,
	 * since that CLI then loads the top's configuration (Codex: its hooks and
	 * rules).
	 */
	#projectRoot(
		unit: TrustUnit,
		root: string,
		toplevel: string | undefined,
	): string {
		if (toplevel === undefined) return root;
		const topToo =
			(unit.kind === "repository" && this.#grants.has(unitKey(unit))) ||
			this.#parents(unit.machine, toplevel).length > 0;
		return topToo ? toplevel : root;
	}

	/** By its own grant or a parent's, given knowing that `told` are in it. */
	#covers(place: TrustPlace, told: readonly string[] = []): boolean {
		const own = this.#grants.get(unitKey(place.unit));
		return [
			...(own === undefined ? [] : [own]),
			...this.#parents(place.unit.machine, place.realFolder),
		].some((grant) => wasTold(grant, told));
	}

	#parents(machine: MachineId, path: string): readonly TrustGrant[] {
		return coveringParents([...this.#grants.values()], machine, path);
	}

	/**
	 * Whether a parent grant covers where `directory`, a container's taken to
	 * `runtime`'s machine as text, really is there: its mount's source may be a
	 * link. One that is not there is covered only as the path was written
	 * (`asWritten`), whose links are the container's: where they lead there is
	 * judged beside it (`programPlaces.ts`).
	 */
	async #parentsReally(
		runtime: Runtime,
		directory: string,
		asWritten: boolean,
	): Promise<boolean> {
		try {
			const real = await runtime.realpath(directory);
			return this.#parents(runtime.id, real).length > 0;
		} catch (failure: unknown) {
			return asWritten && isMissing(failure);
		}
	}

	/** Nothing is asked. */
	async trustOf(runtime: Runtime, root: string): Promise<TrustOf> {
		const { unit, realFolder } = await this.#place(runtime, root);
		return {
			unit,
			realFolder,
			trusted: this.#covers({ unit, realFolder }),
		};
	}

	/**
	 * Whether a language server of the Workspace in `folder` may start at `root`:
	 * what it would run is that folder's. By what a program in it is judged by,
	 * or its own grant; else what trusting it would trust.
	 */
	async trustOfRoot(
		runtime: Runtime,
		folder: string,
		root: string,
		toolchain?: ProgramToolchain,
	): Promise<TrustOf | { readonly trusted: true }> {
		// The folder itself, not what holds it.
		const [why] = await this.programsCovered(
			runtime,
			folder,
			[`${root}/.`],
			toolchain,
		);
		if (why === undefined) return { trusted: true };
		// Its links are the container's to follow: on the machine the same text
		// may lead elsewhere.
		const there =
			toolchain === undefined
				? root
				: toolchain.paths.toMachine(await toolchain.runtime.realpath(root));
		if (there === undefined) throw new Refusal(why);
		return this.trustOf(runtime, there);
	}

	/**
	 * For each program `targets` names (absolute, as the place that runs it names
	 * them), why it may not run (`docs/language-servers.md`, "A program in a
	 * folder"). `folder` undefined: no Workspace (the person's tree, for the
	 * servers of every Workspace). `delivered`: those that are DevHub's own
	 * words.
	 */
	async programsCovered(
		runtime: Runtime,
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
				workspaceTrusted = (await this.trustOf(runtime, folder)).trusted;
			} catch (failure: unknown) {
				trustUnknown = failureReason(failure, TRUST_NOT_TOLD);
			}
		const frame = toolchain ?? { runtime, folder: folder ?? "" };
		let places;
		try {
			places = await programPlaces(frame.runtime, frame.folder, targets);
		} catch (failure: unknown) {
			const why = `${joined(machinePrefix(frame.runtime.names, "で"), "場所を")}調べられなかったため、${HELD_UNTRUSTED}: ${failureReason(failure, "where a folder's programs are was not told")}`;
			return targets.map(() => why);
		}
		const trees = new Map<string, Promise<WorkTree>>();
		const treeOf = (directory: string): Promise<WorkTree> => {
			let tree = trees.get(directory);
			if (tree === undefined) {
				tree = this.#workTree(runtime, directory);
				trees.set(directory, tree);
			}
			return tree;
		};
		const own =
			folder === undefined ? undefined : treeOf(folder).catch(() => undefined);
		const judge = async (
			placed: PlacedDirectory,
			ownOnly: boolean,
			asWritten: boolean,
		): Promise<string | undefined> => {
			if (placed.kind === "refused")
				return `${placed.refusal}${machineNote(frame.runtime.names)}。${HELD_UNTRUSTED}`;
			const place = placed.value;
			if (place.inFolder && !workspaceTrusted)
				return `ワークスペースのフォルダ ${folder ?? ""} の中にあり、そのフォルダ${
					trustUnknown === undefined
						? `は信頼されていません（${settingsPath("Trust")}）`
						: `を信頼しているかどうかがわかりません（${trustUnknown}）`
				}`;
			// DevHub's own, delivered: only whether it is in the folder.
			if (ownOnly) return undefined;
			let directory = place.directory;
			if (toolchain !== undefined) {
				const mapped = toolchain.paths.toMachine(place.directory);
				if (mapped === undefined) {
					const mounted = (toolchain.paths.mounts ?? []).some((mount) =>
						isWithin(place.directory, mount.destination),
					);
					return mounted
						? `${place.directory} はコンテナのマウントの下にありますが、マシンのフォルダではないため、どこのものか判断できません`
						: undefined;
				}
				directory = mapped;
			}
			if (
				this.#parents(runtime.id, directory).length > 0 &&
				(toolchain === undefined ||
					(await this.#parentsReally(runtime, directory, asWritten)))
			)
				return undefined;
			let tree: WorkTree;
			try {
				tree = await treeOf(directory);
			} catch (failure: unknown) {
				return `${machinePrefix(runtime.names, "で")}${directory} がどのリポジトリにあるか判断できなかったため、信頼されていないものとして扱います: ${failureReason(failure, "which repository a program is in was not told")}`;
			}
			if (tree.kind === "none") {
				if (tree.reason === "not-a-repository") return undefined;
				return place.inFolder
					? undefined
					: `${joined(machinePrefix(runtime.names, "に"), "git")} がないため、${directory} がどのリポジトリにあるか判断できません。${HELD_UNTRUSTED}`;
			}
			if (
				this.#covers({
					unit: repositoryUnit(runtime.id, tree.commonDir),
					realFolder: tree.toplevel,
				})
			)
				return undefined;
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
			return `リポジトリ ${tree.toplevel} の中にあり、そのリポジトリは信頼されていません${
				place.inFolder
					? `（${settingsPath("Trust")}）`
					: `。${tree.toplevel} を信頼すると（${settingsPath("Trust")}、親フォルダとして）実行できます`
			}`;
		};
		return Promise.all(
			places.map(async (three, at) => {
				for (const [which, place] of three.entries()) {
					const why = await judge(place, delivered[at] === true, which === 0);
					if (why !== undefined) return why;
				}
				return undefined;
			}),
		);
	}

	/** From Settings: its real path, which must be a folder, and not `/`. */
	async trustParent(runtime: Runtime, path: string): Promise<void> {
		if (!isAbsolutePath(path))
			throw new Error(`${path} is not an absolute path`);
		const real = await runtime.realpath(path);
		if (!canBeParent(real))
			throw new Refusal(
				"マシンのすべてを信頼することはできません。/ より下のフォルダを選んでください",
			);
		await mustBeFolder(runtime, real);
		const unit: TrustUnit = { kind: "parent", machine: runtime.id, path: real };
		this.trustUnit(unit);
	}

	grants(): readonly TrustGrant[] {
		return [...this.#grants.values()];
	}

	/**
	 * Agents already running keep running. An id that is not there throws: a
	 * revoke that found nothing to take back is not a success.
	 */
	revoke(id: string): void {
		if (!this.#grants.delete(id)) {
			throw new Error(
				`there is no trust decision ${JSON.stringify(id)} to revoke`,
			);
		}
		this.#write();
	}

	onChanged(listener: () => void): () => void {
		return this.#listeners.add(listener);
	}

	#changed(): void {
		this.#listeners.tell();
	}

	#write(): void {
		writeFolderTrust(this.#path, {
			grants: this.grants(),
			salt: this.#salt,
		});
		this.#changed();
	}
}

export function describeUnit(unit: TrustUnit): string {
	const on = machinePrefix(namesOfMachine(unit.machine));
	const path = unitPath(unit);
	return unit.kind === "parent"
		? `${on}${path} の下のすべて`
		: joined(on, `${unitKind(unit)} ${path}`);
}

export function trustWords(trust: UntrustedFolder["trust"]): UntrustedWords {
	return trust.kind === "ok" ? ok(describeUnit(trust.value.unit)) : trust;
}

/** Never a hidden value. */
export function describeServer(server: ProjectMcpServer): string {
	return `${server.name}（${identityTarget(server.identity)}）`;
}
