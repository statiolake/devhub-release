/**
 * All a phone may reach, by name: what is added to it, wherever it is
 * declared, is added here too, and seen.
 */

import { aWebSessionId } from "../../model/ids.testKit.js";
import { expect, it } from "vitest";
import { PHONE_CONVERSATION_CALLS } from "../../ipc/conversation.js";
import { PHONE_CALLS, PHONE_STATES } from "../../ipc/phone.js";
import { wireParse, wireStringify } from "../../ipc/webWire.js";
import { runWebCall } from "./webCalls.js";

it("hears what a phone left out as left out, though its JSON says `null`", async () => {
	const { channel, heard } = PHONE_CONVERSATION_CALLS.openFile;
	const agent = "550e8400-e29b-41d4-a716-4466554400a1";
	const given = wireParse(
		wireStringify([agent, "/w/a.ts", undefined, undefined]),
	) as readonly unknown[];
	expect(given[2]).toBeNull();
	expect(
		await runWebCall(
			() =>
				(_event, ...args) =>
					heard(args),
			channel,
			given,
			aWebSessionId("S1"),
			() => {
				throw new Error("it is no stream's call");
			},
		),
	).toEqual([agent, "/w/a.ts", undefined, undefined]);
});

it("lets a phone ask this, and tells it this, and nothing else", () => {
	expect({
		calls: [...PHONE_CALLS.keys()].sort(),
		states: [...PHONE_STATES].sort(),
	}).toEqual({
		calls: [
			"devhub:agentActions:answerAgentFailure",
			"devhub:agentActions:runAgentAction",
			"devhub:drafts:addDraftPicture",
			"devhub:drafts:beginDraft",
			"devhub:drafts:dropDraftPicture",
			"devhub:drafts:getBoardDrafts",
			"devhub:drafts:getDraft",
			"devhub:drafts:getDraftPictures",
			"devhub:drafts:saveDraft",
			"devhub:escalationEmbeds:escalationEmbedSignature",
			"devhub:escalationEmbeds:readEscalationEmbed",
			"devhub:escalationEmbeds:resolveEscalationPaths",
			"devhub:links:devhubClosed",
			"devhub:links:devhubSessionAgent",
			"devhub:links:openFileInBrowser",
			"devhub:links:openLinkedFile",
			"devhub:links:openOrchestratorFile",
			"devhub:links:resolveItemKinds",
			"devhub:orchestrator:answerEscalation",
			"devhub:orchestrator:deleteOrchestratorTask",
			"devhub:orchestrator:dropOrchestratorFork",
			"devhub:orchestrator:endDirectTalk",
			"devhub:orchestrator:handleTrouble",
			"devhub:orchestrator:moveOrchestratorTask",
			"devhub:orchestrator:orchestratorTaskWorktrees",
			"devhub:orchestrator:readEndedConversation",
			"devhub:orchestrator:recheckOrchestrator",
			"devhub:orchestrator:restartOrchestrator",
			"devhub:orchestrator:resumeAgent",
			"devhub:orchestrator:routeOrchestratorFork",
			"devhub:orchestrator:runTaskCommand",
			"devhub:orchestrator:saveOrchestratorMemory",
			"devhub:orchestrator:sendOrchestratorInstruction",
			"devhub:orchestrator:sendOrchestratorRequest",
			"devhub:orchestrator:setAgentAccess",
			"devhub:orchestrator:setAgentDirect",
			"devhub:orchestrator:setOrchestratorMode",
			"devhub:orchestrator:setOrchestratorTaskPinned",
			"devhub:orchestrator:startOrchestrator",
			"devhub:phoneConversation:answer",
			"devhub:phoneConversation:answerApiAsk",
			"devhub:phoneConversation:askAside",
			"devhub:phoneConversation:cancelLimitResume",
			"devhub:phoneConversation:cancelSignIn",
			"devhub:phoneConversation:clearAsides",
			"devhub:phoneConversation:cliDefaults",
			"devhub:phoneConversation:dismissSignIn",
			"devhub:phoneConversation:editPending",
			"devhub:phoneConversation:embedSignature",
			"devhub:phoneConversation:followAgain",
			"devhub:phoneConversation:instruct",
			"devhub:phoneConversation:interrupt",
			"devhub:phoneConversation:listSessions",
			"devhub:phoneConversation:mcp",
			"devhub:phoneConversation:openFile",
			"devhub:phoneConversation:previewSession",
			"devhub:phoneConversation:profileChoices",
			"devhub:phoneConversation:readEmbedFile",
			"devhub:phoneConversation:removePending",
			"devhub:phoneConversation:resolvePaths",
			"devhub:phoneConversation:restartSession",
			"devhub:phoneConversation:resumeSession",
			"devhub:phoneConversation:resumeSessionElsewhere",
			"devhub:phoneConversation:rewind",
			"devhub:phoneConversation:runInBackground",
			"devhub:phoneConversation:send",
			"devhub:phoneConversation:sendPendingNow",
			"devhub:phoneConversation:setCliDefault",
			"devhub:phoneConversation:setSetting",
			"devhub:phoneConversation:signIn",
			"devhub:phoneConversation:signInInput",
			"devhub:phoneConversation:stopTask",
			"devhub:phoneConversation:switchProfile",
			"devhub:phoneEdit:startEditingPending",
			"devhub:phoneEdit:stopEditingPending",
			"devhub:phoneIntent:dispatch",
			"devhub:phonePage:devhubLinkText",
			"devhub:phonePage:earlier",
			"devhub:phonePage:findWorkspaces",
			"devhub:phonePage:runCommandLine",
			"devhub:phoneStream:attach",
			"devhub:phoneStream:detach",
			"devhub:phoneStream:streamAlive",
			"devhub:picker:answerWorktreeClose",
			"devhub:picker:cancelInjection",
			"devhub:picker:cancelPickerLookup",
			"devhub:picker:confirmInjection",
			"devhub:picker:listAgentSessions",
			"devhub:picker:missingAgentClis",
			"devhub:picker:previewAgentSession",
			"devhub:picker:resumeSessionElsewhere",
			"devhub:repositoryStatus:lookedAtWorkspace",
			"devhub:rows:attachContainer",
			"devhub:rows:closeWorkspace",
			"devhub:rows:openCliInTerminal",
			"devhub:slides:saveSlideImages",
			"devhub:slides:saveSlidesPdf",
			"devhub:webPicture:readWebPicture",
			"devhub:workspaceOpening:assignIssue",
			"devhub:workspaceOpening:assignmentBranch",
			"devhub:workspaceOpening:cloneParentDirectories",
			"devhub:workspaceOpening:cloneProject",
			"devhub:workspaceOpening:cloneRepository",
			"devhub:workspaceOpening:createProject",
			"devhub:workspaceOpening:fetchForAssignment",
			"devhub:workspaceOpening:findIssueRepositories",
			"devhub:workspaceOpening:githubLogin",
			"devhub:workspaceOpening:leaveSheetAct",
			"devhub:workspaceOpening:listSshHosts",
			"devhub:workspaceOpening:openBranchWorkspace",
			"devhub:workspaceOpening:openSshWorkspace",
			"devhub:workspaceOpening:prepareIssueFolder",
			"devhub:workspaceOpening:projectDefaultDirectory",
			"devhub:workspaceOpening:selectWorkspacePicker",
		],
		states: [
			"devhub:agentActions:onAgentActions",
			"devhub:agentProfiles:onAgentProfiles",
			"devhub:appearance:onAppearance",
			// What a phone heard inside the board: how GitHub stands is a state
			// apart, since its times and counts move with every request.
			"devhub:orchestratorBoard:onGitHubStatus",
			"devhub:orchestratorBoard:onOrchestratorBoard",
			"devhub:page:onTheme",
			"devhub:projection:onSnapshot",
			"devhub:repositoryStatus:onRepositoryStatus",
			"devhub:usageLimits:onUsageLimits",
		],
	});
});

