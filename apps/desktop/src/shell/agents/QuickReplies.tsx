/**
 * The quick replies over a task's composer: the options of the question it
 * answers, or the special actions of the trouble it is about, with the
 * task's extensions' entries at the leading edge.
 */

import { useState, type ReactElement } from "react";
import type { EscalationWire } from "../../ipc/orchestratorBoard";
import { escalationAnswers, YES_REPLY } from "../../model/escalationKinds";
import { BusyGlyph } from "../components/BusyGlyph";
import { Answers } from "../components/shell/Answers";
import { failureWords } from "../failure";
import type { SpecialAction } from "./OrchestratorReport";

/** "Yes" as a quick reply: the recommendation, short. */
function yesLabel(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return [...flat].length > 40 ? `${[...flat].slice(0, 39).join("")}…` : flat;
}

/** The answers `question` offers, by role, from the one definition. */
function answersOf(question: EscalationWire | undefined) {
  return question?.state === "open"
    ? escalationAnswers(question)
    : { default: undefined, alternatives: [] };
}

/** How many answers are offered over the field, an extension's entries not among them. */
export function quickReplyCount(
  question: EscalationWire | undefined,
  actions: readonly SpecialAction[],
): number {
  const { default: goesOn, alternatives } = answersOf(question);
  return (goesOn === undefined ? 0 : 1) + alternatives.length + actions.length;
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
  // Its answers by role, from the one definition (`escalationAnswers`).
  const answers = answersOf(question);
  const options = [
    ...(answers.default === undefined ? [] : [answers.default]),
    ...answers.alternatives,
  ];
  const choices = options.length + actions.length;
  const optionButtons =
    question === undefined
      ? []
      : options.map((option) => {
          const isRecommended =
            option === YES_REPLY || option === recommended?.option;
          return {
            goesOn: option === answers.default,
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
                title={
                  isRecommended ? `推奨: ${recommended?.text ?? ""}` : undefined
                }
                aria-description={
                  isRecommended ? `推奨: ${recommended?.text ?? ""}` : undefined
                }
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
      data-busy={acting === one.label ? "" : undefined}
      aria-busy={acting === one.label || undefined}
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
    <Answers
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
