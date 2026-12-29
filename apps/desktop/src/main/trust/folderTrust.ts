/**
 * What the person has said DevHub may run the code of: the one place it is
 * asked, remembered and answered. Whatever would run what a folder names asks
 * here: a GUI Agent's start (`check`), a Workspace's own settings and its
 * language servers (`trustOf`, `trustOfRoot`, `programsCovered`), DevHub's git
 * (`shell/gitTrust.ts`), the build of a dev container
 * (`shell/workspaceContainers.ts`).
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
 * - **The repository or folder** (`TrustUnit`). The unit of trust is the
 *   git repository the folder belongs to, identified by machine and the
 *   repository's common git directory, so trusting it covers its subfolders
 *   and every worktree of it. A folder in no repository is its own unit, and
 *   so is one inside a repository whose `HEAD` does not have it, and one on a
 *   machine without git (`folderIdentity.ts` says why each). It can be
 *   answered with a **parent grant** instead: everything whose real path
 *   (symlinks resolved) is under a folder above it, on that machine only.
 *   Trusting it is what covers the project's hooks and the rest of its CLI
 *   configuration. Answered yes, it is remembered.
 *   A folder above it whose files that CLI loads too, and that name code, is
 *   asked about the same way, with what it would run (`codeAbove.ts`).
 * - **Each MCP server** the Agent's CLI would connect from the project's
 *   files (`mcpServers.ts`), by its identity (`mcpIdentity.ts`): what it
 *   runs, pinned to what that resolves to now, never its name. A server
 *   trusted once is trusted wherever it appears on that machine, and asked
 *   about again when what it runs changes. It is remembered only together
 *   with the trust of its repository or folder.
 *
 * Whatever an Agent needs is asked in one question (`AskTrust`), which the
 * window batches with every other Agent's that is waiting
 * (`shell/trustSheet.ts`): a row for each. A repository or folder left
 * unchecked is the person's no (`Declined`): the Agent does not start,
 * and says so on its pane, with the button that asks again. A question nobody
 * answered starts nothing either, and says that nobody answered. An MCP server
 * left unchecked is **left out** of the start when the Agent's CLI can be
 * started on only some of its servers (`partial`; `withProjectTrust` says
 * how each does it), and a refusal otherwise (Cursor). So is a folder above, when
 * all it would run can be turned off. Nothing is remembered for a no.
 *
 * What is remembered is kept in `folder-trust.json`
 * (`storage/folderTrustFile.ts`). Asked at each open of an Agent's host (a
 * launch, or a DevHub restart finding the Agent again), not at each restart
 * of its CLI. Revoking (Settings ▸ Trust) applies to the next open: an Agent
 * already running keeps running.
 */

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

/** What was said of one item of the sheet. */
interface SaidItem extends Pick<TrustAnswer, "trusted"> {
	readonly item: TrustItem;
}

/** What who asks needs answered before it goes on. */
export interface TrustRequest {
	readonly asker: TrustAsker;
	readonly items: readonly TrustItem[];
	/** It waits no longer (it was closed): the question goes unanswered. */
	readonly gone?: CancellationToken;
}

/** One row's answer: not trusted, trusted, or trusted as everything under `parent`. */
export interface TrustAnswer {
	readonly trusted: boolean;
	readonly parent?: string;
}

/**
 * What became of a request: the person's answers, one per item, or nobody's.
 * An item whose row was not before them as they answered has none.
 */
export type TrustReply =
	| {
			readonly kind: "answered";
			readonly answers: readonly (TrustAnswer | undefined)[];
	  }
	| Unanswered;

/** Put a request to the person. */
export type AskTrust = (request: TrustRequest) => Promise<TrustReply>;

