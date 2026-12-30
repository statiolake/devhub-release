/**
 * A task's Issue or pull request on a row of its own (`docs/orchestrator.md`,
 * "Issue and pull request rows").
 *
 * Pure: the row's click, Enter and right-click are the caller's (`menu`), so
 * the layout test can draw it without the app around it.
 */
import {
  CHECK_WORDS,
  CLOSE_REASON_WORDS,
  ITEM_STATE_WORDS,
  fromFork,
  gitHubItemUrl,
  isItemRead,
  issueName,
  laneWords,
  type NamedItem,
  repositoryName,
} from "../../model/github";
import {
  itemGlyph,
  itemLinkMark,
  type ItemLinkMark,
} from "../components/itemGlyph";
import type { TaskPullWire } from "../../ipc/orchestratorBoard";
import { ciMutedWords } from "../../model/raised";
import type { ReactNode } from "react";
import type { MenuHandlers } from "../conversation/linkMenu";
import { Glyph } from "../components/sidebar/icons";
import { checksBadge } from "../components/sidebar/rowDescription";

export interface ItemRowMenu extends Partial<MenuHandlers> {
  readonly open?: () => void;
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
        // Not read yet, its state and so its colour are not known.
        data-mark={isItemRead(item) ? glyph : undefined}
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

/** Undefined: nobody, or not read yet. */
const assigneeWords = (names: readonly string[] | undefined) =>
  names === undefined || names.length === 0
    ? undefined
    : names.map((one) => `@${one}`).join(" ");

export function IssueRowView({
  issue,
  menu = {},
}: {
  readonly issue: NamedItem;
  readonly menu?: ItemRowMenu;
}) {
  const assignees = assigneeWords(issue.assignees);
  return (
    <Row item={issue} menu={menu}>
      {[
        !isItemRead(issue) ? null : (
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
        assignees === undefined ? null : (
          <span
            key="assignees"
            className="orchestrator-pull-size"
            title="担当者"
          >
            {assignees}
          </span>
        ),
      ]}
    </Row>
  );
}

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
        !isItemRead(pull) ? null : (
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
            data-mark={checksBadge(pull)}
          >
            CI {CHECK_WORDS[checks.state]}
          </span>
        ),
        pull.ciMuted === undefined ? null : (
          <span
            key="ci-muted"
            className="orchestrator-pull-ci-muted"
            data-ci-muted="muted"
            title={ciMutedWords(pull.ciMuted.by)}
          >
            CI 通知停止 {pull.ciMuted.by}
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
 * A task's cards (`model/cardTree.ts`) or, for anything else (a gate's items),
 * the Issues then the pull requests, a list each.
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
  const pullRows = pulls.map((pull) => (
    <PullRowView
      key={gitHubItemUrl(pull)}
      pull={pull}
      menu={menuFor(gitHubItemUrl(pull))}
    />
  ));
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
                {pullRows}
              </ul>
            </li>
          )}
        </ul>
      )}
      {only !== undefined || pulls.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="プルリクエスト">
          {pullRows}
        </ul>
      )}
    </>
  );
}

/**
 * The item link (`docs/design-language.md`, "An item link"). `read`: DevHub
 * knows its state; else the glyph is quiet (nothing is asked of GitHub for a
 * link's state).
 */
export function ItemLink({
  url,
  glyph,
  read,
  number,
  title,
  names,
  says,
  menu,
  children,
}: Pick<ItemLinkMark, "read"> & {
  /** What the item says after its title. */
  readonly children?: ReactNode;
  /** Those facts in words, for the tooltip. */
  readonly says?: string;
  readonly url: string;
  /** None while which of the two it is is not known (`issueLinks.tsx`). */
  readonly glyph: ItemLinkMark["glyph"] | undefined;
  /** As the line names it: `#12`, `repo#12`, or the words written there. */
  readonly number: ReactNode;
  readonly title: string | undefined;
  /**
   * `owner/repo#12`, first in the tooltip, where the line itself does not say
   * the repository.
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
        <span
          className="mac-item-link-glyph"
          data-mark={read ? glyph : undefined}
        >
          <Glyph name={glyph} />
        </span>
      )}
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
      {...itemLinkMark(issue)}
      number={`#${String(issue.number)}`}
      title={issue.title}
      menu={menu}
    >
      {(issue.boards ?? []).map((board) => (
        <span key={board.ref} className="mac-badge" data-lane="" title="レーン">
          {laneWords(board)}
        </span>
      ))}
      {/* Not read yet, nothing is said of them: "nobody" is a fact too. */}
      {!isItemRead(issue) ? null : (
        <span className="orchestrator-item-assignees" title="担当者">
          {assigneeWords(issue.assignees) ?? "未割り当て"}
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
      {...itemLinkMark(pull)}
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

export function pullBase(item: NamedItem): string | undefined {
  const base = item.pull?.base;
  if (base === undefined || !fromFork(item)) return base;
  return `${repositoryName(item)}:${base}`;
}
