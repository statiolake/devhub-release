/**
 * The one reading of a line DevHub answers itself, typed in a GUI Agent's
 * composer: a command alone (`/model`), or with words after it (`/goal <目標>`).
 * The composer does what it says and reads nothing of its own.
 */

import { slashArgs } from "./slashLine.js";
import {
  LOOP_SLASH,
  loopArgsOf,
  loopRequestOf,
  type PersonsLoopRequest,
} from "./agentLoop.js";
import {
  routeTakesWords,
  type SessionFacts,
  type SlashCommand,
  commandWord,
} from "./conversation.js";
import { goalArgsOf, goalRequestOf, type GoalRequest } from "./goal.js";
import { SIDE_NAME } from "./sideConversation.js";

const ASIDE_COMMAND = "btw";

/**
 * The commands that are DevHub's own whatever the Agent is: offered in every
 * GUI Agent's composer, before one of the same name its CLI lists.
 */
export const OWN_COMMANDS: readonly SlashCommand[] = [
  {
    trigger: "/",
    name: ASIDE_COMMAND,
    description: `${SIDE_NAME}: この会話から分かれて、作業を止めずに聞く・頼む (スキルも使える)`,
    argumentHint: "[聞くこと]",
    route: "aside",
  },
  LOOP_SLASH,
];

export function composerCommands(
  commands: readonly SlashCommand[],
): readonly SlashCommand[] {
  return [
    ...OWN_COMMANDS,
    ...commands.filter(
      (one) =>
        !OWN_COMMANDS.some(
          (own) => own.name === one.name && own.trigger === one.trigger,
        ),
    ),
  ];
}

export type ComposerLine =
  /** One of the session's that takes no words, typed out whole: that command chosen. */
  | { readonly kind: "command"; readonly command: SlashCommand }
  /** Said in the side conversation (`model/sideConversation.ts`); no words: its pane is shown. */
  | { readonly kind: "aside"; readonly question: string | undefined }
  /** Asked of the Agent's goal at once, never sent as words. */
  | { readonly kind: "goal"; readonly request: GoalRequest }
  | { readonly kind: "loop"; readonly request: PersonsLoopRequest }
  /** DevHub's line, asking for nothing that can be done: why. The line stays, to be put right. */
  | { readonly kind: "refused"; readonly reason: string };

/** What `text` asks of DevHub in this session; undefined for words to the Agent. */
export function composerLineOf(
  text: string,
  session: SessionFacts,
  withImages: boolean,
): ComposerLine | undefined {
  const command = session.commands.find(
    (one) => !routeTakesWords(one.route) && text.trim() === commandWord(one),
  );
  if (command !== undefined) return { kind: "command", command };
  const aside = slashArgs(text, ASIDE_COMMAND);
  if (aside !== undefined) {
    if (withImages)
      return {
        kind: "refused",
        reason: `${SIDE_NAME}には画像を付けられません。`,
      };
    const question = aside.trim();
    return { kind: "aside", question: question === "" ? undefined : question };
  }
  const goal = session.goals === undefined ? undefined : goalArgsOf(text);
  if (goal !== undefined) {
    if (withImages)
      return { kind: "refused", reason: "目標には画像を付けられません。" };
    const read = goalRequestOf(goal, session.goals!);
    return read.kind === "ok"
      ? { kind: "goal", request: read.value }
      : { kind: "refused", reason: read.refusal };
  }
  const loop = loopArgsOf(text);
  if (loop !== undefined) {
    if (withImages)
      return { kind: "refused", reason: "繰り返しには画像を付けられません。" };
    const read = loopRequestOf(loop);
    return read.kind === "ok"
      ? { kind: "loop", request: read.value }
      : { kind: "refused", reason: read.refusal };
  }
  return undefined;
}