/** What a start in a folder has to be trusted for (`FolderTrust.#look`). */
interface Found extends TrustPlace {
	/** The top of the repository's work tree it is in, if it is in one. */
	readonly toplevel: string | undefined;
	/** The servers its CLI would connect, each with what it is remembered by. */
	readonly servers: readonly Pick<
		Extract<TrustGrant, { kind: "mcp-server" }>,
		"key" | "server"
	>[];
	/** The folders above whose code its CLI would run too, nearest first. */
	readonly above: readonly (CodeAbove & { readonly unit: TrustUnit })[];
	/** DevHub's own folders in it. */
	readonly own: readonly string[];
}

type UnitItem = Extract<TrustItem, { kind: "unit" }>;

/** What a start would run of one repository, or folder, above the one it is in. */
interface Above {
	readonly item: UnitItem;
	readonly runs: readonly RunAbove[];
	/** What to turn off to start without all of it; undefined: that cannot be done. */
	readonly without: readonly NamedProgram[] | undefined;
}

/** Which repository `root` on `runtime` is in, by `folderIdentity.ts`. */
export type IdentifyFolder = (
	runtime: Runtime,
	root: string,
) => Promise<FolderIdentity>;

/** How the Agent asking will start. */
export interface TrustStart {
	readonly cli: GuiAgentKind;
	/**
	 * Whether it can be started on only the servers trusted
	 * (`canStartWithout`): an untrusted one is then left out, not a refusal.
	 */
	readonly partial: boolean;
	/**
	 * Whether its CLI can be told to write everywhere in the folder but in one
	 * of those below it: asked only where there is one.
	 */
	readonly keepsOut: () => Promise<boolean>;
	/** What its profile puts in its CLI's environment, secrets apart. */
	readonly env: Readonly<Record<string, string>>;
}

/** What a start may go on with. */
export interface TrustOutcome {
	/** The project's servers this start found. */
	readonly servers: readonly ProjectMcpServer[];
	/** Those not trusted, which the start must leave out. */
	readonly leftOut: readonly ProjectMcpServer[];
	/** What folders above that are not trusted name, which the start must turn off. */
	readonly programsOff: readonly NamedProgram[];
	/** DevHub's own folders in this one, which the start must tell its CLI not to write in. */
	readonly keepOut: readonly string[];
	/**
	 * The folder a CLI that keys its own trust by project is told is trusted:
	 * the repository's top, or the folder outside one (Codex keys it by the
	 * repository's top).
	 */
	readonly projectRoot: string;
}

/** Whether a folder is trusted, and what trusting it is (`FolderTrust.trustOf`). */
export interface TrustOf extends TrustPlace {
	readonly trusted: boolean;
}

/** The repository of `commonDir`; for a person it is the main worktree's folder, unless bare. */
function repositoryUnit(machine: MachineId, commonDir: string): TrustUnit {
	return {
		kind: "repository",
		machine,
		commonDir,
		worktree: mainCheckout(commonDir) ?? commonDir,
	};
}

/**
 * The unit `root` (real) is trusted as, by what git said about it. Never wider than
 * what git vouches for: a folder below a worktree's top that `HEAD` does not
 * have is its own unit.
 */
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

/** The folders a parent grant for `realFolder` can name, nearest first, never `/`. */
export function parentChoices(realFolder: string): readonly string[] {
	return selfAndAncestors(realFolder).slice(1).filter(canBeParent);
}

/** The row that asks whether `unit`, what `folder` is trusted as, is trusted. */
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

/** What a start in a folder that holds `own`, DevHub's own folders, can change. */
function ownBecause(own: readonly string[]): TrustBecause {
	return {
		reach: {
			says: `この中には DevHub 自身のフォルダ（${own.join("、")}）があり、エージェントは DevHub の設定、与えた許可、記録を書き換えられます。`,
			facts: [],
		},
	};
}

/**
 * What a start by `cli` would run of the folders above that `covered` does not
 * say are trusted: a row for each repository or folder they are.
 */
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

/** The work tree a directory on `runtime` is in, by `folderIdentity.ts`'s `readWorkTree`. */
export type WorkTreeOf = (
	runtime: Runtime,
	directory: string,
) => Promise<WorkTree>;

