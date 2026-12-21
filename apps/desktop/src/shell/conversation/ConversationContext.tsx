/**
 * What a drawn conversation can ask of the page it is on.
 *
 * The surface draws a Transcript and nothing else, so everything it does
 * besides drawing — put text on the clipboard, open a link, say something to
 * the Agent, answer it, stop it, change its settings — is a call it makes
 * through here, already bound to its one Agent. The Agents page supplies the
 * bridge-backed calls; a test supplies its own and watches them.
 *
 * Every call resolves when it has been done and rejects when it has not.
 * Nothing here returns what the Agent does about it: that arrives, like
 * everything else the Agent says, as the Transcript.
 *
 * `reportFailure` is the page's root. A call that fails is handed there and
 * nowhere else: the surface has no failure display of its own, so a copy that
 * did not happen is reported the way every other failure on the page is.
 */

import type { CliDefaults, CliSetting } from "../../model/cliDefaults";
import type { AgentProfileChoice } from "../../model/profileChoices";
import { createContext, useContext } from "react";
import type {
  ContextMenuRequestWire,
  RichClipboardWire,
  SlideImagesRequestWire,
  SlidesPdfRequestWire,
} from "../../ipc/contract";
import type { EmbedFileWire, FileRange } from "../../ipc/conversation";
import type { VoiceApi } from "../../ipc/voice";
import type { BrowserOpener } from "../../model/fileOpeners";
import type { GoalRequest } from "../../model/goal";
import type { OpenFileIn } from "./linkMenu";
import type {
  EntryId,
  ImageRef,
  PendingId,
  RequestAnswer,
  RequestId,
  RewindOutcome,
  UserEntry,
} from "../../model/conversation";

/** The three settings a session offers choices for, as `SessionFacts` names them. */
export type SettingName = "model" | "effort" | "mode";

