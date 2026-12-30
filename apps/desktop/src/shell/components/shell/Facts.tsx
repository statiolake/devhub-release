/** Facts under a question (`docs/design-language.md`, "Dialog and questions"). */

import type { ReactNode } from "react";
import type { UsedOfMachine, QuestionFact } from "../../../model/facts";

/** A `QuestionFact`, or one whose value the page draws. */
export interface Fact extends Omit<QuestionFact, "values"> {
  readonly values: readonly ReactNode[];
}

export function Facts({ facts }: { readonly facts: readonly Fact[] }) {
  return (
    <dl className="mac-facts">
      {facts.map(({ label, values, note }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {values.map((value, index) => (
              <div key={index}>{value}</div>
            ))}
            {note === undefined ? null : (
              <div className="mac-facts-note">{note}</div>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Reach({ reach }: { readonly reach: UsedOfMachine }) {
  return (
    <div
      className="mac-reach"
      data-tone={reach.quiet === true ? undefined : "warning"}
    >
      <p
        className={
          reach.quiet === true
            ? undefined
            : "mac-severity-warning mac-reach-says"
        }
      >
        {reach.says}
      </p>
      {reach.facts.length === 0 ? null : <Facts facts={reach.facts} />}
      {reach.besides === undefined ? null : <p>{reach.besides}</p>}
    </div>
  );
}