/**
 * Where a Workspace's servers run when that is not its machine: a
 * container, its folder there, and its mounts (`PathMap`).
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
	/** What resolving server identities asks of a machine (`mcpProbe.ts`). */
	readonly probe: (runtime: Runtime) => McpProbe;
	readonly ownFolders: OwnFoldersIn;
	/** How the files a start loads are looked at; its own where absent. */
	readonly look?: LookAtProject;
	readonly now?: () => Date;
}

/** `real` is a folder on its machine, or a refusal. */
export async function mustBeFolder(
	runtime: Pick<Runtime, "stat" | "names">,
	real: string,
): Promise<void> {
	if ((await runtime.stat(real)) !== "directory")
		throw new Refusal(notAFolder(`${machinePrefix(runtime.names)}${real}`));
}

/** DevHub's own folders the person was told of as they gave `grant`. */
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
	/** What is remembered, by id (`unitKey`, `serverId`). */
	readonly #grants: Map<string, TrustGrant>;
	/** What hidden values are hashed with: this file's own, never leaving it. */
	readonly #salt: string;
	readonly #listeners = new Listeners<() => void>();
	/** One look at a time per folder and CLI, for all who start there at once. */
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

	/** What is remembered at `path`, and what of it was not taken (`readFolderTrust`). */
	static load(
		path: string,
		options: FolderTrustOptions,
	): Omit<FolderTrustRead, "remembered"> & { readonly trust: FolderTrust } {
		const { remembered, ...said } = readFolderTrust(path);
		return { trust: new FolderTrust(path, options, remembered), ...said };
	}

	/**
	 * Return once `root` on `runtime` may start a GUI Agent: its repository or
	 * folder trusted already or just now, with which of the project's MCP
	 * servers to leave out. Throws `Declined` when the person said no
	 * to something the start cannot go without, and a `Refusal` that says so
	 * when nobody answered. Each Agent asks for itself, so that who waits is
	 * known; those that ask the same thing share its row on the sheet. What an
	 * answer does not settle (a row that was not on the sheet, a place picked
	 * for another Agent that does not cover this folder) is asked again.
	 */
	async check(
		runtime: Runtime,
		root: string,
		asker: Extract<TrustAsker, { waits: "agent" }>,
		start: TrustStart,
		/** This asker no longer waits (its Agent was closed). */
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
	 * Put to the person whether `place`, what `folder` is trusted as, is
	 * trusted, for `asker`: the question an Agent's start asks, with the
	 * folder's row alone. Remembered as that is; a no, or nobody's answer,
	 * leaves it as it stands. `because`: what is done there once it is
	 * trusted, said with the folder.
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

	/** Trust `unit`, by the person's word: in Settings, or having been `told` of DevHub's own folders in it. */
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
	 * Remember the repository or folder of `item` as trusted, or everything
	 * under `parent`. One that does not cover the folder (it was picked on a row
	 * shared with an Agent that starts elsewhere in the repository) is no trust
	 * of this one, and grants nothing for it.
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

	/** Remember the servers `said` to be trusted; whether any was not yet. */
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

	/** `#look`, shared by those who start in one folder at the same time. */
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

	async #look(
		runtime: Runtime,
		root: string,
		{ cli, env }: TrustStart,
	): Promise<Found> {
		// Asked of the real place, so that both answers are of one folder.
		const realFolder = await runtime.realpath(root);
		const identity = await this.#identify(runtime, realFolder);
		const toplevel =
			identity.kind === "repository" ? identity.toplevel : undefined;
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
			unit: trustUnitOf(runtime.id, realFolder, identity),
			realFolder,
			toplevel,
			servers: serversFound,
			own: ownThere,
			above: unitsAbove,
		};
	}

	/**
	 * What a CLI that keys its own trust by project is told: the repository's
	 * top only when what covers this start covers the top too (the
	 * repository's grant, or a parent grant above the top), since that CLI
	 * then loads the top's configuration (Codex: its hooks and rules); the
	 * folder itself otherwise (an untracked folder trusted alone).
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

	/**
	 * A grant covers `unit`, found at `realFolder`: its own, or a parent's;
	 * given knowing that `told` are in it.
	 */
	#covers(place: TrustPlace, told: readonly string[] = []): boolean {
		const own = this.#grants.get(unitKey(place.unit));
		return [
			...(own === undefined ? [] : [own]),
			...this.#parents(place.unit.machine, place.realFolder),
		].some((grant) => wasTold(grant, told));
	}

	/** The parent grants that cover what is at `path` on `machine`. */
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

	/**
	 * Whether `root` on `runtime` is trusted now: what it is trusted as, and whether
	 * a grant already made covers it (its repository's, its own, or a
	 * parent's); nothing is asked. A Workspace's own settings files are read
	 * by it (`extensionHosts/workspaceSettings.ts`).
	 */
	async trustOf(runtime: Runtime, root: string): Promise<TrustOf> {
		// Asked of the real place, so that both answers are of one folder.
		const realFolder = await runtime.realpath(root);
		const identity = await this.#identify(runtime, realFolder);
		const unit = trustUnitOf(runtime.id, realFolder, identity);
		return {
			unit,
			realFolder,
			trusted: this.#covers({ unit, realFolder }),
		};
	}

	/**
	 * Whether `root`, where a language server of the Workspace in `folder` would
	 * start, is trusted: what it would run is that folder's. Trusted by what a
	 * program in it is judged by (`programsCovered`: the machine's own needs no
	 * grant), or by its own grant; else what trusting it would trust.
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
	 * For each program `targets` names (absolute, as the place that runs it
	 * names them), the untrusted unit it is in: why it may not run, or
	 * `undefined` when it may. The one place that is decided
	 * (`docs/language-servers.md`, "A program in a folder"):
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
			place: PlacedDirectory,
			ownOnly: boolean,
			asWritten: boolean,
		): Promise<string | undefined> => {
			if ("failed" in place)
				return `${place.failed}${machineNote(frame.runtime.names)}。${HELD_UNTRUSTED}`;
			if (place.inFolder && !workspaceTrusted)
				return trustUnknown === undefined
					? `ワークスペースのフォルダ ${folder ?? ""} の中にあり、そのフォルダは信頼されていません（${settingsPath("Trust")}）`
					: `ワークスペースのフォルダ ${folder ?? ""} の中にあり、そのフォルダを信頼しているかどうかがわかりません（${trustUnknown}）`;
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

	/**
	 * Trust everything under `path` on `runtime`, from Settings: its real path,
	 * which must be a folder, and not `/`.
	 */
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

	/** Every remembered decision, for Settings ▸ Trust. */
	grants(): readonly TrustGrant[] {
		return [...this.#grants.values()];
	}

	/**
	 * Forget one decision. The next open of an Agent's host it covered asks
	 * again; Agents already running keep running. An id that is not there
	 * throws: a revoke that found nothing to take back is not a success.
	 */
	revoke(id: string): void {
		if (!this.#grants.delete(id)) {
			throw new Error(
				`there is no trust decision ${JSON.stringify(id)} to revoke`,
			);
		}
		this.#write();
	}

	/** Told whenever what is remembered changes. */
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

/** A unit in words, with its machine. */
export function describeUnit(unit: TrustUnit): string {
	const on = machinePrefix(namesOfMachine(unit.machine));
	const path = unitPath(unit);
	return unit.kind === "parent"
		? `${on}${path} の下のすべて`
		: joined(on, `${unitKind(unit)} ${path}`);
}

/** What is not trusted, in words, or why that cannot be told: what `untrustedText` and its like are said of. */
export function trustWords(
	trust: { readonly unit: TrustUnit } | { readonly unknown: string },
): UntrustedWords {
	return "unit" in trust ? { place: describeUnit(trust.unit) } : trust;
}

/** A server in words: its name and what it runs, never a hidden value. */
export function describeServer(server: ProjectMcpServer): string {
	return `${server.name}（${identityTarget(server.identity)}）`;
}
