/**
 * A task's Issue or pull request, on a row of its own, wherever a task is
 * shown: the graph's popovers, the full task page, an escalation.
 *
 * Two lines, so a popover's width holds it (the person: 「改行位置が悪くて
 * 詳細が右ですごい短く折り返してる…よこならびのフローが悪い」):
 *
 * - the kind's mark in its state's colour, `repo#N` and the title, which
 *   takes what is left and ends in an ellipsis (the whole title is its
 *   tooltip);
 * - under them, from where the ref starts, the facts — state, CI, size,
 *   lanes, assignees — one dot-separated line that wraps between facts,
 *   never inside one.
 *
 * Pure: the row's click, Enter and right-click are the caller's (`menu`),
 * so the layout test can draw it without the app around it.
 */
import type { KeyboardEventHandler, MouseEventHandler, ReactNode } from "react";
import type { TaskIssueWire, TaskPullWire } from "../../ipc/contract";
import { Glyph, type GlyphName } from "../components/sidebar/icons";

export interface ItemRowMenu {
  readonly open?: () => void;
  readonly onContextMenu?: MouseEventHandler<HTMLElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
}

export const PULL_STATE_WORDS: Record<
  NonNullable<TaskPullWire["state"]>,
  string
> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

export const CHECK_WORDS: Record<
  NonNullable<TaskPullWire["checks"]>,
  string
> = {
  passing: "CI passing",
  failing: "CI failing",
  pending: "CI running",
};

export const ISSUE_REASON_WORDS: Record<
  NonNullable<TaskIssueWire["reason"]>,
  string
> = {
  completed: "Completed",
  not_planned: "Not planned",
  duplicate: "Duplicate",
};

/** GitHub's mark for an Issue in its state: closed unfinished is skipped. */
export function issueGlyph(issue: TaskIssueWire): GlyphName {
  if (issue.state !== "closed") return "issueOpen";
  return issue.reason === "not_planned" || issue.reason === "duplicate"
    ? "issueNotPlanned"
    : "issueClosed";
}

/** GitHub's mark for a pull request in its state. */
export function pullGlyph(pull: TaskPullWire): GlyphName {
  switch (pull.state) {
    case "draft":
      return "pullRequestDraft";
    case "merged":
      return "pullRequestMerged";
    case "closed":
      return "pullRequestClosed";
    default:
      return "pullRequest";
  }
}

function Row({
  kind,
  url,
  repo,
  number,
  title,
  glyph,
  tone,
  menu,
  children,
}: {
  readonly kind: "issue" | "pull";
  readonly url: string;
  readonly repo: string;
  readonly number: number;
  readonly title: string | undefined;
  readonly glyph: GlyphName;
  /** The mark's colour: GitHub's for the state, none when unread. */
  readonly tone: string | undefined;
  readonly menu: ItemRowMenu;
  readonly children: readonly ReactNode[];
}) {
  const facts = children.filter((one) => one !== null && one !== false);
  return (
    <li>
      <button
        type="button"
        className="orchestrator-pull"
        data-kind={kind}
        data-tone={tone}
        title={url}
        onClick={menu.open}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <Glyph name={glyph} className="orchestrator-pull-icon" />
        <span className="orchestrator-pull-ref">
          {repo}#{number}
        </span>
        <span className="orchestrator-pull-title" title={title}>
          {title ?? ""}
        </span>
        {facts.length === 0 ? null : (
          <span className="orchestrator-pull-meta">{facts}</span>
        )}
      </button>
    </li>
  );
}

/** An Issue: its state (closed: why, when GitHub says), lanes, assignees. */
export function IssueRowView({
  issue,
  menu = {},
}: {
  readonly issue: TaskIssueWire;
  readonly menu?: ItemRowMenu;
}) {
  const glyph = issueGlyph(issue);
  return (
    <Row
      kind="issue"
      url={issue.url}
      repo={issue.repo}
      number={issue.number}
      title={issue.title}
      glyph={glyph}
      tone={issue.state === undefined ? undefined : glyph}
      menu={menu}
    >
      {[
        issue.state === undefined ? null : (
          <span
            key="state"
            className="orchestrator-pull-state"
            data-state={issue.state}
            data-reason={issue.reason}
          >
            {issue.state === "open"
              ? "Open"
              : `Closed${issue.reason === undefined ? "" : ` · ${ISSUE_REASON_WORDS[issue.reason]}`}`}
          </span>
        ),
        ...(issue.lanes ?? []).map((lane) => (
          <span
            key={`lane:${lane}`}
            className="orchestrator-pull-checks"
            data-lane=""
          >
            {lane}
          </span>
        )),
        issue.assignees === undefined || issue.assignees.length === 0 ? null : (
          <span
            key="assignees"
            className="orchestrator-pull-size"
            title="Assignees"
          >
            {issue.assignees.map((one) => `@${one}`).join(" ")}
          </span>
        ),
      ]}
    </Row>
  );
}

