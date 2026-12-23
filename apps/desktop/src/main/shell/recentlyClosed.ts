/**
 * What was closed lately, and bringing it back: `Cmd+Q Shift+T`, Recently
 * Closed…, and a link to a closed Agent (docs/window-and-pages.md, "What was
 * closed comes back").
 *
 * The rules, and what an entry remembers, are `model/recentlyClosed.ts`'s;
 * the list itself is `state.json`'s. Here an entry is made as its Agent or
 * Workspace closes, and brought back: its folder opened, its worktree made
 * again, its Agents started on their sessions, and what could not come back
 * said.
 */

import { machineIdOf } from "../../model/machineId.js";
import type { StateBesidesModel } from "./savedState.js";
import { type AgentProfile, isFollowedKind } from "../../model/agentProfile.js";
import {
	agentProfileId,
	type AgentId,
	type WorkspaceId,
	type SessionId,
} from "../../model/ids.js";
import {
	locationKey,
	workspaceLocation,
	type WorkspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import type { Agent, AgentSpot } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
	type UserIntent,
} from "../../model/intents.js";
import {
	errorWireAt,
	NamedFailure,
	withDetail,
	failureText,
} from "../../model/failure.js";
import { shellWindow } from "./shellWindow.js";
import { retryAction } from "./noticeBoard.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { sessionWorktree } from "./sessionWorktree.js";
import { obstacleSaid } from "../../model/resumeObstacle.js";
import {
	carriedInto,
	agentEntriesOf,
	closedEntryDetail,
	closedEntryLabel,
	closedPlaceLabel,
	rememberAlias,
	rememberClosed,
	restoreEntry,
	resumableSession,
	withoutEntry,
	type ClosedAgentRecord,
	type ClosedEntryRecord,
	type ClosedPageRecord,
	type ClosedPlaceRecord,
	type ClosedWorktreeRecord,
} from "../../model/recentlyClosed.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { AppModel } from "../../model/appModel.js";
import type { HomeOf } from "../../model/wire.js";
import { isOwnSession } from "../../model/ownSessions.js";
import { noticeOf, type Notices } from "./notices.js";
import { Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import type { AskedAgent, AskForAgent } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { Leaving } from "./openSessions.js";
import {
	memberContext,
	type SessionContext,
} from "../orchestrator/sessionContext.js";
import { AgentNotOpen } from "../../model/notOpen.js";

export interface RecentlyClosedPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** Where `recently_closed` and `agent_aliases` are kept. */
	readonly saved: () => StateBesidesModel;
	/** The list has changed otherwise than by a close. */
	readonly listChanged: () => void;
	readonly notices: Notices;
	/** A machine's home, which a folder on it is said from. */
	readonly homeOf: HomeOf;
	/** What an open Agent leaves to go on with (`OpenSessions.leaving`). */
	readonly leaving: (agentId: AgentId) => Promise<Leaving>;
	/** What else is written down of an Agent that closes, on the session it was in. */
	readonly closing: (agent: Agent, session: SessionId | undefined) => void;
	/** The CLI no longer keeps this session of its. */
	readonly conversationGone: (cli: string, session: SessionId) => void;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	/** A folder opened as the person's, for an Agent or with its Agents: its Workspace. */
	readonly openFolder: (
		location: RequestedWorkspaceLocation,
		/** Its worktree, made again first. */
		worktree?: WorktreeWanted,
	) => Promise<WorkspaceId>;
	readonly configuredProfile: (
		profileId: string,
	) => ConfiguredAgentProfile | undefined;
	/** A profile resolved on a place's machine, to ask its CLI about a session. */
	readonly sessionsProfile: (
		place: RequestedLocation,
		profileId: string,
	) => Promise<{ readonly runtime: Runtime; readonly profile: AgentProfile }>;
	/** A closed page opened again, with the keys, its tab at `tab` (`Panes.openAgain`). */
	readonly openPage: (
		workspaceId: WorkspaceId,
		page: ClosedPageRecord,
		tab: number | undefined,
	) => Promise<void>;
	/** The open tasks, for the one a closed Agent is a member of. */
	readonly services: LateServices;
	/** Ask for an Agent: answered once it is in the model, before it has started. */
	readonly askForAgent: (
		start: AskForAgent,
		context?: SessionContext,
	) => Promise<AskedAgent>;
}

