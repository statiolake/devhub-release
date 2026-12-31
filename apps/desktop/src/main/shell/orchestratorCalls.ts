/** What the pages ask of the Orchestrator, answered. */

import { goTo } from "../../model/intents.js";
import { homedir } from "node:os";

import type { Notices } from "./notices.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { ORCHESTRATOR_BOARD_CALLS } from "../../ipc/orchestratorBoard.js";
import { resolvePathCandidates } from "../agent/conversation/pathLinks.js";
import {
	embedSignature,
	readEmbedFile,
} from "../agent/conversation/embedFiles.js";

import type { Operations } from "./operations.js";
import type { LateServices } from "./lateServices.js";
import type { FinishedWork } from "./finishedWork.js";
import type { EndedTaskAgents } from "./endedTaskAgents.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { ExtensionCommands } from "./extensionCommands.js";
import type { GitHubStatus } from "./githubStatus.js";
import type { AppModel } from "../../model/appModel.js";
import {
	grantLabel,
	isBrowserGrant,
	PHONE_BROWSER_GRANTS,
	whereGranted,
} from "../../model/grants.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { Questions } from "../questions/questions.js";
import { ESCALATION_EMBED_CALLS } from "../../ipc/escalationEmbeds.js";
import { ORCHESTRATOR_CALLS } from "../../ipc/orchestrator.js";
import { Refusal } from "../../model/refusal.js";
import type { Drafts } from "../drafts/drafts.js";
import { DIRECT_TALK } from "../../model/directTalk.js";

import { runtimeById } from "../runtime/registry.js";
import { expandHome } from "../../model/homePath.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { openWorkspace } from "./openNamed.js";

export interface OrchestratorCallParts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly browsers: Pick<BrowserHost, "agents">;
	readonly drafts: Pick<Drafts, "isEmpty" | "carried">;
	readonly notices: Notices;
	readonly operations: Pick<Operations, "dispatch">;
	readonly questions: Pick<Questions, "act" | "pick">;
	readonly endedTaskAgents: Pick<EndedTaskAgents, "resume" | "conversation">;
	readonly orchestratorHome: Pick<OrchestratorHome, "startAsSet" | "restart">;
	readonly finishedWork: Pick<FinishedWork, "taskWorktreeRoots" | "deleteTask">;
	readonly extensionCommands: Pick<ExtensionCommands, "runTaskCommand">;
	readonly githubStatus: Pick<GitHubStatus, "standing">;
	readonly bringToFront: () => void;
}

/**
 * `ipc` for the person's acts on the tasks: what one changed is written before
 * its page is answered, by one that failed half way too. They are given once,
 * so none waits out a burst as the Agents' changes do (`TaskStore`).
 */
function onceWritten(ipc: PageAnswers, write: () => void): PageAnswers {
	return {
		handle: (channel, listener) => {
			ipc.handle(channel, async (event, ...given: unknown[]) => {
				try {
					return (await listener(event, ...given)) as unknown;
				} finally {
					write();
				}
			});
		},
		on: (channel, listener) => ipc.on(channel, listener),
	};
}

