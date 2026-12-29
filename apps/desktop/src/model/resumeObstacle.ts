/**
 * What stands in the way of going on with an earlier session, and how it is
 * said.
 *
 * A resume is checked before anything is drawn: from facts DevHub reads
 * cheaply (the folder, the clone it is a worktree of, the CLI's own record of
 * the session) the one thing it needs that is no longer there is named here,
 * once, with what the person can do about it. The resume reads the facts
 * when it is asked for and refuses (`ResumeRefused`) with that sentence in
 * a notice. Whether the CLI still keeps the session is asked by its id
 * (`sessionPresent`), never by finding it in a listing of the newest, and
 * only when it matters: once when a task's agent stops, and again when its
 * resume is asked for; the answer is its record (`TaskAgent.sessionGone`).
 * Its folder is asked the same way, at the same moments: a folder that is a
 * file now, or gone with no one clone to make it again, is its record
 * (`TaskAgent.folderGone`, a `FolderObstacle`). A task's agent's pill is
 * drawn from its record and what main holds in memory (the profiles, the
 * open workspaces, the worktrees DevHub removed), never the filesystem or
 * the CLI's store, so it offers no resume known to be refused
 * (`TaskAgentWire.obstacle`); what changed since the record is found by
 * the resume, which writes the record again.
 *
 * A removed worktree is never one: it is made again, on its branch, or on a
 * new one cut from the default branch when its branch is gone or was never
 * recorded (`shell/sessionWorktree.ts`).
 *
 * One sentence per obstacle, in one place.
 */

import {
  cliNamed,
  isFollowedKind,
  type SessionNameKind,
} from "./agentProfile.js";
import type { TaskAgent } from "./taskAgents.js";
import type { SessionId } from "./ids.js";
import { Refusal } from "./refusal.js";
import { baseName } from "./pathNames.js";
import { lastSession } from "./taskAgents.js";

export type ResumeObstacle =
  | {
      /**
       * Asked of the CLI by the session's id (`sessionPresent`): it no
       * longer keeps the session where it ran.
       */
      readonly kind: "session_gone";
      /** The CLI's name ("Claude"). */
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
      /** It ran a CLI whose sessions DevHub cannot resume. */
      readonly kind: "cli_unresumable";
      readonly cli: string;
    }
  | {
      /** The profile asked for runs another CLI than the one it ran. */
      readonly kind: "profile_cli_mismatch";
      readonly profile: string;
      /** The CLI it ran, and the one the profile runs. */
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
 * What a task agent's folder was found to be, when it was asked (its stop,
 * a resume): a file, or gone with the clones then known to make it again
 * (none, or more than one). Kept on its record (`TaskAgent.folderGone`).
 */
export type FolderObstacle = Extract<
  ResumeObstacle,
  { readonly kind: "folder_file" | "clone_unknown" }
>;

/** The obstacles a folder is: kept on the record when found. */
export function isFolderObstacle(
  obstacle: ResumeObstacle,
): obstacle is FolderObstacle {
  return obstacle.kind === "folder_file" || obstacle.kind === "clone_unknown";
}

/**
 * A resume that cannot start, refused before anything is opened or drawn:
 * what is in the way, typed. Its message is the program's own (the
 * `devhub` CLI prints it, the journal keeps it); what the person is shown
 * is `obstacleSaid(obstacle)`, never the message.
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

/** What to do where a conversation cannot go on. */
export const START_ANEW = "新しいエージェントを始めてください";

/**
 * The obstacle, as the row and the notice say it: what is in the way, then
 * what the person can do about it.
 */
