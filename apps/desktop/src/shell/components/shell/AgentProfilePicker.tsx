/**
 * "Which agent?", wherever it is asked: a new session of one of the profiles,
 * or an earlier session that ran in the folder the Agent is for.
 *
 * Three flows ask it — the sidebar's `+`, which starts an Agent in a Workspace
 * that is already open; Assign Issue, once it has made the Issue's folder
 * (both through `FolderAgentPicker`, in the same words); and the
 * workspace picker's Command gesture, which starts one in the Workspace it is
 * about to open — and they are the same question about the same list. A second
 * copy of it would be a list that could drift, and a person cannot know which
 * of two they are looking at.
 *
 * # The rows
 *
 * "New Agent: Claude", "New Agent: Codex", … — one per profile, first, drawn
 * the moment the sheet opens. Under them the earlier sessions of each profile
 * whose CLI keeps sessions DevHub can list (Claude and Codex), newest first
 * across profiles: those that ran in `sessionsIn` itself and — where the
 * caller can go somewhere else (`onResumedElsewhere`) — those of the other
 * worktrees of its repository, each saying which branch and worktree. A
 * session is its checkout's work, on its branch, so one of another worktree
 * is gone on with *there* (`resumeSessionElsewhere`): that worktree's
 * Workspace, made again when it was removed. A session whose Agent a person
 * named leads with that name. They
 * are read on that folder's machine after the sheet is up, so a slow listing
 * never holds the New rows back: while one is still being read the list ends
 * in a quiet row that says so, and a listing that failed says why in the note,
 * with the New rows still there to take. A session two profiles of one kind
 * both list is offered once, under the first of them.
 *
 * The row the person is on, when it is a session, is previewed beside the list
 * (`sessionRows`), as `/resume` previews it. The column is the caller's
 * declaration (`preview`, passed on as the picker's `PickerPreviewColumn`):
 * `"sessions"` has it from the moment the sheet opens whatever the listings
 * come to say; `"none"` (where no session can be, as for a Workspace not
 * opened yet) has the list alone.
 *
 * A row does not choose between a terminal and a GUI: DevHub launches every
 * Agent as a GUI wherever its profile's kind has one.
 *
 */

import { useCallback, useMemo, useState } from "react";
import type { AgentProfileWire } from "../../../ipc/appShell";
import {
  AGENT_KIND_NAMES,
  type AgentProfileKind,
  isFollowedKind,
} from "../../../model/agentProfile";
import type { RequestedLocation } from "../../../model/location";
import type { SessionId } from "../../../model/ids";
import type { PastSessionWire } from "../../../ipc/sessions";
import { usePicker } from "../../picker/PickerContext";
import { Picker, type PickerItem } from "./Picker";
import { PickerProblem } from "./PickerParts";
import {
  elsewhereOf,
  sessionItem,
  SessionPreview,
  useSessionPreview,
} from "./sessionRows";
import { searchText } from "../../../model/fuzzy";
import { type ReadingOf, useReading, useReadings } from "../../useReading";
import { PageKindGlyph } from "../../pane/PaneHandle";

/** What was chosen: the profile and the session it goes on with. */
export interface AgentChoice {
  readonly profileId: string;
  /** The earlier session the Agent resumes; absent starts afresh. */
  readonly resume?: SessionId;
}

export interface AgentProfilePickerProps {
  /** What is being chosen: "New Agent", or the Agent for an Issue. */
  readonly title: string;
  /** What this list is for, and why it is being asked now. */
  readonly question: string | undefined;
  /** Which question this is, for a flow that asks more than one. */
  readonly step?: number;
  /**
   * What the footer says while nothing needs saying instead — which is where a
   * caller says what its Command gesture does, because only the caller knows.
   */
  readonly hint: string;
  /** Why the last attempt to start the one chosen did not work: in the hint's place. */
  readonly failure?: string;
  /**
   * The folder the Agent will run in, whose earlier sessions are offered.
   * Undefined where there is no folder yet — a Workspace that opening will
   * start the Agent in — and then there are only the New rows.
   */
  readonly sessionsIn: RequestedLocation | undefined;
  /**
   * The Agent will run on this machine: a profile whose command is not on it
   * cannot be chosen, and its row says how to get it. On another machine that
   * is looked up as it starts.
   */
  readonly onThisMachine: boolean;
  /**
   * Whether the sheet has the session preview column: declared by the
   * caller, which knows whether a session can be there, never derived from
   * `sessionsIn` or from what the listings say (`PickerPreviewColumn`).
   */
  readonly preview: "sessions" | "none";
  /**
   * Offers "Just open the editor" after the New rows, for a flow whose folder
   * can be opened without an agent. Never the first row, so Return is
   * unchanged.
   */
  readonly onOpenEditor?: () => void;
  /**
   * Offers the sessions of the repository's other worktrees: one taken is
   * resumed in its own worktree, and this is called once that has been asked
   * for, for the sheet to go. Absent, only `sessionsIn`'s are offered.
   */
  readonly onResumedElsewhere?: () => void;
  readonly onChoose: (choice: AgentChoice) => void;
  readonly onCancel: () => void;
}