export function answerOrchestratorCalls(
	ipc: PageAnswers,
	parts: OrchestratorCallParts,
): void {
	answerCalls(ipc, ORCHESTRATOR_BOARD_CALLS, {
		onOrchestratorBoard: () => parts.services.orchestrator.board.wire(),
		onGitHubStatus: () => parts.githubStatus.standing(),
	});

	const acts = onceWritten(ipc, () => {
		parts.services.orchestrator.flushStore();
	});
	answerCalls(acts, ORCHESTRATOR_CALLS, {
		handleTrouble: (id, how) => {
			parts.services.orchestrator.troubles.handleTrouble(id, how);
		},
		// The window's only: `--tell` reaches `Answers.answerFor`, DevHub answering
		// for them, and never this.
		answerEscalation: async (id, markdown, choice, pictures) => {
			await parts.drafts.carried(
				(of) => of.kind === "escalation" && of.escalationId === id,
				() =>
					parts.services.orchestrator.answers.give(
						id,
						markdown,
						choice,
						pictures,
					),
			);
		},
		setAgentAccess: (workspaceId, { agentId, grant, on }) => {
			openWorkspace(parts.model(), workspaceId);
			// A grant the phone does not set (sending or receiving files unconfirmed,
			// fills, secrets for programs) is this machine's only.
			if (!(isBrowserGrant(grant) && PHONE_BROWSER_GRANTS.includes(grant)))
				throw new Refusal(
					`「${grantLabel(grant)}」は、DevHub のあるマシンの DevHub でだけ切り替えられます（スマートフォンや Web の画面からは変えられません）。DevHub のあるマシンで、${whereGranted("そのエージェント")}から切り替えてください。`,
				);
			// One of the Workspace's own Agents: a page names no other.
			if (parts.model().workspaceForAgent(agentId)?.id !== workspaceId)
				throw new Refusal(
					"the agent is not in the workspace",
					"このエージェントはそのワークスペースにいません。",
				);
			parts.browsers.agents.setGrant(agentId, grant, on);
		},
		setAgentDirect: (agentId, on) => {
			parts.services.orchestrator.directTalk.setDirectTalk(agentId, on);
		},
		endDirectTalk: (agentId) => {
			parts.services.orchestrator.directTalk.setDirectTalk(agentId, false);
			if (parts.drafts.isEmpty({ kind: "agent", agentId })) return;
			const name = parts.model().agentCalled(agentId);
			parts.notices.report({
				level: "info",
				summary: `${name} との${DIRECT_TALK}を終了しました。入力欄に送っていない下書きが残っています。`,
				actions: [
					{
						label: "会話を表示",
						run: () =>
							parts.operations
								.dispatch(goTo({ kind: "agent", agentId }))
								.then(() => {
									parts.bringToFront();
								}),
					},
				],
			});
		},
		resumeAgent: (agentId) => parts.endedTaskAgents.resume(agentId),
		readEndedConversation: (agentId) =>
			parts.endedTaskAgents.conversation(agentId),
		startOrchestrator: async () => {
			await parts.orchestratorHome.startAsSet();
		},
		routeOrchestratorFork: (key) => {
			parts.services.orchestrator.leaderTurns.routeFork(key);
		},
		dropOrchestratorFork: async (key) => {
			const act = parts.questions.act();
			const orchestrator = parts.services.orchestrator;
			const fork = orchestrator.leaderTurns
				.forkList()
				.find((one) => one.key === key);
			let words = false;
			if (fork?.person === true) {
				// The person's own words go nowhere only when they say so.
				const answer = await parts.questions.pick({
					act,
					title: "依頼の取り消し",
					question: `「${fork.label}」を取り消しますか？\nあなたの言葉（回答・指示・依頼）が含まれています。取り消すとリーダーには届きません。`,
					rows: [
						{
							word: "keep",
							label: "取り消さない",
							english: "Keep",
							refuses: true,
						},
						{
							word: "withdraw",
							label: "取り消す",
							english: "Withdraw",
							// Withdrawn words are not sent after all.
							destroys: true,
						},
					],
				});
				if (answer !== "withdraw") return;
				words = true;
			}
			orchestrator.leaderTurns.dropFork(key, words);
		},
		moveOrchestratorTask: (taskId, place) => {
			parts.services.orchestrator.tasks.moveTaskFromGraph(taskId, place);
		},
		orchestratorTaskWorktrees: (taskId) =>
			parts.finishedWork.taskWorktreeRoots(taskId),
		deleteOrchestratorTask: async (taskId, worktree) => {
			await parts.finishedWork.deleteTask(taskId, worktree);
		},
		setOrchestratorTaskPinned: (taskId, pinned) => {
			parts.services.orchestrator.tasks.setPinned(taskId, pinned);
		},
		runTaskCommand: async (taskId, repository, id) => {
			await parts.extensionCommands.runTaskCommand(taskId, repository, id);
		},
		restartOrchestrator: async (clean) => {
			await parts.orchestratorHome.restart(clean);
		},
		setOrchestratorMode: (mode) => {
			parts.services.orchestrator.modes.setMode(mode);
		},
		recheckOrchestrator: () => {
			parts.services.orchestrator.escalations.recheck();
		},
		sendOrchestratorRequest: (text) => {
			parts.services.orchestrator.leaderTurns.request(text.trim());
		},
		saveOrchestratorMemory: (text, digest) => {
			parts.services.orchestrator.memory.editMemory(text, digest);
		},
		sendOrchestratorInstruction: (taskId, text, pictures) =>
			parts.drafts.carried(
				(of) => of.kind === "instruction" && of.taskId === taskId,
				() => {
					parts.services.orchestrator.memberWords.instruct(
						taskId,
						text,
						pictures,
					);
				},
			),
	});

	// On this Mac: an escalation's pictures are copied here when it is raised
	// (`escalationFiles.ts`).
	answerCalls(ipc, ESCALATION_EMBED_CALLS, {
		resolveEscalationPaths: (cwd, paths) =>
			resolvePathCandidates(
				runtimeById(THIS_MACHINE),
				cwd === undefined ? undefined : expandHome(cwd, homedir()),
				paths,
			),
		readEscalationEmbed: (path) =>
			readEmbedFile(runtimeById(THIS_MACHINE), path),
		escalationEmbedSignature: (path) =>
			embedSignature(runtimeById(THIS_MACHINE), path),
	});
}
