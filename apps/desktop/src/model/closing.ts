/**
 * What closing something does, and the one question that says it before it is
 * done: the same whatever closes (panes, an Agent, a Workspace) and whoever
 * asks (`PaneService`, `CloseConfirmation.tsx`). It says all that is lost,
 * then all that stops, each a line, then what comes back.
 */

import type { AgentStatus } from "./agentStatus.js";
import {
  agentsComeBack,
  type ClosingAgent,
  ongoingLoss,
  type OngoingWork,
} from "./ongoingWork.js";

/** What closing one thing ends, by the name it has on screen. */
export interface CloseEnd {
  readonly label: string;
  readonly shown: string;
}

/** All that a close does. */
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

/** One thing's line in the question. */
export function endLine({ label, shown }: CloseEnd): string {
  return `「${label}」: ${shown}`;
}

/** The question's answers, as they are called wherever it is asked. */
export const CLOSE_ANSWERS = {
  close: "閉じる",
  discard: "保存せずに閉じる",
  save: "保存して閉じる",
  keep: "キャンセル",
} as const;

/** What the question is headed: what closes, by its name, or how many panes. */
export function closeHeading(what: string | number): string {
  return typeof what === "number"
    ? `${String(what)} 個のペーンを閉じますか？`
    : `「${what}」を閉じますか？`;
}

/** What it is about, as the dialog draws it (`Facts.tsx`): each that there is. */
export function closeFacts({ lost, stops, besides = [] }: Closes): readonly {
  readonly label: string;
  readonly values: readonly string[];
}[] {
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

/**
 * The answers there are. Return saves only where nothing else is lost or
 * stopped: it never ends what is at work.
 */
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

/** What a turn in `status` that is stopped was at, said to each reader. */
function interrupted(status: AgentStatus): {
  readonly said: string;
  readonly shown: string;
} {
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
 * What ends with an Agent, said to each reader: its turn, where closing it
 * interrupts one (`interruptsNothing`), and its loop and its goal. Undefined:
 * nothing does.
 */
export function agentStops(agent: {
  readonly status: AgentStatus;
  readonly interruptsNothing: boolean;
  readonly ongoing: OngoingWork;
}): { readonly said: string; readonly shown: string } | undefined {
  const stops = [
    agent.interruptsNothing ? undefined : interrupted(agent.status),
    ongoingLoss(agent.ongoing),
  ].filter((each) => each !== undefined);
  return stops.length === 0
    ? undefined
    : {
        said: stops.map((each) => each.said).join(", and "),
        shown: stops.map((each) => each.shown).join("、"),
      };
}

/** How many files the question names before it says how many more. */
const UNSAVED_SHOWN = 5;

/** The unsaved files a Workspace closes with, a line each. */
export function unsavedLines(names: readonly string[]): readonly string[] {
  return names.map((label) => endLine({ label, shown: UNSAVED }));
}

/** Of `unsavedLines`, those a question has room for, and how many more. */
export function fewLines(lines: readonly string[]): readonly string[] {
  const more = lines.length - UNSAVED_SHOWN;
  return more <= 0
    ? lines
    : [...lines.slice(0, UNSAVED_SHOWN), `ほか ${String(more)} 件の${UNSAVED}`];
}

/** What is lost of a file that is not saved. */
export const UNSAVED = "保存していない変更";

/** Why a buffer without a file is not saved from the question, and how to keep it. */
export function namelessWords(name: string): string {
  return `${name} はファイル名がないので、ここでは保存できません。残すには、キャンセルして、エディタで :w <ファイル名> を実行してから閉じてください。`;
}
