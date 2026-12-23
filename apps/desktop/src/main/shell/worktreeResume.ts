/**
 * Going on with a session of another worktree of a repository, in that
 * worktree: a row of the New Agent sheet, `/resume` in a GUI Agent, and
 * `agent resume` of a session the CLI kept elsewhere.
 *
 * Which checkouts there are, and which folder a removed worktree is made
 * again in, is `sessionWorktree.ts`'s; what a CLI keeps of a session is
 * `agent/conversation/resume.ts`'s. Here the two are put together: the
 * session asked for before anything is made, the Workspace opened, the Agent
 * started, and a refusal said. A session of the place itself that `devhub
 * --tell` goes on with is started here too: it is the same act, nothing
 * selected.
 */

import type { Workspace } from "../../model/workspace.js";
import {
	type SessionId,
	agentProfileId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import {
	workspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import type { SessionElsewhere } from "../../ipc/sessions.js";
import type { ResumeElsewhere } from "../../ipc/picker.js";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
	type IntentFocus,
	type IntentOutcome,
} from "../../model/intents.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { errorWireAt } from "../../model/failure.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import { carryClaudeSession } from "../agent/conversation/claude/sessions.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import type { PastSession } from "../agent/conversation/sessionReading.js";
import { sessionWorktree } from "./sessionWorktree.js";
import { obstacleSaid, ResumeRefused } from "../../model/resumeObstacle.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { StartModel } from "../../model/agentModel.js";
import type { AppModel } from "../../model/appModel.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import type { FolderWanted } from "./folderOpens.js";
import type { AskedAgent, AskForAgent } from "./askedAgent.js";
import type { Notices } from "./notices.js";
import { AgentNotOpen } from "../../model/notOpen.js";

export interface WorktreeResumePorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly notices: Notices;
	/** A profile resolved on a place's machine, to ask its CLI about a session. */
	readonly sessionsProfile: (
		place: RequestedLocation,
		profileId: string,
	) => Promise<{ readonly runtime: Runtime; readonly profile: AgentProfile }>;
	/**
	 * A worktree found or made and opened under the selection's Workspace,
	 * the person taken there or not: its Workspace, and where it is.
	 */
	readonly openWorktree: (
		location: RequestedWorkspaceLocation,
		worktree: WorktreeWanted,
		to: Extract<FolderWanted["to"], "agent" | "nowhere">,
	) => Promise<Workspace>;
	/** Ask for an Agent: answered once it is in the model, before it has started. */
	readonly askForAgent: (
		start: AskForAgent,
		context?: SessionContext,
	) => Promise<AskedAgent>;
	/** The open Agent the session is on already, gone to (`AskedAgents.held`). */
	readonly held: (
		session: SessionId,
		focus: IntentFocus | undefined,
	) => AskedAgent | undefined;
	/** What a page is told of an intent that has ended. */
	readonly outcomeOf: (settled: IntentOutcome) => AppOutcomeWire;
}

/** Going on with a session of another worktree of a repository, there. */
export class WorktreeResume {
	readonly #ports: WorktreeResumePorts;

	constructor(ports: WorktreeResumePorts) {
		this.#ports = ports;
	}