/** The row that opens the folder without an agent. */
const OPEN_EDITOR_ROW = "devhub:open-editor";

/** What a row stands for. */
interface RowTarget {
  readonly profile: AgentProfileWire;
  readonly session?: PastSessionWire;
}

export function AgentProfilePicker({
  title,
  question,
  step,
  hint,
  failure,
  sessionsIn,
  onThisMachine,
  preview: column,
  onOpenEditor,
  onResumedElsewhere,
  onChoose,
  onCancel,
}: AgentProfilePickerProps) {
  const {
    agentProfiles,
    listAgentSessions,
    missingAgentClis,
    previewAgentSession,
    resumeSessionElsewhere,
    reportFailure,
  } = usePicker();
  const elsewhere = onResumedElsewhere !== undefined;
  const profiles = agentProfiles.profiles;
  const listings = useListings(sessionsIn, profiles, listAgentSessions);

  const [missing, setMissing] = useState<Readonly<Record<string, string>>>({});
  const { failure: unlooked } = useReading(
    useCallback(
      () => (onThisMachine ? missingAgentClis() : Promise.resolve({})),
      // Other profiles are looked for anew.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [onThisMachine, profiles, missingAgentClis],
    ),
    setMissing,
  );

  const { items, targets, sessionCount, reading } = useMemo(() => {
    const targets = new Map<string, RowTarget>();
    const items: PickerItem[] = profiles.map((profile) => {
      const id = `new:${profile.id}`;
      targets.set(id, { profile });
      const kind = kindLabel(profile.kind);
      return {
        id,
        label: `新しいエージェント: ${profile.displayName}`,
        english: `New Agent: ${profile.displayName}`,
        glyph: <PageKindGlyph of="agent" />,
        // A profile usually *is* its kind, and "Codex" under "New Codex
        // Session" says nothing twice. The line is for the profiles that
        // differ — a second Claude with its own arguments, or a custom one
        // whose status will never be known.
        detail: kind === profile.displayName ? undefined : kind,
        ...(missing[profile.id] === undefined
          ? {}
          : { unavailable: missing[profile.id] }),
        searchText: searchText([profile.displayName, profile.kind]),
      };
    });
    if (onOpenEditor !== undefined) {
      items.push({
        id: OPEN_EDITOR_ROW,
        label: "エディタだけを開く",
        english: "Open Editor Only, Without an Agent",
        glyph: <PageKindGlyph of="editor" />,
        detail: "エージェントは起動しない",
      });
    }
    const now = Date.now();
    const offered = new Set<string>();
    const past: { readonly item: PickerItem; readonly at: number }[] = [];
    let reading = false;
    for (const profile of profiles) {
      const listing = listings.get(profile.id);
      if (listing?.kind === "reading") reading = true;
      if (listing?.kind !== "read") continue;
      for (const session of listing.answer) {
        if (session.worktree !== undefined && !elsewhere) continue;
        const same = `${profile.kind}\u0000${session.id}`;
        if (offered.has(same)) continue;
        offered.add(same);
        const id = `session:${profile.id}:${session.id}`;
        targets.set(id, { profile, session });
        past.push({
          at: session.updatedAt ?? Number.NEGATIVE_INFINITY,
          item: {
            ...sessionItem(session, { id, now, cli: profile.displayName }),
            english: `${profile.displayName} Session`,
            glyph: <PageKindGlyph of="agent" />,
          },
        });
      }
    }
    // Newest first across profiles; a sort that is stable keeps one CLI's
    // own order among sessions that say no time.
    past.sort((a, b) => (a.at === b.at ? 0 : b.at - a.at));
    items.push(...past.map((entry) => entry.item));
    return { items, targets, sessionCount: past.length, reading };
  }, [profiles, listings, missing, onOpenEditor, elsewhere]);

  const [activeId, setActiveId] = useState<string>();
  const onActiveChange = useCallback((item: PickerItem | undefined) => {
    setActiveId(item?.id);
  }, []);
  const active = activeId === undefined ? undefined : targets.get(activeId);
  const activeSession = active?.session;
  const preview = useSessionPreview(
    active === undefined ||
      activeSession === undefined ||
      sessionsIn === undefined
      ? undefined
      : {
          key: activeId!,
          cli: active.profile.displayName,
          cwd: activeSession.cwd,
          read: (cwd) =>
            previewAgentSession(
              sessionsIn,
              active.profile.id,
              activeSession.id,
              cwd,
            ),
        },
  );

  const refusals = profiles.flatMap((profile) => {
    const listing = listings.get(profile.id);
    // One whose command is not there says so on its own row.
    return listing?.kind === "failed" && missing[profile.id] === undefined
      ? [
          <PickerProblem key={profile.id}>
            {`${profile.displayName}: ${listing.reason}`}
          </PickerProblem>,
        ]
      : [];
  });

  return (
    <Picker
      title={title}
      question={question}
      step={step}
      items={items}
      waiting={reading ? "以前のセッションを読み込み中…" : undefined}
      emptyNoMatch="一致するエージェントプロファイルや以前のセッションはありません。"
      emptyNoItems={
        agentProfiles.availability === "unavailable"
          ? "設定を再び読み込めるようになるまで、エージェントプロファイルは使用できません。"
          : "有効なエージェントプロファイルがありません。"
      }
      note={
        <>
          {refusals}
          {unlooked === undefined ? null : (
            <PickerProblem>
              {`このマシンにあるエージェントの CLI を確かめられませんでした: ${unlooked}`}
            </PickerProblem>
          )}
          {failure !== undefined ? (
            <PickerProblem>{failure}</PickerProblem>
          ) : agentProfiles.availability === "degraded" ? (
            "設定に要対応の問題があります。以下は DevHub が最後に確認できたプロファイルです。"
          ) : (
            hint
          )}
        </>
      }
      onActiveChange={onActiveChange}
      // The column is the caller's declaration: with sessions, the one the
      // person is on, there from the first frame, before any listing has
      // answered, so the sheet does not split when the sessions come; where
      // no session can be, the list alone.
      preview={
        column === "none"
          ? "none"
          : {
              aside: (
                <SessionPreview preview={preview} empty={sessionCount === 0} />
              ),
            }
      }
      onChoose={(choice) => {
        if (choice.id === OPEN_EDITOR_ROW && onOpenEditor !== undefined) {
          onOpenEditor();
          return;
        }
        const target = targets.get(choice.id);
        if (target === undefined) {
          // The row taken is one this list drew, from these profiles and
          // sessions. Not finding it means the two disagree, and launching
          // anything would launch something nobody picked.
          throw new Error(
            `the picker offered a row it does not have: ${choice.id}`,
          );
        }
        const there = target.session && elsewhereOf(target.session);
        if (
          there !== undefined &&
          sessionsIn !== undefined &&
          onResumedElsewhere !== undefined
        ) {
          // Another worktree's session goes on there; the sheet goes. A
          // refusal for what the resume needs (a branch that went since the
          // list was drawn) is main's notice, with its answer; any other
          // failure is reported here, never dropped.
          resumeSessionElsewhere({
            place: sessionsIn,
            profileId: target.profile.id,
            session: there.id,
            worktree: there.worktree,
            ...(there.cwd === undefined ? {} : { cwd: there.cwd }),
          }).catch(reportFailure);
          onResumedElsewhere();
          return;
        }
        onChoose({
          profileId: target.profile.id,
          ...(target.session === undefined
            ? {}
            : { resume: target.session.id }),
        });
      }}
      onCancel={onCancel}
    />
  );
}

