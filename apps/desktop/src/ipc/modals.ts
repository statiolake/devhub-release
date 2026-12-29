/**
 * What DevHub stops to show or ask: each kind of modal with what it draws,
 * and the call that puts one on screen. What is open, and what it is answered
 * with, is `picker.ts`'s.
 */

import type { PendingId } from "../model/conversation.js";
import type { ConfirmationId } from "../model/intents.js";
import type { AgentId, WorkspaceId } from "../model/ids.js";
import type { ClosingFolder } from "../model/worktrees.js";
import type { ChordHelpRow } from "../model/chordHelp.js";
import type { CookieSiteRow, PasswordsKeptOut } from "../model/cookieSites.js";
import { DIAGNOSTIC_CODES } from "../model/close.js";
import type {
	NotificationHistoryEntry,
	HistoryPress,
} from "../model/notificationHistory.js";
import type {
	CloseResourceWire,
	ConfirmationPurposeWire,
	UnsavedEditorsWire,
} from "./appShell.js";
import { call, family } from "./calls.js";
import type { QuickPickRequestWire } from "./quickPick.js";
import type { TrustReviewWire } from "./trust.js";
import {
	agent,
	count,
	kindsOf,
	listOf,
	oneOf,
	optional,
	record,
	takes,
	text,
	whole,
	workspace,
	confirmation,
} from "./takes.js";
import type { VoiceConsentWire } from "./voice.js";

/** One row of Theme: Preview…: a theme that can be worn. */
export interface ThemePreviewRowWire {
	/** What the settings name it by — what is previewed and chosen. */
	readonly name: string;
	readonly label: string;
	/** `Dark · VS Code`, `Light · DevHub library · publisher.name`. */
	readonly detail: string;
}

/** One row of the Recently Closed picker: what it was, and when it closed. */
export interface RecentlyClosedRowWire {
	/** `Workspace ~/src/app`, `Agent “Reviewer” in ~/src/app`. */
	readonly title: string;
	/** What came with it, and how long ago: `2 Agents · closed 5 min ago`. */
	readonly detail: string;
}

/**
 * Whether an open modal is a popover — drawn beside what it points at, over
 * a layer that is not dimmed — rather than a sheet over a dimmed window. A
 * click outside it closes it as one outside a sheet does.
 */
export function isPopover(request: ModalRequest): boolean {
	return request.kind === "notification-history" && request.atBell === true;
}

