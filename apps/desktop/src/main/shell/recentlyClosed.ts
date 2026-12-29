/**
 * What was closed lately, and bringing it back: `Cmd+Q Cmd+Shift+T`, Recently
 * Closed…, and a link to a closed Agent (docs/window-and-pages.md, "What was
 * closed comes back").
 *
 * The rules, and what an entry remembers, are `model/recentlyClosed.ts`'s;
 * the list itself is `state.json`'s. Here an entry is made as its Agent or
 * Workspace closes, and brought back: its folder opened, its worktree made
 * again, its Agents started on their sessions, and what could not come back
 * said.
 */

import type { CliSession } from "../../model/draft.js";
import { recordTakes } from "../../model/taskPresence.js";
import { oneAtATime } from "../../model/inTurn.js";
import { machineIdOf } from "../../model/machineId.js";
import type { StateBesidesModel } from "./savedState.js";
import { isFollowedKind } from "../../model/agentProfile.js";
import {
	type AgentId,
	type WorkspaceId,
	type SessionId,
} from "../../model/ids.js";
import {
	locationKey,
	workspaceLocation,
	type WorkspaceLocation,
	type RequestedLocation,
	workspaceAt,
} from "../../model/location.js";
import type { Agent, AgentSpot } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
} from "../../model/intents.js";
import { errorWords, NamedFailure, failureText } from "../../model/failure.js";
import { shellWindow } from "./shellWindow.js";
import { retryAction } from "./noticeBoard.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { runtimeFor } from "../runtime/registry.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { sessionWorktree } from "./sessionWorktree.js";
import type { ResumeObstacle } from "../../model/resumeObstacle.js";
import {
	carriedInto,
	agentEntriesOf,
	closedEntryDetail,
	closedEntryLabel,
	closedPlaceLabel,
	rememberAlias,
	rememberClosed,
	restoreEntry,
	closedObstacleSaid,
	closedSession,
	withoutEntry,
	type ClosedAgentRecord,
	type ClosedEntryRecord,
	type ClosedPageRecord,
	type ClosedWorktreeRecord,
	RECENTLY_CLOSED_LABEL,
} from "../../model/recentlyClosed.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { AppModel } from "../../model/appModel.js";
import type { HomeOf } from "./snapshotWire.js";
import { isOwnSession } from "../../model/ownSessions.js";
import { type Notices, noticeAbout } from "./notices.js";
import { Refusal } from "../../model/refusal.js";
import { failureReason } from "../failureReason.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { AskedAgents } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OpenSessions } from "./openSessions.js";
import { memberContext } from "../orchestrator/sessionContext.js";
import type { PageAddress } from "../../model/browserStates.js";
import type { WorktreeResumePorts } from "./worktreeResume.js";
import { openAgent } from "./openNamed.js";
import type { Operations } from "./operations.js";
import type { Panes } from "./panes.js";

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
	readonly leaving: OpenSessions["leaving"];
	/** What else is written down of an Agent that closes, on the session it was in. */
	readonly closing: (agent: Agent, session: SessionId | undefined) => void;
	/**
	 * The CLI no longer keeps this session of its (`Drafts.conversationGone`).
	 * Written out: a link that `--tell` follows reads this class's types, and
	 * nothing it reaches may name the keeper of what is not sent
	 * (`drafts/drafts.guard.test.ts`).
	 */
	readonly conversationGone: (session: CliSession) => void;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: Operations["dispatch"];
	/** A folder opened as the person's, for an Agent or with its Agents: its Workspace. */
	readonly openFolder: (
		location: RequestedWorkspaceLocation,
		/** Its worktree, made again first. */
		worktree?: WorktreeWanted,
	) => Promise<WorkspaceId>;
	readonly configuredProfile: AgentProfiles["configured"];
	/** A profile resolved on a place's machine, to ask its CLI about a session. */
	readonly sessionsProfile: WorktreeResumePorts["sessionsProfile"];
	/** A closed page opened again, with the keys, its tab at `tab` (`Panes.openAgain`). */
	readonly openPage: Panes["openAgain"];
	/** The open tasks, for the one a closed Agent is a member of. */
	readonly services: LateServices;
	/** Ask for an Agent: answered once it is in the model, before it has started. */
	readonly askForAgent: AskedAgents["ask"];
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

/** `agent` cannot be started again: what is in the way. */
const notStartedAgain = (agent: ClosedAgentRecord, obstacle: ResumeObstacle) =>
	new ReopenRefused(closedObstacleSaid(agent.display_name, obstacle));

function sessionKey({ cli, session }: CliSession): string {
	return `${cli} ${session}`;
}

/** A page closed with its pane: what it was called, and the tab it was in. */
export interface ClosedPane {
	readonly page: ClosedPageRecord;
	readonly label: string;
	readonly tab?: number;
}

