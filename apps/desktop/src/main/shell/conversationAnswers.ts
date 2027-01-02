/**
 * What the questions about the GUI Agents' conversations (`conversationIpc.ts`)
 * are answered from: the conversations themselves, and what one of them asks
 * of the rest of DevHub. That is a session restarted or gone on with
 * elsewhere, another profile, a file it links to, its CLI's defaults.
 */

import { type AgentId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import { cliDefaultsOf, isCliName } from "../../model/cliDefaults.js";
import { Refusal } from "../../model/refusal.js";
import type { Drafts } from "../drafts/drafts.js";
import {
	embedSignature,
	readEmbedFile,
} from "../agent/conversation/embedFiles.js";
import type { EngineClient } from "../agentEngine/client.js";
import { enginePagePorts } from "../agentEngine/pagePorts.js";
import type { DirectTalk } from "../orchestrator/directTalk.js";
import { pageIpc, phoneIpc } from "../pageIpc.js";
import { runtimeById } from "../runtime/registry.js";
import type { AgentBilling } from "./agentBilling.js";
import type { GuiConversations } from "./agentConversations.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { AskedAgents } from "./askedAgent.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { ConversationIpcOptions } from "./conversationIpc.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { OpenSessions } from "./openSessions.js";
import type { Projection } from "./projection.js";
import type { RunningSettings } from "./runningSettings.js";
import type { SessionMetaKeeper } from "./sessionMetaKeeper.js";
import { shellDocument } from "./shellWindow.js";
import type { WorktreeResume } from "./worktreeResume.js";
import { resolvePathCandidates } from "../agent/conversation/pathLinks.js";
import { resolveInFolders } from "../../model/foldersInTurn.js";
import { openAgent } from "./openNamed.js";

export interface ConversationAnswerParts {
	readonly model: () => AppModel;
	readonly projection: Projection;
	readonly settings: Pick<RunningSettings, "config" | "change">;
	readonly conversations: GuiConversations;
	readonly engine: EngineClient;
	readonly sides: ConversationIpcOptions["sides"];
	readonly drafts: Drafts;
	readonly notices: ConversationIpcOptions["notices"];
	readonly sessionMeta: Pick<SessionMetaKeeper, "resumedIn">;
	readonly closeQuestions: CloseQuestions;
	readonly agentProfiles: AgentProfiles;
	readonly worktreeResume: WorktreeResume;
	readonly held: AskedAgents["held"];
	readonly holder: OpenSessions["holder"];
	readonly linkedFiles: LinkedFiles;
	readonly billing: AgentBilling;
	readonly directTalk: Pick<DirectTalk, "personSent">;
}

export function conversationAnswers(
	parts: ConversationAnswerParts,
): ConversationIpcOptions {
	const {
		model,
		projection,
		settings,
		conversations,
		engine,
		sides,
		drafts,
		notices,
		sessionMeta,
		closeQuestions,
		agentProfiles,
		worktreeResume,
		held,
		holder,
		linkedFiles,
		billing,
		directTalk,
	} = parts;
	/** The CLI agent `agentId` runs, where it is one with defaults of DevHub's (`[agents.<cli>]`). */
	const cliOf = (agentId: AgentId) => {
		const kind = model().agent(agentId)?.profile.kind;
		return kind !== undefined && isCliName(kind) ? kind : undefined;
	};
	return {
		pageIpc: pageIpc(),
		phoneIpc: phoneIpc(),
		// A session another Agent is on is that one's: the person is taken there.
		conversations: {
			...conversations,
			resume: async (agentId, sessionId) => {
				const other = holder(sessionId);
				if (other !== undefined && other.id !== agentId) {
					await held(sessionId)?.started;
					return;
				}
				await conversations.resume(agentId, sessionId);
				const agent = model().agent(agentId);
				if (agent !== undefined) sessionMeta.resumedIn(agent, sessionId);
			},
		},
		sides,
		drafts,
		notices,
		cliOf: (agentId) => openAgent(model(), agentId).profile.kind,
		pagePorts: enginePagePorts(engine),
		page: () => shellDocument(),
		restart: (agentId) => closeQuestions.restartAgent(agentId),
		profileChoices: (agentId) => agentProfiles.choicesFor(agentId),
		switchProfile: (agentId, profileId) =>
			closeQuestions.switchProfile(agentId, profileId),
		resumeElsewhere: (agentId, session) =>
			worktreeResume.resumeAgentSessionElsewhere(agentId, session),
		answerApiAsk: (agentId, choice) => {
			billing.apiFallback.answer(agentId, choice);
			projection.publish();
		},
		resolvePaths: (agentId, cwd, paths) =>
			resolveInFolders(
				(base, some) =>
					resolvePathCandidates(
						runtimeById(linkedFiles.agentMachine(agentId)),
						base,
						some,
					),
				cwd,
				linkedFiles.conversationFolders(agentId),
				paths,
			),
		readEmbedFile: (agentId, path) =>
			readEmbedFile(runtimeById(linkedFiles.agentMachine(agentId)), path),
		embedSignature: (agentId, path) =>
			embedSignature(runtimeById(linkedFiles.agentMachine(agentId)), path),
		openFile: (agentId, path, selection, over) =>
			linkedFiles.openFromConversation(agentId, path, selection, over),
		cliDefaults: (agentId) => {
			const kind = cliOf(agentId);
			if (kind === undefined) return undefined;
			const args = agentProfiles.argsOf(agentId);
			return args === undefined
				? undefined
				: cliDefaultsOf(kind, args, settings.config.agents[kind]);
		},
		setCliDefault: async (agentId, which, value) => {
			const kind = cliOf(agentId);
			if (kind === undefined)
				throw new Refusal(
					"DevHub から既定を設定できるのは Claude Code か Codex のエージェントだけです",
				);
			await settings.change((config) => ({
				...config,
				agents: {
					...config.agents,
					[kind]: { ...config.agents[kind], [which]: value },
				},
			}));
		},
		personSent: (agentId) => directTalk.personSent(agentId),
	};
}
