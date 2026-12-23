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

import { createContext, useContext } from "react";
import type { ContextMenu } from "../../ipc/contextMenu";
import type { CopyMaking, RichClipboard } from "../../ipc/clipboard";
import type { SlideImages, SlidesPdf } from "../../ipc/slides";
import type { FileRange } from "../../ipc/conversation";
import type { VoiceApi } from "../../ipc/voice";
import type { DraftLeft, DraftPart } from "../../model/draft";
import type { PicturePlace } from "../draftPictures";
import type { BrowserOpener } from "../../model/fileOpeners";
import type { GoalRequest } from "../../model/goal";
import type { AgentAsks } from "./agentAsks";
import type { OpenFileIn } from "./linkMenu";
import type { EntryId, SentImage, UserEntry } from "../../model/conversation";

/** Of a surface with no composer. */
export const NO_PICTURES: PicturePlace = {
  get: () => Promise.resolve([]),
  add: () => Promise.resolve(null),
  drop: () => Promise.resolve(),
  heard: () => () => undefined,
};

export interface ConversationActions extends AgentAsks {
  readonly writeClipboard: (text: string) => Promise<void>;
  /**
   * Put a PNG on the clipboard, through main: a diagram's "Copy image". Called
   * at the press, with the picture still being drawn, as are the two below
   * with what they wait for (`CopyMaking`).
   */
  readonly writeClipboardImage: (png: CopyMaking<Uint8Array>) => Promise<void>;
  /**
   * Text with its HTML rendering beside it: a Markdown preview's copy, and one
   * of a part of the conversation still being drawn (`copyAcross.ts`).
   */
  readonly writeClipboardRich: (
    content: CopyMaking<RichClipboard>,
  ) => Promise<void>;
  /** Ask where, and print a Marp deck there as a PDF (`saveSlidesPdf`). */
  readonly saveSlidesPdf: (request: SlidesPdf) => Promise<string | undefined>;
  /** Ask where, and write slides there as PNGs (`saveSlideImages`). */
  readonly saveSlideImages: (
    request: SlideImages,
  ) => Promise<readonly string[]>;
  /**
   * Put a native context menu up at `at` (this page's coordinates) and
   * resolve to the id chosen, or `undefined`: a right-click on a diagram.
   */
  readonly showContextMenu: (
    request: ContextMenu,
  ) => Promise<string | undefined>;
  /** `where` as `bridge.openLink`: none is 内蔵ブラウザで開く (a click). */
  readonly openLink: (url: string, where?: BrowserOpener) => Promise<void>;
  /**
   * A link's menu's Copy Link or Copy Path (`linkMenu.ts`): `text` on the
   * clipboard, through main, which says so in a short notice.
   */
  readonly copyText: (text: CopyMaking<string>) => Promise<void>;
  /**
   * Say something to the Agent as the person. The message is in the
   * conversation from this call on, on its way or waiting
   * (`Transcript.pending`), and whatever becomes of it is said there.
   * Resolves once DevHub holds it on disk. Rejects when it could not be held:
   * it is in the conversation no more, and its words are the caller's again.
   * `left` is what its field's draft is without it.
   */
  readonly send: (
    text: string,
    images: readonly SentImage[],
    left: DraftLeft,
  ) => Promise<void>;
  /**
   * Ask the Agent's CLI to set, pause, resume or clear its goal, at once
   * (`model/goal.ts`). One typed is in the conversation as its `/goal` line,
   * being sent, until the CLI is asked; a button's is not. The goal as the CLI
   * then holds it arrives as `Transcript.goal`.
   */
  readonly goal: (
    request: GoalRequest,
    how: "typed" | "pressed",
  ) => Promise<void>;
  /**
   * Which settings DevHub runs on (`AppSnapshotWire.settingsRevision`): what
   * follows from them (`cliDefaults`, `profileChoices`) is asked again when it
   * moves. Absent where nothing of theirs is asked.
   */
  readonly settingsRevision?: string | undefined;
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
   *
   * With `part`, it is what is written in that field of the conversation
   * instead, which main gives back when asked (`keptDraft`).
   */
  readonly saveDraft: (words: string, part?: DraftPart) => Promise<unknown>;
  /**
   * `words` were typed into `field` before what main has came: kept after it.
   * Answers what they come after (`DRAFT_CALLS.beginDraft`).
   */
  readonly beginDraft: (
    field: string,
    words: string,
    part?: DraftPart,
  ) => Promise<string>;
  /** Which draft `part`'s is in the page's book (`draftBook.ts`). */
  readonly draftKey: (part?: DraftPart) => string;
  /** What main has of what was written in `part` and not sent; empty: nothing. */
  readonly keptDraft: (part: DraftPart) => Promise<string>;
  /** Where the composer's pictures are kept with its words. */
  readonly draftPictures: PicturePlace;
  /** Hear the draft's words as they are gone on with on a phone; answers the unlistening. */
  readonly onDraftElsewhere: (
    listener: (words: string) => void,
    part?: DraftPart,
  ) => () => void;
  /**
   * Why no file it embeds can be read any more: said in place of each that
   * is not drawn. Absent while they can be.
   */
  readonly filesGone?: string;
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
 * Whether this page may ask for an Agent's goal and loop to be paused,
 * resumed or ended: the window's may, a phone's may not (`docs/web-ui.md`,
 * "What a phone may do"), and then their panels draw no button.
 */
const StandingRequestsContext = createContext(true);

export const StandingRequestsProvider = StandingRequestsContext.Provider;

export function useStandingRequests(): boolean {
  return useContext(StandingRequestsContext);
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
 * question only after the answer lets it go on — to the composer, so that
 * what is typed is never typed into nothing, and on from there to the next
 * card drawn, provided the person did nothing with the keyboard meanwhile
 * (`RequestCard.tsx`). A card answered with the pointer hands it to no card
 * (`write`): the person is not answering from the keyboard, so what they type
 * next is a message.
 */
export interface RequestHandover {
  /** The surface's root, where its cards are found. */
  readonly surface: () => HTMLElement | null;
  /** A card lets go of the keyboard and no other is there to take it. */
  readonly letGo: () => void;
  /**
   * Whether the card drawn now is the one the keyboard was let go for: it is
   * still where `letGo` left it, untouched. Asked once: whatever the answer,
   * the handover is over.
   */
  readonly take: () => boolean;
  /**
   * The keyboard to the composer, unless its focus brings up an on-screen
   * keyboard: whether the composer has it.
   */
  readonly write: () => boolean;
  /** The composer's keys are its own again, wherever the focus is. */
  readonly release: () => void;
  /** Whether `card` has the keyboard (`cardHold.ts`). */
  readonly has: (card: Element) => boolean;
  /** What was last done here was done with the pointer, not with a key. */
  readonly pointed: () => boolean;
  /** The person just arrived at this conversation and its card: no key of theirs is an answer yet (`requestKeys.ts`). */
  readonly early: () => boolean;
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
 * Copying an answer: the pieces a turn's answer ends with (`turnAnswers`),
 * which have the button, and the whole answer's Markdown as it is now.
 */
export interface AnswerCopying {
  readonly ends: ReadonlySet<EntryId>;
  readonly source: (end: EntryId) => string;
}

/** An answer drawn outside a conversation is copied by selecting it. */
const AnswerCopiesContext = createContext<AnswerCopying>({
  ends: new Set(),
  source: () => "",
});

export const AnswerCopiesProvider = AnswerCopiesContext.Provider;

export function useAnswerCopies(): AnswerCopying {
  return useContext(AnswerCopiesContext);
}

/**
 * Going on with a turn that was cut or failed: the turn end that offers it
 * now (`goesOnFrom`), and how. Undefined: none does.
 */
export interface GoOn {
  readonly from: EntryId;
  readonly goOn: () => void;
  /** What DevHub does about it by itself, in words (`Transcript.limitResume`). */
  readonly byItself: string | undefined;
}

const GoOnContext = createContext<GoOn | undefined>(undefined);

export const GoOnProvider = GoOnContext.Provider;

export function useGoOn(): GoOn | undefined {
  return useContext(GoOnContext);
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
