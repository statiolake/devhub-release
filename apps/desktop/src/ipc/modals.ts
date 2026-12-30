/**
 * What DevHub stops to show or ask: each kind of modal with what it draws,
 * and the call that puts one on screen. What is open, and what it is answered
 * with, is `picker.ts`'s.
 */

import type { PendingId } from "../model/conversation.js";
import type { AgentId, ConfirmationId, WorkspaceId } from "../model/ids.js";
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
import { isOneOf } from "../model/oneOf.js";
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
import type { DetailedRow } from "../model/pickRow.js";
import type { VoiceConsentWire } from "./voice.js";

export type ModalRequest =
	| { readonly kind: "workspace-picker" }
	| { readonly kind: "agent-picker"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "issue-assignment" }
	| { readonly kind: "agent-rename"; readonly agentId: AgentId }
	/** `send_agent_action`'s chooser. */
	| { readonly kind: "agent-actions"; readonly agentId: AgentId }
	/** `open_tab_picker`'s. */
	| { readonly kind: "tab-picker" }
	| ({
			readonly kind: "worktree-close";
			readonly workspaceId: WorkspaceId;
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
	 * Turning voice input on from the microphone, where that downloads its model
	 * (`VoiceConsentPicker`). Closes with 0 for ダウンロード; anything else,
	 * Escape included, is キャンセル and leaves voice input off.
	 */
	| { readonly kind: "voice-consent"; readonly consent: VoiceConsentWire }
	/**
	 * What `reopen_closed` would reopen, newest first, as a list to choose
	 * from. Closes with the chosen row's index; main
	 * reopens that entry (`model/recentlyClosed.ts`).
	 */
	| {
			readonly kind: "recently-closed";
			readonly rows: readonly DetailedRow[];
	  }
	/**
	 * The notification history (`model/notificationHistory.ts`). Closes with the
	 * button pressed (`historyPress`), which main carries out.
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
	 * Theme: Preview… (`previewColorTheme`): every theme that can be worn. Closes
	 * with the index of the one chosen, kept for the session; Escape puts back
	 * what was worn before.
	 */
	| {
			readonly kind: "theme-preview";
			readonly rows: readonly DetailedRow[];
			/** The row of the theme worn when it opened. */
			readonly current: number;
	  }
	| {
			readonly kind: "injection-review";
			readonly agentId: AgentId;
			readonly injectionId: PendingId;
			readonly actionName: string;
			/** The template, rendered. The starting contents of the field. */
			readonly text: string;
	  }
	/**
	 * Everything waiting for the person's trust, on one sheet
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
			 * A confirmation main raised on its own has no request of the page's to tell
			 * what it is about by.
			 */
			readonly purpose: ConfirmationPurposeWire;
	  };

export type ModalShows<K extends ModalRequest["kind"]> = Omit<
	Extract<ModalRequest, { readonly kind: K }>,
	"kind"
>;

/**
 * Drawn in the window's document, over every region and every browser's page
 * (`--z-sheet`, `tokens.css`). The set that is open lives in main
 * (`main/shell/modals.ts` says why).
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
	 * DevHub's was pressed that does nothing behind it (`motion.tsx`, `useNudge`).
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
 * The questions a phone answers for itself (`docs/web-ui.md`, "Sheets";
 * `main/shell/phoneAsks.ts`). Trust, an import of cookies and voice input's
 * download are asked at the desktop only.
 */
export type PhoneAsk = Extract<
	ModalRequest,
	{ readonly kind: (typeof PHONE_ASKS)[number] }
>;

const PHONE_ASKS = [
	"worktree-close",
	"close-confirmation",
	"injection-review",
] as const;

export function isPhoneAsk(request: ModalRequest): request is PhoneAsk {
	return isOneOf(PHONE_ASKS, request.kind);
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
				failed: optional(text),
			},
			agent_close: { agentId: agent, failed: optional(text) },
			agent_restart: { agentId: agent },
		}),
	},
});

export const MODAL_CALLS = family("modals", {
	/** Resolves to the id that closes it again. */
	openModal: call<(request: PageModal) => string>({
		heard: takes(["request", pageModal]),
	}),
});
