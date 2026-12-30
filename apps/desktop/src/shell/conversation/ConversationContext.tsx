/**
 * What a drawn conversation can ask of the page it is on, already bound to its
 * one Agent.
 *
 * Every call settles as `ipc/conversation.ts` says. Nothing here returns what
 * the Agent does about it: that arrives, like everything else the Agent says,
 * as the Transcript.
 */

import type { FilePlace } from "../../model/editorFileAt";
import { type Context, createContext, useContext } from "react";
import type { ContextMenu } from "../../ipc/contextMenu";
import type { CopyMaking, RichClipboard } from "../../ipc/clipboard";
import type { SlideImages, SlidesPdf } from "../../ipc/slides";
import type { PictureBytes } from "../../ipc/webPicture";
import type { VoiceApi } from "../../ipc/voice";
import type { DraftLeft, DraftPart } from "../../model/draft";
import type { PicturePlace } from "../draftPictures";
import type { DraftPlace } from "../draftReport";
import type { BrowserOpener } from "../../model/fileOpeners";
import type { GoalRequest } from "../../model/goal";
import type { AgentAsks } from "./agentAsks";
import type { OpenFileIn } from "./linkMenu";
import type { EntryId, SentImage, UserEntry } from "../../model/conversation";
import type { CardHold } from "./cardHold";

/** Of a surface nothing is written in. */
export const NO_DRAFT: DraftPlace = {
  of: { kind: "field", name: "" },
  get: () => Promise.resolve(""),
  begin: () => Promise.resolve(""),
  save: () => Promise.resolve(),
  heard: () => () => undefined,
};

/** Of a surface with no composer. */
export const NO_PICTURES: PicturePlace = {
  get: () => Promise.resolve([]),
  add: () => Promise.resolve(null),
  drop: () => Promise.resolve(),
  heard: () => () => undefined,
};

export interface ConversationActions extends AgentAsks {
  readonly writeClipboard: (text: string) => Promise<void>;
  readonly writeClipboardImage: (png: CopyMaking<Uint8Array>) => Promise<void>;
  readonly writeClipboardRich: (
    content: CopyMaking<RichClipboard>,
  ) => Promise<void>;
  readonly saveSlidesPdf: (request: SlidesPdf) => Promise<string | undefined>;
  readonly saveSlideImages: (
    request: SlideImages,
  ) => Promise<readonly string[]>;
  readonly readWebPicture: (url: string) => Promise<PictureBytes>;
  /**
   * `at` is in this page's coordinates. Resolves to the id chosen, or
   * `undefined`.
   */
  readonly showContextMenu: (
    request: ContextMenu,
  ) => Promise<string | undefined>;
  /** `where` as `bridge.openLink`: none is 内蔵ブラウザで開く (a click). */
  readonly openLink: (url: string, where?: BrowserOpener) => Promise<void>;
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
   * One typed is in the conversation as its `/goal` line, being sent, until the
   * CLI is asked; a button's is not.
   */
  readonly goal: (
    request: GoalRequest,
    how: "typed" | "pressed",
  ) => Promise<void>;
  /** Absent where nothing that follows from the settings is asked. */
  readonly settingsRevision?: string | undefined;
  readonly openResume: () => void;
  readonly openMcp: () => void;
  readonly restart: () => Promise<void>;
  /**
   * Where main has what is written in `part` of the conversation and not
   * sent; absent: in the composer, with any waiting message's words being
   * changed ahead of it, which an attach hands back.
   */
  readonly draft: (part?: DraftPart) => DraftPlace;
  readonly draftPictures: PicturePlace;
  /**
   * Why no file it embeds can be read any more: said in place of each that
   * is not drawn. Absent while they can be.
   */
  readonly filesGone?: string;
  readonly openFile: (
    path: string,
    range: FilePlace | undefined,
  ) => Promise<void>;
  readonly glanceFile?: (
    path: string,
    range: FilePlace | undefined,
  ) => Promise<void>;
  readonly glanceLink?: (url: string) => Promise<void>;
  /**
   * Given only where the conversation's files are on this Mac, so a file link
   * offers the browsers only there.
   */
  readonly openFileIn?: OpenFileIn;
  readonly reportFailure: (error: unknown) => void;
  /** Absent: the composer draws no microphone. */
  readonly voice?: VoiceApi;
}

/** What a surface hands to what is drawn inside it: `drawn` elsewhere is a bug. */
export function useWithin<T extends object>(
  context: Context<T | undefined>,
  drawn: string,
): T {
  const given = useContext(context);
  if (given === undefined)
    throw new Error(`${drawn} was drawn outside a ConversationSurface`);
  return given;
}

const ConversationContext = createContext<ConversationActions | undefined>(
  undefined,
);

export const ConversationActionsProvider = ConversationContext.Provider;

export function useConversationActions(): ConversationActions {
  return useWithin(ConversationContext, "a conversation entry");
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

const FocusComposerContext = createContext<(() => void) | undefined>(undefined);

export const FocusComposerProvider = FocusComposerContext.Provider;

export function useFocusComposer(): () => void {
  return useWithin(FocusComposerContext, "a request card");
}

/**
 * The keyboard going from an answered request card to the next one
 * (`docs/agent-gui.md`, "Questions the Agent asks"). Mostly none is drawn yet,
 * as the Agent asks its next question only after the answer lets it go on: the
 * composer has it meanwhile, so that what is typed is never typed into nothing.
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
  readonly release: () => void;
  readonly has: CardHold["has"];
  readonly pointed: () => boolean;
  /** The person just arrived at this conversation and its card. */
  readonly early: () => boolean;
}

const RequestHandoverContext = createContext<RequestHandover | undefined>(
  undefined,
);

export const RequestHandoverProvider = RequestHandoverContext.Provider;

export function useRequestHandover(): RequestHandover {
  return useWithin(RequestHandoverContext, "a request card");
}

export interface RewindMessage {
  readonly targets: ReadonlySet<EntryId>;
  readonly rewind: (entry: UserEntry) => Promise<void>;
}

const RewindMessageContext = createContext<RewindMessage | undefined>(
  undefined,
);

export const RewindMessageProvider = RewindMessageContext.Provider;

export function useRewindMessage(): RewindMessage {
  return useWithin(RewindMessageContext, "a user message");
}

/**
 * Copying an answer: the pieces of it that have the button, and the whole
 * answer's Markdown as it is now.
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

/** Undefined: no turn's end offers to go on now. */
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
