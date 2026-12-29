/**
 * What each command does, run by its keys or by its name: the Command-Q
 * chords, the menu bar, the command line and `devhub --tell run` come here.
 *
 * Every one of these is a line the menu already has, on purpose: a chord is
 * a second way to reach a command, never a second implementation of it.
 * See `chords.ts` for what a command comes to and `keyboard.ts` for where a
 * key is caught.
 *
 * Where one class carries out a family of commands, their rows are its own
 * (`commandActs`). What is written here is a single call of a part that knows
 * nothing of commands, and what takes two parts together.
 */

import { PREVIEW_NAME } from "../../model/editorSession.js";
import { goTo } from "../../model/intents.js";
import { type DirectOf, drawnSidebar } from "../../model/drawnOrder.js";
import type { AppModel } from "../../model/appModel.js";
import { pageIntent } from "../../ipc/appShell.js";
import { ORCHESTRATOR_CALLS } from "../../ipc/orchestrator.js";
import { WINDOW_CALLS } from "../../ipc/window.js";
import { chordHelpRows } from "../../model/chordHelp.js";
import { BROWSER_OPENER_LABELS } from "../../model/fileOpeners.js";
import { ORCHESTRATOR_MODES } from "../../model/orchestratorModes.js";
import { Refusal } from "../../model/refusal.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { Grouping } from "../group/grouping.js";
import type { Questions } from "../questions/questions.js";
import type { AppCommands } from "./appCommands.js";
import type { BrowserImport } from "./browserImport.js";
import { selectedAgent, type CommandGround } from "./chords.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { CommandLine } from "./commandLine.js";
import type { DevhubLinks } from "./devhubLinks.js";
import type { ExtensionCommands } from "./extensionCommands.js";
import type { FailureAnswers } from "./failureAnswers.js";
import type { FinishedWork } from "./finishedWork.js";
import { isDestinationSurface } from "./historyKeys.js";
import { runNamedCommand, type ChordHost } from "./keyboard.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { LateServices } from "./lateServices.js";
import type { MachineReach } from "./machineReach.js";
import { KEY_PRESSED, type Notices } from "./notices.js";
import { openNotificationHistory } from "./notificationHistorySheet.js";
import type { Operations } from "./operations.js";
import type { OrchestratorHome } from "./orchestratorHome.js";
import type { PagesShown } from "./pagesShown.js";
import type { Panes } from "./panes.js";
import type { Pushes } from "./pushes.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";
import type { RunningKeymap } from "./runningKeymap.js";
import type { SavedState } from "./savedState.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import { settingsWindowRecordsKeys } from "./settingsWindow.js";
import type { WindowLook } from "./windowLook.js";
import type { Containers } from "./workspaceContainers.js";
import { ORCHESTRATOR_NAME } from "../../model/windowTitles.js";
import type { HandOver } from "./handOver.js";

/** What the commands act on. */
export interface ChordHostParts {
	readonly model: () => AppModel;
	/** Whether the person is in direct talk with an Agent. */
	readonly directOf: DirectOf;
	readonly machines: Pick<MachineReach, "silenceOf">;
	readonly operations: Operations;
	readonly saved: SavedState;
	readonly services: LateServices;
	readonly keymap: RunningKeymap;
	readonly keyboard: KeyboardPlace;
	readonly pushes: Pushes;
	readonly notices: Notices;
	readonly questions: Questions;
	readonly panes: Panes;
	readonly pagesShown: PagesShown;
	readonly browsers: BrowserHost;
	readonly editors: EditorHost;
	readonly windowLook: WindowLook;
	readonly extensionCommands: ExtensionCommands;
	readonly closeQuestions: CloseQuestions;
	readonly recentlyClosed: RecentlyClosed;
	readonly containers: Containers;
	readonly repositoryStatus: RepositoryStatusWatcher;
	readonly failureAnswers: FailureAnswers;
	readonly grouping: Grouping;
	readonly orchestratorHome: OrchestratorHome;
	readonly finishedWork: FinishedWork;
	readonly devhubLinks: DevhubLinks;
	readonly commandLine: CommandLine;
	readonly appCommands: AppCommands;
	readonly browserImport: BrowserImport;
	readonly secrets: SecretsWiring;
	/** An Agent handed to the Orchestrator, as its row's menu does it. */
	readonly manageAgent: HandOver["manageAgent"];
}