	/**
	 * Go on with a session of another worktree of the repository at `place`,
	 * in that worktree: see `sessionWorktree.ts`. The Workspace is opened (or
	 * focused) under the selection's, the session carried where its CLI will
	 * look for it, and an Agent of the profile started there on it.
	 */
	async resumeSessionElsewhere(
		request: ResumeElsewhere,
		focus?: IntentFocus,
		model?: StartModel,
		/** What its session is for (`DEVHUB_CONTEXT`). */
		context?: SessionContext,
	): Promise<AskedAgent> {
		const held = this.#ports.held(request.session, focus);
		if (held !== undefined) return held;
		const location = workspaceLocation(request.place);
		const runtime = runtimeFor(location);
		// Its machine is asked before a Workspace is on it.
		return whileOnMachine(runtime.id, async () => {
			// Asked before the Workspace is, and its worktree made: a session
			// its CLI no longer keeps has nothing to go on with there.
			await this.#sessionKept(request);
			const { id: workspaceId, root } = await this.#ports.openWorktree(
				requestedLocation({ ...request.place, path: request.worktree.root }),
				sessionWorktree(request.place.path, request.worktree),
				focus === "none" ? "nowhere" : "agent",
			);
			const { profile } = await this.#ports.sessionsProfile(
				{ ...request.place, path: root },
				request.profileId,
			);
			if (profile.kind === "claude" && request.cwd !== undefined) {
				await carryClaudeSession(
					runtime,
					profile,
					request.cwd,
					root,
					request.session,
				);
			}
			return this.#ports.askForAgent(
				{
					workspaceId,
					profileId: agentProfileId(request.profileId),
					resume: request.session,
					...(focus === undefined ? {} : { focus }),
					...(model === undefined ? {} : { model }),
				},
				context,
			);
		});
	}

	/**
	 * Go on with an earlier session for `devhub --tell`, nothing selected: the
	 * agent picker's two ways on (`AgentProfilePicker`). Another worktree's
	 * session goes on in that worktree of the clone at `place`, the rest in
	 * the Workspace `here` answers — always in DevHub's conversation view,
	 * which is what can be read from there. The new Agent's id, once it has
	 * started.
	 */
	async resumeUnfocused(
		place: RequestedLocation,
		here: () => Promise<WorkspaceId>,
		profileId: string,
		session: PastSession,
		model: StartModel | undefined,
		context: SessionContext | undefined,
	): Promise<AgentId> {
		const agent =
			session.worktree !== undefined
				? await this.resumeSessionElsewhere(
						{
							place,
							profileId,
							session: session.id,
							worktree: session.worktree,
							...(session.cwd === undefined ? {} : { cwd: session.cwd }),
						},
						"none",
						model,
						context,
					)
				: await this.#ports.askForAgent(
						{
							workspaceId: await here(),
							profileId: agentProfileId(profileId),
							resume: session.id,
							focus: "none",
							...(model === undefined ? {} : { model }),
						},
						context,
					);
		await agent.started;
		return agent.id;
	}

	/**
	 * Refuse (`ResumeRefused`) when the CLI no longer keeps the session where
	 * it ran, asked of its store by the id (`sessionPresent`).
	 */
	async #sessionKept(request: ResumeElsewhere): Promise<void> {
		if (request.cwd === undefined) return;
		const { runtime, profile } = await this.#ports.sessionsProfile(
			request.place,
			request.profileId,
		);
		if (await sessionPresent(runtime, profile, request.cwd, request.session))
			return;
		throw new ResumeRefused({
			kind: "session_gone",
			cli: profile.displayName,
			folder: request.cwd,
		});
	}

	/**
	 * A person's resume of a session of another worktree (the New Agent
	 * sheet's row, `/resume`): `resumeSessionElsewhere`, and a refusal said.
	 *
	 * A removed worktree is made again (`sessionWorktree`), so what refuses it
	 * is the CLI no longer keeping the session: that has opened and drawn
	 * nothing, so nothing is taken back, and the notice says so.
	 * Undefined: it was refused, and said.
	 */
	async resumeElsewhereAnswered(
		request: ResumeElsewhere,
	): Promise<AppOutcomeWire | undefined> {
		try {
			const { started } = await this.resumeSessionElsewhere(request);
			return this.#ports.outcomeOf(await started);
		} catch (error: unknown) {
			if (!(error instanceof ResumeRefused)) throw error;
			this.#ports.notices.report({
				summary: errorWireAt("conversation_not_resumable").summary,
				detail: obstacleSaid(error.obstacle),
				technical: `session ${request.session} (${request.profileId}) ran in ${request.cwd ?? request.worktree.root}; worktree ${request.worktree.root}, branch ${request.worktree.branch ?? "(none recorded)"}; refused: ${error.obstacle.kind}: ${error.message}`,
			});
			return undefined;
		}
	}

	/** `/resume` in a GUI Agent, on a session of another worktree. */
	async resumeAgentSessionElsewhere(
		agentId: AgentId,
		session: SessionElsewhere,
	): Promise<void> {
		const agent = this.#ports.model().agent(agentId);
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (agent === undefined || workspace === undefined) {
			throw new AgentNotOpen(agentId);
		}
		await this.resumeElsewhereAnswered({
			place: workspace.location,
			profileId: agent.profile.id,
			session: session.id,
			worktree: session.worktree,
			...(session.cwd === undefined ? {} : { cwd: session.cwd }),
		});
	}
}
