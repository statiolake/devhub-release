/**
 * What a close of a Workspace would throw away: each thing that could be
 * lost, counted or not known, and what they amount to together.
 */

import type { Sent } from "./sent.js";
import type { DiagnosticCode } from "./close.js";
import { DomainErrorCode, invalid } from "./domainError.js";
import type { WorkspaceId } from "./ids.js";
import { closingInterruptsNothing, interruptsNothing } from "./agent.js";
import {
  agentStops,
  type CloseEnd,
  type Closes,
  endLine,
  fewLines,
  namelessWords,
  unsavedLines,
  closeHeading,
} from "./closing.js";
import { closeWhy } from "./closeFailureWords.js";
import { NO_NAME } from "./editorSession.js";
import type {
  WorktreeDisposition,
  ConfirmationOutcomePurpose,
} from "./intents.js";
import type { ClosingAgent } from "./ongoingWork.js";
import { type Reason } from "./refusal.js";

const GONE_FOR_GOOD = "消すと元に戻せません";

/** One input to the consolidated Workspace close inspection. */
export type ResourceInspection =
  | { readonly kind: "clean" }
  | {
      readonly kind: "busy";
      readonly count: number;
      /** Each by its name and what ends, where each has one: the question's lines. */
      readonly each?: readonly string[];
    }
  | {
      readonly kind: "unknown";
      readonly diagnostic: DiagnosticCode;
      /**
       * What says *why*, when the diagnostic's stock words leave the reader
       * nowhere to go: its words for the person, whoever asked.
       *
       * A Workspace on another machine made this necessary. "Could not verify
       * terminal state", said three times about one unreachable host, names
       * neither the host nor the reason, and the person reading it cannot tell
       * a tmux that refused a command from a machine that is simply not there.
       * The diagnostic stays the category; this is the fact.
       */
      readonly reason?: Reason;
    };

export const CLEAN = {
  kind: "clean",
} as const satisfies ResourceInspection;

export function busy(
  count: number,
): Extract<ResourceInspection, { kind: "busy" }> {
  if (count === 0) {
    throw invalid(DomainErrorCode.InvalidBusyCount);
  }
  return { kind: "busy", count };
}

/**
 * What the Agents in a Workspace amount to, for a close.
 *
 * Only the ones stopping would interrupt are counted — `closingInterruptsNothing` says
 * which, and it is the same predicate `Cmd+Q X` on a single Agent reads, so a
 * workspace full of idle Agents closes with no question and stops them on the
 * way out. Counting every Agent is what made "close this workspace" ask about
 * three Agents that were all sitting at a prompt.
 */
export function agentsInspection(
  agents: readonly (Parameters<typeof closingInterruptsNothing>[0] & {
    readonly label: string;
  })[],
): ResourceInspection {
  return busyEnds(
    agents
      .filter((agent) => !closingInterruptsNothing(agent))
      .map((agent) => ({
        label: agent.label,
        shown:
          agentStops({
            status: agent.status,
            interruptsNothing: interruptsNothing(agent),
            ongoing: { ...agent.reading, draftEnds: agent.draftEnds },
          })?.shown ?? "",
      })),
  );
}

/** So many in the way, or none. */
export function busyIfAny(
  count: number,
): Exclude<ResourceInspection, { kind: "unknown" }> {
  return count === 0 ? CLEAN : busy(count);
}

/** What is busy, each by its name. */
export function busyEnds(ends: readonly CloseEnd[]): ResourceInspection {
  return ends.length === 0
    ? CLEAN
    : { kind: "busy", count: ends.length, each: ends.map(endLine) };
}

export function unknownResource(
  diagnostic: DiagnosticCode,
  reason?: Reason,
): ResourceInspection {
  return reason === undefined
    ? { kind: "unknown", diagnostic }
    : { kind: "unknown", diagnostic, reason };
}