export type ModalRequest =
	| { readonly kind: "workspace-picker" }
	| { readonly kind: "agent-picker"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "issue-assignment" }
	| { readonly kind: "agent-rename"; readonly agentId: AgentId }
	/**
	 * Which of an Agent's configured actions to send it.
	 *
	 * `Cmd+Q Shift+A`'s chooser: every enabled action under every trigger. What happens after
	 * the choice is not this sheet's business: it runs the same
	 * `runAgentAction`, so the wording still goes through the review the action
	 * asks for.
	 */
	| { readonly kind: "agent-actions"; readonly agentId: AgentId }
	/**
	 * Every workspace and Agent, as a list to choose from.
	 *
	 * `Cmd+Q G`. Stepping (`Cmd+N`, `{`, `Shift+N`) is for the neighbour; this
	 * is for the one you can name. It is the ordinary picker, so `Return`
	 * activates and `Command-Shift-Return` mounts an Agent beside its workbench — the
	 * same two gestures, meaning the same two things, as in the workspace
	 * picker.
	 */
	| { readonly kind: "tab-picker" }
	/**
	 * Closing a worktree that has something in it to lose.
	 *
	 * Three answers, because there really are three, and a two-button dialog
	 * would have had to pick two of them: keep the folder and just close the
	 * workspace, delete it anyway, or do nothing. Cancel is the default, which
	 * is the rule for every question whose other answers destroy something.
	 *
	 * A *clean* worktree never gets here — it is removed without asking — so the
	 * question is only ever put in front of somebody when the answer is not
	 * obvious.
	 */
	| ({
			readonly kind: "worktree-close";
			readonly workspaceId: WorkspaceId;
			/** What the row calls it, so the question names what it is about. */
			readonly label: string;
	  } & Pick<ClosingFolder, "root"> &
			Partial<ClosingFolder>)
	| { readonly kind: "chord-help"; readonly rows: readonly ChordHelpRow[] }
	/**
	 * A page's question in the quick pick (`QuickPickRequestWire`). Closes
	 * with the row's index (rows) or the text (an input) as its response;
	 * Escape answers -1.
	 */
	| ({ readonly kind: "quick-pick" } & QuickPickRequestWire)
	/**
	 * Turning voice input on from the microphone, where that downloads its
	 * model: what is downloaded, from where, to where, and that it runs on
	 * the Mac afterwards. Closes with 0 for ダウンロード; anything else,
	 * Escape included, is キャンセル and leaves voice input off.
	 */
	| { readonly kind: "voice-consent"; readonly consent: VoiceConsentWire }
	/**
	 * What `Cmd+Q Shift+T` would reopen, newest first, as a list to choose
	 * from. Closes with the chosen row's index; main
	 * reopens that entry (`model/recentlyClosed.ts`).
	 */
	| {
			readonly kind: "recently-closed";
			readonly rows: readonly RecentlyClosedRowWire[];
	  }
	/**
	 * The notification history: the toasts this run, newest first. Closes
	 * with the chosen row's index; the `toasts` page does what that toast
	 * offered, if it still can.
	 *
	 * `atBell`: the history is a popover pointing at the title bar's bell,
	 * whether the bell or the chord opened it, and the layer is not dimmed
	 * under it. Without it — the window was made with no title bar, so there
	 * is no bell — it is a sheet like every other list.
	 */
	| {
			readonly kind: "notification-history";
			readonly rows: readonly NotificationHistoryEntry[];
			/**
			 * A popover pointing at the title bar's bell, where the document
			 * draws it; absent while there is no bar: a sheet.
			 */
			readonly atBell?: true;
			/**
			 * A button that was just pressed and left its entry as it was
			 * (詳細をコピー): the history is shown again with it saying so.
			 */
			readonly confirmed?: HistoryPress;
	  }
	/**
	 * Theme: Preview… — every theme that can be worn. The row under the
	 * cursor is worn while it is there (`previewColorTheme`); choosing one
	 * keeps it for the session, closing with its index; Escape puts back what
	 * was worn before. Nothing is written to the settings.
	 */
	| {
			readonly kind: "theme-preview";
			readonly rows: readonly ThemePreviewRowWire[];
			/** The row of the theme worn when it opened. */
			readonly current: number;
	  }
	| {
			/**
			 * The wording DevHub is about to say, before it says it.
			 *
			 * The agent is already starting behind this sheet — that is the point
			 * of it being a modal and not a step in the flow's picker chain: the
			 * two waits run at once, and whichever finishes second is the one that
			 * decides when the text goes.
			 */
			readonly kind: "injection-review";
			readonly agentId: AgentId;
			/** The words this sheet is reviewing, in `main/agent/conversation/heldRecord.ts`. */
			readonly injectionId: PendingId;
			/** What the action's name is, so the sheet says what is being sent. */
			readonly actionName: string;
			/** The template, rendered. The starting contents of the field. */
			readonly text: string;
	  }
	/**
	 * Everything waiting for the person's trust, on one sheet of checkboxes
	 * (`main/shell/trustSheet.ts`). Main redraws it as more joins; the page
	 * answers with `answerTrust`, Cancel too.
	 */
	| { readonly kind: "trust-review"; readonly review: TrustReviewWire }
	/**
	 * Which sites' cookies and which sites' saved passwords to import from
	 * the person's Chrome or Edge (`main/browser/cookieImport.ts`): the
	 * stores' sites, how many cookies and passwords each has to bring in, and
	 * which of DevHub's logins have another password, never a value. The page
	 * answers with `answerCookieImport`; any other close imports nothing.
	 */
	| {
			readonly kind: "cookie-import";
			readonly importId: string;
			/** The browser and profile read: `Google Chrome（仕事）`. */
			readonly source: string;
			readonly sites: readonly CookieSiteRow[];
			/** How many saved passwords DevHub has already, the same: not among them. */
			readonly same: number;
			/** The saved passwords, where none can be brought in: not among them. */
			readonly keptOut: PasswordsKeptOut | undefined;
	  }
	| {
			readonly kind: "close-confirmation";
			readonly confirmationId: ConfirmationId;
			/**
			 * What is being asked, subject included.
			 *
			 * There used to be an `agentId` beside it, and the page recovered the
			 * identity by sniffing the request it had sent — which cannot work
			 * for a confirmation main raised on its own. The purpose says what it
			 * is about. See `ConfirmationPurposeWire`.
			 */
			readonly purpose: ConfirmationPurposeWire;
	  };

/**
 * A modal DevHub is showing.
 *
 * Every one of them is drawn in the window's document, over every region
 * and every browser's page (`--z-sheet`, `tokens.css`).
 *
 * The set lives in main (`main/shell/modals.ts`) because the pages and main
 * itself open modals, and the answer has to come back to whichever asked.
 */
