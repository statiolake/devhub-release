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

import { resumeRefusedNotice } from "../../model/resumeRefusedNotice.js";
import {
	elsewhereOf,
	type PastSession,
	type SessionElsewhere,
} from "../../model/pastSession.js";
import type { Workspace } from "../../model/workspace.js";
import {
	type AgentId,
	type WorkspaceId,
	type AgentProfileId,
} from "../../model/ids.js";
import {
	workspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import type { ResumeElsewhere } from "../../ipc/picker.js";
import type { AppOutcomeWire } from "../../ipc/appShell.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
	type IntentFocus,
} from "../../model/intents.js";
import { whileOnMachine } from "../runtime/machineHolds.js";
import { runtimeFor } from "../runtime/registry.js";
import { carryClaudeSession } from "../agent/conversation/claude/sessions.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { sessionWorktree } from "./sessionWorktree.js";
import { ResumeRefused } from "../../model/resumeObstacle.js";
import type { WorktreeWanted } from "../../model/worktrees.js";
import type { StartModel } from "../../model/agentModel.js";
import type { AppModel } from "../../model/appModel.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import type { AgentStart } from "../../model/paneCommands.js";
import type { FolderWanted } from "./folderOpens.js";
import type { AskedAgent, AskedAgents } from "./askedAgent.js";
import type { Notices } from "./notices.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import type { Projection } from "./projection.js";
import type { AgentProfiles } from "./agentProfiles.js";

export interface WorktreeResumePorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly notices: Notices;
	/** A profile resolved on a place's machine, to ask its CLI about a session. */
	readonly sessionsProfile: AgentProfiles["forSessions"];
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
	readonly askForAgent: AskedAgents["ask"];
	/** The open Agent the session is on already, gone to (`AskedAgents.held`). */
	readonly held: AskedAgents["held"];
	/** What a page is told of an intent that has ended. */
	readonly outcomeOf: Projection["outcomeOf"];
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
		/** As `AskedAgents.ask`'s. */
		held?: AgentStart["held"],
	): Promise<AskedAgent> {
		const { session } = request;
		const there = this.#ports.held(session.id, focus, held);
		if (there !== undefined) return there;
		const location = workspaceLocation(request.place);
		const runtime = runtimeFor(location);
		// Its machine is asked before a Workspace is on it.
		return whileOnMachine(runtime.id, async () => {
			// Asked before the Workspace is, and its worktree made: a session
			// its CLI no longer keeps has nothing to go on with there.
			await this.#sessionKept(request);
			const { id: workspaceId, root } = await this.#ports.openWorktree(
				requestedLocation({ ...request.place, path: session.worktree.path }),
				sessionWorktree(request.place.path, session.worktree),
				focus === "none" ? "nowhere" : "agent",
			);
			const { profile } = await this.#ports.sessionsProfile(
				{ ...request.place, path: root },
				request.profileId,
			);
			if (profile.kind === "claude" && session.cwd !== undefined) {
				await carryClaudeSession(
					{ runtime, profile },
					session.cwd,
					root,
					session.id,
				);
			}
			return this.#ports.askForAgent(
				{
					workspaceId,
					profileId: request.profileId,
					resume: session.id,
					...(focus === undefined ? {} : { focus }),
					...(model === undefined ? {} : { model }),
				},
				context,
				undefined,
				held,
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
		profileId: AgentProfileId,
		session: PastSession,
		model: StartModel | undefined,
		context: SessionContext | undefined,
		held?: AgentStart["held"],
	): Promise<AgentId> {
		const there = elsewhereOf(session);
		const agent =
			there !== undefined
				? await this.resumeSessionElsewhere(
						{ place, profileId, session: there },
						"none",
						model,
						context,
						held,
					)
				: await this.#ports.askForAgent(
						{
							workspaceId: await here(),
							profileId: profileId,
							resume: session.id,
							focus: "none",
							...(model === undefined ? {} : { model }),
						},
						context,
						undefined,
						held,
					);
		await agent.started;
		return agent.id;
	}

	/**
	 * Refuse (`ResumeRefused`) when the CLI no longer keeps the session where
	 * it ran, asked of its store by the id (`sessionPresent`).
	 */
	async #sessionKept({
		place,
		profileId,
		session,
	}: ResumeElsewhere): Promise<void> {
		if (session.cwd === undefined) return;
		const on = await this.#ports.sessionsProfile(place, profileId);
		if (await sessionPresent(on, session.cwd, session.id)) return;
		throw new ResumeRefused({
			kind: "session_gone",
			cli: on.profile.displayName,
			folder: session.cwd,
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
		const { session } = request;
		try {
			const { started } = await this.resumeSessionElsewhere(request);
			return this.#ports.outcomeOf(await started);
		} catch (error: unknown) {
			if (!(error instanceof ResumeRefused)) throw error;
			this.#ports.notices.report(
				resumeRefusedNotice(
					error,
					`session ${session.id} (${request.profileId}) ran in ${session.cwd ?? session.worktree.path}; worktree ${session.worktree.path}, branch ${session.worktree.branch ?? "(none recorded)"}; refused: ${error.obstacle.kind}: ${error.message}`,
				),
			);
			return undefined;
		}
	}

	/** `/resume` in a GUI Agent, on a session of another worktree. */
	async resumeAgentSessionElsewhere(
		agentId: AgentId,
		session: SessionElsewhere,
	): Promise<void> {
		const at = this.#ports.model().agentPlace(agentId);
		if (at === undefined) throw new AgentNotOpen(agentId);
		await this.resumeElsewhereAnswered({
			place: at.workspace.location,
			profileId: at.agent.profile.id,
			session,
		});
	}
}
