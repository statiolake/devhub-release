/**
 * What the Orchestrator screen names things by: a task, a question, an
 * Issue or a pull request by its title, the id small beside it — 「オーケ
 * ストレーター開いてポップアップとか見たときそいつのタイトル表示して」.
 * One index per board (the tasks' own Issues and pull requests, as DevHub
 * last read them, and each gate condition's item, `GateWire`), built once
 * for that board and shared by every place that names something.
 */
import type { TaskId, EscalationId } from "../../model/orchestrationIds";
import { linkKey, gitHubItemKey, type NamedItem } from "../../model/github";
import type { ReactNode } from "react";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { RefLink } from "../conversation/RefLink";
import { sigilSpans } from "../conversation/textLinks";
import { useAgentsPartIfAny } from "./AgentsContext";

export interface BoardTitles {
  task(id: TaskId): string | undefined;
  escalation(id: EscalationId): string | undefined;
  item(url: string): NamedItem | undefined;
}

const NONE: BoardTitles = {
  task: () => undefined,
  escalation: () => undefined,
  item: () => undefined,
};

const built = new WeakMap<OrchestratorBoardWire, BoardTitles>();

export function boardTitles(
  board: OrchestratorBoardWire | undefined,
): BoardTitles {
  if (board === undefined) return NONE;
  const known = built.get(board);
  if (known !== undefined) return known;
  const tasks = new Map<TaskId, string>();
  const escalations = new Map<EscalationId, string>();
  const items = new Map<string, NamedItem>();
  for (const gate of board.plan.gates)
    for (const { item } of gate.conditions)
      if (item !== undefined) items.set(gitHubItemKey(item), item);
  for (const task of board.tasks) {
    tasks.set(task.id, task.title);
    for (const one of task.escalations) escalations.set(one.id, one.title);
    for (const item of [task.issue ?? [], task.pulls ?? []].flat())
      if (item.state !== undefined || !items.has(gitHubItemKey(item)))
        items.set(gitHubItemKey(item), item);
  }
  const titles: BoardTitles = {
    task: (id) => tasks.get(id),
    escalation: (id) => escalations.get(id),
    item: (url) => items.get(linkKey(url)),
  };
  built.set(board, titles);
  return titles;
}

/** The board's titles: one index per board, whoever asks. */
export function useBoardTitles(): BoardTitles {
  return boardTitles(useAgentsPartIfAny("board"));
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
      {title}
      <span className="orchestrator-card-id">（{id}）</span>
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
  return <>{linkedRefs(text, titles, linked)}</>;
}

/** The ids `text` names that the board has a title for, with it, in order. */
function named(text: string, titles: BoardTitles) {
  return sigilSpans(text).flatMap((span) => {
    const title =
      span.kind === "escalation"
        ? titles.escalation(span.id)
        : titles.task(span.id);
    return title === undefined ? [] : [{ ...span, title }];
  });
}

/**
 * Where the words go on after an id drawn with its title: past the space
 * that parted a bare 「%7」 from the next word, which the title's full-width
 * parenthesis does by itself. A sign with a space on both its sides (` / `)
 * keeps them.
 */
function onFrom(text: string, end: number): number {
  return /^ (?![^\p{L}\p{N}] )\S/u.test(text.slice(end)) ? end + 1 : end;
}

export function linkedRefs(
  text: string,
  titles: BoardTitles,
  linked = false,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of named(text, titles)) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    const titled = (
      <Titled title={span.title} id={text.slice(span.start, span.end)} />
    );
    parts.push(
      linked ? (
        <RefLink key={span.start} to={span}>
          {titled}
        </RefLink>
      ) : (
        <span key={span.start}>{titled}</span>
      ),
    );
    at = span.title === "" ? span.end : onFrom(text, span.end);
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** `linkedRefs` as text alone, for a name. */
export function refText(text: string, titles: BoardTitles): string {
  let said = "";
  let at = 0;
  for (const span of named(text, titles)) {
    if (span.title === "") continue;
    said += `${text.slice(at, span.start)}${span.title}（${text.slice(span.start, span.end)}）`;
    at = onFrom(text, span.end);
  }
  return said + text.slice(at);
}
