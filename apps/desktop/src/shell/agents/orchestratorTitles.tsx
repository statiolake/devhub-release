/**
 * What the Orchestrator screen names things by: a task, a question, an
 * Issue or a pull request by its title, the id small beside it — 「オーケ
 * ストレーター開いてポップアップとか見たときそいつのタイトル表示して」.
 * One index per board (the tasks' own Issues and pull requests, as DevHub
 * last read them, and each gate condition's item, `GateWire`), built once
 * for that board and shared by every place that names something.
 */
import type { ReactNode } from "react";
import type {
  GateItemWire,
  OrchestratorBoardWire,
  TaskIssueWire,
  TaskPullWire,
  TaskWire,
} from "../../ipc/contract";
import { RefLink } from "../conversation/RefLink";
import { sigilSpans } from "../conversation/textLinks";
import { useAgentsPartIfAny } from "./AgentsContext";

/** An Issue or a pull request, by its URL: what its row shows of it. */
export type TitledItem =
  | { readonly kind: "issue"; readonly issue: TaskIssueWire }
  | { readonly kind: "pull"; readonly pull: TaskPullWire };

export interface BoardTitles {
  task(id: number): string | undefined;
  escalation(id: number): string | undefined;
  item(url: string): TitledItem | undefined;
}

const NONE: BoardTitles = {
  task: () => undefined,
  escalation: () => undefined,
  item: () => undefined,
};

const built = new WeakMap<OrchestratorBoardWire, BoardTitles>();

const GITHUB_ITEM =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)/u;

/** A gate condition's item, as a row's wire. */
export function gateItemRow(item: GateItemWire): TitledItem | undefined {
  const match = GITHUB_ITEM.exec(item.url);
  if (match === null) return undefined;
  const repo = match[1]!;
  const number = Number(match[3]);
  const title = item.title === undefined ? {} : { title: item.title };
  return item.kind === "pr"
    ? {
        kind: "pull",
        pull: { url: item.url, repo, number, ...title, state: item.state },
      }
    : {
        kind: "issue",
        issue: {
          url: item.url,
          repo,
          number,
          ...title,
          state: item.state === "open" ? "open" : "closed",
        },
      };
}

/** A URL's key: without a trailing slash, query or fragment. */
function keyOf(url: string): string {
  return GITHUB_ITEM.exec(url)?.[0] ?? url;
}

export function boardTitles(
  board: OrchestratorBoardWire | undefined,
): BoardTitles {
  if (board === undefined) return NONE;
  const known = built.get(board);
  if (known !== undefined) return known;
  const tasks = new Map<number, string>();
  const escalations = new Map<number, string>();
  const items = new Map<string, TitledItem>();
  const all: readonly TaskWire[] = [
    ...board.answer,
    ...board.inProgress,
    ...board.waiting,
  ];
  for (const gate of board.plan.gates)
    for (const one of gate.conditions) {
      const row = one.item === undefined ? undefined : gateItemRow(one.item);
      if (row !== undefined) items.set(keyOf(one.item!.url), row);
    }
  for (const task of all) {
    tasks.set(task.id, task.title);
    for (const one of task.escalations) escalations.set(one.id, one.title);
    // A task's own rows say more (CI, the diff, lanes): they win.
    for (const issue of task.issue === undefined ? [] : [task.issue])
      if (issue.title !== undefined || !items.has(keyOf(issue.url)))
        items.set(keyOf(issue.url), { kind: "issue", issue });
    for (const pull of task.pulls ?? [])
      if (pull.title !== undefined || !items.has(keyOf(pull.url)))
        items.set(keyOf(pull.url), { kind: "pull", pull });
  }
  // The escalations about no task are on the board too: `!N` names them.
  for (const one of board.untasked ?? []) escalations.set(one.id, one.title);
  const titles: BoardTitles = {
    task: (id) => tasks.get(id),
    escalation: (id) => escalations.get(id),
    item: (url) => items.get(keyOf(url)),
  };
  built.set(board, titles);
  return titles;
}

/** The board's titles: one index per board, whoever asks. */
export function useBoardTitles(): BoardTitles {
  return boardTitles(useAgentsPartIfAny("board"));
}

/** An Issue's or a pull request's title, when it was read. */
export function itemTitle(item: TitledItem | undefined): string | undefined {
  return item?.kind === "issue" ? item.issue.title : item?.pull.title;
}

/** In a list: 「title (id)」, or the id alone when the title is unknown. */
export function Titled({
  title,
  id,
}: {
  readonly title: string | undefined;
  readonly id: string;
}) {
  if (title === undefined || title === "")
    return <span className="orchestrator-card-id">{id}</span>;
  return (
    <span className="orchestrator-titled">
      {title} <span className="orchestrator-card-id">({id})</span>
    </span>
  );
}

/**
 * Words that name things by id (a fork's 「!12 の対応」, a rule's
 * `ladder %7`): each `%N` (a task) and `!N` (an escalation) with its title
 * beside it, when the board has it; the words as they are otherwise.
 * `linked`: each also a link to it (`RefLink.tsx`) — not where the words
 * are themselves inside a button.
 */
export function RefWords({
  text,
  linked = false,
}: {
  readonly text: string;
  readonly linked?: boolean;
}) {
  const titles = useBoardTitles();
  return <>{refWords(text, titles, linked)}</>;
}

export function refWords(
  text: string,
  titles: BoardTitles,
  linked = false,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of sigilSpans(text)) {
    const title =
      span.kind === "escalation"
        ? titles.escalation(span.id)
        : titles.task(span.id);
    if (title === undefined) continue;
    if (span.start > at) parts.push(text.slice(at, span.start));
    const titled = (
      <Titled title={title} id={text.slice(span.start, span.end)} />
    );
    parts.push(
      linked ? (
        <RefLink key={span.start} kind={span.kind} id={span.id}>
          {titled}
        </RefLink>
      ) : (
        <span key={span.start}>{titled}</span>
      ),
    );
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}
