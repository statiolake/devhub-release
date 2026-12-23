/**
 * The file tree (`tree.ts`) drawn in its window, over the window's editor
 * as the Markdown preview is: a section header naming the root, then the
 * one list row (`mac-list-row`) per entry, with a chevron twisty and a
 * folder or file glyph. The indent says the level; no guide is drawn. The
 * selection is the row primitive's, the current one's while the tree has
 * the keys. The rows are scrolled where the tree was left each time they
 * are drawn anew, and the cursor's row brought into sight only when the
 * tree asks (`tree.ts`, "Into sight"). Every key is the window's listener's (`mount.tsx`), given to the
 * tree while its window is current. Its search (`/` `?`) is typed in the
 * one command line (`CommandLine.tsx`), run in the tree (`lineContext`).
 * What is dropped on it is the tree's, as in Finder (`FileTree.dragOver`,
 * `FileTree.dropped`, handed it by the document's one router:
 * `shell/pageDrops/router.ts`): a row is dragged with the Dragged state (as
 * is a row cut and not yet pasted), carrying its path (`TREE_ROW_TYPE`),
 * and the folder that would take the drop wears the drop mark. A right-click is the tree's menu (`FileTree.openMenu`), on
 * the row under it or, below the rows, on the root. A folder being listed
 * says so at its row's end, the root in the rows' place (`Waiting`): no row
 * under it is not an empty folder.
 */

import { ownBuffer, ownWindow } from "../../session/ownBuffers";
import { RETRY_LABEL } from "../../../model/noticeWords";
import { GIT_STATE_WORDS, type GitStates } from "../../../model/gitChanges";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { CommandLine } from "../CommandLine";
import { createPortal } from "react-dom";
import { baseName } from "../../../model/pathNames";
import { FileGlyph, FolderGlyph } from "../icons";
import { TREE_ELEMENT_CLASS, treeRowAt, type FileTree as Tree } from "./tree";
import type { EditorController } from "../controller";
import { CutName } from "../../../shell/components/shell/CutName";
import { Failure, Waiting } from "../../../shell/components/shell/SurfaceState";
import {
  TREE_ROW_TYPE,
  type TreeRowDrag,
} from "../../../shell/pageDrops/registry";

const ROW_PAD = 8;
/**
 * A level: one glyph and one gap (`docs/design-language.md`, "The row"), so
 * a child's twisty stands under its folder's glyph.
 */
const INDENT = 24;

/** The tree in each window that shows the `files` buffer. */
export function FileTreeWindows({
  controller,
  tree,
}: {
  readonly controller: EditorController;
  readonly tree: Tree;
}) {
  // The controller's changes: which windows, which buffer.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  const { states: git, unread } = controller.git;
  const buffer = ownBuffer(controller.session, "files");
  if (buffer === undefined) return null;
  // Several windows may show the one tree: the keys, its marks and its
  // rows' element (`<C-d>`'s page) are the one `ownWindow` names.
  const keyed = ownWindow(controller.session, "files");
  return (
    <>
      {[...controller.windows.mounted.values()].flatMap((m) =>
        m.buffer !== buffer
          ? []
          : [
              createPortal(
                <FileTreePane
                  tree={tree}
                  git={git}
                  unread={unread}
                  keyed={m.window === keyed}
                />,
                m.host,
                `files-${String(m.window)}`,
              ),
            ],
      )}
    </>
  );
}

