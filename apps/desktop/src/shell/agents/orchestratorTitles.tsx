/**
 * What the Orchestrator's board names things by: a title, the id small beside
 * it. One index per board, built once and shared by every place that names
 * something.
 */
import type {
  EscalationNumber,
  TaskNumber,
} from "../../model/orchestrationNumbers.js";
import {
  linkId,
  isItemRead,
  itemId,
  type GitHubItemId,
  type NamedItem,
} from "../../model/github";
import type { ReactNode } from "react";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { RefLink } from "../conversation/RefLink";
import { sigilSpans } from "../conversation/textLinks";
import { useAgentsPartIfAny } from "./AgentsContext";
import { cardItemsOf } from "../../model/tasks.js";

export interface BoardTitles {
  task(number: TaskNumber): string | undefined;
  escalation(number: EscalationNumber): string | undefined;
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
  const tasks = new Map<TaskNumber, string>();
  const escalations = new Map<EscalationNumber, string>();
  const items = new Map<GitHubItemId, NamedItem>();
  for (const gate of board.plan.gates)
    for (const { item } of gate.conditions)
      if (item !== undefined) items.set(itemId(item), item);
  for (const task of board.tasks) {
    tasks.set(task.number, task.title);
    for (const one of task.escalations) escalations.set(one.number, one.title);
    for (const item of cardItemsOf(task))
      if (isItemRead(item) || !items.has(itemId(item)))
        items.set(itemId(item), item);
  }
  const titles: BoardTitles = {
    task: (number) => tasks.get(number),
    escalation: (number) => escalations.get(number),
    item: (url) => items.get(linkId(url)),
  };
  built.set(board, titles);
  return titles;
}

export function useBoardTitles(): BoardTitles {
  return boardTitles(useAgentsPartIfAny("board"));
}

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

/** The ids `text` names that the board has a title for, in order. */
function named(text: string, titles: BoardTitles) {
  return sigilSpans(text).flatMap((span) => {
    const title =
      span.kind === "escalation"
        ? titles.escalation(span.number)
        : titles.task(span.number);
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
