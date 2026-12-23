/**
 * What a drawn conversation asks of its Agent, by the names
 * `ipc/conversation.ts` declares them under, and says what each does. What is
 * asked another way by the page (a message goes by its outbox, a file may open
 * over the pane) is on `ConversationActions` itself.
 */

import type { ConversationApi } from "../../ipc/conversation";
import { NO_PICTURES, type ConversationActions } from "./ConversationContext";

export const AGENT_ASKS = [
  "startEditingPending",
  "editPending",
  "stopEditingPending",
  "removePending",
  "sendPendingNow",
  "instruct",
  "rewind",
  "cancelLimitResume",
  "askAside",
  "clearAsides",
  "interrupt",
  "stopTask",
  "loop",
  "runInBackground",
  "answer",
  "setSetting",
  "cliDefaults",
  "setCliDefault",
  "profileChoices",
  "switchProfile",
  "resolvePaths",
  "readEmbedFile",
  "embedSignature",
] as const satisfies readonly (keyof ConversationApi)[];

/** A call about an Agent, with the Agent already said. */
type ToIts<F> = F extends (agentId: string, ...rest: infer A) => infer R
  ? (...rest: A) => R
  : never;

/** Every one of them, bound to one Agent. */
export type AgentAsks = {
  readonly [K in (typeof AGENT_ASKS)[number]]: ToIts<ConversationApi[K]>;
};

function each(ask: (name: (typeof AGENT_ASKS)[number]) => unknown): AgentAsks {
  return Object.fromEntries(
    AGENT_ASKS.map((name) => [name, ask(name)]),
  ) as unknown as AgentAsks;
}

/** They are asked of `agentId`. */
export function agentAsks(api: ConversationApi, agentId: string): AgentAsks {
  return each(
    (name) =>
      (...rest: readonly unknown[]) =>
        (api[name] as (...given: readonly unknown[]) => unknown)(
          agentId,
          ...rest,
        ),
  );
}

/** What a page that draws has to say itself, whether or not there is an Agent. */
type PagesOwn =
  | "writeClipboard"
  | "writeClipboardImage"
  | "writeClipboardRich"
  | "saveSlidesPdf"
  | "saveSlideImages"
  | "showContextMenu"
  | "openLink"
  | "copyText"
  | "openFile"
  | "reportFailure";

/**
 * The actions where there is no Agent to ask (an ended conversation, a thread
 * of the board, Markdown in the Editor): what would act is refused by
 * `refuse`, what would only be read answers that there is none, and no word
 * is a file's path. A page that can answer one of them says so over these.
 */
export function noAgentActions(
  refuse: () => Promise<never>,
): Omit<ConversationActions, PagesOwn> {
  return {
    ...each(() => refuse),
    send: refuse,
    goal: refuse,
    restart: refuse,
    cliDefaults: () => Promise.resolve(undefined),
    profileChoices: () => Promise.resolve([]),
    openResume: () => undefined,
    openMcp: () => undefined,
    // Nothing is written to it.
    draftKey: () => "",
    saveDraft: () => Promise.resolve(),
    beginDraft: () => Promise.resolve(""),
    keptDraft: () => Promise.resolve(""),
    draftPictures: NO_PICTURES,
    onDraftElsewhere: () => () => undefined,
    resolvePaths: (_cwd, paths) => Promise.resolve(paths.map(() => null)),
    readEmbedFile: () => Promise.resolve(null),
    embedSignature: () => Promise.resolve(null),
  };
}