/**
 * Each resumable profile's sessions in `place`, read once the sheet is up:
 * reading until its listing answers, then what it listed or why it could not.
 */
function useListings(
  place: RequestedLocation | undefined,
  profiles: readonly AgentProfileWire[],
  list: (
    place: RequestedLocation,
    profileId: string,
  ) => Promise<readonly PastSessionWire[]>,
): ReadonlyMap<string, ReadingOf<readonly PastSessionWire[]>> {
  // What is being listed, as a value: a new place or a new set of profiles is
  // a new listing, and one answered for the last is not this one's.
  const asked = JSON.stringify({
    place,
    ids:
      place === undefined
        ? []
        : profiles
            .filter((profile) => isFollowedKind(profile.kind))
            .map((profile) => profile.id),
  });
  const request = useMemo(
    () =>
      JSON.parse(asked) as {
        readonly place?: RequestedLocation;
        readonly ids: readonly string[];
      },
    [asked],
  );
  return useReadings(
    request.ids,
    // No place has no profile to list.
    useCallback((id: string) => list(request.place!, id), [request, list]),
  );
}

/**
 * The one line under a profile's row: whose CLI it runs.
 *
 * DevHub reads nothing of what a `custom` profile's command draws, so its
 * status will stay `?` for the life of the Agent. Saying so here is where a
 * person can still change their mind about which profile to start.
 */
function kindLabel(kind: AgentProfileKind): string {
  return kind === "custom"
    ? "自分のコマンド — ターミナルで動き、状態は分かりません"
    : AGENT_KIND_NAMES[kind];
}