/** A pull request: its state, CI and size. */
export function PullRowView({
  pull,
  menu = {},
}: {
  readonly pull: TaskPullWire;
  readonly menu?: ItemRowMenu;
}) {
  const glyph = pullGlyph(pull);
  return (
    <Row
      kind="pull"
      url={pull.url}
      repo={pull.repo}
      number={pull.number}
      title={pull.title}
      glyph={glyph}
      tone={pull.state === undefined ? undefined : glyph}
      menu={menu}
    >
      {[
        pull.state === undefined ? null : (
          <span
            key="state"
            className="orchestrator-pull-state"
            data-state={pull.state}
          >
            {PULL_STATE_WORDS[pull.state]}
          </span>
        ),
        pull.checks === undefined ? null : (
          <span
            key="checks"
            className="orchestrator-pull-checks"
            data-checks={pull.checks}
          >
            {CHECK_WORDS[pull.checks]}
          </span>
        ),
        pull.ciMuted === undefined ? null : (
          <span
            key="ci-muted"
            className="orchestrator-pull-ci-muted"
            data-ci-muted={pull.ciMuted.state}
            title={
              pull.ciMuted.state === "muted"
                ? `CI の失敗はメンバーに知らせない (!${String(pull.ciMuted.escalation)} で承認、この PR が閉じるまで)`
                : `CI の失敗の知らせを保留中 (!${String(pull.ciMuted.escalation)} の回答待ち)`
            }
          >
            {pull.ciMuted.state === "muted" ? "CI 通知停止" : "CI 通知保留"} !
            {pull.ciMuted.escalation}
          </span>
        ),
        pull.additions === undefined || pull.deletions === undefined ? null : (
          <span key="size" className="orchestrator-pull-size">
            <span data-sign="+">+{pull.additions}</span>{" "}
            <span data-sign="-">−{pull.deletions}</span>
          </span>
        ),
      ]}
    </Row>
  );
}

/**
 * Issues and pull requests as rows: a task's cards (`model/cardTree.ts`) —
 * its one Issue, what the work is, with its pull requests, the ones that do
 * it, nested under it — or, for anything else (a gate's items), the Issues
 * then the pull requests, a list each.
 */
export function ItemRowsView({
  issues,
  pulls,
  nested = false,
  menuFor = () => ({}),
}: {
  readonly issues: readonly TaskIssueWire[];
  readonly pulls: readonly TaskPullWire[];
  /** A task's cards: `pulls` are its one Issue's, nested under it. */
  readonly nested?: boolean;
  readonly menuFor?: (url: string) => ItemRowMenu;
}) {
  const only = nested && issues.length === 1 ? issues[0] : undefined;
  return (
    <>
      {issues.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="Issues">
          {issues.map((issue) => (
            <IssueRowView
              key={issue.url}
              issue={issue}
              menu={menuFor(issue.url)}
            />
          ))}
          {only === undefined || pulls.length === 0 ? null : (
            <li className="orchestrator-card-children">
              <ul
                className="orchestrator-pulls orchestrator-pulls-nested"
                aria-label={`Pull requests of ${only.url}`}
              >
                {pulls.map((pull) => (
                  <PullRowView
                    key={pull.url}
                    pull={pull}
                    menu={menuFor(pull.url)}
                  />
                ))}
              </ul>
            </li>
          )}
        </ul>
      )}
      {only !== undefined || pulls.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="Pull requests">
          {pulls.map((pull) => (
            <PullRowView key={pull.url} pull={pull} menu={menuFor(pull.url)} />
          ))}
        </ul>
      )}
    </>
  );
}
