/**
 * An earlier session of an Agent's CLI, as a row and as a preview.
 *
 * Two sheets list sessions — the agent picker, whose past-session rows sit
 * under its "New … Session" rows, and `/resume` inside a GUI Agent — and a
 * session is the same thing in both: its title, when it last changed and on
 * which branch, and beside the list how it ended. So what a row says and how
 * its preview is read and drawn are written here, once, and a session cannot
 * read one way in one sheet and another way in the other.
 */

import type {
  PastSession,
  SessionWorktree,
  PreviewLine,
} from "../../../model/pastSession";
import { RETRY_LABEL, GO_TO_OPEN_AGENT } from "../../../model/noticeWords";
import { useEffect, useRef, useState, useCallback } from "react";
import { failureWords } from "../../failure";
import type { ReadingOf } from "../../useReading";
import { Failure, Waiting } from "./SurfaceState";
import { searchNames } from "../../../model/fuzzy";
import { branchOfSession, sessionListed } from "../../../model/pastSession";
import type { PickerItem } from "./Picker";
import { SETTLED_MS } from "../../../model/hand";
import { agoWords } from "../../../model/clockTime";
import { baseName } from "../../../model/pathNames";

/** How long the pointer or the arrows rest on a row before its preview is read. */
const PREVIEW_DELAY_MS = SETTLED_MS;

/**
 * A session as a row of a list, under the id that list knows it by. It is
 * found by what it says, by the CLI's own title where the row leads with the
 * Agent's name, and by its folder where that is not the list's own.
 */
export function sessionItem(
  session: PastSession,
  {
    id,
    now,
    where = false,
    cli,
  }: {
    readonly id: string;
    readonly now: number;
    /** The list spans directories: each row says its own. */
    readonly where?: boolean;
    /** Said before the title, in a list of more than one CLI's sessions. */
    readonly cli?: string;
  },
): PickerItem {
  const detail = sessionDetail(session, now, where);
  const title = sessionListed(session);
  return {
    id,
    label: cli === undefined ? title : `${cli} セッション: ${title}`,
    ...(detail === undefined ? {} : { detail }),
    names: searchNames([
      cli ?? "",
      session.agentName ?? "",
      session.title,
      branchOfSession(session) ?? "",
      where || session.worktree !== undefined ? (session.cwd ?? "") : "",
    ]),
  };
}

/**
 * A session row's second line: that an open Agent is on it, when it last changed, relative to `now`, and
 * the branch it was on — and where it ran, for a list that spans directories.
 */
