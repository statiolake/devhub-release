/**
 * What `cli/tell/` asks of the rest of DevHub: the parts themselves, and
 * the calls the window makes, so an operation asked for on a command line
 * is the operation a click would have been.
 */

import { requestedOnMachine } from "../../../model/location.js";
import { selectedWorkspace } from "../../../model/sidebarOrder.js";
import { machineId } from "../../../model/machineId.js";
import type { AgentMovesPort } from "../../agent/agentMoves.js";
import type { LateServices } from "../lateServices.js";
import type { RunningSettings } from "../runningSettings.js";
import type { WorkspaceSettings } from "../../extensionHosts/workspaceSettings.js";
import type { TellWorkspace, TellPorts } from "../../cli/tell/ports.js";
import type { AgentProfiles } from "../agentProfiles.js";
import type { FolderOpens } from "../folderOpens.js";
import type { OpenedFolders } from "../openedFolder.js";
import type { AskedAgents } from "../askedAgent.js";
import { enabledActions } from "../../../model/agentActions.js";
import type { IssueAssignments } from "../issueAssignments.js";
import type { ResumeFolders } from "../resumeFolders.js";
import type { Runtime } from "../../runtime/runtime.js";
import type { GitCommand } from "../git.js";
import type { DevhubLinks } from "../devhubLinks.js";
import type { UsageReadout } from "../usageReadout.js";
import type { TokenReports } from "../tokenReports.js";
import type { SecretsWiring } from "../secretsWiring.js";
import type { EnabledExtensions } from "../enabledExtensions.js";
import type { SystemNotifications } from "../systemNotifications.js";
import type { Panes } from "../panes.js";
import type { BrowserHost } from "../../browser/browserHost.js";
import type { Questions } from "../../questions/questions.js";
import { HostConsents } from "../../cli/tell/beyondHost.js";
import {
	devhubSkillAnswer,
	configSkillAnswer,
} from "../../agent/devhubSkill.js";
import { orchestratorSkillAnswer } from "../../orchestrator/orchestratorSkill.js";
import { workspaceLocation } from "../../../model/location.js";
import {
	workspaceId as parseWorkspaceId,
	agentId as parseAgentId,
} from "../../../model/ids.js";
import { homedir } from "node:os";
import { openWorkspace } from "../openNamed.js";
import {
	worktreeAsked,
	checkoutAt,
	pathKindOn,
	canonicalOn,
} from "../tellOpen.js";
import { requestedLocation } from "../../../model/intents.js";
import { openerOf } from "../workspaceOpenings.js";
import { runtimeFor, runtimeById } from "../../runtime/registry.js";
import { tellConversation } from "../../cli/tell/conversation.js";
import {
	COMMANDS,
	isBoundCommandId,
	showPageCommand,
} from "../../../model/commands.js";
import { resolveChord } from "../chords.js";
import { type ChordHost, runCommand } from "../keyboard.js";
import type { KeyStateWire } from "../../../ipc/appShell.js";
import { captureCpuProfile } from "../../diagnostics/cpuProfile.js";
import { logDirectoryFor } from "../../diagnostics/mainLog.js";
import { electron } from "../../electron.js";
import { Refusal } from "../../../model/refusal.js";
import type { TellActs } from "./acts.js";
import type { EndedTaskAgents } from "../endedTaskAgents.js";
import type { EscalationFolders } from "../escalationFolders.js";
import type { OrchestratorFeed } from "../orchestratorFeed.js";
import type { ChildAgents } from "../childAgents.js";
import type { OrchestratorForks } from "../orchestratorForks.js";
import type { OrchestratorHome } from "../orchestratorHome.js";
import { tellSessions, type TellSessionsParts } from "./sessions.js";
import { keyTrace, perfReport } from "./traces.js";