export interface ConversationActions {
  readonly writeClipboard: (text: string) => Promise<void>;
  /** Put a PNG on the clipboard, through main: a diagram's "Copy image". */
  readonly writeClipboardImage: (png: Uint8Array) => Promise<void>;
  /** Text with its HTML rendering beside it: a Markdown preview's copy. */
  readonly writeClipboardRich: (content: RichClipboardWire) => Promise<void>;
  /** Ask where, and print a Marp deck there as a PDF (`saveSlidesPdf`). */
  readonly saveSlidesPdf: (
    request: SlidesPdfRequestWire,
  ) => Promise<string | undefined>;
  /** Ask where, and write slides there as PNGs (`saveSlideImages`). */
  readonly saveSlideImages: (
    request: SlideImagesRequestWire,
  ) => Promise<readonly string[]>;
  /**
   * Put a native context menu up at `at` (this page's coordinates) and
   * resolve to the id chosen, or `undefined`: a right-click on a diagram.
   */
  readonly showContextMenu: (
    request: ContextMenuRequestWire,
  ) => Promise<string | undefined>;
  /** `where` as `bridge.openLink`: none is 内蔵ブラウザで開く (a click). */
  readonly openLink: (url: string, where?: BrowserOpener) => Promise<void>;
  /**
   * A link's menu's Copy Link or Copy Path (`linkMenu.ts`): `text` on the
   * clipboard, through main, which says so in a short notice.
   */
  readonly copyText: (text: string) => Promise<void>;
  /**
   * Say something to the Agent as the person: written at once when it is
   * idle, else held as a pending message (`Transcript.pending`).
   */
  readonly send: (text: string, images: readonly ImageRef[]) => Promise<void>;
  /**
   * The person opened a held message to change it: main holds it, unwritten,
   * until `editPending` saves the change or `stopEditingPending` gives it up.
   */
  readonly startEditingPending: (pending: PendingId) => Promise<void>;
  readonly editPending: (pending: PendingId, text: string) => Promise<void>;
  readonly stopEditingPending: (pending: PendingId) => Promise<void>;
  readonly removePending: (pending: PendingId) => Promise<void>;
  /** Write a held message now: a running turn takes it in as it goes. */
  readonly sendPendingNow: (pending: PendingId) => Promise<void>;
  /** Say something to a subagent whose `spawns.takesMessages` is true, named by its call. */
  readonly instruct: (subagent: EntryId, text: string) => Promise<void>;
  /**
   * Take the conversation back to before `message`. `refused` when the CLI
   * would not: the conversation says why, and nothing was dropped.
   */
  readonly rewind: (message: EntryId) => Promise<RewindOutcome>;
  /**
   * Nothing is to be written after the usage limit the Agent stopped at
   * (`Transcript.limitResume`'s Cancel), or why that failed has been read.
   */
  readonly cancelLimitResume: () => Promise<void>;
  /** Stop the turn that is running. */
  readonly interrupt: () => Promise<void>;
  /**
   * Stop one of the background tasks, by its `RunningTask.id`, whose
   * `stoppable` is true. It leaves the list when the CLI says it has ended.
   */
  readonly stopTask: (task: string) => Promise<void>;
  /**
   * Ask the Agent's CLI to set, pause, resume or clear its goal, at once
   * (`model/goal.ts`). The goal as the CLI then holds it arrives as
   * `Transcript.goal`.
   */
  readonly goal: (request: GoalRequest) => Promise<void>;
  /**
   * Move what the turn waits on to the background, one of
   * `Transcript.foregroundTasks`' calls or, with none named, all of it.
   */
  readonly runInBackground: (call: EntryId | undefined) => Promise<void>;
  readonly answer: (request: RequestId, answer: RequestAnswer) => Promise<void>;
  /** Pick one of `SessionFacts[setting].choices` by its id. */
  readonly setSetting: (setting: SettingName, id: string) => Promise<void>;
  /**
   * The model and effort a new session of the Agent's profile starts on,
   * and who says each. `undefined` for a CLI DevHub names neither for.
   */
  readonly cliDefaults: () => Promise<CliDefaults | undefined>;
  /**
   * Make `value` the CLI's default `setting` for new sessions, in DevHub's
   * `settings.toml` (`[agents.<cli>]`). This session is not changed.
   */
  readonly setCliDefault: (setting: CliSetting, value: string) => Promise<void>;
  /**
   * The profiles this Agent can be switched to: its CLI's, with what each
   * is for and what its plan has left as last read. Empty where there is no
   * switch (an ended conversation, a float).
   */
  readonly profileChoices: () => Promise<readonly AgentProfileChoice[]>;
  /**
   * Switch to another profile of its CLI: the CLI started again on this
   * session from it, the conversation and the pane kept, asked about first
   * on the confirmation sheet when the Agent is not idle.
   */
  readonly switchProfile: (profileId: string) => Promise<void>;
  /** Open the picker of earlier sessions this Agent can go on with (`/resume`). */
  readonly openResume: () => void;
  /** Open the MCP panel: the Agent's MCP servers and what can be done about each (`/mcp`). */
  readonly openMcp: () => void;
  /**
   * Stop the Agent's CLI and start it again on its session (`/restart`),
   * asked about first on the confirmation sheet when the Agent is not idle.
   */
  readonly restart: () => Promise<void>;
  /**
   * The unsent draft is now `text` (empty: none): what the composer holds,
   * with any waiting message's words being changed ahead of it. Main keeps
   * the last one across a restart and hands it back on the next attach.
   */
  readonly saveDraft: (text: string) => Promise<void>;
  /**
   * Which of `paths` (absolute, `~/…`, or relative to `cwd`) name a file on
   * the Agent's machine: each its absolute path, or `null`. See `pathLinks.tsx`.
   */
  readonly resolvePaths: (
    cwd: string | undefined,
    paths: readonly string[],
  ) => Promise<readonly (string | null)[]>;
  /**
   * The bytes of a file an answer embeds (an absolute path `resolvePaths`
   * answered), or `null` when it is gone. See `FileEmbed.tsx`.
   */
  readonly readEmbedFile: (path: string) => Promise<EmbedFileWire | null>;
  /** What changes when that file does, or `null` when it is gone. */
  readonly embedSignature: (path: string) => Promise<string | null>;
  /**
   * Open a file on the Agent's machine in the editor — the open Workspace's
   * that contains it, else the Agent's own — at `range`.
   */
  readonly openFile: (
    path: string,
    range: FileRange | undefined,
  ) => Promise<void>;
  /**
   * The same file opened over the conversation's own pane, to glance at
   * (Alt+click): closing it shows the conversation again. Absent where the
   * conversation is not in a pane.
   */
  readonly glanceFile?: (
    path: string,
    range: FileRange | undefined,
  ) => Promise<void>;
  /**
   * A web page opened over the conversation's own pane, in a browser view,
   * to glance at (Alt+click). Absent where the conversation is not in a pane.
   */
  readonly glanceLink?: (url: string) => Promise<void>;
  /**
   * Open an HTML file it links in DevHub's built-in browser or the system
   * browser (`model/fileOpeners.ts`): given only where the conversation's
   * files are on this Mac, so a file link offers the browsers only there.
   */
  readonly openFileIn?: OpenFileIn;
  readonly reportFailure: (error: unknown) => void;
  /**
   * Dictation (`dictation.ts`): the microphone permission and the bundled
   * recogniser. Absent where there is neither — a test that does not ask for
   * it — and the composer then draws no microphone.
   */
  readonly voice?: VoiceApi;
}