// The phone's page asks for a read again by itself (`web/calls.ts`): an act
// among them would be done twice.
it("takes only these of them as reads", () => {
	expect(
		[...PHONE_CALLS.values()]
			.filter(({ phone }) => phone === "reads")
			.map(({ channel }) => channel)
			.sort(),
	).toEqual([
		"devhub:drafts:getBoardDrafts",
		"devhub:drafts:getDraft",
		"devhub:drafts:getDraftPictures",
		"devhub:escalationEmbeds:escalationEmbedSignature",
		"devhub:escalationEmbeds:readEscalationEmbed",
		"devhub:escalationEmbeds:resolveEscalationPaths",
		"devhub:links:devhubClosed",
		"devhub:links:devhubSessionAgent",
		"devhub:links:resolveItemKinds",
		"devhub:orchestrator:orchestratorTaskWorktrees",
		"devhub:orchestrator:readEndedConversation",
		"devhub:phoneConversation:cliDefaults",
		"devhub:phoneConversation:embedSignature",
		"devhub:phoneConversation:listSessions",
		"devhub:phoneConversation:previewSession",
		"devhub:phoneConversation:profileChoices",
		"devhub:phoneConversation:readEmbedFile",
		"devhub:phoneConversation:resolvePaths",
		"devhub:phonePage:devhubLinkText",
		"devhub:phonePage:earlier",
		"devhub:phonePage:findWorkspaces",
		"devhub:phoneStream:attach",
		"devhub:phoneStream:streamAlive",
		"devhub:picker:listAgentSessions",
		"devhub:picker:missingAgentClis",
		"devhub:picker:previewAgentSession",
		"devhub:repositoryStatus:lookedAtWorkspace",
		"devhub:webPicture:readWebPicture",
		"devhub:workspaceOpening:assignmentBranch",
		"devhub:workspaceOpening:cloneParentDirectories",
		"devhub:workspaceOpening:findIssueRepositories",
		"devhub:workspaceOpening:githubLogin",
		"devhub:workspaceOpening:listSshHosts",
		"devhub:workspaceOpening:projectDefaultDirectory",
	]);
});