/**
 * What a Workspace's workbench holds that a close would throw away.
 *
 * Its own type rather than a `ResourceInspection`, because the confirmation
 * says *which* — the tabs by name — and a count is not that. `unsaved` is
 * never empty: a workbench with nothing modified is `clean`. `unknown` is a
 * workbench whose answer could not be had, and is asked about, never read as
 * clean.
 */
export type UnsavedEditorsInspection =
  | { readonly kind: "clean" }
  | { readonly kind: "unsaved"; readonly tabs: readonly string[] }
  | {
      readonly kind: "unknown";
      readonly diagnostic: DiagnosticCode;
      readonly reason?: Reason;
    };

export function unsavedEditors(
  tabs: readonly string[],
): UnsavedEditorsInspection {
  return tabs.length === 0 ? { kind: "clean" } : { kind: "unsaved", tabs };
}

/** Resource counts collected before a Workspace close confirmation. */
export interface CloseInspectionInputs {
  readonly agents: ResourceInspection;
  readonly terminalProcesses: ResourceInspection;
  readonly unsavedEditors: UnsavedEditorsInspection;
  /**
   * The commits no branch has that go with its worktree, where the close
   * removes it: nothing brings them back, so the close goes on with no more
   * of them than this said (`refuseUntoldCommits`).
   */
  readonly looseCommits: ResourceInspection;
  /** What closes with it with nothing to lose, counted: it is no reason to ask. */
  readonly idle: IdleInspection;
}

export interface IdleInspection {
  readonly agents: number;
  readonly terminals: number;
}

export const CLEAN_INSPECTION: CloseInspectionInputs = {
  agents: CLEAN,
  terminalProcesses: CLEAN,
  unsavedEditors: CLEAN,
  looseCommits: CLEAN,
  idle: { agents: 0, terminals: 0 },
};

/** What a worktree's commits no branch has are called, wherever they are said. */
export const LOOSE_COMMITS = "どのブランチにもないコミット";

/** So many of `what`. */
export function countedWords(what: string, count: number): string {
  return `${what} ${String(count)} 件`;
}

/** What cannot be told of a resource: the category's words, then the reason's own. */
function unknownText({
  diagnostic,
  reason,
}: Extract<ResourceInspection, { kind: "unknown" }>): string {
  return closeWhy(diagnostic, reason?.shown);
}

/** A resource's lines: each by its name, or that it is not known. */
function resourceLines(
  what: string,
  resource: ResourceInspection,
): readonly string[] {
  switch (resource.kind) {
    case "clean":
      return [];
    case "busy":
      return resource.each ?? [countedWords(what, resource.count)];
    case "unknown":
      return [`${what}: ${unknownText(resource)}`];
  }
}

/**
 * What was read, said a line each, to whoever asked. Not being able to read one is said as that, never as nothing
 * there: a close ends or discards whatever is there either way.
 */
export function inspectionLines({
  agents,
  terminalProcesses,
  unsavedEditors,
  looseCommits,
}: CloseInspectionInputs): Record<
  Exclude<keyof CloseInspectionInputs, "idle">,
  readonly string[]
> {
  return {
    agents: resourceLines("エージェント", agents),
    terminalProcesses: resourceLines("ターミナル", terminalProcesses),
    unsavedEditors:
      unsavedEditors.kind === "unsaved"
        ? unsavedLines(unsavedEditors.tabs)
        : resourceLines("未保存のファイル", unsavedEditors),
    looseCommits: resourceLines(LOOSE_COMMITS, looseCommits),
  };
}

/** Whether a close is asked about before anything closes. */
export function asksBeforeClose(inspection: CloseInspectionInputs): boolean {
  const { agents, terminalProcesses, unsavedEditors, looseCommits } =
    inspection;
  return [agents, terminalProcesses, unsavedEditors, looseCommits].some(
    ({ kind }) => kind !== "clean",
  );
}

/**
 * Whether the unsaved files can be written before the close. Not where one of
 * them has no name, so no file to be written to, nor where the folder goes
 * with the close: then it says why, and how to keep them.
 */
