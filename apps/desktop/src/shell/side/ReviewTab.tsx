/**
 * The right area's レビュー tab (`model/review.ts`, `docs/review.md`): the
 * Workspace's changed files, one file's lines with its change drawn, the
 * person's comments on them, and questions about any lines.
 *
 * Keyboard first. In the file: `j`/`k` (or the arrows) move the line,
 * with Shift they grow the range; `n`/`p` the next and previous file,
 * `]`/`[` the next and previous change; `c` comments on the range, `?`
 * asks about it, `e` opens the line in the editor, `r` reads the diff
 * again, `S` submits the review. In the composer `Cmd+Enter` sends the way
 * the mode says (GitHub's two buttons, both there), `Escape` leaves it.
 *
 * Incremental review, as vscode-incremental-diff has it: `Space` marks the
 * file viewed (or not), `v` marks it and goes to the next file to view,
 * `s` shows a file changed since it was viewed with only those changes (or
 * all of them), `u` lists only the files still to view, `t` draws the
 * list as folders or as paths, `X` forgets every mark (asked first).
 */

import { displayKeys } from "../../model/keyNotation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  ReviewAction,
  ReviewFileView,
  ReviewFileWire,
  ReviewWire,
} from "../../ipc/contract";
import {
  middleSplit,
  rangeLabel,
  rangeOf,
  reviewEntries,
  rowLine,
  type ReviewComment,
  type ReviewEntry,
  type ReviewFile,
  type ReviewRow,
} from "../../model/review";
import { toAppError } from "../failure";
import { devhub } from "./client";

/** What the tab needs of main: the bridge, or a test's stand-in. */
export interface ReviewClient {
  getReview(): Promise<ReviewWire>;
  onReview(listener: (review: ReviewWire) => void): () => void;
  getReviewFile(path: string, view: ReviewFileView): Promise<ReviewFileWire>;
  reviewAct(action: ReviewAction): Promise<void>;
  fail(error: unknown): void;
}

const bridgeClient: ReviewClient = {
  getReview: () => devhub().getReview(),
  onReview: (listener) => devhub().onReview(listener),
  getReviewFile: (path, view) => devhub().getReviewFile(path, view),
  reviewAct: (action) => devhub().reviewAct(action),
  fail: (error) => devhub().raiseFailure(toAppError(error)),
};

interface Composer {
  readonly kind: "comment" | "question";
  readonly from: number;
  readonly to: number;
  readonly draft: string;
}

const STATUS_WORD = {
  A: "追加",
  M: "変更",
  D: "削除",
  R: "名前変更",
  C: "コピー",
  T: "種別変更",
  "?": "未追跡",
} as const;

export function ReviewTab({
  client = bridgeClient,
}: {
  readonly client?: ReviewClient;
}) {
  const [review, setReview] = useState<ReviewWire | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const off = client.onReview((next) => {
      if (live) setReview(next);
    });
    client
      .getReview()
      .then((first) => {
        if (live) setReview((now) => now ?? first);
      })
      .catch(client.fail);
    return () => {
      live = false;
      off();
    };
  }, [client]);
  if (review === undefined) return <div className="review" />;
  return <ReviewView review={review} client={client} />;
}

