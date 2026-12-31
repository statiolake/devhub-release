/**
 * What stands in the way of going on with an earlier session, and how it is
 * said: one sentence per obstacle, in one place (`docs/agent-gui.md`,
 * "Resumable is one fact").
 *
 * A task's agent's folder is asked at the moments its session is: when it
 * stops, and when its resume is asked for. Its pill is drawn from its record
 * and what main holds in memory (the profiles, the open workspaces, the
 * worktrees DevHub removed), never the filesystem or the CLI's store; what
 * changed since the record is found by the resume, which writes the record
 * again.
 *
 * A removed worktree is never an obstacle: it is made again, on its branch, or
 * on a new one cut from the default branch when its branch is gone or was never
 * recorded (`main/shell/sessionWorktree.ts`).
 */

/** Of a CLI none of whose sessions DevHub goes on with. */
export const NOT_RESUMED = "DevHub はそのセッションを再開できません";
/** Of an Agent that never had one. */
export const NO_SESSION_YET =
  "CLI がセッションを決める前に止まったので、続ける会話がありません";
/** Why the CLI of a conversation is not changed. */
export const NOT_IN_ANOTHER_CLI = "会話は別の CLI では続けられない";

import { ok, refused, type Result } from "./result.js";
import {
  cliNamed,
  isFollowedKind,
  type SessionNameKind,
} from "./agentProfile.js";
import { type TaskAgent, lastSession, placeRan } from "./taskAgents.js";
import type { SessionId } from "./ids.js";
import { Refusal } from "./refusal.js";
import { baseName } from "./pathNames.js";

export type ResumeObstacle =
  | {
      /**
       * The CLI, asked by the session's id (`sessionPresent`), no longer keeps
       * the session where it ran.
       */
      readonly kind: "session_gone";
      readonly cli: string;
      readonly folder: string;
    }
  | {
      /** It stopped before its CLI named a session: no id to go on with. */
      readonly kind: "no_session";
      readonly agent: string;
    }
  | {
      /**
       * Its record keeps no folder, machine or profile (written before
       * DevHub kept them): no place to go on with the session in.
       */
      readonly kind: "place_unknown";
      readonly agent: string;
    }
  | {
      readonly kind: "cli_unresumable";
      readonly cli: string;
    }
  | {
      /** The profile asked for runs another CLI than the one it ran. */
      readonly kind: "profile_cli_mismatch";
      readonly profile: string;
      /** CLIs, by name. */
      readonly ran: string;
      readonly runs: string;
    }
  | {
      /** Where it ran is a file now. */
      readonly kind: "folder_file";
      readonly folder: string;
    }
  | {
      /**
       * Its folder is gone and is a worktree of no clone DevHub can find
       * (`clones` empty), or of more than one: nothing says which makes it
       * again.
       */
      readonly kind: "clone_unknown";
      readonly folder: string;
      readonly clones: readonly string[];
    }
  | {
      /** The profile it ran as is no longer configured. */
      readonly kind: "profile_gone";
      readonly profile: string;
    };

/**
 * What a task agent's folder was found to be, kept on its record
 * (`TaskAgent.folderGone`): `clones` are those then known.
 */
export type FolderObstacle = Extract<
  ResumeObstacle,
  { readonly kind: "folder_file" | "clone_unknown" }
>;

export function isFolderObstacle(
  obstacle: ResumeObstacle,
): obstacle is FolderObstacle {
  return obstacle.kind === "folder_file" || obstacle.kind === "clone_unknown";
}

/**
 * A resume refused before anything is opened or drawn. Its message is the
 * program's own (the `devhub` CLI prints it, the journal keeps it).
 */
export class ResumeRefused extends Refusal {
  constructor(
    readonly obstacle: ResumeObstacle,
    message: string = obstacleInEnglish(obstacle),
  ) {
    super(message, obstacleSaid(obstacle));
    this.name = "ResumeRefused";
  }
}

export const START_ANEW = "新しいエージェントを始めてください";

const removed = (folder: string): string =>
  `ワークツリー ${baseName(folder)} は削除済みで、作り直す元`;