export function obstacleSaid(obstacle: ResumeObstacle): string {
  switch (obstacle.kind) {
    case "session_gone":
      return `${obstacle.cli} にこのセッションの記録が残っていないため（${obstacle.folder}）、会話を続けられません。${START_ANEW}。`;
    case "no_session":
      return `「${obstacle.agent}」は CLI がセッションを作る前に止まったため、続ける会話がありません。${START_ANEW}。`;
    case "place_unknown":
      return `「${obstacle.agent}」はどのフォルダとプロファイルで動いていたかが記録されていないため、会話を続けられません。${START_ANEW}。`;
    case "cli_unresumable":
      return `${obstacle.cli} のセッションは DevHub から再開できません。${START_ANEW}。`;
    case "profile_cli_mismatch":
      return `この会話は ${obstacle.ran} のものですが、プロファイル「${obstacle.profile}」は ${obstacle.runs} を起動します。会話は別の CLI では続けられないため、${obstacle.runs} で始めるには新しいエージェントが必要です。${obstacle.ran} のプロファイルなら切り替えられます。`;
    case "folder_file":
      return `セッションを実行していた ${obstacle.folder} は、いまはフォルダではなくファイルです。フォルダに戻すと再開できます。そうでなければ${START_ANEW}。`;
    case "clone_unknown":
      return obstacle.clones.length === 0
        ? `ワークツリー ${baseName(obstacle.folder)} は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。`
        : `ワークツリー ${baseName(obstacle.folder)} は削除済みで、作り直す元になりうるリポジトリが複数あります（${obstacle.clones.join("、")}）。どれから作り直すか決められないため、${START_ANEW}。`;
    case "profile_gone":
      return `プロファイル「${obstacle.profile}」はもう DevHub の設定にありません。設定に戻すと再開できます。そうでなければ${START_ANEW}。`;
  }
}

/**
 * Whether the person can take the obstacle away and go on with the same
 * conversation, as `obstacleSaid` tells them how; else a new Agent is all
 * there is.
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

/** The obstacle in the program's words: the CLI's answer, the journal's line. */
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

/** What a stopped task Agent's record says it went on in: all a resume starts from. */
export interface RecordedRun
  extends Required<Pick<TaskAgent, "folder" | "machine" | "profileId">> {
  readonly session: SessionId;
  readonly kind: SessionNameKind;
}

/** The session an Agent that ran a `kind` CLI goes on in, or why there is none: a task's agent's, and one closed. */
export function resumableSession({
  name,
  session,
  kind,
}: {
  readonly name: string;
  readonly session: SessionId | undefined;
  readonly kind: string | undefined;
}):
  | (Pick<RecordedRun, "session" | "kind"> & { readonly obstacle?: undefined })
  | {
      readonly obstacle: Extract<
        ResumeObstacle,
        { readonly kind: "no_session" | "cli_unresumable" }
      >;
    } {
  if (session === undefined && (kind === undefined || isFollowedKind(kind)))
    return { obstacle: { kind: "no_session", agent: name } };
  if (session === undefined || !isFollowedKind(kind))
    return { obstacle: { kind: "cli_unresumable", cli: cliNamed(kind) } };
  return { session, kind };
}

/** What `agent` can go on from as its record has it, or what of it is missing. */
export function recordedRun(agent: TaskAgent):
  | { readonly run: RecordedRun; readonly obstacle?: undefined }
  | {
      readonly run?: undefined;
      readonly obstacle: ResumeObstacle & {
        readonly kind: "no_session" | "place_unknown" | "cli_unresumable";
      };
    } {
  const { folder, machine, profileId, name, kind } = agent;
  const goesOn = resumableSession({ name, session: lastSession(agent), kind });
  if (goesOn.obstacle?.kind === "no_session")
    return { obstacle: goesOn.obstacle };
  if (folder === undefined || machine === undefined || profileId === undefined)
    return { obstacle: { kind: "place_unknown", agent: agent.name } };
  if (goesOn.obstacle !== undefined) return { obstacle: goesOn.obstacle };
  return {
    run: {
      session: goesOn.session,
      kind: goesOn.kind,
      folder,
      machine,
      profileId,
    },
  };
}
