/**
 * "Which agent?", wherever it is asked (`docs/agent-gui.md`, "Resuming an
 * earlier session").
 *
 * The New rows are drawn the moment the sheet opens. The sessions are read on
 * the folder's machine after that, so a slow listing never holds the New rows
 * back, and one that failed says why in the note, with the New rows still there
 * to take.
 */

import type { PickerProps } from "./Picker";
import {
  elsewhereOf,
  sessionsOfProfiles,
  type PastSession,
} from "../../../model/pastSession";
import { useCallback, useMemo, useState } from "react";
import type { AgentProfileWire } from "../../../ipc/appShell";
import {
  AGENT_KIND_SAID,
  isFollowedKind,
  newAgentRow,
} from "../../../model/agentProfile";
import type { RequestedLocation } from "../../../model/location";
import { type SessionId, type AgentProfileId } from "../../../model/ids";
import type { AgentToStart } from "../../../ipc/workspaceOpening";
import { usePicker } from "../../picker/PickerContext";
import { Picker, type PickerItem } from "./Picker";
import { PickerProblem } from "./PickerParts";
import {
  sessionItem,
  SessionPreview,
  useSessionPreview,
  useActiveItem,
} from "./sessionRows";
import { searchNames } from "../../../model/fuzzy";
import { useSameShape } from "../../useSameShape";
import { type ReadingOf, useReading, useReadings } from "../../useReading";
import { PageKindGlyph } from "../../pane/PaneHandle";

export interface AgentChoice extends AgentToStart {
  readonly resume?: SessionId;
}

export interface AgentProfilePickerProps
  extends Pick<PickerProps, "title" | "question" | "step" | "onCancel"> {
  /**
   * What the footer says while nothing needs saying instead — which is where a
   * caller says what its Command gesture does, because only the caller knows.
   */
  readonly hint: string;
  /** In the hint's place. */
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
   * Whether the sheet has the session preview column. The caller declares it,
   * because it knows whether a session can be there.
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
}

const OPEN_EDITOR_ROW = "devhub:open-editor";

interface RowTarget {
  readonly profile: AgentProfileWire;
  readonly session?: PastSession;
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
      const kind = AGENT_KIND_SAID[profile.kind];
      return {
        id,
        ...newAgentRow(profile.displayName),
        glyph: <PageKindGlyph glyph="agent" />,
        // A profile usually *is* its kind, and "Codex" under "New Codex
        // Session" says nothing twice. The line is for the profiles that
        // differ — a second Claude with its own arguments, or a custom one
        // whose status will never be known.
        detail: kind === profile.displayName ? undefined : kind,
        ...(missing[profile.id] === undefined
          ? {}
          : { unavailable: missing[profile.id] }),
        names: searchNames([profile.displayName, profile.kind]),
      };
    });
    if (onOpenEditor !== undefined) {
      items.push({
        id: OPEN_EDITOR_ROW,
        label: "エディタだけを開く",
        english: "Open Editor Only, Without an Agent",
        glyph: <PageKindGlyph glyph="editor" />,
        detail: "エージェントは起動しない",
      });
    }
    const now = Date.now();
    const reading = profiles.some(
      ({ id }) => listings.get(id)?.kind === "reading",
    );
    const past = sessionsOfProfiles(
      profiles.map((profile) => {
        const listing = listings.get(profile.id);
        return {
          profile,
          sessions: (listing?.kind === "read" ? listing.answer : []).filter(
            (session) => session.worktree === undefined || elsewhere,
          ),
        };
      }),
    ).map(({ profile, session }): PickerItem => {
      const id = `session:${profile.id}:${session.id}`;
      targets.set(id, { profile, session });
      return {
        ...sessionItem(session, { id, now, cli: profile.displayName }),
        english: `${profile.displayName} Session`,
        glyph: <PageKindGlyph glyph="agent" />,
      };
    });
    items.push(...past);
    return { items, targets, sessionCount: past.length, reading };
  }, [profiles, listings, missing, onOpenEditor, elsewhere]);

  const { activeId, active, onActiveChange } = useActiveItem(targets);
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
            {`${profile.displayName}: ${listing.failure}`}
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
      preview={
        column === "none"
          ? { kind: "none" }
          : {
              kind: "aside",
              aside: (
                <SessionPreview preview={preview} empty={sessionCount === 0} />
              ),
            }
      }
      onChoose={(choice) => {
        if (choice.row.id === OPEN_EDITOR_ROW && onOpenEditor !== undefined) {
          onOpenEditor();
          return;
        }
        const target = targets.get(choice.row.id);
        if (target === undefined) {
          // The row taken is one this list drew, from these profiles and
          // sessions. Not finding it means the two disagree, and launching
          // anything would launch something nobody picked.
          throw new Error(
            `the picker offered a row it does not have: ${choice.row.id}`,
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
            session: there,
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

function useListings(
  place: RequestedLocation | undefined,
  profiles: readonly AgentProfileWire[],
  list: (
    place: RequestedLocation,
    profileId: AgentProfileId,
  ) => Promise<readonly PastSession[]>,
): ReadonlyMap<AgentProfileId, ReadingOf<readonly PastSession[]>> {
  // What is being listed, as a value: a new place or a new set of profiles is
  // a new listing, and one answered for the last is not this one's.
  const request = useSameShape({
    place,
    ids:
      place === undefined
        ? []
        : profiles
            .filter((profile) => isFollowedKind(profile.kind))
            .map((profile) => profile.id),
  });
  return useReadings(
    request.ids,
    // No place has no profile to list.
    useCallback(
      (id: AgentProfileId) => list(request.place!, id),
      [request, list],
    ),
  );
}