function savable(
  unsaved: UnsavedEditorsInspection,
  worktree: WorktreeDisposition,
): Pick<Closes, "unsaved" | "says"> {
  if (unsaved.kind === "clean") return {};
  if (unsaved.kind === "unknown") return { unsaved: "unsavable" };
  if (worktree !== "keep")
    return {
      unsaved: "unsavable",
      says: "未保存の変更は、保存しても、ワークツリーのフォルダと一緒に消えます。残すには、キャンセルして、保存してコミットしてから閉じてください。",
    };
  return unsaved.tabs.includes(NO_NAME)
    ? { unsaved: "unsavable", says: namelessWords(NO_NAME) }
    : { unsaved: "savable" };
}

/** What the question says of commits no branch has, which nothing brings back. */
function looseCommitsSay(commits: ResourceInspection): string {
  switch (commits.kind) {
    case "clean":
      return "";
    case "busy":
      return looseCommitsWords(commits.count);
    case "unknown":
      return `${closeWhy(commits.diagnostic)}${LOOSE_COMMITS}は、${GONE_FOR_GOOD}。`;
  }
}

/**
 * All that closing a Workspace does, doing `worktree` with its folder;
 * `agents`: those in it.
 */
export function closesOfInspection(
  inspection: CloseInspectionInputs,
  worktree: WorktreeDisposition,
  agents: readonly ClosingAgent[],
): Closes {
  const { looseCommits, unsavedEditors, idle } = inspection;
  const lines = inspectionLines(inspection);
  const unsaved = savable(unsavedEditors, worktree);
  return {
    ...unsaved,
    lost: [
      ...fewLines(lines.unsavedEditors),
      ...lines.looseCommits,
      // A clean worktree with unsaved editors stops at this question and
      // nowhere else: here the person learns that the folder goes too.
      ...(worktree === "keep"
        ? []
        : ["ワークツリーのフォルダ: ディスクから削除される"]),
    ],
    stops: [...lines.agents, ...lines.terminalProcesses],
    besides: [
      ...(idle.agents === 0
        ? []
        : [`待機中のエージェント ${String(idle.agents)} 件`]),
      ...(idle.terminals === 0
        ? []
        : [`何も実行していないターミナル ${String(idle.terminals)} 件`]),
    ],
    agents,
    says: `${looseCommitsSay(looseCommits)}${unsaved.says ?? ""}`,
  };
}

/**
 * The content-free projection the close confirmation renders. The UI shows
 * these states but never recomputes them.
 */
export interface CloseInspectionProjection extends CloseInspectionInputs {
  readonly workspaceId: WorkspaceId;
  readonly workspaceLabel: string;
}

export function closeInspectionProjection(
  workspace: WorkspaceId,
  workspaceLabel: string,
  inputs: CloseInspectionInputs,
): CloseInspectionProjection {
  return { workspaceId: workspace, workspaceLabel, ...inputs };
}

/** What a question says of commits no branch has, which nothing brings back. */
export function looseCommitsWords(count: number): string {
  return `${LOOSE_COMMITS}が ${String(count)} 件あります。${GONE_FOR_GOOD}。残すには、キャンセルして、先にブランチを作ってください。`;
}

/** What a close's confirmation is headed; `agentName`, where it is known. */
export function confirmationHeading(
  purpose: Sent<
    ConfirmationOutcomePurpose,
    { kind: true; inspection: { workspaceLabel: true } }
  >,
  agentName?: string,
): string {
  const agent =
    agentName === undefined ? "このエージェント" : `「${agentName}」`;
  switch (purpose.kind) {
    case "workspace_close":
      return closeHeading(purpose.inspection.workspaceLabel);
    case "agent_close":
      return agentName === undefined
        ? "このエージェントを閉じますか？"
        : closeHeading(agentName);
    case "agent_restart":
      return `${agent}のセッションを再起動しますか？`;
  }
}

/** How many there are of what a close would end. */
export function busyCount(
  resource:
    | Extract<ResourceInspection, { kind: "busy" }>
    | { readonly kind: "clean" | "unknown" | "not_checked" },
): number {
  return resource.kind === "busy" ? resource.count : 0;
}
