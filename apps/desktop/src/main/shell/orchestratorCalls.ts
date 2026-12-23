/**
 * What the pages ask of the Orchestrator: the board and the acts on it, an
 * answer to an escalation, its tasks and their Agents, and the files an
 * escalation's words name.
 */

import { homedir } from "node:os";

import type { Notices } from "./notices.js";
import { answerCalls } from "../pageIpc.js";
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
} from "../../model/grants.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { Questions } from "../questions/questions.js";
import { ESCALATION_EMBED_CALLS } from "../../ipc/escalationEmbeds.js";
import { ORCHESTRATOR_CALLS } from "../../ipc/orchestrator.js";
import { Refusal } from "../../model/refusal.js";
import type { Drafts } from "../drafts/drafts.js";
import { DIRECT_TALK } from "../../model/directTalk.js";

import { runtimeById } from "../runtime/registry.js";
import type { PageIpc } from "../pageIpc.js";
import { expandHome } from "../../model/homePath.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import { THIS_MACHINE } from "../../model/machineId.js";

export interface OrchestratorCallParts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** The Orchestrator; the board alone is empty while DevHub starts. */
	readonly services: LateServices;
	readonly browsers: Pick<BrowserHost, "agents">;
	/** What is typed and not sent, to each Agent and on the board. */
	readonly drafts: Pick<Drafts, "isEmpty" | "carried">;
	readonly notices: Notices;
	readonly operations: Pick<Operations, "dispatch">;
	readonly questions: Pick<Questions, "act" | "pick">;
	readonly endedTaskAgents: Pick<EndedTaskAgents, "resume" | "conversation">;
	readonly orchestratorHome: Pick<OrchestratorHome, "startAsSet" | "restart">;
	readonly finishedWork: Pick<FinishedWork, "taskWorktreeRoots" | "deleteTask">;
	readonly extensionCommands: Pick<ExtensionCommands, "runTaskCommand">;
	readonly githubStatus: Pick<GitHubStatus, "wire">;
	/** DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
}

/**
 * `ipc` for the person's acts on the tasks: what one changed is written
 * (`write`) before its page is answered, by one that failed half way too.
 * They are given once, so none waits out a burst as the Agents' changes do
 * (`TaskStore`).
 */
function onceWritten(
	ipc: Pick<PageIpc, "handle" | "on">,
	write: () => void,
): Pick<PageIpc, "handle" | "on"> {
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

/** The Orchestrator's calls, answered. */
export function answerOrchestratorCalls(
	ipc: Pick<PageIpc, "handle" | "on">,
	parts: OrchestratorCallParts,
): void {
	answerCalls(ipc, ORCHESTRATOR_BOARD_CALLS, {
		onOrchestratorBoard: () => parts.services.orchestrator.board.wire(),
		onGitHubStatus: () => parts.githubStatus.wire(),
	});

	const acts = onceWritten(ipc, () => {
		parts.services.orchestrator.flushStore();
	});
	answerCalls(acts, ORCHESTRATOR_CALLS, {
		// The person's handling of a trouble.
		handleTrouble: (id, how) => {
			parts.services.orchestrator.troubles.handleTrouble(id, how);
		},
		// The person's answer to an escalation: the window's. `--tell` reaches
		// only `Answers.answerFor`, DevHub answering for them.
		answerEscalation: async (id, markdown, choice, pictures) => {
			await parts.drafts.carried(
				(of) => of.kind === "escalation" && of.escalation === id,
				() =>
					parts.services.orchestrator.answers.give(
						id,
						markdown,
						choice,
						pictures,
					),
			);
		},
		// The status bar's choices, the window's and the phone's sheet: the
		// person's own act, as `devhub --tell agent-access` is.
		setAgentAccess: (workspaceId, { agentId, grant, on }) => {
			if (parts.model().workspace(workspaceId) === undefined)
				throw new WorkspaceNotOpen(workspaceId);
			// A grant the phone does not set (sending or receiving files
			// unconfirmed, fills, secrets for programs) is the Mac's only.
			if (!(isBrowserGrant(grant) && PHONE_BROWSER_GRANTS.includes(grant)))
				throw new Refusal(
					`「${grantLabel(grant)}」は、DevHub のあるマシンの DevHub でだけ切り替えられます（電話やウェブの画面からは変えられません）。DevHub のあるマシンで、そのエージェントのページのステータスバーにある許可の項目から切り替えてください。`,
				);
			// One of the Workspace's own Agents: a page names no other.
			if (parts.model().workspaceForAgent(agentId)?.id !== workspaceId)
				throw new Refusal(
					"the agent is not in the workspace",
					"このエージェントはそのワークスペースにいません。",
				);
			parts.browsers.agents.setGrant(agentId, grant, on);
		},
		// Direct talk, from an agent's banner: the person's act.
		setAgentDirect: (agentId, on) => {
			parts.services.orchestrator.directTalk.setDirectTalk(agentId, on);
		},
		// From the board, where the composer is not in view: its words are not
		// sent (the person did not see them), and a notice says they are there,
		// so they are not forgotten.
		endDirectTalk: (agentId) => {
			parts.services.orchestrator.directTalk.setDirectTalk(agentId, false);
			if (parts.drafts.isEmpty({ kind: "agent", agentId })) return;
			const name = parts.model().agentLabelIfOpen(agentId) ?? agentId;
			parts.notices.report({
				level: "info",
				summary: `${name} との${DIRECT_TALK}を終了しました。入力欄に送っていない下書きが残っています。`,
				actions: [
					{
						label: "会話を表示",
						run: () =>
							parts.operations
								.dispatch({
									type: "select_context",
									context: { kind: "agent", agentId },
									reason: "explicit",
								})
								.then(() => {
									parts.bringToFront();
								}),
					},
				],
			});
		},
		// A task's stopped agent clicked: gone on with, then jumped to.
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
		moveOrchestratorTask: (task, anchor, before) => {
			parts.services.orchestrator.tasks.moveTaskFromGraph(task, anchor, before);
		},
		orchestratorTaskWorktrees: (task) =>
			parts.finishedWork.taskWorktreeRoots(task),
		deleteOrchestratorTask: async (task, worktree) => {
			await parts.finishedWork.deleteTask(task, worktree);
		},
		setOrchestratorTaskPinned: (task, pinned) => {
			parts.services.orchestrator.tasks.setPinned(task, pinned);
		},
		runTaskCommand: async (task, repository, id) => {
			await parts.extensionCommands.runTaskCommand(task, repository, id);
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
		sendOrchestratorInstruction: (task, text, pictures) =>
			parts.drafts.carried(
				(of) => of.kind === "instruction" && of.task === task,
				() => {
					parts.services.orchestrator.memberWords.instruct(
						task,
						text,
						pictures,
					);
				},
			),
	});

	// An escalation's embeds: the conversation's own readers, on this Mac
	// (its pictures are copied here when it is raised: `escalationFiles.ts`).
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