/** What is in the way, then what the person can do about it. */
export function obstacleSaid(obstacle: ResumeObstacle): string {
  switch (obstacle.kind) {
    case "session_gone":
      return `${obstacle.cli} にこのセッションの記録が残っていないため（${obstacle.folder}）、会話を続けられません。${START_ANEW}。`;
    case "no_session":
      return `「${obstacle.agent}」は ${NO_SESSION_YET}。${START_ANEW}。`;
    case "place_unknown":
      return `「${obstacle.agent}」はどのフォルダとプロファイルで動いていたかが記録されていないため、会話を続けられません。${START_ANEW}。`;
    case "cli_unresumable":
      return `${obstacle.cli} のセッションは DevHub から再開できません。${START_ANEW}。`;
    case "profile_cli_mismatch":
      return `この会話は ${obstacle.ran} のものですが、プロファイル「${obstacle.profile}」は ${obstacle.runs} を起動します。${NOT_IN_ANOTHER_CLI}ため、${obstacle.runs} で始めるには新しいエージェントが必要です。${obstacle.ran} のプロファイルなら切り替えられます。`;
    case "folder_file":
      return `セッションを実行していた ${obstacle.folder} は、いまはフォルダではなくファイルです。フォルダに戻すと再開できます。そうでなければ${START_ANEW}。`;
    case "clone_unknown":
      return obstacle.clones.length === 0
        ? `${removed(obstacle.folder)}のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。`
        : `${removed(obstacle.folder)}になりうるリポジトリが複数あります（${obstacle.clones.join("、")}）。どれから作り直すか決められないため、${START_ANEW}。`;
    case "profile_gone":
      return `プロファイル「${obstacle.profile}」はもう DevHub の設定にありません。設定に戻すと再開できます。そうでなければ${START_ANEW}。`;
  }
}

/**
 * Whether the person can take the obstacle away and go on with the same
 * conversation; else a new Agent is all there is.
 */
export function obstacleYields(obstacle: ResumeObstacle): boolean {
  switch (obstacle.kind) {
    case "folder_file":
    case "profile_gone":
    case "profile_cli_mismatch":
      return true;
    case "clone_unknown":
      return obstacle.clones.length === 0;
    case "session_gone":
    case "no_session":
    case "place_unknown":
    case "cli_unresumable":
      return false;
  }
}

export function obstacleInEnglish(obstacle: ResumeObstacle): string {
  switch (obstacle.kind) {
    case "session_gone":
      return `${obstacle.cli} no longer has the session it ran in ${obstacle.folder} (deleted, or pruned).`;
    case "no_session":
      return `${obstacle.agent} stopped before its CLI named a session, so there is no conversation to go on with.`;
    case "place_unknown":
      return `${obstacle.agent} was recorded without its folder or profile, so DevHub cannot tell where to go on with its session.`;
    case "cli_unresumable":
      return `${obstacle.cli} sessions cannot be resumed by DevHub.`;
    case "profile_cli_mismatch":
      return `the session is ${obstacle.ran}'s, and the profile '${obstacle.profile}' runs ${obstacle.runs}: a session cannot go on under another CLI.`;
    case "folder_file":
      return `${obstacle.folder} is now a file: there is no folder to resume in.`;
    case "clone_unknown":
      return obstacle.clones.length === 0
        ? `${obstacle.folder} no longer exists, and it is not a worktree of a clone DevHub can find.`
        : `${obstacle.folder} no longer exists, and more than one clone could check it out again: ${obstacle.clones.join(", ")}.`;
    case "profile_gone":
      return `the profile '${obstacle.profile}' is no longer configured.`;
  }
}

/** All a resume of a stopped task Agent starts from, as its record has it. */
export interface RecordedRun
  extends Required<Pick<TaskAgent, "folder" | "machine" | "profileId">> {
  readonly sessionId: SessionId;
  readonly kind: SessionNameKind;
}

/**
 * The session an Agent that ran a `kind` CLI goes on in, or why there is none:
 * a task's agent's, and one closed.
 */
export function resumableSession({
  name,
  session: sessionId,
  kind,
}: {
  readonly name: string;
  readonly session: SessionId | undefined;
  readonly kind: string | undefined;
}): Result<
  Pick<RecordedRun, "sessionId" | "kind">,
  Extract<ResumeObstacle, { readonly kind: "no_session" | "cli_unresumable" }>
> {
  if (sessionId === undefined && (kind === undefined || isFollowedKind(kind)))
    return refused({ kind: "no_session", agent: name });
  if (sessionId === undefined || !isFollowedKind(kind))
    return refused({ kind: "cli_unresumable", cli: cliNamed(kind) });
  return ok({ sessionId, kind });
}

/** What `agent` can go on from, or what of it is missing. */
export function recordedRun(
  agent: TaskAgent,
): Result<
  RecordedRun,
  Extract<
    ResumeObstacle,
    { readonly kind: "no_session" | "place_unknown" | "cli_unresumable" }
  >
> {
  const { profileId, name, kind } = agent;
  const ran = placeRan(agent);
  const goesOn = resumableSession({ name, session: lastSession(agent), kind });
  if (goesOn.kind === "refused" && goesOn.refusal.kind === "no_session")
    return refused(goesOn.refusal);
  if (ran === undefined || profileId === undefined)
    return refused({ kind: "place_unknown", agent: agent.name });
  if (goesOn.kind === "refused") return refused(goesOn.refusal);
  return ok({
    sessionId: goesOn.value.sessionId,
    kind: goesOn.value.kind,
    folder: ran.root,
    machine: ran.machine,
    profileId,
  });
}