function ReviewView({
  review,
  client,
}: {
  readonly review: ReviewWire;
  readonly client: ReviewClient;
}) {
  const [path, setPath] = useState<string | undefined>(undefined);
  const [file, setFile] = useState<ReviewFileWire | undefined>(undefined);
  const [cursor, setCursor] = useState(0);
  const [anchor, setAnchor] = useState<number | undefined>(undefined);
  const [composer, setComposer] = useState<Composer | undefined>(undefined);
  const [submitting, setSubmitting] = useState<string | undefined>(undefined);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  /** The line to put the cursor on once the file is read (a reveal). */
  const wantLine = useRef<number | undefined>(undefined);

  const act = useCallback(
    (action: ReviewAction) => client.reviewAct(action).catch(client.fail),
    [client],
  );

  // A link followed: that file, at that line.
  const revealSeq = review.reveal?.seq;
  useEffect(() => {
    if (review.reveal === undefined) return;
    wantLine.current = review.reveal.line;
    setPath(review.reveal.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealSeq]);

  // The files as the list draws them, in its order: `n`/`p` and `v` go
  // the way the eye does.
  const entries = useMemo(
    () =>
      reviewEntries(
        review.onlyUnviewed
          ? review.files.filter(
              (one) => one.viewed !== "viewed" || one.path === path,
            )
          : review.files,
        review.list,
      ),
    [review.files, review.list, review.onlyUnviewed, path],
  );
  const ordered = useMemo(
    () =>
      entries.flatMap((entry) => (entry.kind === "file" ? [entry.file] : [])),
    [entries],
  );
  const current = review.files.find((one) => one.path === path);
  const view: ReviewFileView =
    current?.viewed === "changed" && review.sinceViewed ? "since" : "full";

  // Nothing chosen yet: the first file to view.
  useEffect(() => {
    if (path === undefined && ordered.length > 0)
      setPath(
        (ordered.find((one) => one.viewed !== "viewed") ?? ordered[0]!).path,
      );
  }, [path, ordered]);

  // The file read again whenever it, or git's answer, changes.
  useEffect(() => {
    if (path === undefined) {
      setFile(undefined);
      return;
    }
    let live = true;
    client
      .getReviewFile(path, view)
      .then((next) => {
        if (!live) return;
        setFile(next);
        const line = wantLine.current;
        wantLine.current = undefined;
        if (line !== undefined) {
          const index = next.rows.findIndex((row) => row.new === line);
          setCursor(Math.max(0, index));
          setAnchor(undefined);
        } else
          setCursor((now) => Math.min(now, Math.max(0, next.rows.length - 1)));
      })
      .catch((error: unknown) => {
        if (live) setFile(undefined);
        client.fail(error);
      });
    return () => {
      live = false;
    };
  }, [client, path, view, review.generation, revealSeq]);

  // The keys are the tab's whenever its page has them.
  useEffect(() => {
    const take = () => {
      if (!root.current?.contains(document.activeElement))
        root.current?.focus();
    };
    take();
    window.addEventListener("focus", take);
    return () => window.removeEventListener("focus", take);
  }, []);

  useLayoutEffect(() => {
    lines.current
      ?.querySelector(`[data-index="${String(cursor)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor, file]);

  const rows = file?.rows ?? [];
  const low = anchor === undefined ? cursor : Math.min(anchor, cursor);
  const high = anchor === undefined ? cursor : Math.max(anchor, cursor);
  const pending = review.comments.filter((one) => one.state === "pending");
  const fileIndex = ordered.findIndex((one) => one.path === path);

  const openFile = (next: string) => {
    setPath(next);
    setCursor(0);
    setAnchor(undefined);
    setNotice(undefined);
  };
  const goFile = (step: number) => {
    if (ordered.length === 0) return;
    const next =
      fileIndex < 0 ? 0 : (fileIndex + step + ordered.length) % ordered.length;
    openFile(ordered[next]!.path);
  };
  const markViewed = (paths: readonly string[], viewed: boolean) =>
    client.reviewAct({ kind: "viewed", paths, viewed });
  const toggleViewed = () => {
    if (current === undefined) return;
    void markViewed([current.path], current.viewed !== "viewed").catch(
      client.fail,
    );
  };
  /** incremental-diff's Mark Reviewed and Next: the next file still to view. */
  const viewedAndNext = () => {
    if (current === undefined) return;
    const after = [
      ...ordered.slice(fileIndex + 1),
      ...ordered.slice(0, Math.max(0, fileIndex)),
    ].find((one) => one.viewed !== "viewed" && one.path !== current.path);
    void markViewed([current.path], true).then(() => {
      if (after !== undefined) openFile(after.path);
    }, client.fail);
  };
  const goChange = (step: number) => {
    for (
      let index = cursor + step;
      index >= 0 && index < rows.length;
      index += step
    ) {
      const here = rows[index]!.kind !== " ";
      const before = rows[index - step]?.kind !== " ";
      if (here && !before) {
        setCursor(index);
        setAnchor(undefined);
        return;
      }
    }
  };
  const move = (step: number, grow: boolean) => {
    if (rows.length === 0) return;
    if (grow && anchor === undefined) setAnchor(cursor);
    if (!grow) setAnchor(undefined);
    setCursor((now) => Math.max(0, Math.min(rows.length - 1, now + step)));
  };
  const openEditor = () => {
    if (path === undefined) return;
    const row = rows[cursor];
    void act({
      kind: "open-editor",
      path,
      ...(row?.new === undefined ? {} : { line: row.new }),
    });
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== root.current && event.target !== lines.current) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    const handled = (() => {
      switch (key) {
        case "j":
        case "ArrowDown":
          move(1, event.shiftKey);
          return true;
        case "J":
          move(1, true);
          return true;
        case "k":
        case "ArrowUp":
          move(-1, event.shiftKey);
          return true;
        case "K":
          move(-1, true);
          return true;
        case "PageDown":
          move(20, event.shiftKey);
          return true;
        case "PageUp":
          move(-20, event.shiftKey);
          return true;
        case "n":
          goFile(1);
          return true;
        case "p":
          goFile(-1);
          return true;
        case "]":
          goChange(1);
          return true;
        case "[":
          goChange(-1);
          return true;
        case " ":
          toggleViewed();
          return true;
        case "v":
          viewedAndNext();
          return true;
        case "s":
          void act({ kind: "since-viewed", on: !review.sinceViewed });
          return true;
        case "u":
          void act({ kind: "only-unviewed", on: !review.onlyUnviewed });
          return true;
        case "t":
          void act({
            kind: "list",
            list: review.list === "tree" ? "flat" : "tree",
          });
          return true;
        case "X":
          setConfirmClear(true);
          return true;
        case "c":
        case "?":
          if (rows.length === 0) return true;
          // Since viewed, a deleted line's number is the snapshot's: a
          // comment on it would point at a line that is not there.
          if (
            view === "since" &&
            rows.slice(low, high + 1).every((row) => row.new === undefined)
          ) {
            setNotice(
              "確認後に消えた行だけにはコメントできません。すべての変更 (s) で付けてください。",
            );
            return true;
          }
          setComposer({
            kind: key === "?" ? "question" : "comment",
            from: low,
            to: high,
            draft: "",
          });
          return true;
        case "e":
          openEditor();
          return true;
        case "r":
          void act({ kind: "refresh" });
          return true;
        case "S":
          setSubmitting("");
          return true;
        case "Escape":
          if (anchor === undefined) return false;
          setAnchor(undefined);
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  };

  const closeComposer = () => {
    setComposer(undefined);
    root.current?.focus();
  };
  const sendComposer = (now: boolean) => {
    if (composer === undefined || path === undefined) return;
    if (composer.draft.trim() === "") return;
    const range = rangeOf(rows, composer.from, composer.to);
    void client
      .reviewAct({
        kind: "comment",
        path,
        ...range,
        body: composer.draft,
        comment: composer.kind,
        now: composer.kind === "question" || now,
      })
      .then(closeComposer, client.fail);
  };

  const comments = useMemo(
    () => review.comments.filter((one) => one.path === path),
    [review.comments, path],
  );

  return (
    <div
      className="review"
      ref={root}
      tabIndex={-1}
      onKeyDown={onKey}
      aria-label="レビュー"
    >
      <Toolbar
        review={review}
        act={act}
        pending={pending.length}
        onSubmit={() => setSubmitting("")}
        onClear={() => setConfirmClear(true)}
      />
      {confirmClear ? (
        <ClearConfirm
          close={() => {
            setConfirmClear(false);
            root.current?.focus();
          }}
          clear={() => {
            void act({ kind: "clear-viewed" });
            setConfirmClear(false);
            root.current?.focus();
          }}
        />
      ) : null}
      {review.error === undefined ? null : (
        <p className="review-error" role="alert">
          {review.error}
        </p>
      )}
      <div className="review-body">
        <FileList
          review={review}
          entries={entries}
          path={path}
          choose={openFile}
          enter={() => root.current?.focus()}
          mark={(paths, viewed) => {
            void markViewed(paths, viewed).catch(client.fail);
          }}
        />
        <section className="review-file" aria-label={path ?? "ファイル"}>
          {path === undefined ? (
            <p className="review-empty">
              {review.loading ? "差分を読んでいます…" : "変更はありません。"}
            </p>
          ) : (
            <>
              <div className="review-file-head">
                <MiddleName name={path} mono />
                {/* Without a base nothing says whether it changed. */}
                {review.error !== undefined ? (
                  <span className="review-note">差分の基準なし</span>
                ) : file !== undefined && !file.changed ? (
                  <span className="review-note">変更なし</span>
                ) : null}
                {current?.viewed === "changed" ? (
                  <span className="review-note">
                    {view === "since"
                      ? "確認した時点からの差分"
                      : "確認後に変更あり (• の行)"}
                  </span>
                ) : null}
                {current?.viewed === "changed" ? (
                  <button
                    type="button"
                    className="review-button"
                    aria-pressed={review.sinceViewed}
                    onClick={() =>
                      act({ kind: "since-viewed", on: !review.sinceViewed })
                    }
                  >
                    確認後の変更だけ <kbd>s</kbd>
                  </button>
                ) : null}
                {current === undefined ? null : (
                  <>
                    <button
                      type="button"
                      className="review-button"
                      aria-pressed={current.viewed === "viewed"}
                      onClick={toggleViewed}
                    >
                      確認済み <kbd>Space</kbd>
                    </button>
                    <button
                      type="button"
                      className="review-button"
                      onClick={viewedAndNext}
                    >
                      確認して次へ <kbd>v</kbd>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="review-button"
                  onClick={openEditor}
                >
                  エディタで開く <kbd>e</kbd>
                </button>
              </div>
              {notice === undefined ? null : (
                <p className="review-note review-confirm" role="status">
                  {notice}
                </p>
              )}
              <div
                className="review-lines"
                ref={lines}
                role="listbox"
                aria-label="行"
                aria-multiselectable="true"
                aria-activedescendant={`review-row-${String(cursor)}`}
              >
                {file?.binary === true ? (
                  <p className="review-empty">バイナリファイルです。</p>
                ) : (
                  rows.map((row, index) => (
                    <Row
                      key={index}
                      row={row}
                      index={index}
                      cursor={index === cursor}
                      chosen={index >= low && index <= high}
                      since={
                        row.new !== undefined &&
                        file?.sinceLines?.includes(row.new) === true
                      }
                      choose={(grow) => {
                        if (grow) setAnchor((now) => now ?? cursor);
                        else setAnchor(undefined);
                        setCursor(index);
                        root.current?.focus({ preventScroll: true });
                      }}
                    >
                      {comments
                        .filter((one) => endsAt(one, row))
                        .map((one) => (
                          <CommentCard key={one.id} comment={one} act={act} />
                        ))}
                      {composer !== undefined &&
                      index === Math.max(composer.from, composer.to) ? (
                        <ComposerBox
                          composer={composer}
                          mode={review.mode}
                          agent={review.agent}
                          label={rangeLabel({
                            path,
                            ...rangeOf(rows, composer.from, composer.to),
                          })}
                          change={(draft) =>
                            setComposer({ ...composer, draft })
                          }
                          send={sendComposer}
                          cancel={closeComposer}
                        />
                      ) : null}
                    </Row>
                  ))
                )}
              </div>
            </>
          )}
        </section>
      </div>
      {submitting === undefined ? null : (
        <SubmitBox
          pending={pending}
          agent={review.agent}
          summary={submitting}
          change={setSubmitting}
          send={() => {
            void client
              .reviewAct({ kind: "submit", summary: submitting })
              .then(() => {
                setSubmitting(undefined);
                root.current?.focus();
              }, client.fail);
          }}
          cancel={() => {
            setSubmitting(undefined);
            root.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function endsAt(comment: ReviewComment, row: ReviewRow): boolean {
  return (
    rowLine(row, comment.side) === comment.end &&
    (comment.side === "old" ? row.kind !== "+" : row.kind !== "-")
  );
}

function Toolbar({
  review,
  act,
  pending,
  onSubmit,
  onClear,
}: {
  readonly review: ReviewWire;
  readonly act: (action: ReviewAction) => void;
  readonly pending: number;
  readonly onSubmit: () => void;
  readonly onClear: () => void;
}) {
  const sent = review.comments.length - pending;
  const viewed = review.files.filter((one) => one.viewed === "viewed").length;
  const [revision, setRevision] = useState(review.revision ?? "");
  const revisionField = useRef<HTMLInputElement>(null);
  return (
    <div className="review-toolbar">
      <div className="review-segment" role="radiogroup" aria-label="差分の基準">
        {(
          [
            ["branch", "ブランチ"],
            ["uncommitted", "未コミット"],
            ["revision", "指定"],
          ] as const
        ).map(([scope, label]) => (
          <button
            key={scope}
            type="button"
            role="radio"
            aria-checked={review.scope === scope}
            className="review-segment-item"
            title={
              scope === "revision"
                ? "リビジョンを指定: X (X から作業ツリー) か X... (X と HEAD のマージベースから)"
                : undefined
            }
            onClick={() => {
              if (scope === "revision" && revision.trim() === "") {
                revisionField.current?.focus();
                return;
              }
              act({
                kind: "scope",
                scope,
                ...(scope === "revision" ? { revision } : {}),
              });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {review.scope === "revision" || revision !== "" ? (
        <>
          <input
            ref={revisionField}
            className="review-revision"
            list="review-recent"
            value={revision}
            placeholder="origin/main..."
            aria-label="差分の基準のリビジョン (Enter で読む)"
            onChange={(event) => setRevision(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                act({ kind: "scope", scope: "revision", revision });
              }
            }}
          />
          <datalist id="review-recent">
            {review.recent.map((one) => (
              <option key={one} value={one} />
            ))}
          </datalist>
          {review.recent.includes(revision.trim()) ? (
            <button
              type="button"
              className="review-button"
              title="この入力を履歴から消す"
              onClick={() =>
                act({ kind: "forget-revision", revision: revision.trim() })
              }
            >
              履歴から消す
            </button>
          ) : null}
        </>
      ) : null}
      <span className="review-base" title="差分の基準">
        {review.loading ? "読んでいます…" : (review.base ?? "")}
      </span>
      <button
        type="button"
        className="review-button"
        title="差分を読み直す (r)"
        onClick={() => act({ kind: "refresh" })}
      >
        再読込
      </button>
      <span className="review-progress" aria-label="確認済みのファイル">
        確認済み {viewed}/{review.files.length}
      </span>
      <button
        type="button"
        className="review-button"
        aria-pressed={review.onlyUnviewed}
        title="未確認のファイルだけを並べる (u)"
        onClick={() => act({ kind: "only-unviewed", on: !review.onlyUnviewed })}
      >
        未確認のみ
      </button>
      <button
        type="button"
        className="review-button"
        title="フォルダごと / パスの一覧 (t)"
        onClick={() =>
          act({ kind: "list", list: review.list === "tree" ? "flat" : "tree" })
        }
      >
        {review.list === "tree" ? "一覧で表示" : "ツリーで表示"}
      </button>
      <button
        type="button"
        className="review-button"
        title="この差分の確認済みをすべて消す (X)"
        disabled={!review.files.some((one) => one.viewed !== undefined)}
        onClick={onClear}
      >
        確認済みを消去
      </button>
      <span className="review-spacer" />
      <div
        className="review-segment"
        role="radiogroup"
        aria-label="コメントの送り方"
      >
        {(
          [
            ["review", "レビューにまとめる"],
            ["single", "単発で送る"],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={review.mode === mode}
            className="review-segment-item"
            onClick={() => act({ kind: "mode", mode })}
          >
            {label}
          </button>
        ))}
      </div>
      {sent === 0 ? null : (
        <button
          type="button"
          className="review-button"
          title="送ったコメントを一覧から消す"
          onClick={() => act({ kind: "clear-sent" })}
        >
          送信済み {sent} 件を消す
        </button>
      )}
      <button
        type="button"
        className="review-button"
        data-primary=""
        disabled={review.agent === undefined}
        title={
          review.agent === undefined
            ? "送り先の Agent がいません"
            : `${review.agent} にレビューを送る (S)`
        }
        onClick={onSubmit}
      >
        レビューを送信{pending === 0 ? "" : ` (${String(pending)})`}
      </button>
    </div>
  );
}

function ClearConfirm({
  close,
  clear,
}: {
  readonly close: () => void;
  readonly clear: () => void;
}) {
  return (
    <div
      className="review-confirm"
      role="alertdialog"
      aria-label="確認済みを消去"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <span>この差分の確認済みの印をすべて消しますか。</span>
      <span className="review-spacer" />
      <button type="button" className="review-button" onClick={close}>
        やめる
      </button>
      <button
        type="button"
        className="review-button"
        data-primary=""
        autoFocus
        onClick={clear}
      >
        消去
      </button>
    </div>
  );
}

/** A folder's mark: all its files viewed, some, or none. */
function folderState(
  files: readonly string[],
  byPath: ReadonlyMap<string, ReviewFile>,
): "viewed" | "some" | undefined {
  const viewed = files.filter((one) => byPath.get(one)?.viewed === "viewed");
  if (viewed.length === files.length) return "viewed";
  return viewed.length === 0 ? undefined : "some";
}

function Check({
  state,
}: {
  readonly state: "viewed" | "changed" | "some" | undefined;
}) {
  return (
    <span className="review-check" data-state={state} aria-hidden>
      {state === "viewed"
        ? "✓"
        : state === "changed"
          ? "•"
          : state === "some"
            ? "–"
            : ""}
    </span>
  );
}

const VIEWED_WORD = {
  viewed: "確認済み",
  changed: "確認後に変更",
  some: "一部確認済み",
} as const;

/** A name shortened in its middle where it does not fit (`middleSplit`); whole in a tooltip, the row's in the list. */
function MiddleName({
  name,
  mono = false,
}: {
  readonly name: string;
  readonly mono?: boolean;
}) {
  const { head, tail } = middleSplit(name);
  return (
    <span
      className="review-name"
      data-mono={mono || undefined}
      title={mono ? name : undefined}
    >
      <span className="review-name-head">{head}</span>
      <span className="review-name-tail">{tail}</span>
    </span>
  );
}

function FileList({
  review,
  entries,
  path,
  choose,
  enter,
  mark,
}: {
  readonly review: ReviewWire;
  readonly entries: readonly ReviewEntry[];
  readonly path: string | undefined;
  readonly choose: (path: string) => void;
  /** Into the file's lines (Enter). */
  readonly enter: () => void;
  readonly mark: (paths: readonly string[], viewed: boolean) => void;
}) {
  const counts = new Map<string, number>();
  for (const one of review.comments)
    counts.set(one.path, (counts.get(one.path) ?? 0) + 1);
  const byPath = new Map(review.files.map((one) => [one.path, one]));
  const box = useRef<HTMLDivElement>(null);
  const toggle = (entry: ReviewEntry) => {
    if (entry.kind === "file")
      mark([entry.path], entry.file.viewed !== "viewed");
    else mark(entry.files, folderState(entry.files, byPath) !== "viewed");
  };
  const focusedIndex = () =>
    [...(box.current?.children ?? [])].findIndex(
      (one) => one === document.activeElement,
    );
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = focusedIndex();
    if (event.key === " " || event.key === "Enter") {
      const entry = entries[at];
      if (entry === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === " ") toggle(entry);
      else if (entry.kind === "file") {
        choose(entry.path);
        enter();
      }
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const from = at >= 0 ? at : entries.findIndex((one) => one.path === path);
    const next = Math.max(
      0,
      Math.min(entries.length - 1, from + (event.key === "ArrowDown" ? 1 : -1)),
    );
    const entry = entries[next];
    if (entry === undefined) return;
    if (entry.kind === "file") choose(entry.path);
    (box.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  const chosen = entries.findIndex((one) => one.path === path);
  return (
    <div
      ref={box}
      className="review-files"
      role="listbox"
      aria-label="変更されたファイル (Space で確認済み)"
      onKeyDown={onKey}
    >
      {entries.map((entry, index) => {
        const tabbable = index === (chosen < 0 ? 0 : chosen);
        const indent = {
          paddingLeft: `calc(var(--space-2) + ${String(entry.depth * 12)}px)`,
        };
        if (entry.kind === "folder") {
          const state = folderState(entry.files, byPath);
          return (
            <div
              key={`folder:${entry.path}`}
              role="option"
              className="review-files-item review-folder"
              aria-selected={false}
              aria-label={`${entry.path}/${state === undefined ? "" : ` ${VIEWED_WORD[state]}`}`}
              tabIndex={tabbable ? 0 : -1}
              title={entry.path}
              style={indent}
            >
              <span
                onClick={() => toggle(entry)}
                title="フォルダのファイルをすべて確認済みに / 戻す"
              >
                <Check state={state} />
              </span>
              <MiddleName name={`${entry.label}/`} />
            </div>
          );
        }
        const file = entry.file;
        return (
          <div
            key={file.path}
            role="option"
            className="review-files-item"
            aria-selected={file.path === path}
            data-viewed={file.viewed}
            aria-label={`${file.path} ${STATUS_WORD[file.status]}${file.viewed === undefined ? "" : ` ${VIEWED_WORD[file.viewed]}`}`}
            tabIndex={tabbable ? 0 : -1}
            title={
              file.oldPath === undefined
                ? file.path
                : `${file.oldPath} → ${file.path}`
            }
            style={indent}
            onClick={() => choose(file.path)}
          >
            <span
              onClick={(event) => {
                event.stopPropagation();
                toggle(entry);
              }}
              title="確認済みに / 戻す (Space)"
            >
              <Check state={file.viewed} />
            </span>
            <span className="review-status" data-status={file.status}>
              {STATUS_WORD[file.status]}
            </span>
            <MiddleName name={entry.label} />
            {file.added === undefined ? null : (
              <span className="review-counts">
                <span data-kind="+">+{file.added}</span>{" "}
                <span data-kind="-">−{file.deleted ?? 0}</span>
              </span>
            )}
            {counts.get(file.path) === undefined ? null : (
              <span className="review-comment-count" aria-label="コメント">
                {counts.get(file.path)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Row({
  row,
  index,
  cursor,
  chosen,
  since,
  choose,
  children,
}: {
  readonly row: ReviewRow;
  readonly index: number;
  readonly cursor: boolean;
  readonly chosen: boolean;
  /** Changed since the file was viewed (the full view's sign column). */
  readonly since: boolean;
  readonly choose: (grow: boolean) => void;
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <div
        id={`review-row-${String(index)}`}
        role="option"
        aria-selected={chosen}
        className="review-row"
        data-index={index}
        data-kind={row.kind}
        data-cursor={cursor ? "" : undefined}
        onClick={(event) => {
          // A drag selects text to copy, and leaves the line where it was.
          const selection = window.getSelection();
          if (selection !== null && !selection.isCollapsed) return;
          choose(event.shiftKey);
        }}
      >
        <span
          className="review-since"
          aria-label={since ? "確認後に変更" : undefined}
        >
          {since ? "•" : ""}
        </span>
        <span className="review-number">{row.old ?? ""}</span>
        <span className="review-number">{row.new ?? ""}</span>
        <span className="review-mark">{row.kind}</span>
        <span className="review-text">{row.text}</span>
      </div>
      {children}
    </>
  );
}

function CommentCard({
  comment,
  act,
}: {
  readonly comment: ReviewComment;
  readonly act: (action: ReviewAction) => void;
}) {
  const [editing, setEditing] = useState<string | undefined>(undefined);
  return (
    <div
      className="review-card"
      data-state={comment.state}
      data-kind={comment.kind}
    >
      <div className="review-card-head">
        <span>{comment.kind === "question" ? "質問" : "コメント"}</span>
        <span className="review-note">{rangeLabel(comment)}</span>
        <span className="review-note">
          {comment.state === "pending" ? "保留中" : "送信済み"}
        </span>
        <span className="review-spacer" />
        {comment.state === "pending" && editing === undefined ? (
          <button
            type="button"
            className="review-button"
            onClick={() => setEditing(comment.body)}
          >
            編集
          </button>
        ) : null}
        <button
          type="button"
          className="review-button"
          onClick={() => act({ kind: "delete", id: comment.id })}
        >
          削除
        </button>
      </div>
      {editing === undefined ? (
        <p className="review-card-body">{comment.body}</p>
      ) : (
        <textarea
          className="review-input"
          value={editing}
          autoFocus
          aria-label="コメントを編集"
          onChange={(event) => setEditing(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setEditing(undefined);
            } else if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              act({ kind: "edit", id: comment.id, body: editing });
              setEditing(undefined);
            }
          }}
        />
      )}
    </div>
  );
}

function ComposerBox({
  composer,
  mode,
  agent,
  label,
  change,
  send,
  cancel,
}: {
  readonly composer: Composer;
  readonly mode: "review" | "single";
  readonly agent: string | undefined;
  readonly label: string;
  readonly change: (draft: string) => void;
  readonly send: (now: boolean) => void;
  readonly cancel: () => void;
}) {
  const question = composer.kind === "question";
  const empty = composer.draft.trim() === "";
  const noAgent = agent === undefined;
  return (
    <div className="review-card" data-state="draft" data-kind={composer.kind}>
      <div className="review-card-head">
        <span>{question ? "質問" : "コメント"}</span>
        <span className="review-note">{label}</span>
        <span className="review-spacer" />
        <span className="review-note">
          {agent === undefined
            ? "送り先の Agent がいません"
            : `送り先: ${agent}`}
        </span>
      </div>
      <textarea
        className="review-input"
        autoFocus
        value={composer.draft}
        aria-label={question ? "質問" : "コメント"}
        placeholder={
          question
            ? displayKeys("この範囲について聞きたいこと (Cmd+Enter で送る)")
            : mode === "review"
              ? displayKeys("コメント (Cmd+Enter でレビューに追加)")
              : displayKeys("コメント (Cmd+Enter で送る)")
        }
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            send(event.shiftKey ? mode === "review" : mode === "single");
          }
        }}
      />
      <div className="review-card-actions">
        <button type="button" className="review-button" onClick={cancel}>
          やめる
        </button>
        {question ? (
          <button
            type="button"
            className="review-button"
            data-primary=""
            disabled={empty || noAgent}
            onClick={() => send(true)}
          >
            質問を送る
          </button>
        ) : (
          <>
            <button
              type="button"
              className="review-button"
              data-primary={mode === "single" ? "" : undefined}
              disabled={empty || noAgent}
              title={
                mode === "single"
                  ? displayKeys("Cmd+Enter")
                  : displayKeys("Cmd+Shift+Enter")
              }
              onClick={() => send(true)}
            >
              単発で送る
            </button>
            <button
              type="button"
              className="review-button"
              data-primary={mode === "review" ? "" : undefined}
              disabled={empty}
              title={
                mode === "review"
                  ? displayKeys("Cmd+Enter")
                  : displayKeys("Cmd+Shift+Enter")
              }
              onClick={() => send(false)}
            >
              レビューに追加
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function SubmitBox({
  pending,
  agent,
  summary,
  change,
  send,
  cancel,
}: {
  readonly pending: readonly ReviewComment[];
  readonly agent: string | undefined;
  readonly summary: string;
  readonly change: (summary: string) => void;
  readonly send: () => void;
  readonly cancel: () => void;
}) {
  const nothing = pending.length === 0 && summary.trim() === "";
  return (
    <div className="review-submit" role="dialog" aria-label="レビューを送信">
      <div className="review-card-head">
        <span>レビューを送信</span>
        <span className="review-note">
          保留中のコメント {pending.length} 件
          {agent === undefined
            ? "・送り先の Agent がいません"
            : `・送り先: ${agent}`}
        </span>
      </div>
      <ul className="review-submit-list">
        {pending.map((one) => (
          <li key={one.id}>
            <span className="review-note">{rangeLabel(one)}</span> {one.body}
          </li>
        ))}
      </ul>
      <textarea
        className="review-input"
        autoFocus
        value={summary}
        aria-label="全体のコメント"
        placeholder={displayKeys("全体のコメント (任意。Cmd+Enter で送る)")}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey)
          ) {
            event.preventDefault();
            if (!nothing && agent !== undefined) send();
          }
        }}
      />
      <div className="review-card-actions">
        <button type="button" className="review-button" onClick={cancel}>
          やめる
        </button>
        <button
          type="button"
          className="review-button"
          data-primary=""
          disabled={nothing || agent === undefined}
          onClick={send}
        >
          送信
        </button>
      </div>
    </div>
  );
}
