/**
 * The quick replies over a task's composer: the options of the question it
 * answers, or the special actions of the trouble it is about, with the
 * task's extensions' entries at the leading edge.
 */

import { busyMarks } from "../components/busyMarks";
import { lineTo } from "../../model/cutText";
import { useState, type ReactElement } from "react";
import type { EscalationWire } from "../../ipc/orchestratorBoard";
import {
  escalationAnswers,
  recommendedReply,
  YES_REPLY,
} from "../../model/escalationKinds";
import { BusyGlyph } from "../components/BusyGlyph";
import { AnswerRow } from "../components/shell/Answers";
import { failureWords } from "../failure";
import type { SpecialAction } from "./OrchestratorReport";
import { recommendedWords } from "../../model/screener";

/** "Yes" as a quick reply: the recommendation, short. */
function yesLabel(text: string): string {
  return lineTo(text, 40);
}

/** The options `question` offers, the answer it goes on with (`goesOn`) first, from the one definition. */
function optionsOf(question: EscalationWire | undefined): {
  readonly goesOn: string | undefined;
  readonly options: readonly string[];
} {
  if (question?.state !== "open") return { goesOn: undefined, options: [] };
  const { default: goesOn, alternatives } = escalationAnswers(question);
  return {
    goesOn,
    options: [...(goesOn === undefined ? [] : [goesOn]), ...alternatives],
  };
}

/** How many answers are offered over the field, an extension's entries not among them. */
export function quickReplyCount(
  question: EscalationWire | undefined,
  actions: readonly SpecialAction[],
): number {
  return optionsOf(question).options.length + actions.length;
}

export function QuickReplies({
  question,
  actions,
  entries,
  held,
  refusal,
  onOption,
  onProblem,
}: {
  readonly question: EscalationWire | undefined;
  readonly actions: readonly SpecialAction[];
  readonly entries: readonly ReactElement[];
  /** No option can be pressed now: an answer is on its way, or the question is not there to take one. */
  readonly held: boolean;
  /** Why an option may not go with what is attached; undefined: it may (`picturesUnread`). */
  readonly refusal: (option: string) => string | undefined;
  readonly onOption: (option: string) => void;
  /** Why what was pressed did not go; undefined as another is pressed. */
  readonly onProblem: (why: string | undefined) => void;
}) {
  // While one special action runs none can be pressed; one that failed
  // says why, where it was pressed.
  const [acting, setActing] = useState<string>();
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = question?.recommendation;
  const takesIt = question && recommendedReply(question);
  const { goesOn, options } = optionsOf(question);
  const choices = quickReplyCount(question, actions);
  const optionButtons =
    question === undefined
      ? []
      : options.map((option) => {
          const isRecommended = option === takesIt;
          const why = isRecommended
            ? recommendedWords(recommended?.text ?? "")
            : undefined;
          return {
            goesOn: option === goesOn,
            button: (
              <button
                key={option}
                type="button"
                className="mac-button orchestrator-option"
                data-size="small"
                // The recommended option is the default answer: the one
                // fill of the accent in the question says so, and nothing
                // else does (no 推奨 tag on it). Its tooltip
                // and its description say why it is recommended.
                data-kind={isRecommended ? "primary" : undefined}
                data-recommended={isRecommended || undefined}
                title={why}
                aria-description={why}
                disabled={held}
                onClick={() => {
                  const refused = refusal(option);
                  // Said here, before anything goes: the pictures stay.
                  if (refused !== undefined) {
                    onProblem(refused);
                    return;
                  }
                  onOption(option);
                }}
              >
                {/* "Yes" with no option of its own says what it does. */}
                {option === YES_REPLY
                  ? yesLabel(recommended?.text ?? "")
                  : option}
              </button>
            ),
          };
        });
  const actionButtons = actions.map((one) => (
    <button
      key={one.label}
      type="button"
      className="mac-button orchestrator-option"
      data-size="small"
      {...busyMarks(acting === one.label)}
      disabled={acting !== undefined}
      onClick={() => {
        setActing(one.label);
        onProblem(undefined);
        void one.run().then(
          () => {
            setActing(undefined);
          },
          (error: unknown) => {
            setActing(undefined);
            onProblem(failureWords(error));
          },
        );
      }}
    >
      <BusyGlyph>{one.label}</BusyGlyph>
    </button>
  ));
  return (
    <AnswerRow
      className="orchestrator-options"
      aria-label={choices > 0 ? "クイック返信" : undefined}
      data-empty={choices + entries.length === 0 || undefined}
      by={{
        // The answer that goes on (the recommended one, else an approval's
        // yes) is last. The others, and a trouble's own actions, in
        // their own order.
        default: optionButtons
          .filter((one) => one.goesOn)
          .map((one) => one.button),
        contribution: entries,
        alternative: [
          ...optionButtons
            .filter((one) => !one.goesOn)
            .map((one) => one.button),
          ...actionButtons,
        ],
      }}
    />
  );
}
