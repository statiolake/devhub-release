/**
 * Facts, as a label and what it is, in two columns
 * (`docs/design-language.md`, "Facts"): under a question, what answering it is
 * about. A value is drawn whole, however long; each of several has a line.
 */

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
              // The values are one list that is said whole: a place names one.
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

/** What is used of a machine: before the other facts, on the warning's ground. */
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
