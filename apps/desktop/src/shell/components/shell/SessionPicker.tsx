/**
 * Which earlier session of an Agent's CLI to go on with: what `/resume` asks
 * inside a GUI Agent (`docs/agent-gui.md`, "Resuming an earlier session").
 */

import type { PickerProps } from "./Picker";
import {
  elsewhereOf,
  type PastSession,
  type SessionElsewhere,
  type SessionScope,
  type PreviewLine,
} from "../../../model/pastSession";
import type { SessionId } from "../../../model/ids";
import { useCallback, useMemo, useState } from "react";
import { Picker, type PickerItem } from "./Picker";
import {
  sessionItem,
  SessionPreview,
  useSessionPreview,
  useActiveItem,
} from "./sessionRows";
import { stillRead, useReading } from "../../useReading";

export interface SessionSource {
  readonly list: (scope: SessionScope) => Promise<readonly PastSession[]>;
  readonly preview: (
    sessionId: SessionId,
    cwd: string,
  ) => Promise<readonly PreviewLine[]>;
}

export interface SessionPickerProps
  extends Pick<PickerProps, "title" | "question" | "onCancel"> {
  readonly cli: string;
  readonly source: SessionSource;
  /** Listed, not offered. */
  readonly current?: SessionId | undefined;
  readonly onChoose: (sessionId: SessionId) => void;
  /** A session of another worktree of the repository, gone on with there. */
  readonly onChooseElsewhere?: (session: SessionElsewhere) => void;
}

const NO_SESSIONS: readonly PastSession[] = [];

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
  const [scope, setScope] = useState<SessionScope>("here");
  const [listed, setListed] = useState<{
    readonly scope: SessionScope;
    readonly sessions: readonly PastSession[];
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
      new Map<string, PastSession>(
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
                  unavailable: `${cli} がこのセッションを続けられるのは ${session.cwd ?? "実行していたフォルダ"} の中だけです。`,
                }),
        };
      }),
    [sessions, scope, cli, current, onChooseElsewhere],
  );

  const { active, onActiveChange } = useActiveItem(byId);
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
        stillRead(read, { failure })
          ? "セッションの一覧を読み込み中…"
          : undefined
      }
      scope={{
        label: "表示するセッション",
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
        kind: "aside",
        aside: <SessionPreview preview={preview} empty={items.length === 0} />,
      }}
      problem={failure}
      emptyNoItems={
        failure !== undefined
          ? "セッションの一覧を取得できませんでした。"
          : scope === "here"
            ? `このワークスペースには以前の ${cli} セッションがありません。`
            : `すべてのプロジェクトに以前の ${cli} セッションはありません。`
      }
      emptyNoMatch="一致する以前のセッションはありません。"
      onChoose={(choice) => {
        const session = byId.get(choice.row.id);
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
