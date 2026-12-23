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

import { RETRY_LABEL } from "../../../model/noticeWords";
import { useEffect, useRef, useState } from "react";
import type {
  PastSessionWire,
  SessionElsewhere,
  SessionPreviewLineWire,
  SessionWorktreeWire,
} from "../../../ipc/sessions";
import { failureWords } from "../../failure";
import { Failure, Waiting } from "./SurfaceState";
import { searchText } from "../../../model/fuzzy";
import type { PickerItem } from "./Picker";
import { SETTLED_MS } from "../../../model/hand";
import { baseName } from "../../../model/pathNames";

/** How long the pointer or the arrows rest on a row before its preview is read. */
const PREVIEW_DELAY_MS = SETTLED_MS;

/**
 * A session as a row of a list, under the id that list knows it by. It is
 * found by what it says, by the CLI's own title where the row leads with the
 * Agent's name, and by its folder where that is not the list's own.
 */
export function sessionItem(
  session: PastSessionWire,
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
  const title = session.agentName ?? session.title;
  return {
    id,
    label: cli === undefined ? title : `${cli} セッション: ${title}`,
    ...(detail === undefined ? {} : { detail }),
    searchText: searchText([
      cli ?? "",
      session.agentName ?? "",
      session.title,
      session.worktree?.branch ?? session.branch ?? "",
      where || session.worktree !== undefined ? (session.cwd ?? "") : "",
    ]),
  };
}

/** The session as one to go on with in another worktree, where it ran in one. */
export function elsewhereOf({
  id,
  worktree,
  cwd,
}: PastSessionWire): SessionElsewhere | undefined {
  return worktree === undefined
    ? undefined
    : { id, worktree, ...(cwd === undefined ? {} : { cwd }) };
}

/**
 * A session row's second line: that an open Agent is on it, when it last changed, relative to `now`, and
 * the branch it was on — and where it ran, for a list that spans directories.
 */
function sessionDetail(
  session: PastSessionWire,
  now: number,
  where: boolean,
): string | undefined {
  const parts = [
    // Two Agents are never on one session: choosing it goes to that one.
    session.liveAgentId === undefined
      ? undefined
      : "開いているエージェントに移動",
    // A row titled by the name its Agent was given says what the CLI calls
    // it here, so the conversation can still be recognised by its words.
    session.agentName === undefined ? undefined : session.title,
    session.updatedAt === undefined
      ? undefined
      : relativeTime(session.updatedAt, now),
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
export function sessionWorktreeLabel(worktree: SessionWorktreeWire): string {
  const folder = baseName(worktree.root);
  const branch = worktree.branch ?? "別のブランチ";
  return worktree.present
    ? `${branch}（ワークツリー ${folder}）`
    : `${branch}（ワークツリー ${folder}、削除済み — 再作成）`;
}

const RELATIVE = new Intl.RelativeTimeFormat("ja", { numeric: "auto" });
const UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 365 * 24 * 60 * 60 * 1000],
  ["month", 30 * 24 * 60 * 60 * 1000],
  ["week", 7 * 24 * 60 * 60 * 1000],
  ["day", 24 * 60 * 60 * 1000],
  ["hour", 60 * 60 * 1000],
  ["minute", 60 * 1000],
];

/** 「3 時間前」「昨日」「たった今」: how long before `now` `at` was, in the UI's language. */
export function relativeTime(at: number, now: number): string {
  const elapsed = now - at;
  for (const [unit, length] of UNITS) {
    if (Math.abs(elapsed) >= length) {
      return RELATIVE.format(-Math.round(elapsed / length), unit);
    }
  }
  return "たった今";
}

export type Preview =
  /** `of`: the session being read (`PreviewTarget.key`). */
  | { readonly kind: "reading"; readonly of: string }
  | { readonly kind: "read"; readonly lines: readonly SessionPreviewLineWire[] }
  /** `again` reads it again; none where that would fail alike. */
  | {
      readonly kind: "failed";
      readonly reason: string;
      readonly again?: () => void;
    };

/** The session a sheet's selection is on, and how to read how it ended. */
export interface PreviewTarget {
  /** Which session this is, among everything the sheet lists. */
  readonly key: string;
  /** The CLI's name, for what the preview says about its sessions ("Claude"). */
  readonly cli: string;
  /** The directory the listing said it ran in. */
  readonly cwd: string | undefined;
  readonly read: (cwd: string) => Promise<readonly SessionPreviewLineWire[]>;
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
  const [shown, setShown] = useState<{
    readonly key: string;
    readonly preview: Preview;
  }>();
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
      setShown({ key: session.key, preview: known });
      return;
    }
    setShown({
      key: session.key,
      preview: { kind: "reading", of: session.key },
    });
    const cwd = session.cwd;
    if (cwd === undefined) {
      const failed: Preview = {
        kind: "failed",
        reason: `${session.cli} がこのセッションの実行場所を示していないため、プレビューできません。`,
      };
      previews.current.set(session.key, failed);
      setShown({ key: session.key, preview: failed });
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      session.read(cwd).then(
        (lines) => {
          const read: Preview = { kind: "read", lines };
          previews.current.set(session.key, read);
          if (live) setShown({ key: session.key, preview: read });
        },
        (error: unknown) => {
          if (live)
            setShown({
              key: session.key,
              preview: {
                kind: "failed",
                reason: failureWords(error),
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
  return shown !== undefined && shown.key === key ? shown.preview : undefined;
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
  switch (preview.kind) {
    case "reading":
      return (
        <Waiting key={preview.of} label="セッションの終わりを読み込み中…" />
      );
    case "failed":
      return (
        <Failure
          summary="セッションの終わりを読み込めません"
          detail={preview.reason}
          actions={
            preview.again && {
              quiet: { label: RETRY_LABEL, run: preview.again },
            }
          }
        />
      );
    case "read":
      return preview.lines.length === 0 ? (
        <p className="session-preview-empty mac-caption">
          このセッションの最後の部分には発言がありません。
        </p>
      ) : (
        <ol className="session-preview" aria-label="セッションの終わり方">
          {preview.lines.map((line, index) => (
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
