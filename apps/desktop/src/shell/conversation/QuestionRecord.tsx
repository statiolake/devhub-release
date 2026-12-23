/**
 * The questions a call asked, once they are answered.
 */

import type { AskedQuestion } from "../../model/conversation";
import { OptionRow, QuestionLayout } from "./QuestionOptions";

/**
 * What a call asked the person, kept in its fold for reference once it is
 * answered: each question as the card showed it — every option, the ones
 * chosen checked, what was written instead, and the previews. The answer
 * itself is said once, in the person's bubble (`AnswerView`).
 */
export function QuestionRecord({
  asked,
}: {
  readonly asked: readonly AskedQuestion[];
}) {
  return (
    <div className="conversation-question-record">
      {asked.map(({ question, answer }) => {
        const chosen = answer.secret ? [] : answer.chosen;
        return (
          <QuestionLayout
            key={question.id}
            Frame="div"
            question={question}
            resting={chosen[0]}
            rows={(shown, point) => [
              ...question.options.map((option) => (
                <OptionRow
                  key={option.label}
                  multiple={question.multiSelect}
                  label={option.label}
                  description={option.description}
                  picked={chosen.includes(option.label)}
                  shown={shown(option.label)}
                  point={(on) => point(option.label, on)}
                />
              )),
              answer.written === undefined || answer.secret ? null : (
                <OptionRow
                  key="written"
                  multiple={question.multiSelect}
                  label={answer.written}
                  description="代わりに入力"
                  picked
                  shown={false}
                  point={() => {}}
                />
              ),
            ]}
            after={
              answer.secret ? (
                <p className="conversation-question-note">回答は非表示</p>
              ) : answer.notes === undefined ? null : (
                <p className="conversation-question-note">
                  メモ: {answer.notes}
                </p>
              )
            }
          />
        );
      })}
    </div>
  );
}
