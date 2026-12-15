/**
 * The file tree (`tree.ts`) drawn in its window, over the window's editor
 * as the Markdown preview is: a section header naming the root, then the
 * one list row (`mac-list-row`) per entry, with a chevron twisty and a
 * folder or file glyph. The indent says the level; no guide is drawn. The
 * selection is the row primitive's, the current one's while the tree has
 * the keys. Every key is the window's listener's (`mount.tsx`), given to the
 * tree while its window is current; the filter's field (`/`) types
 * natively.
 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { baseName } from "./model";
import { FileGlyph, FolderGlyph } from "./icons";
import type { FileTree as Tree } from "./tree";
import type { EditorController } from "../controller";
import { filesBuffer } from "../../session/fileTree";

/** The class of the filter's field, whose keys the page's listener leaves to it. */
export const TREE_FILTER_INPUT = "devhub-editor-tree-filter-input";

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
  const filterRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    tree.filterElement = filterRef.current;
  });

  // The cursor's row stays in sight.
  useEffect(() => {
    if (view.cursor < 0) return;
    rowsRef.current
      ?.querySelector(`[data-index="${String(view.cursor)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [view.cursor, view.rows]);

  if (!view.open) return null;

  const selected = view.rows[view.cursor];

  return (
    <div
      className="devhub-editor-tree"
      data-focused={view.focused ? "" : undefined}
    >
      <div className="devhub-editor-tree-header" title={view.root}>
        {baseName(view.root)}
      </div>
      {view.filtering || view.filter !== "" ? (
        <div className="devhub-editor-tree-filter">
          <input
            ref={filterRef}
            className={`mac-field ${TREE_FILTER_INPUT}`}
            aria-label="ファイル名で絞り込み"
            placeholder="絞り込み"
            value={view.filter}
            readOnly={!view.filtering}
            tabIndex={view.filtering ? 0 : -1}
            spellCheck={false}
            onChange={(event) => {
              tree.setFilter(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                tree.endFilter(event.key === "Enter");
              }
            }}
          />
        </div>
      ) : null}
      <div
        ref={rowsRef}
        className="devhub-editor-tree-rows"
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