const ConversationContext = createContext<ConversationActions | undefined>(
  undefined,
);

export const ConversationActionsProvider = ConversationContext.Provider;

export function useConversationActions(): ConversationActions {
  const actions = useContext(ConversationContext);
  if (!actions) {
    throw new Error(
      "a conversation entry was drawn outside a ConversationSurface",
    );
  }
  return actions;
}

/**
 * Put the keyboard in this surface's composer: where Esc from a request card
 * goes, and where the surface puts it when it is shown.
 */
const FocusComposerContext = createContext<(() => void) | undefined>(undefined);

export const FocusComposerProvider = FocusComposerContext.Provider;

export function useFocusComposer(): () => void {
  const focus = useContext(FocusComposerContext);
  if (!focus) {
    throw new Error("a request card was drawn outside a ConversationSurface");
  }
  return focus;
}

/**
 * The keyboard going from an answered request card to the next one: the
 * card that held it, once its request is gone, hands it to another card of
 * the surface, or — when none is drawn yet, as the Agent asks its next
 * question only after the answer lets it go on — to the next card drawn,
 * provided nothing else took the keyboard meanwhile (`RequestCard.tsx`).
 */
export interface RequestHandover {
  /** The surface's root, where its cards are found. */
  readonly surface: () => HTMLElement | null;
  /** A card let go of the keyboard and none was there to take it. */
  pending: boolean;
}

const RequestHandoverContext = createContext<RequestHandover | undefined>(
  undefined,
);

export const RequestHandoverProvider = RequestHandoverContext.Provider;

export function useRequestHandover(): RequestHandover {
  const handover = useContext(RequestHandoverContext);
  if (!handover) {
    throw new Error("a request card was drawn outside a ConversationSurface");
  }
  return handover;
}

/**
 * Rewinding to before one of the person's messages: which messages can be
 * rewound to now (`rewindTargets`), and how to do it. A rewind that is done
 * puts the message's words back in the composer.
 */
export interface RewindMessage {
  readonly targets: ReadonlySet<EntryId>;
  readonly rewind: (entry: UserEntry) => Promise<void>;
}

const RewindMessageContext = createContext<RewindMessage | undefined>(
  undefined,
);

export const RewindMessageProvider = RewindMessageContext.Provider;

export function useRewindMessage(): RewindMessage {
  const rewind = useContext(RewindMessageContext);
  if (!rewind) {
    throw new Error("a user message was drawn outside a ConversationSurface");
  }
  return rewind;
}

/**
 * The directory the Agent works in, as its session says, when it has said:
 * a path inside it is drawn relative to it.
 */
const AgentCwdContext = createContext<string | undefined>(undefined);

export const AgentCwdProvider = AgentCwdContext.Provider;

export function useAgentCwd(): string | undefined {
  return useContext(AgentCwdContext);
}
