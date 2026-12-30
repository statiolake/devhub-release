/**
 * What is raised to the master on a task, in one format whatever it is
 * (`docs/orchestrator.md`, "Escalations", "困りごと"): an escalation (`!N`) or
 * a 困りごと (「困りごと N」).
 *
 * Its buttons are not in it: whatever the kind, they are the quick replies of
 * the composer the caller puts under it (`OrchestratorComposer.tsx`).
 */

import type { ReactNode } from "react";
import { agoWords } from "../../model/clockTime";
import { type Raised, type RaisedLabel, raisedMark } from "../../model/raised";
import { recommendedWords } from "../../model/screener";

/** Carried out by main, by rule. */
export interface SpecialAction {
  readonly label: string;
  readonly run: () => Promise<void>;
}

export type ReportPlace = "popover" | "page";

export function ReportCard({
  raised,
  title,
  place,
  at,
  now,
  cause,
  refs,
  recommendation,
  body,
  blocking,
  children,
}: {
  readonly raised: Raised & RaisedLabel;
  readonly title: string;
  readonly place: ReportPlace;
  readonly at: number;
  readonly now: number;
  /** Where it came from. */
  readonly cause?: ReactNode;
  readonly refs?: ReactNode;
  readonly recommendation?: string;
  readonly body: ReactNode;
  /** A trouble holding its task. */
  readonly blocking?: boolean;
  readonly children?: ReactNode;
}) {
  const { kind, id } = raised;
  const ref = raisedMark(raised);
  const ids =
    kind === "trouble"
      ? { "data-trouble-id": id }
      : { "data-escalation-id": id };
  const mark =
    kind === "trouble" ? (
      <span className="orchestrator-report-kind">{ref}</span>
    ) : (
      <span className="orchestrator-card-id">{ref}</span>
    );
  const time = (
    <span className="orchestrator-entry-time">{agoWords(now - at)}</span>
  );
  const recommend =
    recommendation === undefined ? null : (
      <p className="orchestrator-popover-recommend">
        {/* No reversible mark: an escalation has no such flag, its kind
            says what the answer does (docs/orchestrator.md, "The kinds"). */}
        {recommendedWords(recommendation)}
      </p>
    );
  const className = `orchestrator-report ${kind === "trouble" ? "orchestrator-trouble" : "orchestrator-question"}`;
  if (place === "popover")
    return (
      <section
        className={`${className} orchestrator-popover-escalation`}
        data-kind={kind}
        data-blocking={blocking === true || undefined}
        aria-label={`${ref} ${title}`}
        {...ids}
      >
        <div className="orchestrator-popover-ask">
          <h4 className="orchestrator-popover-title">
            {mark}
            <span className="orchestrator-popover-heading conversation-selectable">
              {title}
            </span>
            {time}
          </h4>
          {cause}
        </div>
        <div
          className="orchestrator-popover-text conversation-selectable conversation-typeset"
          // A stop of the keyboard's own: its keys scroll the popover.
          tabIndex={0}
          aria-label={`${ref} の本文`}
        >
          {recommend}
          <div className="orchestrator-entry-body">{body}</div>
          {refs}
        </div>
        {children}
      </section>
    );
  return (
    <article
      className={`orchestrator-entry ${className}`}
      data-kind={kind}
      data-role="orchestrator"
      data-blocking={blocking === true || undefined}
      {...ids}
    >
      <div className="orchestrator-entry-byline">
        {mark} {title}
        {time}
      </div>
      {refs}
      {cause}
      {recommend}
      <div className="orchestrator-entry-body conversation-selectable">
        {body}
      </div>
      {children}
    </article>
  );
}
