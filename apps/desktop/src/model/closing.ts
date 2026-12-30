/**
 * What closing something does, and the one question that says it before it is
 * done (`docs/window-and-pages.md`, "A close asks once, then acts").
 */

import { UNSAVED } from "./editorSession.js";
import type { QuestionFact } from "./facts.js";
import { interruptsNothing } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";
import {
  agentsComeBack,
  type ClosingAgent,
  ongoingLoss,
  type OngoingWork,
  type LossWords,
} from "./ongoingWork.js";
import { fewOf } from "./cutText.js";

export const CLOSE_WORKSPACE = "ワークスペースを閉じる";

export interface CloseEnd {
  readonly label: string;
  readonly shown: string;
}

export interface Closes {
  /** What is gone for good unless it is saved. */
  readonly lost: readonly string[];
  /** What is at work and ends. */
  readonly stops: readonly string[];
  /** What closes with them, with nothing to lose or to stop. */
  readonly besides?: readonly string[];
  /** The Agents that close: what stays of them is said. */
  readonly agents: readonly ClosingAgent[];
  /** What else the person has to know first. */
  readonly says?: string;
  /**
   * The changes among `lost` that are not saved: whether each can be written
   * to its file first. Undefined: there are none.
   */
  readonly unsaved?: "savable" | "unsavable";
}

export function endLine({ label, shown }: CloseEnd): string {
  return `「${label}」: ${shown}`;
}

export const CLOSE_ANSWERS = {
  close: "閉じる",
  discard: "保存せずに閉じる",
  save: "保存して閉じる",
  keep: "キャンセル",
  force: "強制的に停止する",
} as const;

/** What the close by force does, offered once the close itself has failed. */
export function forceSays(
  of: "agent" | "workspace",
  { removesFolder }: { readonly removesFolder: boolean },
): string {
  return [
    `「${CLOSE_ANSWERS.force}」は、後始末ができなくても閉じます。止められずに残った処理は、マシンに接続できるときに DevHub が止めます。`,
    ...(of === "workspace" ? [`${UNSAVED}があれば失われます。`] : []),
    ...(removesFolder
      ? ["ワークツリーのフォルダは、削除できなければ残ります。"]
      : []),
  ].join("");
}

export const closeAsked = (what: string): string => `${what}を閉じますか？`;

export function closeHeading(what: string | number): string {
  return closeAsked(
    typeof what === "number" ? `${String(what)} 個のペーン` : `「${what}」`,
  );
}

export function closeFacts({
  lost,
  stops,
  besides = [],
}: Closes): readonly QuestionFact[] {
  return [
    { label: "失われるもの", values: lost },
    { label: "止まるもの", values: stops },
    { label: "ほかに閉じるもの", values: besides },
  ].filter(({ values }) => values.length > 0);
}

/** The sentence under the heading; empty: the facts say it all. */
export function closeSays({ says = "", agents }: Closes): string {
  return `${says}${agentsComeBack(agents)}`;
}

export function closeAnswers({ lost, stops, unsaved }: Closes): {
  readonly saves: false | "default" | "alternative";
  readonly close: string;
} {
  return {
    saves:
      unsaved !== "savable"
        ? false
        : stops.length === 0 && lost.length > 0
          ? "default"
          : "alternative",
    close: unsaved === "savable" ? CLOSE_ANSWERS.discard : CLOSE_ANSWERS.close,
  };
}

/** The same in lines, for where words are all there is (a refusal). */
export function closeLines(closes: Closes): string {
  const says = closeSays(closes);
  return [
    ...closeFacts(closes).flatMap(({ label, values }) => [
      `${label}:`,
      ...values,
    ]),
    ...(says === "" ? [] : [says]),
  ].join("\n");
}

function interrupted(status: AgentStatus): LossWords {
  switch (status) {
    case "working":
      return { said: "a turn is in progress", shown: "進行中のターン" };
    case "background":
      return {
        said: "something it started still runs in the background",
        shown: "バックグラウンドで動いている処理",
      };
    case "waiting":
      return {
        said: "it is waiting for an answer",
        shown: "回答を待っている質問",
      };
    case "error":
      return {
        said: "it stopped on an error nobody has dealt with yet",
        shown: "まだ対応していないエラー",
      };
    case "unknown":
      return {
        said: "its state is not known, so it may be busy",
        shown: "状態が分からないため、作業中かもしれない処理",
      };
    case "idle":
      return { said: "it is idle", shown: "待機中のエージェント" };
  }
}

/**
 * What ends with an Agent, its turn, its loop and its goal, said to each
 * reader. Undefined: nothing does.
 */
export function agentStops(
  agent: Parameters<typeof interruptsNothing>[0],
  ongoing: OngoingWork,
): LossWords | undefined {
  const stops = [
    interruptsNothing(agent) ? undefined : interrupted(agent.status),
    ongoingLoss(ongoing),
  ].filter((each) => each !== undefined);
  return stops.length === 0
    ? undefined
    : {
        said: stops.map((each) => each.said).join(", and "),
        shown: stops.map((each) => each.shown).join("、"),
      };
}

const UNSAVED_SHOWN = 5;

export function unsavedLines(names: readonly string[]): readonly string[] {
  return names.map((label) => endLine({ label, shown: UNSAVED }));
}

export function fewLines(lines: readonly string[]): readonly string[] {
  return fewOf(lines, UNSAVED_SHOWN, `件の${UNSAVED}`);
}

export function namelessWords(name: string): string {
  return `${name} はファイル名がないので、ここでは保存できません。残すには、キャンセルして、エディタで :w <ファイル名> を実行してから閉じてください。`;
}