function FileTreePane({
  tree,
  git,
  unread,
  keyed,
}: {
  readonly tree: Tree;
  /** How git has each file, a folder by what is in it. */
  readonly git: GitStates;
  /** Why it could not say. */
  readonly unread: string | undefined;
  /** This window is the tree's with the keys (`ownWindow`). */
  readonly keyed: boolean;
}) {
  const view = useSyncExternalStore(
    (listener) => tree.subscribe(listener),
    () => tree.view(),
  );
  const focused = view.focused && keyed;
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const { dragged, landing } = view;
  useEffect(() => {
    if (keyed) tree.rowsElement = rowsRef.current;
  });
  // One context per line opened: the line keeps the one it was made with.
  const line = view.line;
  const context = useMemo(
    () => (line === undefined ? undefined : tree.lineContext(line)),
    [tree, line],
  );

  // A new view of the rows is scrolled where the tree was left — as far
  // as its rows reach, and on as more are listed (a tree given back to a
  // page made again lists its folders after it is drawn), until it is
  // there or the person scrolls; the cursor's row is brought into sight
  // when the tree asks (the cursor moved: `TreeView.sight`), never because
  // rows came or changed.
  const placed = useRef<HTMLElement | null>(null);
  const placing = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = rowsRef.current;
    if (element !== placed.current) {
      placed.current = element;
      placing.current = element === null ? undefined : tree.scrollTop;
    }
    if (element !== null && placing.current !== undefined) {
      element.scrollTop = placing.current;
      if (Math.abs(element.scrollTop - placing.current) < 1)
        placing.current = undefined;
    }
    if (element === null || !view.sight) return;
    placing.current = undefined;
    element
      .querySelector(`[data-index="${String(view.cursor)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    tree.sighted(element.scrollTop);
  });

  if (!view.open) return null;

  const selected = view.rows[view.cursor];
  const rows = view.rows.map((row) => ({ row, state: git.of(row.path) }));

  return (
    <div
      className={TREE_ELEMENT_CLASS}
      data-focused={focused ? "" : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void tree.openMenu(treeRowAt(event.target as Element), {
          x: event.clientX,
          y: event.clientY,
        });
      }}
    >
      <div className="devhub-editor-tree-header" title={view.root}>
        {baseName(view.root)}
        {unread === undefined ? null : (
          <span className="devhub-editor-tree-status" title={unread}>
            Git の変更は読めません
          </span>
        )}
      </div>
      {line === undefined || context === undefined ? null : (
        <CommandLine
          kind={line}
          start=""
          note={view.lineNote}
          context={context}
        />
      )}
      <div
        ref={rowsRef}
        className="devhub-editor-tree-rows"
        onScroll={(event) => {
          // Still being put where it was: that place is the tree's.
          if (placing.current === undefined)
            tree.scrolled(event.currentTarget.scrollTop);
        }}
        onWheel={() => {
          placing.current = undefined;
        }}
        onPointerDown={() => {
          placing.current = undefined;
        }}
        data-drop-target={landing === view.root ? "" : undefined}
        role="tree"
        aria-label="ファイル"
        aria-activedescendant={
          selected === undefined
            ? undefined
            : `devhub-tree-row-${String(view.cursor)}`
        }
      >
        {view.failed === undefined ? null : (
          <Failure
            summary={`${baseName(view.root)} の中を読み込めません`}
            detail={view.failed}
            // The keys stay the tree's: `-`, `R` and `q` work there.
            actions={{
              quiet: {
                label: RETRY_LABEL,
                run: () => {
                  tree.listAgain(view.root);
                },
              },
            }}
          />
        )}
        {view.listing ? (
          <Waiting
            key={view.root}
            label={`${baseName(view.root)} の中を読み込み中…`}
          />
        ) : null}
        {rows.map(({ row, state }, index) => (
          <div
            key={row.path}
            id={`devhub-tree-row-${String(index)}`}
            data-index={index}
            className="mac-list-row devhub-editor-tree-row"
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.directory ? row.expanded : undefined}
            aria-selected={index === view.cursor}
            data-current={index === view.cursor && focused ? "" : undefined}
            data-git={state}
            title={
              state === undefined
                ? row.path
                : `${row.path}\n${row.directory && state !== "untracked" ? `中のファイル: ${GIT_STATE_WORDS[state]}` : GIT_STATE_WORDS[state]}`
            }
            data-path={row.path}
            draggable
            data-dragged={
              dragged === row.path || view.cut === row.path ? "" : undefined
            }
            data-drop-target={landing === row.path ? "" : undefined}
            onDragStart={(event) => {
              const carried: TreeRowDrag = {
                path: row.path,
                folder: row.directory,
              };
              event.dataTransfer.setData(
                TREE_ROW_TYPE,
                JSON.stringify(carried),
              );
              event.dataTransfer.effectAllowed = "copyMove";
              tree.dragStarted(row.path);
            }}
            onDragEnd={() => {
              tree.dragEnded();
            }}
            style={{ paddingLeft: ROW_PAD + row.depth * INDENT }}
            onClick={() => {
              tree.clickRow(row.path);
            }}
            onDoubleClick={() => {
              tree.openRow(row.path);
            }}
          >
            <span
              className="mac-twisty"
              aria-hidden="true"
              {...(row.directory
                ? row.expanded
                  ? { "data-open": "" }
                  : {}
                : { "data-leaf": "" })}
            />
            <span className="devhub-editor-tree-icon">
              {row.directory ? (
                <FolderGlyph open={row.expanded} />
              ) : (
                <FileGlyph />
              )}
            </span>
            <span className="devhub-editor-tree-label">
              <CutName name={row.name} />
            </span>
            {state === "conflict" && !row.directory ? (
              <span className="devhub-editor-tree-status">
                {GIT_STATE_WORDS.conflict}
              </span>
            ) : null}
            {row.status === "failed" ? (
              <span className="devhub-editor-tree-status" title={row.reason}>
                読み取り不可
                <button
                  type="button"
                  className="mac-button"
                  data-size="small"
                  data-kind="quiet"
                  tabIndex={-1}
                  onClick={(event) => {
                    // Not the row's press, which closes the folder.
                    event.stopPropagation();
                    tree.listAgain(row.path);
                  }}
                >
                  再試行
                </button>
              </span>
            ) : row.status === "loading" ? (
              <span className="devhub-editor-tree-status">
                <Waiting line label="中身を読み込み中…" />
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