/** Something about to be closed, to be remembered once it is. */
export interface Closing {
	readonly entry: ClosedEntryRecord;
	/** Its Agents whose conversation was not read in time (`Leaving.unread`), by name. */
	readonly unread: readonly string[];
}

/**
 * A closed Agent or Workspace that cannot come back, and why — said, and the
 * entry dropped (`model/recentlyClosed.ts`).
 */
class ReopenRefused extends Refusal {}

function sessionKey(cli: string, session: SessionId): string {
	return `${cli} ${session}`;
}

/** What was closed lately, and bringing it back. */
export class RecentlyClosed {
	readonly #ports: RecentlyClosedPorts;

	constructor(ports: RecentlyClosedPorts) {
		this.#ports = ports;
	}

	/**
	 * Reopens run one at a time, in the order asked: two quick presses bring
	 * back the newest and then the one before it, rather than racing each
	 * other for the same entry.
	 */
	#reopening: Promise<void> = Promise.resolve();

	/**
	 * What each Agent brought back had with it, by its session, until it is
	 * closed again: its entry is off the stack before it starts, and a start
	 * that failed is tried again.
	 */
	readonly #reopened = new Map<string, readonly string[]>();

	async #closedAgentOf(
		agentId: AgentId,
	): Promise<{ readonly agent: ClosedAgentRecord; readonly unread: boolean }> {
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) throw new AgentNotOpen(agentId);
		// What its row says as it is closed: it may be gone after the wait.
		const name = agent.name;
		const { session, carries, unread } = await this.#ports.leaving(agentId);
		if (session !== undefined)
			this.#reopened.delete(sessionKey(agent.profile.kind, session));
		this.#ports.closing(agent, session);
		return {
			agent: {
				profile_id: agent.profile.id,
				profile_kind: agent.profile.kind,
				display_name: name,
				...(agent.named ? { named: true } : {}),
				...(session === undefined ? {} : { session }),
				// What a `devhub:agent` link names it by, to reopen it from one.
				agent_id: agentId,
				...(carries.length === 0 ? {} : { carries }),
			},
			unread: unread === true,
		};
	}

	/**
	 * What of DevHub's own the Agent closed last on this session left for the
	 * one now starting on it, whichever way it was asked for.
	 */
	carriedInto(cli: string, session: SessionId): readonly string[] {
		return (
			this.#reopened.get(sessionKey(cli, session)) ??
			carriedInto(this.#ports.saved().current.recently_closed, cli, session)
		);
	}

	/**
	 * What reopening this Agent needs, or nothing when it is not open or is
	 * not the person's to reopen (`isOwnSession`).
	 */
	async closedAgentEntry(agentId: AgentId): Promise<Closing | undefined> {
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (workspace === undefined) return undefined;
		const own = isOwnSession(this.#ports.model().agent(agentId)?.meta);
		// As it is closed: others may come and go in the wait.
		const spot = this.#ports.model().agentSpot(agentId);
		const { agent, unread } = await this.#closedAgentOf(agentId);
		// Nothing the person had open closed: one of DevHub's own ends with the
		// call that started it, and its session is among the others.
		if (own) return undefined;
		return {
			entry: {
				kind: "agent",
				closed_at: Date.now(),
				place: workspace.location,
				agent,
				...spot,
			},
			unread: unread ? [agent.display_name] : [],
		};
	}

	/** What reopening this Workspace needs, its running Agents included. */
	async closedWorkspaceEntry(
		workspaceId: WorkspaceId,
		worktree?: ClosedWorktreeRecord,
	): Promise<Closing | undefined> {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (
			workspace === undefined ||
			workspaceId === this.#ports.model().scratchWorkspaceId
		) {
			return undefined;
		}
		const agents = await Promise.all(
			workspace.agents
				.filter((agent) => agent.launch === undefined)
				.map((agent) => this.#closedAgentOf(agent.id)),
		);
		return {
			entry: {
				kind: "workspace",
				closed_at: Date.now(),
				place: workspace.location,
				agents: agents.map(({ agent }) => agent),
				...(worktree === undefined ? {} : { worktree }),
			},
			unread: agents
				.filter(({ unread }) => unread)
				.map(({ agent }) => agent.display_name),
		};
	}

	/**
	 * Put one more closed thing on the stack. Not saved here: every close
	 * ends in a persist, which writes the state — this list with it. What may
	 * be missing when it comes back is said now that it has closed.
	 */
	rememberClosedEntry({ entry, unread }: Closing): void {
		if (unread.length > 0)
			this.#ports.notices.report({
				summary: `会話の記録を時間内に読み終えられないまま、${unread.map((name) => `「${name}」`).join("")}を閉じました。`,
				detail:
					"繰り返しか目標があった場合は、「最近閉じた項目」から開き直しても戻らないことがあります。戻らなければ、開き直したあとでもう一度設定してください。",
			});
		this.#ports
			.saved()
			.change("recently_closed", (was) => rememberClosed(was, entry));
	}

	#setRecentlyClosed(stack: ClosedEntryRecord[]): void {
		this.#ports.saved().changeNow("recently_closed", () => stack);
		this.#ports.listChanged();
	}

	/**
	 * Pages the person closed in `workspaceId`, the first the first to come
	 * back. Saved here: a page's close need not end in a persist.
	 */
	rememberPages(
		workspaceId: WorkspaceId,
		pages: readonly {
			readonly page: ClosedPageRecord;
			readonly label: string;
			readonly tab?: number;
		}[],
	): void {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined || pages.length === 0) return;
		const place = workspace.location;
		let stack = this.#ports.saved().current.recently_closed;
		for (const one of [...pages].reverse())
			stack = rememberClosed(stack, {
				kind: "page",
				closed_at: Date.now(),
				place,
				...one,
			});
		this.#setRecentlyClosed(stack);
	}

	/** The web pages closed in `workspaceId`, the last first. */
	webPages(
		workspaceId: WorkspaceId,
	): readonly { readonly url: string; readonly title: string }[] {
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace === undefined) return [];
		const here = locationKey(workspace.location);
		return this.#ports
			.saved()
			.current.recently_closed.flatMap((entry) =>
				entry.kind === "page" &&
				entry.page.of === "browser" &&
				locationKey(entry.place) === here
					? [{ url: entry.page.url, title: entry.label }]
					: [],
			);
	}

	/** An entry as the picker and the notices call it. */
	#called(entry: ClosedEntryRecord): string {
		return closedEntryLabel(entry, this.#homeOf(entry.place));
	}

	#folderOf(place: ClosedPlaceRecord): string {
		return closedPlaceLabel(place, this.#homeOf(place));
	}

	#homeOf(place: ClosedPlaceRecord): string | undefined {
		return this.#ports.homeOf(workspaceLocation(place));
	}

	/** `Cmd+Q Shift+T`: the newest entry; pressed again, the one before it. */
	reopenClosed(): Promise<void> {
		return this.queueReopen(
			() => this.#ports.saved().current.recently_closed[0],
		);
	}

	/** `Recently Closed…`: the stack as a list, and the chosen one reopened. */
	async openRecentlyClosed(): Promise<void> {
		const entries = [...this.#ports.saved().current.recently_closed];
		const now = Date.now();
		const chosen = await shellWindow().modals.choose({
			kind: "recently-closed",
			rows: entries.map((entry) => ({
				title: this.#called(entry),
				detail: closedEntryDetail(entry, now, this.#homeOf(entry.place)),
			})),
		});
		const entry = entries[chosen];
		if (entry === undefined) return;
		// By identity: the stack may have moved while the sheet was up.
		await this.queueReopen(() =>
			this.#ports.saved().current.recently_closed.includes(entry)
				? entry
				: undefined,
		);
	}

	/** Bring back the entry `which` names once its turn comes; nothing, when it names none. */
	queueReopen(which: () => ClosedEntryRecord | undefined): Promise<void> {
		const run = this.#reopening.then(async () => {
			const entry = which();
			// Its machine is asked before a Workspace is on it.
			if (entry !== undefined)
				await whileOnMachine(machineIdOf(entry.place), () =>
					this.#reopenEntry(entry),
				);
		});
		this.#reopening = run.catch(() => undefined);
		return run;
	}

	/**
	 * Take one entry off the stack and bring it back.
	 *
	 * The rules are `model/recentlyClosed.ts`'s. What cannot come back
	 * (`ReopenRefused`) is said and the entry dropped, so the next press goes
	 * further back. A failure before anything was opened — the machine did
	 * not answer — puts the entry back where it was, so pressing again tries
	 * again. Once DevHub has started bringing it back, a failure is said and
	 * the entry is gone: what it could bring back is back.
	 */
	async #reopenEntry(entry: ClosedEntryRecord): Promise<void> {
		const index = this.#ports.saved().current.recently_closed.indexOf(entry);
		if (index < 0) return;
		this.#setRecentlyClosed(
			withoutEntry(this.#ports.saved().current.recently_closed, index),
		);
		const progress = { opened: false };
		try {
			const notes =
				entry.kind === "workspace"
					? await this.#reopenWorkspace(entry, progress)
					: entry.kind === "agent"
						? await this.#reopenAgent(entry, progress)
						: await this.#reopenPage(entry, progress);
			if (notes.length > 0) {
				this.#ports.notices.answer(
					noticeOf(
						withDetail(
							errorWireAt("closed_not_reopened"),
							`${this.#called(entry)} を開き直しましたが、一部は戻りませんでした。${notes.join(" ")}`,
						),
					),
				);
			}
		} catch (error: unknown) {
			const label = this.#called(entry);
			if (error instanceof ReopenRefused) {
				this.#ports.notices.answer(
					noticeOf(
						withDetail(
							errorWireAt("closed_not_reopened"),
							`${label} はもう開き直せないため、最近閉じた項目から外しました。${error.message}`,
						),
					),
				);
				return;
			}
			if (!progress.opened) {
				this.#setRecentlyClosed(
					restoreEntry(
						this.#ports.saved().current.recently_closed,
						index,
						entry,
					),
				);
			}
			// The cause is the program's: the technical detail. What is left to
			// do is the button, where there is something to try again.
			this.#ports.notices.answer({
				summary: errorWireAt("closed_not_reopened").summary,
				detail: progress.opened
					? `${label} は一部だけ開きました。`
					: `${label} は最近閉じた項目に残っています。`,
				technical: failureText(error),
				...(progress.opened
					? {}
					: {
							actions: [
								retryAction(() =>
									this.queueReopen(() =>
										this.#ports.saved().current.recently_closed.includes(entry)
											? entry
											: undefined,
									),
								),
							],
						}),
			});
		}
	}

	/** The open Workspace on this place, if there is one. */
	#openWorkspaceAt(place: ClosedPlaceRecord): Workspace | undefined {
		const key = locationKey(place);
		return this.#ports
			.model()
			.workspaces.find((workspace) => locationKey(workspace.location) === key);
	}

	/**
	 * Open the place again, the way it was open: its folder on its machine. A
	 * folder that is no longer there is refused; a machine that does not answer is a failure
	 * that may pass.
	 */
	async #openClosedPlace(
		place: ClosedPlaceRecord,
		progress: { opened: boolean },
		worktree?: ClosedWorktreeRecord,
	): Promise<WorkspaceId> {
		let location: WorkspaceLocation;
		try {
			location = workspaceLocation(place);
		} catch {
			throw new ReopenRefused("DevHub はその場所をもう読み取れません。");
		}
		const opening = requestedLocation(place);
		const runtime = runtimeFor(location);
		const kind = await runtime.stat(location.path);
		if (kind === "absent" && worktree !== undefined) {
			const id = await this.#openWorktreeAgain(opening, runtime, worktree);
			progress.opened = true;
			return id;
		}
		if (kind !== "directory") {
			// Which folder: what the entry is called says (`closedEntryLabel`).
			throw new ReopenRefused(
				kind === "absent"
					? "フォルダが削除されたか移動されています。"
					: "その場所はもうフォルダではありません。",
			);
		}
		progress.opened = true;
		// Brought back with its Agents, or for one of them: its editor waits
		// to be asked for like any asleep one. The person asked for it back
		// (`Cmd+Q Shift+T`, Recently Closed, a link to a closed Agent): their
		// open, as every `openFolder` is.
		return this.#ports.openFolder(opening);
	}

	/**
	 * Open a Workspace whose close deleted its worktree, made again on its
	 * branch (cut again from the default branch when it is gone:
	 * `sessionWorktree`) at the path it had (`model/recentlyClosed.ts`). What
	 * can never work — the repository gone, the path taken by something else —
	 * is a refusal; anything else (a host that did not answer) is a failure the
	 * entry survives.
	 */
	async #openWorktreeAgain(
		opening: RequestedWorkspaceLocation,
		runtime: ReturnType<typeof runtimeFor>,
		worktree: ClosedWorktreeRecord,
	): Promise<WorkspaceId> {
		if ((await runtime.stat(worktree.repository)) !== "directory") {
			throw new ReopenRefused(
				`閉じたときにワークツリーを削除しており、作り直すための元のリポジトリ（${worktree.repository}）もなくなっています。`,
			);
		}
		try {
			return await this.#ports.openFolder(
				opening,
				sessionWorktree(worktree.repository, {
					root: opening.path,
					branch: worktree.branch,
				}),
			);
		} catch (error: unknown) {
			if (
				error instanceof NamedFailure &&
				error.wire.code === "workspace_unavailable"
			) {
				const { detail, summary } = error.wire;
				throw new ReopenRefused(
					`閉じたときにワークツリーを削除しており、${worktree.branch} で作り直せませんでした: ${detail ?? summary}`,
				);
			}
			throw error;
		}
	}

	/**
	 * A Workspace: focused if it is open already — its Agents then put back
	 * on the stack, to be brought back one press at a time — and otherwise
	 * opened again with every Agent that can be resumed.
	 */
	async #reopenWorkspace(
		entry: Extract<ClosedEntryRecord, { kind: "workspace" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		const open = this.#openWorkspaceAt(entry.place);
		if (open !== undefined) {
			progress.opened = true;
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "workspace", workspaceId: open.id },
			});
			let stack = this.#ports.saved().current.recently_closed;
			for (const agent of agentEntriesOf(entry).reverse()) {
				stack = rememberClosed(stack, agent);
			}
			this.#setRecentlyClosed(stack);
			return [];
		}
		const workspaceId = await this.#openClosedPlace(
			entry.place,
			progress,
			entry.worktree,
		);
		const notes: string[] = [];
		let first: AgentId | undefined;
		for (const agent of entry.agents) {
			try {
				const created = await this.#resumeClosedAgent(
					workspaceId,
					entry.place,
					agent,
				);
				first ??= created;
			} catch (error: unknown) {
				notes.push(
					error instanceof ReopenRefused
						? error.message
						: `「${agent.display_name}」を再び開始できませんでした: ${failureReason(error, `agent ${agent.display_name} was not started again`)}`,
				);
			}
		}
		if (first !== undefined) {
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "agent", agentId: first },
			});
		}
		return notes;
	}

	/** An Agent: in its Workspace, opened again first if it was closed too. */
	async #reopenAgent(
		entry: Extract<ClosedEntryRecord, { kind: "agent" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		// Asked before anything is opened: an Agent that cannot come back
		// does not reopen its folder on the way to saying so.
		const resumable = resumableSession(entry.agent);
		if (resumable.kind === "none") throw new ReopenRefused(resumable.reason);
		const open = this.#openWorkspaceAt(entry.place);
		const workspaceId =
			open === undefined
				? await this.#openClosedPlace(entry.place, progress)
				: open.id;
		progress.opened = true;
		await this.#resumeClosedAgent(workspaceId, entry.place, entry.agent, {
			...(entry.row === undefined ? {} : { row: entry.row }),
			...(entry.tab === undefined ? {} : { tab: entry.tab }),
		});
		return [];
	}

	/**
	 * A page: in its Workspace, opened again first if it was closed too. A
	 * file that is gone is refused rather than begun anew under its name; a
	 * terminal whose folder is gone starts in the Workspace's.
	 */
	async #reopenPage(
		entry: Extract<ClosedEntryRecord, { kind: "page" }>,
		progress: { opened: boolean },
	): Promise<string[]> {
		const runtime = runtimeFor(workspaceLocation(entry.place));
		let page = entry.page;
		if (page.of === "editor" && page.path !== undefined) {
			if ((await runtime.stat(page.path)) === "absent")
				throw new ReopenRefused("ファイルが削除されたか移動されています。");
		} else if (page.of === "terminal" && page.cwd !== undefined) {
			if ((await runtime.stat(page.cwd)) !== "directory")
				page = { of: "terminal" };
		}
		const workspaceId =
			this.#openWorkspaceAt(entry.place)?.id ??
			(await this.#openClosedPlace(entry.place, progress));
		await this.#ports.dispatch({
			type: "select_context",
			context: { kind: "workspace", workspaceId },
		});
		await this.#ports.openPage(workspaceId, page, entry.tab);
		return [];
	}

	/**
	 * Start a closed Agent again in `workspaceId`, resuming its session, with
	 * the name a person gave it. Refused — never started afresh — when it has
	 * no session, its profile is gone, or Claude no longer keeps the session.
	 */
	async #resumeClosedAgent(
		workspaceId: WorkspaceId,
		place: ClosedPlaceRecord,
		agent: ClosedAgentRecord,
		at?: AgentSpot,
	): Promise<AgentId> {
		const resumable = resumableSession(agent);
		if (resumable.kind === "none") throw new ReopenRefused(resumable.reason);
		if (this.#ports.configuredProfile(agent.profile_id) === undefined) {
			throw new ReopenRefused(
				`「${agent.display_name}」はプロファイル「${agent.profile_id}」から開始されましたが、そのプロファイルはもう DevHub の設定にありません。`,
			);
		}
		// Asked of the CLI by the id, whatever its kind (`sessionPresent`).
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace !== undefined && isFollowedKind(agent.profile_kind)) {
			const { runtime, profile } = await this.#ports.sessionsProfile(
				place,
				agent.profile_id,
			);
			if (
				!(await sessionPresent(
					runtime,
					profile,
					workspace.root,
					resumable.session,
				))
			) {
				this.#ports.conversationGone(agent.profile_kind, resumable.session);
				throw new ReopenRefused(
					`「${agent.display_name}」: ${obstacleSaid({
						kind: "session_gone",
						cli: profile.displayName,
						folder: this.#folderOf(place),
					})}`,
				);
			}
		}
		const created = await this.#startAgain(
			workspaceId,
			agent,
			resumable.session,
			at,
		);
		// A link to the closed one leads to this one from now on.
		if (agent.agent_id !== undefined)
			this.#rememberAgentAlias(agent.agent_id, created);
		return created;
	}

	/**
	 * A closed Agent started again in `workspaceId` on its `session`, under the
	 * name a person gave it: the one it became, once it has started.
	 */
	async #startAgain(
		workspaceId: WorkspaceId,
		agent: ClosedAgentRecord,
		session: SessionId,
		at: AgentSpot | undefined,
	): Promise<AgentId> {
		// A task's member reopened goes on as that task's: its entry takes
		// the new id only once it runs, so its launch is told now.
		const task = this.#ports.services.tasks
			.tasks()
			.find(
				(one) =>
					one.done === undefined &&
					one.agents.some(
						(entry) =>
							entry.agentId === agent.agent_id ||
							entry.sessions.includes(session),
					),
			);
		this.#reopened.set(
			sessionKey(agent.profile_kind, session),
			agent.carries ?? [],
		);
		const created = await this.#ports.askForAgent(
			{
				workspaceId,
				profileId: agentProfileId(agent.profile_id),
				resume: session,
				...(agent.named === true ? { name: agent.display_name } : {}),
				...(at === undefined ? {} : { at }),
			},
			task === undefined ? undefined : memberContext(task),
		);
		await created.started;
		return created.id;
	}

	/**
	 * `from` came back as `to` (`model/recentlyClosed.ts`, `agent_aliases`).
	 * Saved now rather than with the next close: the person may follow the
	 * link they reopened it by before anything else is saved.
	 */
	#rememberAgentAlias(from: string, to: string): void {
		this.#ports
			.saved()
			.changeNow("agent_aliases", (was) => rememberAlias(was, from, to));
	}
}
