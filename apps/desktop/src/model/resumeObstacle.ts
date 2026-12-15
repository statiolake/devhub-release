/**
 * What stands in the way of going on with an earlier session, and how it is
 * said.
 *
 * A resume is checked before anything is drawn: from facts DevHub reads
 * cheaply (the repository's branches, the folder, the CLI's own record of
 * the session) the one thing it needs that is no longer there is named here,
 * once. The listing reads it to say so on the row instead of offering the
 * row (`SessionWorktree.lost`); the resume reads the same facts again when
 * the row is chosen, because they may have changed since the list was drawn,
 * and refuses (`ResumeRefused`) with the same sentence in a notice. A task's
 * agent is checked the same way once per board refresh, so its pill never
 * offers a resume that would be refused (`TaskAgentWire.obstacle`).
 *
 * One sentence per obstacle, in one place: the row and the notice say the
 * same thing.
 */

/** Why a removed worktree cannot be made again for its session. */
export type WorktreeLost = "branch_gone" | "branch_unrecorded";

export type ResumeObstacle =
  | {
      /** The worktree was removed, and so was the branch it was made of. */
      readonly kind: "branch_gone";
      readonly folder: string;
      readonly branch: string;
    }
  | {
      /** The worktree was removed, and the session names no branch. */
      readonly kind: "branch_unrecorded";
      readonly folder: string;
    }
  | {
      /** The CLI no longer keeps the session where it ran. */
      readonly kind: "session_gone";
      /** The CLI's name ("Claude"). */
      readonly cli: string;
      readonly folder: string;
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
 * A resume that cannot start, refused before anything is opened or drawn:
 * what is in the way, typed. Its message is the program's own (the
 * `devhub` CLI prints it, the journal keeps it); what the person reads is
 * `obstacleSaid(obstacle)`, never the message.
 */
export class ResumeRefused extends Error {
  constructor(
    readonly obstacle: ResumeObstacle,
    message: string = obstacleInEnglish(obstacle),
  ) {
    super(message);
    this.name = "ResumeRefused";
  }
}

/**
 * Whether a removed worktree can be made again: it needs the branch the
 * session was on, among `branches` (the ones the clone can see, here or on
 * a remote). Undefined: it can.
 */
export function worktreeLost(
  branch: string | undefined,
  branches: ReadonlySet<string>,
): WorktreeLost | undefined {
  if (branch === undefined) return "branch_unrecorded";
  return branches.has(branch) ? undefined : "branch_gone";
}

/** A removed worktree's obstacle, as `worktreeLost` named it. */
export function lostWorktree(
  lost: WorktreeLost,
  worktree: { readonly root: string; readonly branch?: string },
): ResumeObstacle {
  return lost === "branch_gone" && worktree.branch !== undefined
    ? { kind: "branch_gone", folder: worktree.root, branch: worktree.branch }
    : { kind: "branch_unrecorded", folder: worktree.root };
}

function folderName(folder: string): string {
  const trimmed = folder.replace(/\/+$/u, "");
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/** The obstacle, as the row and the notice say it. */
export function obstacleSaid(obstacle: ResumeObstacle): string {
  switch (obstacle.kind) {
    case "branch_gone":
      return `ワークツリー ${folderName(obstacle.folder)} は削除済みで、ブランチ ${obstacle.branch} ももうないため、作り直せません。`;
    case "branch_unrecorded":
      return `ワークツリー ${folderName(obstacle.folder)} は削除済みで、セッションがどのブランチにいたかの記録がないため、作り直せません。`;
    case "session_gone":
      return `${obstacle.cli} はこのセッションの記録をもう持っていません（${obstacle.folder}）。`;
    case "folder_file":
      return `セッションを実行していた ${obstacle.folder} は、いまはフォルダではなくファイルです。`;
    case "clone_unknown":
      return obstacle.clones.length === 0
        ? `ワークツリー ${folderName(obstacle.folder)} は削除済みで、作り直す元のリポジトリが見つかりません。`
        : `ワークツリー ${folderName(obstacle.folder)} は削除済みで、作り直す元になりうるリポジトリが複数あります（${obstacle.clones.join("、")}）。`;
    case "profile_gone":
      return `プロファイル「${obstacle.profile}」はもう DevHub の設定にありません。`;
  }
}

/** The obstacle in the program's words: the CLI's answer, the journal's line. */
export function obstacleInEnglish(obstacle: ResumeObstacle): string {
  switch (obstacle.kind) {
    case "branch_gone":
      return `the worktree ${obstacle.folder} no longer exists, and its branch ${obstacle.branch} is gone too (here and on every remote), so there is no worktree to make again.`;
    case "branch_unrecorded":
      return `the worktree ${obstacle.folder} no longer exists, and the session did not record which branch it was on, so there is no worktree to make again.`;
    case "session_gone":
      return `${obstacle.cli} no longer has the session it ran in ${obstacle.folder} (deleted, or pruned).`;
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
