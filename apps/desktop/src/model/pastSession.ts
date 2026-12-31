/**
 * An earlier session of an Agent's CLI, as the resume picker, the agent picker
 * and `devhub --tell session` list it to be gone on with.
 */

import type { WorktreeOnBranch } from "./worktrees.js";
import type { AgentProfileKind } from "./agentProfile.js";
import type { SessionMetaRecord } from "./sessionMeta.js";
import type { AgentId, SessionId, AgentProfileId } from "./ids.js";

export interface PastSession
  extends Pick<KnownSession, "meta" | "model" | "effort" | "liveAgentId"> {
  /** Claude's session id, Codex's thread id: what the launch resumes. */
  readonly id: SessionId;
  /** Its first message when it has none. */
  readonly title: string;
  /** Its last change, in ms since the epoch, if the CLI says. */
  readonly updatedAt?: number | undefined;
  /** It ran in this directory, if the CLI says. */
  readonly cwd?: string | undefined;
  /** The git branch it was last on, if the CLI recorded one. */
  readonly branch?: string | undefined;
  /**
   * Whether an Agent in the Workspace listed for can go on with it: with
   * Claude's only in the directory it ran in (`carryClaudeSession`), with
   * Codex's in any.
   */
  readonly resumableHere: boolean;
  /**
   * The other worktree of the repository it ran in. Set only by a listing told
   * about the repository (`ListingContext`).
   */
  readonly worktree?: SessionWorktree;
  /**
   * What the Agent running it now is called, or the name a person gave the
   * one that ran it (`model/sessionMeta.ts`).
   */
  readonly agentName?: string;
  readonly managed?: true;
  /**
   * The listed Claude account whose folder holds it, by its profile
   * (`claudeAccounts.ts`); absent where the accounts are not managed.
   */
  readonly account?: string;
}

/** Its branch is the one checked out there, or the one the CLI last recorded. */
export interface SessionWorktree extends WorktreeOnBranch {
  /**
   * Whether the folder is still one of the repository's worktrees. Else a
   * resume makes it again (`main/shell/sessionWorktree.ts`).
   */
  readonly present: boolean;
}

/** What a resume there is made of. */
export type SessionElsewhere = Pick<PastSession, "id" | "cwd"> &
  Required<Pick<PastSession, "worktree">>;

export function elsewhereOf({
  id,
  worktree,
  cwd,
}: PastSession): SessionElsewhere | undefined {
  return worktree === undefined
    ? undefined
    : { id, worktree, ...(cwd === undefined ? {} : { cwd }) };
}

export function branchOfSession({
  worktree,
  branch,
}: Pick<PastSession, "worktree" | "branch">): string | undefined {
  return worktree?.branch ?? branch;
}

/**
 * `here`: the Workspace's directory's. `everywhere`: every directory's on the
 * machine. The CLIs' own pickers offer both.
 */
export const SESSION_SCOPES = ["here", "everywhere"] as const;
export type SessionScope = (typeof SESSION_SCOPES)[number];

/**
 * What DevHub knows of a session beside what its CLI does
 * (`SessionMetaKeeper`).
 */
export interface KnownSession
  extends Partial<
    Pick<SessionMetaRecord, "name" | "meta" | "model" | "effort">
  > {
  readonly managed?: boolean;
  readonly liveAgentId?: AgentId;
}

/** What a session carries whatever it is gone on with as. */
export function keptOf(
  known: KnownSession | undefined,
): Pick<PastSession, "meta" | "managed"> {
  const meta = known?.meta;
  return {
    ...(meta === undefined || Object.keys(meta).length === 0 ? {} : { meta }),
    ...(known?.managed === true ? { managed: true as const } : {}),
  };
}

/** One message of a session's last exchanges. */
export interface PreviewLine {
  readonly role: "person" | "agent";
  readonly text: string;
}

/** What its Agent is called leads, before what the CLI calls it. */
export function sessionListed(
  session: Pick<PastSession, "agentName" | "title">,
): string {
  return session.agentName ?? session.title;
}

/** One whose CLI says no time goes last, where its CLI had it. */
export const newestFirst = (
  a: Pick<PastSession, "updatedAt">,
  b: Pick<PastSession, "updatedAt">,
): number => (b.updatedAt ?? 0) - (a.updatedAt ?? 0);

export interface UnreadProfile {
  readonly profile: AgentProfileId;
  readonly reason: string;
}

export interface ProfileListing<P> {
  readonly profile: P;
  readonly sessions: readonly PastSession[];
}

/**
 * Newest first. Two profiles of one CLI list the same sessions: each is the
 * first profile's that has it.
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
