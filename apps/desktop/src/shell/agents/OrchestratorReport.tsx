/**
 * What is raised to the master on a task, in one format whatever it is
 * (`docs/orchestrator.md`, "Escalations", "困りごと"): an escalation
 * (`!N`) or a 困りごと (「困りごと N」). Both
 * read the same — the number, the title, the line saying where it came
 * from, the body, then its buttons — in the graph's popover and on the
 * task's page alike. What marks a trouble is attributes of this one
 * format: its kind (`data-kind`, its label 「困りごと N」 in the danger's colour),
 * its own numbering. The page's and the popover's are two placements of it,
 * the same for either kind.
 *
 * Its buttons are not in it: whatever the kind, they are the quick replies
 * of the composer the caller puts under it (`OrchestratorComposer.tsx`) — an
 * escalation's options (「完了」 / 「直してほしい」), a trouble's special
 * actions (「閉じる」 / 「再試行」 / …, each carried out in main by rule,
 * nothing typed), in the same row, the same buttons
 * (statiolake/project-items#191).
 */

import type { ReactNode } from "react";
import { troubleMark } from "../../model/troubles";

/** `45s`, `12m`, `3h`, `2d`. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${String(seconds)}s`;
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`;
  if (seconds < 172800) return `${String(Math.floor(seconds / 3600))}h`;
  return `${String(Math.floor(seconds / 86400))}d`;
}

/** What is raised: an escalation, or a trouble. */
export type ReportKind = "escalation" | "trouble";

/** Its number as the board says it: `!N`, or 「困りごと N」. */
export function reportRef(kind: ReportKind, id: number): string {
  return kind === "trouble" ? troubleMark(id) : `!${String(id)}`;
}

/** A special action: a button main carries out by rule (`run`). */
export interface SpecialAction {
  readonly label: string;
  readonly run: () => Promise<void>;
}

export function ReportCard({
  kind,
  id,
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
  readonly kind: ReportKind;
  readonly id: number;
  readonly title: string;
  /** The graph's popover, or the task's page. */
  readonly place: "popover" | "page";
  /** When it was raised. */
  readonly at: number;
  readonly now: number;
  /** Where it came from, in a small line under the title. */
  readonly cause?: ReactNode;
  /** Its link chips. */
  readonly refs?: ReactNode;
  readonly recommendation?: string;
  readonly body: ReactNode;
  /** A trouble holding its task. */
  readonly blocking?: boolean;
  /** What follows it: an escalation's composer, the task's entries. */
  readonly children?: ReactNode;
}) {
  const ref = reportRef(kind, id);
  const ids =
    kind === "trouble"
      ? { "data-trouble-id": id }
      : { "data-escalation-id": id };
  // A trouble's number is its label (「困りごと N」, the danger's colour);
  // an escalation's is its `!N`.
  const mark =
    kind === "trouble" ? (
      <span className="orchestrator-report-kind">{ref}</span>
    ) : (
      <span className="orchestrator-card-id">{ref}</span>
    );
  const time = (
    <span className="orchestrator-entry-time">{span(now - at)} 前</span>
  );
  const recommend =
    recommendation === undefined ? null : (
      <p className="orchestrator-popover-recommend">
        {/* No reversible mark: an escalation has no such flag, its kind
            says what the answer does (docs/orchestrator.md, "The kinds"). */}
        推奨: {recommendation}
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
          // The keys go here first: reading it, they scroll the popover.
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