export interface TellParts extends TellSessionsParts {
	readonly feed: Pick<OrchestratorFeed, "githubStatus">;
	readonly home: OrchestratorHome;
	readonly forks: OrchestratorForks;
	readonly children: ChildAgents;
	readonly escalationFolders: EscalationFolders;
	readonly endedTaskAgents: EndedTaskAgents;
	readonly services: LateServices;
	readonly settings: RunningSettings;
	readonly workspaceSettings: WorkspaceSettings;
	/** Where this DevHub keeps its own files. */
	readonly userDataPath: string;
	/** The open Workspaces, as `workspace list` reports them. */
	readonly workspaces: () => readonly TellWorkspace[];
	readonly drawn: TellPorts["drawn"];
	readonly moves: AgentMovesPort;
	/** What is done to them: the window's own intents. */
	readonly acts: TellActs;
	readonly profiles: AgentProfiles;
	readonly folderOpens: FolderOpens;
	readonly openedFolders: OpenedFolders;
	readonly askedAgents: AskedAgents;
	readonly issueAssignments: IssueAssignments;
	readonly resumeFolders: ResumeFolders;
	/** The `git` of a machine. */
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
	/** What a command does and what it is resolved by, run by its name or listed. */
	readonly keys: () => ChordHost;
	readonly links: DevhubLinks;
	readonly usage: UsageReadout;
	readonly tokenReports: TokenReports;
	readonly secrets: SecretsWiring;
	readonly extensions: EnabledExtensions;
	readonly notifications: SystemNotifications;
	readonly panes: Panes;
	readonly browsers: BrowserHost;
	readonly questions: Questions;
}

