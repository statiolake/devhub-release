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
 * the row under it or, below the rows, on the root.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type MouseEvent,
} from "react";
import { CommandLine } from "../CommandLine";
import { createPortal } from "react-dom";
import { baseName } from "./model";
import { FileGlyph, FolderGlyph } from "./icons";
import { TREE_ELEMENT_CLASS, type FileTree as Tree } from "./tree";
import type { EditorController } from "../controller";
import { filesBuffer, filesWindow } from "../../session/fileTree";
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

/** The row under a right-click (its path), or undefined below the rows. */
function rowPathAt(event: MouseEvent): string | undefined {
  return (
    (event.target as Element)
      .closest<HTMLElement>("[data-path]")
      ?.getAttribute("data-path") ?? undefined
  );
}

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
    () => controller.chrome(),
  );
  const buffer = filesBuffer(controller.session);
  if (buffer === undefined) return null;
  // Several windows may show the one tree: the keys, its marks and its
  // rows' element (`<C-d>`'s page) are the one `filesWindow` names.
  const keyed = filesWindow(controller.session);
  return (
    <>
      {[...controller.mountedWindows().values()].flatMap((m) =>
        m.buffer !== buffer
          ? []
          : [
              createPortal(
                <FileTreePane tree={tree} keyed={m.window === keyed} />,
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
  keyed,
}: {
  readonly tree: Tree;
  /** This window is the tree's with the keys (`filesWindow`). */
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

  return (
    <div
      className={TREE_ELEMENT_CLASS}
      data-focused={focused ? "" : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void tree.openMenu(rowPathAt(event), {
          x: event.clientX,
          y: event.clientY,
        });
      }}
    >
      <div className="devhub-editor-tree-header" title={view.root}>
        {baseName(view.root)}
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
          <div className="devhub-editor-tree-note" role="status">
            {view.failed}
          </div>
        )}
        {view.rows.map((row, index) => (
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
            title={row.path}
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
            <span className="devhub-editor-tree-label">{row.name}</span>
            {row.status === "failed" ? (
              <span className="devhub-editor-tree-status">読み取り不可</span>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
