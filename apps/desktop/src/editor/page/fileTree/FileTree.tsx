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
 * What is dropped on it is the tree's, as in Finder (`FileTree.dropRows`,
 * `dropFiles`): a row is dragged with the Dragged state (as is a row cut
 * and not yet pasted), and the folder that would take the drop wears the
 * drop mark. A right-click is the tree's menu (`FileTree.openMenu`), on
 * the row under it or, below the rows, on the root.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type MouseEvent,
} from "react";
import { CommandLine } from "../CommandLine";
import { createPortal } from "react-dom";
import { baseName } from "./model";
import { FileGlyph, FolderGlyph } from "./icons";
import { TREE_ELEMENT_CLASS, type FileTree as Tree } from "./tree";
import type { EditorController } from "../controller";
import { filesBuffer } from "../../session/fileTree";

const ROW_PAD = 8;
/**
 * A level: one glyph and one gap (`docs/design-language.md`, "The row"), so
 * a child's twisty stands under its folder's glyph.
 */
const INDENT = 24;

/** What a row dragged from the tree carries: its path. */
const ROW_DRAG_TYPE = "application/x-devhub-tree-path";

/** What a drag over the tree carries that it takes: one of its rows, or the OS's files. */
function dragKind(event: DragEvent): "row" | "files" | undefined {
  const types = event.dataTransfer.types;
  if (types.includes(ROW_DRAG_TYPE)) return "row";
  if (types.includes("Files")) return "files";
  return undefined;
}

/** The row under a drag or a right-click (its path), or undefined below the rows. */
function rowPathAt(event: DragEvent | MouseEvent): string | undefined {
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
  return (
    <>
      {[...controller.mountedWindows().values()].flatMap((m) =>
        m.buffer !== buffer
          ? []
          : [
              createPortal(
                <FileTreePane tree={tree} />,
                m.host,
                `files-${String(m.window)}`,
              ),
            ],
      )}
    </>
  );
}

function FileTreePane({ tree }: { readonly tree: Tree }) {
  const view = useSyncExternalStore(
    (listener) => tree.subscribe(listener),
    () => tree.view(),
  );
  const rowsRef = useRef<HTMLDivElement | null>(null);
  /** The row being dragged, and the folder a drop would land in now. */
  const [dragged, setDragged] = useState<string>();
  const [landing, setLanding] = useState<string>();
  useEffect(() => {
    tree.rowsElement = rowsRef.current;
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

  const over = (event: DragEvent) => {
    const kind = dragKind(event);
    if (kind === undefined) return;
    event.preventDefault();
    // A row cannot go into itself or under itself: no folder takes it there.
    const folder = tree.dropFolder(
      rowPathAt(event),
      kind === "row" ? dragged : undefined,
    );
    event.dataTransfer.dropEffect =
      folder === undefined
        ? "none"
        : kind === "files" || event.altKey
          ? "copy"
          : "move";
    setLanding(folder);
  };
  const dropped = (event: DragEvent) => {
    const kind = dragKind(event);
    if (kind === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setLanding(undefined);
    setDragged(undefined);
    if (kind === "row") {
      const path = event.dataTransfer.getData(ROW_DRAG_TYPE);
      const folder = tree.dropFolder(rowPathAt(event), path);
      if (path !== "" && folder !== undefined)
        void tree.dropRows([path], folder, event.altKey ? "copy" : "move");
    } else {
      const folder = tree.dropFolder(rowPathAt(event));
      if (folder !== undefined)
        void tree.dropFiles([...event.dataTransfer.files], folder);
    }
  };

  return (
    <div
      className={TREE_ELEMENT_CLASS}
      data-focused={view.focused ? "" : undefined}
      onDragOver={over}
      onDrop={dropped}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void tree.openMenu(rowPathAt(event), {
          x: event.clientX,
          y: event.clientY,
        });
      }}
      onDragLeave={(event) => {
        // Out of the tree: no folder takes it.
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setLanding(undefined);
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
            data-current={
              index === view.cursor && view.focused ? "" : undefined
            }
            title={row.path}
            data-path={row.path}
            draggable
            data-dragged={
              dragged === row.path || view.cut === row.path ? "" : undefined
            }
            data-drop-target={landing === row.path ? "" : undefined}
            onDragStart={(event) => {
              event.dataTransfer.setData(ROW_DRAG_TYPE, row.path);
              event.dataTransfer.effectAllowed = "copyMove";
              setDragged(row.path);
            }}
            onDragEnd={() => {
              setDragged(undefined);
              setLanding(undefined);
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