export function tellPorts(parts: TellParts): TellPorts {
	return {
		...parts.acts,
		workspaces: parts.workspaces,
		drawn: parts.drawn,
		profileModel: (profileId) => parts.profiles.profileModel(profileId),
		moves: parts.moves,
		...tellSessions(parts),
		// Refused in words while DevHub starts (`LateServices`), so read when asked.
		get group() {
			return parts.services.groups;
		},
		get orchestrator() {
			return parts.services.orchestrator;
		},
		get taskStore() {
			return parts.services.tasks;
		},
		orchestratorRow: {
			configuredRoot: () => parts.settings.config.orchestrator.root,
			start: (request) => parts.home.start(request),
			github: () => parts.feed.githubStatus.wire(),
			focus: () => parts.acts.focusOrchestrator(),
		},
		forks: parts.forks,
		children: parts.children,
		modelOf: (agent) => parts.meta.modelOf(agent),
		endedTaskAgents: parts.endedTaskAgents,
		escalationFolders: parts.escalationFolders,
		// What `writeAgentSkill` wrote for this run, word for word.
		skill: (name) => devhubSkillAnswer(parts.userDataPath, name),
		// What `writeOrchestratorSkill` wrote, for `skill --orchestrator`.
		orchestratorSkill: () => orchestratorSkillAnswer(parts.userDataPath),
		// What `writeAgentSkill` wrote beside /devhub, for `skill --config`.
		configSkill: () => configSkillAnswer(parts.userDataPath),
		settingsFile: () => parts.settings.file,
		editorSettingsFile: () => parts.settings.editorSettingsFile,
		settingsRules: () => parts.workspaceSettings.rules(),
		workspaceSettingsProblems: async (workspace) =>
			(await parts.workspaceSettings.inspect(workspace)).problems,
		profiles: () => parts.profiles.listed(),
		profileProblem: async (profileId, workspaceId) =>
			parts.profiles.problemAt(
				workspaceId === undefined
					? workspaceLocation({ kind: "local", path: homedir() })
					: openWorkspace(parts.model(), workspaceId).location,
				profileId,
			),
		switchedModel: (profileId) => parts.profiles.switchedModel(profileId),
		// The rows of Assign Issue's first question, in its order.
		issueActions: () => enabledActions(parts.settings.config, "issue"),
		openWorkspace: async (path, machine, worktree, opener, folderName) => {
			const place = requestedOnMachine(machine, path);
			const wanted =
				worktree === undefined
					? undefined
					: worktreeAsked(
							place,
							worktree,
							folderName,
							opener === "orchestrator",
						);
			// `devhub --tell workspace open`: nothing selected, shown or
			// focused. Under the Orchestrator row (managed) when the
			// orchestrator's side asked; else the person's — from their shell
			// or an Agent of their own — and listed among their rows (pinned),
			// or it would be open in no row at all.
			const asked = await parts.folderOpens.ask({
				location:
					wanted === undefined
						? requestedLocation(place)
						: parts.openedFolders.expected(place, wanted),
				worktree: wanted,
				to: "nowhere",
				by: openerOf(opener === "orchestrator" ? true : undefined),
			});
			return asked.opened;
		},
		checkoutOf: (workspaceId) => {
			const workspace = parts.model().workspace(parseWorkspaceId(workspaceId));
			if (workspace === undefined)
				return Promise.resolve({
					kind: "unknown",
					reason: `no workspace ${workspaceId} is open`,
				});
			return checkoutAt(workspace.root, () =>
				parts.gitCommand(runtimeFor(workspace.location)),
			);
		},
		checkoutAt: (root, machine) =>
			checkoutAt(root, () => parts.gitCommand(runtimeById(machine))),
		createAgent: (workspaceId, profileId, model, name, context) =>
			parts.askedAgents.start(
				workspaceId,
				{
					profile: profileId,
					...(model === undefined ? {} : { model }),
					...(name === undefined ? {} : { name }),
				},
				undefined,
				context,
			),
		startsAwaitingTrust: () => parts.askedAgents.awaitingTrust(),
		queueText: (agentId, text, pictures) => {
			parts.services.agents.adapter.queueInjection({
				agentId: parseAgentId(agentId),
				text,
				origin: "command",
				pictures,
			});
		},
		prepareIssue: (request) => parts.issueAssignments.prepareFromCli(request),
		assignIssue: (request, prepared, context) =>
			parts.issueAssignments.assignFromCli(request, prepared, context),
		conversation: async (agentId) => {
			const conversation = await parts.services.agents.conversations.find(
				parseAgentId(agentId),
			);
			return conversation === undefined
				? undefined
				: tellConversation(conversation);
		},
		commands: () => {
			const snapshot = parts.keys().snapshot();
			return [
				...COMMANDS.filter(
					(command) =>
						command.id !== "forward_prefix" &&
						command.id !== "open_command_line",
				).map((command) => ({
					id: command.id,
					label: command.title,
					category: command.category,
					available: resolveChord(command.id, snapshot) !== undefined,
				})),
				// The extensions' pages, as the command line names them.
				...parts.extensions.withPage.flatMap(({ repository, manifest }) =>
					manifest.page === undefined
						? []
						: [
								{
									id: showPageCommand(repository),
									label: manifest.page.title,
									category: "ページ",
									available: selectedWorkspace(snapshot) !== undefined,
								},
							],
				),
			];
		},
		runCommand: (id) => {
			if (!isBoundCommandId(id)) return false;
			return runCommand(parts.keys(), id);
		},
		sessionAgent: (session) => parts.links.agentRunningSession(session),
		usage: () => {
			const claude = parts.settings.config.claude;
			const key: KeyStateWire | undefined =
				claude.api_keys.length === 0 ? "missing" : parts.usage.keyState();
			return {
				...parts.usage.limits.report(),
				...(claude.api_switch && key !== undefined
					? { claudeApiKey: key }
					: {}),
			};
		},
		secrets: parts.secrets,
		machine: (id) => runtimeById(machineId(id)),
		extensions: parts.extensions,
		keyTrace: async () => keyTrace(parts.services.ptyHost),
		perfReport: () => perfReport(),
		cpuProfile: (seconds) =>
			captureCpuProfile(logDirectoryFor(parts.userDataPath), seconds),
		tokens: (query) =>
			parts.tokenReports.report(query, { remote: "now", deadlineMs: 20_000 }),
		notify: (text) => {
			if (!electron.Notification.isSupported())
				throw new Refusal("このマシンは通知を出しません。");
			parts.notifications.showNotification(
				{ title: "DevHub", body: text },
				() => undefined,
			);
		},
		panes: {
			runWords: (name, words, caller) =>
				parts.panes.service().runWords(name, words, caller),
			permitOverAgents: (caller, agents, what, how) =>
				parts.panes.service().permitOverAgents(caller, agents, what, how),
		},
		browser: parts.browsers.agents,
		askBeyondHost: new HostConsents(parts.questions).ask,
		// The switch of profile: the same restart, from the profile.
		switchProfile: async (agentId, profileId) => {
			const { profile, ...switched } = await parts.profiles.toSwitchTo(
				agentId,
				profileId,
			);
			const { busy } = await parts.acts.restartAgent(agentId, profile);
			return { busy, ...switched };
		},
		folders: parts.resumeFolders,
		pathKind: pathKindOn,
		canonicalPath: canonicalOn,
	};
}