const notReopened = (detail: string) =>
	noticeAbout("closed_not_reopened", detail);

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
	readonly #reopening = oneAtATime();

	/**
	 * What each Agent brought back had with it, by its session, until it is
	 * closed again: its entry is off the stack before it starts, and a start
	 * that failed is tried again.
	 */
	readonly #reopened = new Map<string, readonly string[]>();

	async #closedAgentOf(
		agentId: AgentId,
	): Promise<{ readonly agent: ClosedAgentRecord; readonly unread: boolean }> {
		const agent = openAgent(this.#ports.model(), agentId);
		// What its row says as it is closed: it may be gone after the wait.
		const name = agent.name;
		const { session, carries, unread } = await this.#ports.leaving(agentId);
		if (session !== undefined)
			this.#reopened.delete(sessionKey({ cli: agent.profile.kind, session }));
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
	carriedInto(on: CliSession): readonly string[] {
		return (
			this.#reopened.get(sessionKey(on)) ??
			carriedInto(this.#ports.saved().current.recently_closed, on)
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

	/** What reopening this Workspace needs: its running Agents too, but DevHub's own sessions (`isOwnSession`). */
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
				.filter(
					(agent) => agent.launch === undefined && !isOwnSession(agent.meta),
				)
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
				detail: `繰り返しか目標があった場合は、「${RECENTLY_CLOSED_LABEL}」から開き直しても戻らないことがあります。戻らなければ、開き直したあとでもう一度設定してください。`,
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
	rememberPages(workspaceId: WorkspaceId, pages: readonly ClosedPane[]): void {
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
	webPages(workspaceId: WorkspaceId): readonly PageAddress[] {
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

	#folderOf(place: RequestedLocation): string {
		return closedPlaceLabel(place, this.#homeOf(place));
	}

	#homeOf(place: RequestedLocation): string | undefined {
		return this.#ports.homeOf(workspaceLocation(place));
	}

	/** `Cmd+Q Cmd+Shift+T`: the newest entry; pressed again, the one before it. */
	reopenClosed(): Promise<void> {
		return this.#queueReopen(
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
				label: this.#called(entry),
				detail: closedEntryDetail(entry, now, this.#homeOf(entry.place)),
			})),
		});
		const entry = entries[chosen];
		if (entry === undefined) return;
		await this.reopenEntry(entry);
	}

	/** Bring back `entry`, by identity: the stack may have moved since it was shown. */
	reopenEntry(entry: ClosedEntryRecord): Promise<void> {
		return this.#queueReopen(() =>
			this.#ports.saved().current.recently_closed.includes(entry)
				? entry
				: undefined,
		);
	}

	/** Bring back the entry `which` names once its turn comes; nothing, when it names none. */
	#queueReopen(which: () => ClosedEntryRecord | undefined): Promise<void> {
		return this.#reopening(async () => {
			const entry = which();
			// Its machine is asked before a Workspace is on it.
			if (entry !== undefined)
				await whileOnMachine(machineIdOf(entry.place), () =>
					this.#reopenEntry(entry),
				);
		});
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
					notReopened(
						`${this.#called(entry)} を開き直しましたが、一部は戻りませんでした。${notes.join(" ")}`,
					),
				);
			}
		} catch (error: unknown) {
			const label = this.#called(entry);
			if (error instanceof ReopenRefused) {
				this.#ports.notices.answer(
					notReopened(
						`${label} はもう開き直せないため、${RECENTLY_CLOSED_LABEL}から外しました。${error.message}`,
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
				...notReopened(
					progress.opened
						? `${label} は一部だけ開きました。`
						: `${label} は${RECENTLY_CLOSED_LABEL}に残っています。`,
				),
				technical: failureText(error),
				...(progress.opened
					? {}
					: {
							actions: [retryAction(() => this.reopenEntry(entry))],
						}),
			});
		}
	}

	/** The open Workspace on this place, if there is one. */
	#openWorkspaceAt(place: RequestedLocation): Workspace | undefined {
		return workspaceAt(this.#ports.model().workspaces, {
			machine: machineIdOf(place),
			root: place.path,
		});
	}

	/**
	 * Open the place again, the way it was open: its folder on its machine. A
	 * folder that is no longer there is refused; a machine that does not answer is a failure
	 * that may pass.
	 */
	async #openClosedPlace(
		place: RequestedLocation,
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
		// (`Cmd+Q Cmd+Shift+T`, Recently Closed, a link to a closed Agent): their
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
					path: opening.path,
					branch: worktree.branch,
				}),
			);
		} catch (error: unknown) {
			if (
				error instanceof NamedFailure &&
				error.wire.code === "workspace_unavailable"
			) {
				throw new ReopenRefused(
					`閉じたときにワークツリーを削除しており、${worktree.branch} で作り直せませんでした: ${errorWords(error)}`,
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
		const { obstacle } = closedSession(entry.agent);
		if (obstacle !== undefined) throw notStartedAgain(entry.agent, obstacle);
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
		place: RequestedLocation,
		agent: ClosedAgentRecord,
		at?: AgentSpot,
	): Promise<AgentId> {
		const resumable = closedSession(agent);
		if (resumable.obstacle !== undefined)
			throw notStartedAgain(agent, resumable.obstacle);
		if (this.#ports.configuredProfile(agent.profile_id) === undefined) {
			throw notStartedAgain(agent, {
				kind: "profile_gone",
				profile: agent.profile_id,
			});
		}
		// Asked of the CLI by the id, whatever its kind (`sessionPresent`).
		const workspace = this.#ports.model().workspace(workspaceId);
		if (workspace !== undefined && isFollowedKind(agent.profile_kind)) {
			const on = await this.#ports.sessionsProfile(place, agent.profile_id);
			if (!(await sessionPresent(on, workspace.root, resumable.session))) {
				this.#ports.conversationGone({
					cli: agent.profile_kind,
					session: resumable.session,
				});
				throw notStartedAgain(agent, {
					kind: "session_gone",
					cli: on.profile.displayName,
					folder: this.#folderOf(place),
				});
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
			.find((one) =>
				one.agents.some(
					(entry) =>
						recordTakes(
							entry,
							{ id: agent.agent_id, session },
							(id) => this.#ports.model().agent(id) !== undefined,
						) !== undefined,
				),
			);
		this.#reopened.set(
			sessionKey({ cli: agent.profile_kind, session }),
			agent.carries ?? [],
		);
		const created = await this.#ports.askForAgent(
			{
				workspaceId,
				profileId: agent.profile_id,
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
	#rememberAgentAlias(from: AgentId, to: AgentId): void {
		this.#ports
			.saved()
			.changeNow("agent_aliases", (was) => rememberAlias(was, from, to));
	}
}