export function chordHost(parts: ChordHostParts): ChordHost {
	const {
		model,
		directOf,
		machines,
		operations,
		saved,
		services,
		keymap,
		keyboard,
		pushes,
		notices,
		questions,
		panes,
		pagesShown,
		browsers,
		editors,
		windowLook,
		extensionCommands,
		closeQuestions,
		recentlyClosed,
		containers,
		repositoryStatus,
		failureAnswers,
		grouping,
		orchestratorHome,
		finishedWork,
		devhubLinks,
		commandLine,
		appCommands,
		browserImport,
		secrets,
		manageAgent,
	} = parts;
	const report = (failure: unknown) => {
		notices.answerFailure(failure, KEY_PRESSED);
	};
	const ground = (): CommandGround => {
		const now = model();
		const workspaceId = now.selectedWorkspaceId();
		return {
			model: now,
			sidebar: drawnSidebar(
				now.snapshot(),
				repositoryStatus.repositoryOf,
				directOf,
			),
			repositoryOf: repositoryStatus.repositoryOf,
			directOf,
			orchestrated: (id) => services.orchestrator.directTalk.orchestrated(id),
			silent: (id) => machines.silenceOf(id).silence !== undefined,
			recentlyClosed: saved.current.recently_closed.length,
			browser:
				workspaceId === undefined ? undefined : browsers.chrome(workspaceId),
			// An Agent is a tab of its Workspace's, and the Orchestrator's row
			// its Workspace's locked one: their keys are the panes' too.
			keysInPanes: workspaceId !== undefined && !keyboard.inSidebar,
		};
	};
	const host: ChordHost = {
		...keyboard.commandActs,
		...panes.commandActs,
		...pagesShown.commandActs,
		...appCommands.commandActs,
		...secrets.commandActs,
		...containers.commandActs,
		...failureAnswers.commandActs,
		ground,
		interacted: (surface) => {
			if (isDestinationSurface(surface)) keyboard.noteInteraction();
		},
		held: (contents, input) => shellWindow().holdKey(contents, input),
		keyPressed: () => {
			shellWindow().modals.keyPressed();
		},
		surfaceOf: (contents) =>
			contents === shellDocument()
				? keyboard.surface(shellWindow().focusedRegion())
				: {
						url: contents.getURL(),
						...(browsers.isTabPage(contents)
							? { browserTab: true as const }
							: {}),
						...(settingsWindowRecordsKeys(contents)
							? { recordsKeys: true as const }
							: {}),
					},
		runPaneCommand: (name, args) => {
			panes.runFromKey(name, args);
		},
		questionStandsBefore: () => shellWindow().modals.standsBefore(),
		nothingToDo: () => {
			panes.nothingToDo();
		},
		showPage: (workspaceId, repository) => {
			pagesShown.showPage(workspaceId, repository);
		},
		"browser-take-over": ({ workspaceId }) => {
			browsers.toggleTakeOver(workspaceId);
		},
		"toggle-markdown-preview": ({ workspaceId }) => {
			pagesShown
				.showWorkspacePage(workspaceId, "editor", { focus: true })
				.then(() => {
					editors.toggleMarkdownPreview(workspaceId);
				})
				.catch((failure: unknown) => {
					notices.answerFailure(failure, `${PREVIEW_NAME}の切り替え`);
				});
		},
		"open-editor-file-in-browser": ({ workspaceId, where }) => {
			const open = (): void => {
				try {
					editors.openInBrowser(workspaceId, where);
				} catch (failure: unknown) {
					notices.answerFailure(
						failure,
						`「${BROWSER_OPENER_LABELS[where]}」`,
						{
							retry: open,
						},
					);
				}
			};
			open();
		},
		browserCommand: (workspaceId, command) =>
			browsers.command(workspaceId, command),
		findInPage: (act) => keyboard.findInPage(act),
		focusQuestion: () => keyboard.focusQuestion(),
		"toggle-agent-grant": ({ agentId, grant }) => {
			browsers.agents.toggleGrant(agentId, grant);
		},
		"reset-agent-grants": ({ agentId }) => {
			browsers.agents.resetGrants(agentId);
		},
		add_workspace: () => {
			shellWindow().modals.openModal({ kind: "workspace-picker" });
		},
		open_tab_picker: () => {
			shellWindow().modals.openModal({ kind: "tab-picker" });
		},
		"open-agent-picker": ({ workspaceId }) => {
			shellWindow().modals.openModal({ kind: "agent-picker", workspaceId });
		},
		open_issue_picker: () => {
			shellWindow().modals.openModal({ kind: "issue-assignment" });
		},
		"open-agent-actions": ({ agentId }) => {
			shellWindow().modals.openModal({ kind: "agent-actions", agentId });
		},
		"rename-agent": ({ agentId }) => {
			shellWindow().modals.openModal({ kind: "agent-rename", agentId });
		},
		intent: ({ intent }) => {
			operations.dispatchOwn(pageIntent(intent, "intent"));
		},
		"manage-agent": ({ agentId }) => {
			manageAgent(agentId);
		},
		runExtensionCommand: (command, args) => {
			extensionCommands.runBoundExtensionCommand(command, args);
		},
		reportFailure: report,
		terminalZoom: (direction) => {
			// A question that has the keyboard is what a key is for: the
			// keys go through main because main is in front of every
			// surface, and being in front of a modal and acting anyway is
			// the one thing that would make it a modal in name only.
			if (shellWindow().modals.isAsking()) return false;
			operations.dispatchOwn({ type: "terminal_zoom", direction });
			// The document zooms the regions that draw the Agent panes, and
			// only those (CSS `zoom` on the conversations and the terminals,
			// from the appearance's `terminalZoom`): `webContents.setZoomFactor`
			// would zoom the whole document.
			// The appearance projection carries the zoom too
			// (`terminalZoom`), which the model's own revision does not.
			windowLook.publishAppearance();
			return true;
		},
		dismiss_alert: () => {
			// The page that draws app-scoped notices, and nowhere else.
			// Every failure main raises goes to that one page, so there is
			// one alert to put away however it got there — and the chord has
			// to reach the page that has it rather than every page that
			// might. The Settings window's own refusal is not this: its
			// Dismiss button is ordinary DOM in a window where Tab works, so
			// it was never out of the keyboard's reach.
			notices.board.dismissNewest();
		},
		// A close typed from the keyboard is a move like every other chord
		// that goes somewhere: it ends on the row the model repairs the
		// selection to (`AppModel.repairSelection`), and the keyboard ends
		// there with it — out of the Sidebar too. It is taken out now, not
		// when the close lands: a close that asks first is answered on the
		// sheet, which puts the keys on the surface whatever it is asked
		// from, and one that does not ask would otherwise leave them on a
		// row that has gone.
		"close-agent": ({ agentId }) => {
			keyboard.placeOnSurface();
			void closeQuestions.closeAgent(agentId);
		},
		"restart-agent": ({ agentId }) => {
			void closeQuestions.restartAgent(agentId);
		},
		"close-workspace": ({ workspaceId }) => {
			keyboard.placeOnSurface();
			return closeQuestions.closeWorkspaceOrWorktree(workspaceId);
		},
		reopen_closed: () => {
			keyboard.placeOnSurface();
			return recentlyClosed.reopenClosed();
		},
		"open-container-terminal": ({ workspaceId }) => {
			void pagesShown
				.openContainerTerminal(workspaceId)
				.catch((error: unknown) => {
					containers.publishContainerFailure(error);
				});
		},
		open_recently_closed: () => recentlyClosed.openRecentlyClosed(),
		open_notification_history: () => openNotificationHistory(notices),
		clear_notification_history: () => {
			notices.board.clear();
		},
		refresh_repositories: () => {
			repositoryStatus.look();
		},
		show_chord_help: async () => {
			const now = model();
			const rows = chordHelpRows(keyboard.readOut(keymap.bindings), {
				workspace: now.selectedWorkspaceId() !== undefined,
				agent: selectedAgent(now) !== undefined,
			});
			const chosen =
				rows[await shellWindow().modals.choose({ kind: "chord-help", rows })];
			if (chosen === undefined) return;
			const answer = await runNamedCommand(host, chosen.command, chosen.args);
			if (answer?.kind === "refused") throw new Refusal(answer.reason);
		},
		preview_color_theme: () => {
			windowLook.openThemePreview();
		},
		import_from_browser: () => browserImport.importFromBrowser(),
		restart_terminals: () => {
			services.terminals.service.restart();
		},
		"group-agent": ({ agentId }) => grouping.choose(agentId),
		"toggle-direct-talk": ({ agentId }) => {
			try {
				const orchestrator = services.orchestrator;
				orchestrator.directTalk.setDirectTalk(
					agentId,
					!orchestrator.directTalk.isDirectTalk(agentId),
				);
			} catch (error: unknown) {
				report(error);
			}
		},
		orchestrator_start: () => orchestratorHome.startAsSet(),
		orchestrator_recheck: () => {
			try {
				services.orchestrator.escalations.recheck();
			} catch (error: unknown) {
				report(error);
			}
		},
		"delete-task": ({ taskId, worktree }) =>
			finishedWork.deleteTask(taskId, worktree),
		"orchestrator-mode": ({ mode }) => {
			services.orchestrator.modes.setMode(mode);
		},
		focus_status_bar: () => {
			pushes.tell(WINDOW_CALLS.onFocusStatusBar, undefined);
		},
		resume_picker: () => {
			pushes.tell(WINDOW_CALLS.onResumePicker, undefined);
		},
		orchestrator_mode: () => {
			const act = questions.act();
			return questions
				.pick({
					act,
					title: ORCHESTRATOR_NAME,
					question: "Orchestrator のモードは？",
					rows: ORCHESTRATOR_MODES.map((one) => ({
						word: one.mode,
						label: one.label,
						english: `${one.label} mode`,
						detail: one.hint,
					})),
				})
				.then((mode) => {
					if (mode !== undefined) services.orchestrator.modes.setMode(mode);
				});
		},
		"orchestrator-restart": ({ clean }) => orchestratorHome.restart(clean),
		// The screen first (a deliberate move, as the row's click is),
		// then the composer on it.
		orchestrator_request: () => {
			return operations.dispatch(goTo({ kind: "orchestrator" })).then(() => {
				pushes.tell(ORCHESTRATOR_CALLS.onOpenOrchestratorRequest, undefined);
			});
		},
		// The same way: the screen, then the memory editor on it.
		orchestrator_memory: () => {
			return operations.dispatch(goTo({ kind: "orchestrator" })).then(() => {
				pushes.tell(ORCHESTRATOR_CALLS.onOpenOrchestratorMemory, undefined);
			});
		},
		"copy-link": ({ link, markdown }) =>
			devhubLinks.copyDevhubLink(link, markdown),
		open_command_line: () => {
			commandLine.open();
		},
	};
	return host;
}
