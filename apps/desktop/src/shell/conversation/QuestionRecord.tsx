/**
 * The questions a call asked, once they are answered.
 */

import { answerSaid, type AskedQuestion } from "../../model/conversation";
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
        const { chosen, written } = answer;
        const { none, note } = answerSaid(answer);
        const said = [none, note].filter((one) => one !== undefined);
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
              written === undefined ? null : (
                <OptionRow
                  key="written"
                  multiple={question.multiSelect}
                  label={written}
                  description="代わりに入力"
                  picked
                  shown={false}
                  point={() => {}}
                />
              ),
            ]}
            after={
              said.length === 0
                ? null
                : said.map((one) => (
                    <p key={one} className="conversation-question-note">
                      {one}
                    </p>
                  ))
            }
          />
        );
      })}
    </div>
  );
}