export interface OpenModal {
	readonly id: string;
	readonly request: ModalRequest;
	/**
	 * It came up by itself and the keys are not its yet (`model/quiet.ts`):
	 *
	 * - `stay`: they are what they were, and it takes the focus from nothing.
	 * - `dropped`: main lets none through. The focus is its as it is drawn: it
	 *   cannot stay where it was, and left in a browser page's pane it would
	 *   give the page the keys again, under the sheet.
	 */
	readonly waits?: "stay" | "dropped";
	/**
	 * How many times it answered where it stands: asked again, or a key of
	 * DevHub's was pressed that does nothing behind it. As it grows it moves
	 * once (`motion.tsx`, `nudge`), as a notice does (`NoticeWire.again`).
	 */
	readonly again?: number;
}

/**
 * What makes two modals one place on screen: the later takes the earlier's
 * place, in the window (`main/shell/modals.ts`) and on the phone's page
 * (`web/phoneModals.ts`) alike. There is one of a kind, but for those named
 * here.
 */
export function modalPlace({ id, request }: OpenModal): string {
	switch (request.kind) {
		case "agent-picker":
			return `${request.kind}:${request.workspaceId}`;
		case "agent-rename":
			return `${request.kind}:${request.agentId}`;
		// One per message, not per Agent: two messages queued for one Agent
		// are two different sentences to agree to, and answering the second by
		// throwing the first away would send whichever survived without anybody
		// having read it.
		case "injection-review":
			return `${request.kind}:${request.injectionId}`;
		// Each has its own asker waiting: one that took another's place would
		// answer it for the person, who never saw it go.
		case "quick-pick":
			return `${request.kind}:${id}`;
		default:
			return request.kind;
	}
}

/**
 * The modals a page puts up: the pickers and sheets that ask only who they are
 * of, and the question a close it asked for was answered with. Every other
 * has something of main's to draw, and is main's own to put up.
 */
export type PageModal = Extract<
	ModalRequest,
	{
		readonly kind:
			| "workspace-picker"
			| "agent-picker"
			| "issue-assignment"
			| "agent-rename"
			| "agent-actions"
			| "tab-picker"
			| "close-confirmation";
	}
>;

/**
 * The questions a phone answers for itself (`docs/web-ui.md`, "Sheets"): what
 * a close, a restart or a reviewed message it asked for has to ask. Trust, an
 * import of cookies and voice input's download are asked at the desktop only.
 */
export type PhoneAsk = Extract<
	ModalRequest,
	{
		readonly kind: "worktree-close" | "close-confirmation" | "injection-review";
	}
>;

export function isPhoneAsk(request: ModalRequest): request is PhoneAsk {
	return (
		request.kind === "worktree-close" ||
		request.kind === "close-confirmation" ||
		request.kind === "injection-review"
	);
}

const unknown = {
	diagnostic: oneOf(...DIAGNOSTIC_CODES),
	reason: optional(record({ message: text, shown: text })),
};
const closeResource = kindsOf<CloseResourceWire, "kind">("kind", {
	clean: {},
	busy: { count, each: optional(listOf(text)) },
	unknown,
});
const pageModal = kindsOf<PageModal, "kind">("kind", {
	"workspace-picker": {},
	"agent-picker": { workspaceId: workspace },
	"issue-assignment": {},
	"agent-rename": { agentId: agent },
	"agent-actions": { agentId: agent },
	"tab-picker": {},
	"close-confirmation": {
		confirmationId: confirmation,
		purpose: kindsOf<ConfirmationPurposeWire, "kind">("kind", {
			workspace_close: {
				inspection: record({
					workspaceId: workspace,
					workspaceLabel: text,
					agents: closeResource,
					terminalProcesses: closeResource,
					unsavedEditors: kindsOf<UnsavedEditorsWire, "kind">("kind", {
						clean: {},
						unsaved: { tabs: listOf(text) },
						unknown,
					}),
					looseCommits: closeResource,
					idle: record({ agents: whole, terminals: whole }),
				}),
				worktree: oneOf("keep", "remove", "remove-anyway"),
			},
			agent_close: { agentId: agent },
			agent_restart: { agentId: agent },
		}),
	},
});

export const MODAL_CALLS = family("modals", {
	/**
	 * Put a modal on screen. Resolves to the id that closes it again.
	 *
	 * A page never draws a modal itself: main owns the set that is open, and
	 * the `picker` view draws it. That is what makes stacking a fact about the
	 * window rather than something each page has to reconstruct.
	 */
	openModal: call<(request: PageModal) => string>({
		heard: takes(["request", pageModal]),
	}),
});
