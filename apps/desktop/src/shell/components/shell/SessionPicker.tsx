/**
 * Which earlier session of an Agent's CLI to go on with: what `/resume` asks
 * inside a GUI Agent.
 *
 * The Workspace's sessions lead; "All projects" lists every directory's, as the CLIs' own pickers do,
 * and a session Claude cannot resume in this Workspace (it ran elsewhere) is
 * listed with that reason rather than hidden. The sessions of the
 * repository's other worktrees are listed with the Workspace's, each saying
 * which branch and worktree it ran in, and one of them is gone on with there
 * (`onChooseElsewhere`). The one the Agent is in is listed as that, and
 * cannot be chosen. A session whose Agent a person named leads with
 * that name. The row the person is on is
 * previewed beside the list — its last few messages, read on demand and kept
 * for as long as the sheet stands — so a session can be told apart from its
 * neighbours by more than a title.
 *
 * What fails says so where the question is: a listing that could not be read
 * in the note, a preview that could not be read in the preview's place.
 */

import type { SessionId } from "../../../model/ids";
import { useCallback, useMemo, useState } from "react";
import type {
  PastSessionWire,
  SessionElsewhere,
  SessionPreviewLineWire,
  SessionScopeWire,
} from "../../../ipc/sessions";
import { Picker, type PickerItem } from "./Picker";
import {
  elsewhereOf,
  sessionItem,
  SessionPreview,
  useSessionPreview,
} from "./sessionRows";
import { useReading } from "../../useReading";

/** Where the sheet reads what it lists, bound to the Workspace or the Agent it asks for. */
export interface SessionSource {
  readonly list: (
    scope: SessionScopeWire,
  ) => Promise<readonly PastSessionWire[]>;
  readonly preview: (
    session: SessionId,
    cwd: string,
  ) => Promise<readonly SessionPreviewLineWire[]>;
}

export interface SessionPickerProps {
  readonly title: string;
  readonly question: string;
  /** The CLI's name, for what the sheet says about its sessions ("Claude"). */
  readonly cli: string;
  readonly source: SessionSource;
  /** The session the Agent is in now, when it has one: listed, not offered. */
  readonly current?: string | undefined;
  readonly onChoose: (session: SessionId) => void;
  /** A session of another worktree of the repository, gone on with there. */
  readonly onChooseElsewhere?: (session: SessionElsewhere) => void;
  readonly onCancel: () => void;
}

const NO_SESSIONS: readonly PastSessionWire[] = [];

export function SessionPicker({
  title,
  question,
  cli,
  source,
  current,
  onChoose,
  onChooseElsewhere,
  onCancel,
}: SessionPickerProps) {
  const [scope, setScope] = useState<SessionScopeWire>("here");
  const [listed, setListed] = useState<{
    readonly scope: SessionScopeWire;
    readonly sessions: readonly PastSessionWire[];
  }>();
  const { failure } = useReading(
    useCallback(
      () => source.list(scope).then((sessions) => ({ scope, sessions })),
      [source, scope],
    ),
    setListed,
  );

  const read = listed?.scope === scope ? listed : undefined;
  const sessions = read?.sessions ?? NO_SESSIONS;
  const byId = useMemo(
    () =>
      new Map<string, PastSessionWire>(
        sessions.map((session) => [session.id, session]),
      ),
    [sessions],
  );
  const items: readonly PickerItem[] = useMemo(
    () =>
      sessions.map((session) => {
        const there =
          session.worktree !== undefined && onChooseElsewhere !== undefined;
        return {
          ...sessionItem(session, {
            id: session.id,
            now: Date.now(),
            where: scope === "everywhere",
          }),
          ...(session.id === current
            ? { unavailable: "いま開いている会話です。" }
            : there || session.resumableHere
              ? {}
              : {
                  unavailable: `${cli} がこのセッションを続けられるのは ${session.cwd ?? "実行していたディレクトリ"} の中だけです。`,
                }),
        };
      }),
    [sessions, scope, cli, current, onChooseElsewhere],
  );

  // The preview of the row the person is on.
  const [activeId, setActiveId] = useState<string>();
  const onActiveChange = useCallback((item: PickerItem | undefined) => {
    setActiveId(item?.id);
  }, []);
  const active = activeId === undefined ? undefined : byId.get(activeId);
  const preview = useSessionPreview(
    active === undefined
      ? undefined
      : {
          key: active.id,
          cli,
          cwd: active.cwd,
          read: (cwd) => source.preview(active.id, cwd),
        },
  );

  return (
    <Picker
      // A new scope is a new list: the selection starts from its top.
      key={scope}
      title={title}
      question={question}
      items={items}
      waiting={
        read === undefined && failure === undefined
          ? "セッションの一覧を読み込み中…"
          : undefined
      }
      scope={{
        name: "表示するセッション",
        options: [
          { id: "here", label: "このプロジェクト" },
          { id: "everywhere", label: "すべてのプロジェクト" },
        ],
        chosen: scope,
        onChoose: (id) => {
          setScope(id === "everywhere" ? "everywhere" : "here");
        },
      }}
      onActiveChange={onActiveChange}
      preview={{
        aside: <SessionPreview preview={preview} empty={items.length === 0} />,
      }}
      problem={failure}
      emptyNoItems={
        failure !== undefined
          ? "セッションの一覧を取得できませんでした。"
          : scope === "here"
            ? `このワークスペースには以前の ${cli} セッションがありません。`
            : `このマシンには以前の ${cli} セッションがありません。`
      }
      emptyNoMatch="一致する以前のセッションはありません。"
      onChoose={(choice) => {
        const session = byId.get(choice.id);
        if (session === undefined) return;
        const elsewhere = elsewhereOf(session);
        if (elsewhere !== undefined && onChooseElsewhere !== undefined) {
          onChooseElsewhere(elsewhere);
          return;
        }
        onChoose(session.id);
      }}
      onCancel={onCancel}
    />
  );
}
