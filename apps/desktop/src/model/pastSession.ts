/**
 * An earlier session of an Agent's CLI, as it is listed to be gone on with: by
 * the resume picker, the agent picker and `devhub --tell session`.
 */

import type { WorktreeOnBranch } from "./worktrees.js";
import type { AgentProfileKind } from "./agentProfile.js";
import type { SessionMetaRecord } from "./sessionMeta.js";
import type { AgentId, SessionId, AgentProfileId } from "./ids.js";

/** One earlier session, as the resume picker lists it. */
export interface PastSession
  extends Pick<KnownSession, "meta" | "model" | "liveAgentId"> {
  /** Claude's session id, Codex's thread id: what the launch resumes. */
  readonly id: SessionId;
  /** Its title, or its first message when it has none. */
  readonly title: string;
  /** When it last changed, in ms since the epoch, if the CLI says. */
  readonly updatedAt?: number | undefined;
  /** The directory it ran in, if the CLI says. */
  readonly cwd?: string | undefined;
  /** The git branch it was last on, if the CLI recorded one. */
  readonly branch?: string | undefined;
  /**
   * Whether an Agent in the Workspace listed for can go on with it. Claude
   * resumes a session only in the directory it ran in (its file is kept
   * under that directory's name), as its own `/resume` says of another
   * project's; Codex resumes a thread in any directory it is given.
   */
  readonly resumableHere: boolean;
  /**
   * It ran in another worktree of the Workspace's repository: which one.
   * Set only by a listing told about the repository (`ListingContext`).
   */
  readonly worktree?: SessionWorktree;
  /**
   * What the Agent running it now is called, or the name a person gave the
   * one that ran it (`model/sessionMeta.ts`).
   */
  readonly agentName?: string;
  /** The Agent that ran it (or runs it) is under the orchestrator's management. */
  readonly managed?: true;
  /**
   * The listed Claude account whose folder holds it, by its profile
   * (`claudeAccounts.ts`); absent where the accounts are not managed.
   */
  readonly account?: string;
}

/**
 * The worktree a session ran in, when it is not the Workspace's own; its
 * branch is the one checked out there, or the one the CLI last recorded.
 */
export interface SessionWorktree extends WorktreeOnBranch {
  /**
   * The folder is still one of the repository's worktrees. When it is not,
   * a resume makes it again (`shell/sessionWorktree.ts`).
   */
  readonly present: boolean;
}

/** An earlier session with a worktree of its own: what a resume there is made of. */
export type SessionElsewhere = Pick<PastSession, "id" | "cwd"> &
  Required<Pick<PastSession, "worktree">>;

/** The session as one to go on with in another worktree, where it ran in one. */
export function elsewhereOf({
  id,
  worktree,
  cwd,
}: PastSession): SessionElsewhere | undefined {
  return worktree === undefined
    ? undefined
    : { id, worktree, ...(cwd === undefined ? {} : { cwd }) };
}

/** The branch `session` ran on: its worktree's, else the one it was last on. */
export function branchOfSession({
  worktree,
  branch,
}: Pick<PastSession, "worktree" | "branch">): string | undefined {
  return worktree?.branch ?? branch;
}

/**
 * Which sessions a listing offers: the Workspace's directory's, or every
 * directory's on the machine, as the CLIs' own pickers offer both.
 */
export const SESSION_SCOPES = ["here", "everywhere"] as const;
export type SessionScope = (typeof SESSION_SCOPES)[number];

/** What DevHub knows of a session beside its CLI (`SessionMetaKeeper`). */
export interface KnownSession
  extends Partial<Pick<SessionMetaRecord, "name" | "meta" | "model">> {
  readonly managed?: boolean;
  /** The Agent running it now. */
  readonly liveAgentId?: AgentId;
}

/** What of `known` a session carries whatever it is gone on with as: its pairs, and who manages it. */
export function keptOf(
  known: KnownSession | undefined,
): Pick<PastSession, "meta" | "managed"> {
  const meta = known?.meta;
  return {
    ...(meta === undefined || Object.keys(meta).length === 0 ? {} : { meta }),
    ...(known?.managed === true ? { managed: true as const } : {}),
  };
}

/** One message of a session's last exchanges, as the picker previews it. */
export interface PreviewLine {
  readonly role: "person" | "agent";
  readonly text: string;
}

/** What a list calls it: what its Agent is called leads, before what the CLI calls it. */
export function sessionListed(
  session: Pick<PastSession, "agentName" | "title">,
): string {
  return session.agentName ?? session.title;
}

/** Orders sessions newest first; one whose CLI says no time goes last, where its CLI had it. */
export const newestFirst = (
  a: Pick<PastSession, "updatedAt">,
  b: Pick<PastSession, "updatedAt">,
): number => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);

/** A profile whose earlier sessions could not be listed, and why. */
export interface UnreadProfile {
  readonly profile: AgentProfileId;
  readonly reason: string;
}

/** What the CLI of a profile listed. */
export interface ProfileListing<P> {
  readonly profile: P;
  readonly sessions: readonly PastSession[];
}

/**
 * What several profiles listed as one list, newest first. Two profiles of one
 * CLI list the same sessions: each is the first profile's that has it.
 */
export function sessionsOfProfiles<
  P extends { readonly kind: AgentProfileKind },
>(
  listings: readonly ProfileListing<P>[],
): { readonly profile: P; readonly session: PastSession }[] {
  const offered = new Set<string>();
  return listings
    .flatMap(({ profile, sessions }) =>
      sessions.map((session) => ({ profile, session })),
    )
    .filter(({ profile, session }) => {
      const same = `${profile.kind}\u0000${session.id}`;
      return !offered.has(same) && offered.add(same) !== undefined;
    })
    .sort((a, b) => newestFirst(a.session, b.session));
}
