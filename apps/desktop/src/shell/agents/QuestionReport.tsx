/**
 * A question raised on a task, as its card: its cause, its body, its links,
 * the same over the diagram and on the task's page.
 */

import type { ReactNode } from "react";
import type { EscalationWire } from "../../ipc/orchestratorBoard";
import { screenerLine } from "../../model/ruleCards";
import type { LinkTarget } from "../../ipc/links";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { NO_VISUAL_SHOWN } from "../../model/escalationVisuals";
import { LinkChip } from "./OrchestratorLinks";
import { ReportCard } from "./OrchestratorReport";
import type { ReportPlace } from "./OrchestratorReport";

/**
 * What a question was raised in, as DevHub recorded it: a small line — for
 * a member's, the screener's verdict and its reason
 * (`docs/orchestrator.md`, "Screening: the screener, then the leader").
 */
function CauseLine({ escalation }: { readonly escalation: EscalationWire }) {
  if (escalation.screener !== undefined)
    return (
      <p
        className="orchestrator-cause"
        data-cause="screener"
        data-verdict={escalation.screener.verdict}
      >
        スクリーナー:{" "}
        {screenerLine(escalation.screener, escalation.origin, "shown")}
      </p>
    );
  if (escalation.origin === "devhub") {
    // What it is, its title says to the person; the ledger's `<kind> <marks>`
    // (ids, the CLI's own names) is for whoever looks closer.
    const kind = escalation.subject ?? escalation.kind;
    return (
      <p
        className="orchestrator-cause"
        data-cause="devhub"
        {...(kind === "" ? {} : { title: kind })}
      >
        DevHub が起票
      </p>
    );
  }
  return null;
}

/**
 * The pull request an approval is about was updated after it was asked
 * (`EscalationWire.pullMoved`): said over the question, with the way to it.
 */
function PullMovedLine({
  url,
  target,
}: {
  readonly url: string;
  readonly target: LinkTarget | undefined;
}) {
  return (
    <p className="orchestrator-cause" data-cause="pull-moved">
      質問のあとに PR が更新されています:{" "}
      <LinkChip link={url} label={undefined} target={target} />
    </p>
  );
}

/**
 * A question's body: its Markdown by the conversation's renderer, its
 * pictures drawn where the body places them. An escalation from before
 * every attachment had to be placed ends with a `## 添付` section of them:
 * ordinary Markdown, drawn as such, under that heading.
 */
export function QuestionBody({
  markdown,
  places,
  linkTarget,
  noVisualAppropriate = false,
}: {
  readonly markdown: string;
  readonly places: ThreadPlaces;
  /** Where its links open: its task's Workspace (`taskLinkTarget`). */
  readonly linkTarget: LinkTarget | undefined;
  /** Raised with `--no-visual-appropriate`: said over the body. */
  readonly noVisualAppropriate?: boolean;
}) {
  return (
    <>
      {noVisualAppropriate ? (
        <p className="orchestrator-no-visual">{NO_VISUAL_SHOWN}</p>
      ) : null}
      <RichText
        source={markdown}
        cwd={places.bases[0]}
        places={places}
        {...(linkTarget === undefined ? {} : { linkTarget })}
      />
    </>
  );
}

/** The card of a question, in the task's popover or on its page. */
export function QuestionCard({
  question,
  place,
  links,
  now,
  places,
  linkTarget,
  children,
}: {
  readonly question: EscalationWire;
  readonly place: ReportPlace;
  /** Its links, less what `place` shows of the task already. */
  readonly links: readonly string[];
  readonly now: number;
  readonly places: ThreadPlaces;
  /** Where its links open: its agent's Workspace (`taskLinkTarget`). */
  readonly linkTarget: LinkTarget | undefined;
  /** What follows it: on the page, its composer. */
  readonly children?: ReactNode;
}) {
  // On the page, the recommended answer is the filled quick reply alone.
  const recommendation =
    place === "popover" ? question.recommendation?.text : undefined;
  return (
    <ReportCard
      raised={{ kind: "escalation", id: question.id }}
      title={question.title}
      place={place}
      at={question.question.at}
      now={now}
      cause={
        <>
          <CauseLine escalation={question} />
          {question.pullMoved === undefined ? null : (
            <PullMovedLine url={question.pullMoved} target={linkTarget} />
          )}
        </>
      }
      {...(recommendation === undefined ? {} : { recommendation })}
      body={
        <QuestionBody
          markdown={question.question.markdown}
          places={places}
          linkTarget={linkTarget}
          noVisualAppropriate={question.noVisualAppropriate === true}
        />
      }
      refs={
        links.length === 0 ? undefined : (
          <div className="orchestrator-reading-refs">
            {links.map((link) => (
              <LinkChip
                key={link}
                link={link}
                label={question.linkLabels?.[link]}
                target={linkTarget}
              />
            ))}
          </div>
        )
      }
    >
      {children}
    </ReportCard>
  );
}
