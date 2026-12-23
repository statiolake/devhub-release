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
import {
  CHECK_WORDS,
  CLOSE_REASON_WORDS,
  ITEM_STATE_WORDS,
  closedUndone,
  fromFork,
  gitHubItemUrl,
  issueName,
  laneWords,
  type NamedItem,
  repositoryName,
} from "../../model/github";
import { itemGlyph } from "../components/itemGlyph";
import type { TaskPullWire } from "../../ipc/orchestratorBoard";
import { raisedMark } from "../../model/raised";
import type { KeyboardEventHandler, MouseEventHandler, ReactNode } from "react";
import { Glyph, type GlyphName } from "../components/sidebar/icons";

export interface ItemRowMenu {
  readonly open?: () => void;
  readonly onContextMenu?: MouseEventHandler<HTMLElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
}

function Row({
  item,
  menu,
  children,
}: {
  readonly item: NamedItem;
  readonly menu: ItemRowMenu;
  readonly children: readonly ReactNode[];
}) {
  const facts = children.filter((one) => one !== null && one !== false);
  const glyph = itemGlyph(item);
  return (
    <li>
      <button
        type="button"
        className="mac-hit orchestrator-pull"
        data-kind={item.kind}
        // The mark's colour is GitHub's for the state: none when unread.
        data-tone={item.state === undefined ? undefined : glyph}
        title={gitHubItemUrl(item)}
        onClick={menu.open}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <Glyph
          name={glyph}
          className="mac-item-link-glyph orchestrator-pull-icon"
        />
        <span className="orchestrator-pull-ref">{issueName(item)}</span>
        <span className="orchestrator-pull-title" title={item.title}>
          {item.title ?? ""}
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
  readonly issue: NamedItem;
  readonly menu?: ItemRowMenu;
}) {
  return (
    <Row item={issue} menu={menu}>
      {[
        issue.state === undefined ? null : (
          <span
            key="state"
            className="orchestrator-pull-state"
            data-state={issue.state}
            data-reason={issue.stateReason}
          >
            {ITEM_STATE_WORDS[issue.state]}
            {issue.stateReason === undefined
              ? ""
              : ` · ${CLOSE_REASON_WORDS[issue.stateReason]}`}
          </span>
        ),
        ...(issue.boards ?? []).map((board) => (
          <span
            key={`lane:${board.ref}`}
            className="orchestrator-pull-checks"
            data-lane=""
          >
            {laneWords(board)}
          </span>
        )),
        issue.assignees === undefined || issue.assignees.length === 0 ? null : (
          <span
            key="assignees"
            className="orchestrator-pull-size"
            title="担当者"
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
  const base = pullBase(pull);
  const { checks, additions, deletions } = pull.pull ?? {};
  return (
    <Row item={pull} menu={menu}>
      {[
        pull.state === undefined ? null : (
          <span
            key="state"
            className="orchestrator-pull-state"
            data-state={pull.state}
          >
            {ITEM_STATE_WORDS[pull.state]}
          </span>
        ),
        base === undefined ? null : (
          <span key="base" className="orchestrator-pull-size" title="マージ先">
            → {base}
          </span>
        ),
        checks === undefined ? null : (
          <span
            key="checks"
            className="orchestrator-pull-checks"
            data-checks={checks.state}
          >
            CI {CHECK_WORDS[checks.state]}
          </span>
        ),
        pull.ciMuted === undefined ? null : (
          <span
            key="ci-muted"
            className="orchestrator-pull-ci-muted"
            data-ci-muted="muted"
            title={`CI の失敗は通知しない（${raisedMark(pull.ciMuted.by)} で承認、失敗が一度消えるまで）`}
          >
            CI 通知停止 {raisedMark(pull.ciMuted.by)}
          </span>
        ),
        additions === undefined || deletions === undefined ? null : (
          <span key="size" className="orchestrator-pull-size">
            <span data-sign="+">+{additions}</span>{" "}
            <span data-sign="-">−{deletions}</span>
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
  readonly issues: readonly NamedItem[];
  readonly pulls: readonly TaskPullWire[];
  /** A task's cards: `pulls` are its one Issue's, nested under it. */
  readonly nested?: boolean;
  readonly menuFor?: (url: string) => ItemRowMenu;
}) {
  const only = nested && issues.length === 1 ? issues[0] : undefined;
  return (
    <>
      {issues.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="Issue">
          {issues.map((issue) => (
            <IssueRowView
              key={gitHubItemUrl(issue)}
              issue={issue}
              menu={menuFor(gitHubItemUrl(issue))}
            />
          ))}
          {only === undefined || pulls.length === 0 ? null : (
            <li className="orchestrator-card-children">
              <ul
                className="orchestrator-pulls orchestrator-pulls-nested"
                aria-label={`${gitHubItemUrl(only)} のプルリクエスト`}
              >
                {pulls.map((pull) => (
                  <PullRowView
                    key={gitHubItemUrl(pull)}
                    pull={pull}
                    menu={menuFor(gitHubItemUrl(pull))}
                  />
                ))}
              </ul>
            </li>
          )}
        </ul>
      )}
      {only !== undefined || pulls.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="プルリクエスト">
          {pulls.map((pull) => (
            <PullRowView
              key={gitHubItemUrl(pull)}
              pull={pull}
              menu={menuFor(gitHubItemUrl(pull))}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** An item's state as an item link's glyph is coloured (`.mac-item-link`). */
export type ItemLinkState = "open" | "done" | "closed" | undefined;

/** An item's state for its link: a draft, and an Issue closed undone, are quiet. */
function itemLinkState(item: NamedItem): ItemLinkState {
  switch (item.state) {
    case "open":
      return "open";
    case "merged":
      return "done";
    case "closed":
      if (item.kind === "pull") return "closed";
      return closedUndone(item) ? undefined : "done";
    default:
      return undefined;
  }
}

/**
 * The item link (`docs/design-language.md`, "An item link"): the row set in
 * a line of other things. Its state's glyph in the state's colour, its
 * number, its title cut at its end; no meta line. The only form an Issue
 * or a pull request reference takes outside a list of them. `state` is
 * what DevHub already knows; unknown, the glyph is quiet (nothing is asked
 * of GitHub for a link's state).
 */
export function ItemLink({
  url,
  glyph,
  state,
  number,
  title,
  names,
  says,
  menu,
  children,
}: {
  /**
   * What the item says after its title: an Issue's lanes and assignees, a
   * pull request's base.
   */
  readonly children?: ReactNode;
  /** Those facts in words, for the tooltip after the title. */
  readonly says?: string;
  readonly url: string;
  /** None while which of the two it is is not known (`issueLinks.tsx`). */
  readonly glyph: GlyphName | undefined;
  readonly state: ItemLinkState;
  /** As the line names it: `#12`, `repo#12`, or the words written there. */
  readonly number: ReactNode;
  readonly title: string | undefined;
  /**
   * `owner/repo#12`, first in the tooltip, where the line itself does not
   * say the repository (a reference resolved from its context).
   */
  readonly names?: string;
  readonly menu: ItemRowMenu;
}) {
  return (
    <a
      href={url}
      className="mac-item-link"
      title={[names, title, says, url]
        .filter((part) => part !== undefined)
        .join(" — ")}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        menu.open?.();
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {glyph === undefined ? null : (
        <span className="mac-item-link-glyph" data-state={state}>
          <Glyph name={glyph} />
        </span>
      )}
      {/* The link's label, the one part its underline marks: the title,
          or the reference as written while no title is known. */}
      <span
        className={
          title === undefined
            ? "mac-item-link-number mac-item-link-label"
            : "mac-item-link-number"
        }
      >
        {number}
      </span>
      {title === undefined ? null : (
        <span className="mac-item-link-title mac-item-link-label">{title}</span>
      )}
      {children}
    </a>
  );
}

/** A task's Issue or pull request as an item link, by what was last read. */
export function IssueItemLink({
  issue,
  menu,
}: {
  readonly issue: NamedItem;
  readonly menu: ItemRowMenu;
}) {
  return (
    <ItemLink
      url={gitHubItemUrl(issue)}
      glyph={itemGlyph(issue)}
      state={itemLinkState(issue)}
      number={`#${String(issue.number)}`}
      title={issue.title}
      menu={menu}
    >
      {(issue.boards ?? []).map((board) => (
        <span key={board.ref} className="mac-badge" data-lane="" title="レーン">
          {laneWords(board)}
        </span>
      ))}
      {/* Its assignees as GitHub names them. Not read yet, nothing is said
          of them: "nobody" is a fact too. */}
      {issue.state === undefined ? null : (
        <span className="orchestrator-item-assignees" title="担当者">
          {issue.assignees === undefined || issue.assignees.length === 0
            ? "未割り当て"
            : issue.assignees.map((one) => `@${one}`).join(" ")}
        </span>
      )}
    </ItemLink>
  );
}

export function PullItemLink({
  pull,
  menu,
}: {
  readonly pull: TaskPullWire;
  readonly menu: ItemRowMenu;
}) {
  const base = pullBase(pull);
  return (
    <ItemLink
      url={gitHubItemUrl(pull)}
      glyph={itemGlyph(pull)}
      state={itemLinkState(pull)}
      number={`#${String(pull.number)}`}
      title={pull.title}
      says={base === undefined ? undefined : `マージ先: ${base}`}
      menu={menu}
    >
      {base === undefined ? null : (
        <span className="orchestrator-item-base">→ {base}</span>
      )}
    </ItemLink>
  );
}

/**
 * Where a pull request is to merge, as read: its base branch, led by the
 * repository only when its head is in another one (a fork's).
 */
export function pullBase(item: NamedItem): string | undefined {
  const base = item.pull?.base;
  if (base === undefined || !fromFork(item)) return base;
  return `${repositoryName(item)}:${base}`;
}