function sessionDetail(
  session: PastSession,
  now: number,
  where: boolean,
): string | undefined {
  const parts = [
    // Two Agents are never on one session: choosing it goes to that one.
    session.liveAgentId === undefined ? undefined : GO_TO_OPEN_AGENT,
    // A row titled by the name its Agent was given says what the CLI calls
    // it here, so the conversation can still be recognised by its words.
    session.agentName === undefined ? undefined : session.title,
    session.updatedAt === undefined
      ? undefined
      : agoWords(now - session.updatedAt),
    session.worktree === undefined
      ? session.branch
      : sessionWorktreeLabel(session.worktree),
    where ? session.cwd : undefined,
  ].filter((part): part is string => part !== undefined && part !== "");
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/**
 * Which other worktree a session ran in, as its row says it: the branch and
 * the folder — and, when the folder is gone, that choosing the row makes the
 * worktree again.
 */
export function sessionWorktreeLabel(worktree: SessionWorktree): string {
  const folder = baseName(worktree.path);
  const branch = worktree.branch ?? "別のブランチ";
  return worktree.present
    ? `${branch}（ワークツリー ${folder}）`
    : `${branch}（ワークツリー ${folder}、削除済み — 再作成）`;
}

/** How a session ended, as far as it is read. */
interface Preview {
  /** The session (`PreviewTarget.key`). */
  readonly key: string;
  readonly reading: ReadingOf<readonly PreviewLine[]>;
}

/** The session a sheet's selection is on, and how to read how it ended. */
export interface PreviewTarget {
  /** Which session this is, among everything the sheet lists. */
  readonly key: string;
  /** The CLI's name, for what the preview says about its sessions ("Claude"). */
  readonly cli: string;
  /** The directory the listing said it ran in. */
  readonly cwd: string | undefined;
  readonly read: (cwd: string) => Promise<readonly PreviewLine[]>;
}

/** The Picker's active row, and which of `targets` it is. */
export function useActiveItem<T>(targets: ReadonlyMap<string, T>) {
  const [activeId, setActiveId] = useState<string>();
  const onActiveChange = useCallback((item: PickerItem | undefined) => {
    setActiveId(item?.id);
  }, []);
  const active = activeId === undefined ? undefined : targets.get(activeId);
  return { activeId, active, onActiveChange };
}

/**
 * The preview of the session the person is on: read after they rest on it,
 * once per session for as long as the sheet stands. A preview that failed is
 * not kept: it is read again when the row is chosen again, or from where it
 * says so.
 */
export function useSessionPreview(
  target: PreviewTarget | undefined,
): Preview | undefined {
  const previews = useRef(new Map<string, Preview>());
  const [shown, setShown] = useState<Preview>();
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(target);
  latest.current = target;
  const key = target?.key;
  useEffect(() => {
    const session = latest.current;
    if (session === undefined) {
      setShown(undefined);
      return;
    }
    const known = previews.current.get(session.key);
    if (known !== undefined) {
      setShown(known);
      return;
    }
    setShown({ key: session.key, reading: { kind: "reading" } });
    const cwd = session.cwd;
    if (cwd === undefined) {
      const failed: Preview = {
        key: session.key,
        reading: {
          kind: "failed",
          failure: `${session.cli} がこのセッションの実行場所を示していないため、プレビューできません。`,
        },
      };
      previews.current.set(session.key, failed);
      setShown(failed);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      session.read(cwd).then(
        (answer) => {
          const read: Preview = {
            key: session.key,
            reading: { kind: "read", answer },
          };
          previews.current.set(session.key, read);
          if (live) setShown(read);
        },
        (error: unknown) => {
          if (live)
            setShown({
              key: session.key,
              reading: {
                kind: "failed",
                failure: failureWords(error),
                again: () => {
                  setAttempt((n) => n + 1);
                },
              },
            });
        },
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, attempt]);
  return shown?.key === key ? shown : undefined;
}

/** How the session the person is on ended, beside the list. */
export function SessionPreview({
  preview,
  empty,
}: {
  readonly preview: Preview | undefined;
  /** Whether there is no session to point at, so nothing to invite. */
  readonly empty: boolean;
}) {
  if (preview === undefined) {
    return empty ? null : (
      <p className="session-preview-empty mac-caption">
        セッションにポインタを合わせると、終わり方を表示します。
      </p>
    );
  }
  const { key, reading } = preview;
  switch (reading.kind) {
    case "reading":
      return <Waiting key={key} label="セッションの終わりを読み込み中…" />;
    case "failed":
      return (
        <Failure
          summary="セッションの終わりを読み込めません"
          detail={reading.failure}
          actions={
            reading.again && {
              quiet: { label: RETRY_LABEL, run: reading.again },
            }
          }
        />
      );
    case "read":
      return reading.answer.length === 0 ? (
        <p className="session-preview-empty mac-caption">
          このセッションの最後の部分には発言がありません。
        </p>
      ) : (
        <ol className="session-preview" aria-label="セッションの終わり方">
          {reading.answer.map((line, index) => (
            <li key={index} className={`session-preview-${line.role}`}>
              <span className="session-preview-who mac-caption">
                {line.role === "person" ? "あなた" : "エージェント"}
              </span>
              <span className="session-preview-text">{line.text}</span>
            </li>
          ))}
        </ol>
      );
  }
}
