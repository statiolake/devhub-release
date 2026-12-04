/**
 * The file tree's pane (`tree.ts`), in the look of VS Code's Explorer: the
 * UI font, 22 px rows, a section header naming the root, a chevron twisty,
 * a folder or file glyph, indent guides (the cursor's folder's a shade
 * firmer), the hover wash, the selection (the accent's fill and a hairline
 * inside the row while the tree has the keys, a neutral fill while it has
 * not), and a sash on its right edge to drag its width. Every key is the
 * page's listener's (`page/main.tsx`), routed to the tree while its pane
 * has the focus; the filter's field (`/`) types natively.
 */

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { baseName, parentOf } from "./model";
import { Chevron, FileGlyph, FolderGlyph } from "./icons";
import type { FileTree as Tree } from "./tree";

/** The class of the filter's field, whose keys the page's listener leaves to it. */
export const TREE_FILTER_INPUT = "devhub-editor-tree-filter-input";

const ROW_PAD = 8;
const INDENT = 8;
/** Half a twisty: where a folder's guide runs, under its chevron. */
const GUIDE_AT = 8;

export function FileTreePane({ tree }: { readonly tree: Tree }) {
  const view = useSyncExternalStore(
    (listener) => tree.subscribe(listener),
    () => tree.view(),
  );
  const paneRef = useRef<HTMLDivElement | null>(null);
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    tree.element = rowsRef.current;
    tree.filterElement = filterRef.current;
  });

  // The cursor's row stays in sight.
  useEffect(() => {
    if (view.cursor < 0) return;
    rowsRef.current
      ?.querySelector(`[data-index="${String(view.cursor)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [view.cursor, view.rows]);

  if (!view.open || view.width === 0) return null;

  const selected = view.rows[view.cursor];
  // The folder the cursor is in: its guide is drawn firmer (VS Code's active guide).
  const activeGuide =
    selected === undefined ? undefined : parentOf(selected.path);

  const followFocus = () => {
    // After the focus has moved: the pane has the keys while anything in it has it.
    queueMicrotask(() => {
      const pane = paneRef.current;
      tree.setFocused(
        pane !== null && pane.contains(pane.ownerDocument.activeElement),
      );
    });
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const sash = event.currentTarget;
    sash.setPointerCapture(event.pointerId);
    const left = paneRef.current?.getBoundingClientRect().left ?? 0;
    const move = (e: PointerEvent) => {
      tree.setWidth(e.clientX - left, false);
    };
    const end = (e: PointerEvent) => {
      sash.releasePointerCapture(e.pointerId);
      sash.removeEventListener("pointermove", move);
      sash.removeEventListener("pointerup", end);
      sash.removeEventListener("pointercancel", end);
      tree.setWidth(e.clientX - left, true);
    };
    sash.addEventListener("pointermove", move);
    sash.addEventListener("pointerup", end);
    sash.addEventListener("pointercancel", end);
  };

  return (
    <div
      ref={paneRef}
      className="devhub-editor-tree"
      style={{ width: view.width }}
      data-focused={view.focused ? "" : undefined}
      onFocus={followFocus}
      onBlur={followFocus}
    >
      <div className="devhub-editor-tree-header" title={view.root}>
        {baseName(view.root)}
      </div>
      {view.filtering || view.filter !== "" ? (
        <div className="devhub-editor-tree-filter">
          <input
            ref={filterRef}
            className={TREE_FILTER_INPUT}
            aria-label="Filter files by name"
            placeholder="Filter"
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
        aria-label="Files"
        tabIndex={0}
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
            className="devhub-editor-tree-row"
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.directory ? row.expanded : undefined}
            aria-selected={index === view.cursor}
            title={row.path}
            style={{ paddingLeft: ROW_PAD + row.depth * INDENT }}
            onClick={() => {
              tree.clickRow(row.path);
            }}
            onDoubleClick={() => {
              tree.openRow(row.path);
            }}
          >
            {row.ancestors.map((folder, level) => (
              <span
                key={folder}
                className="devhub-editor-tree-guide"
                data-active={folder === activeGuide ? "" : undefined}
                style={{ left: ROW_PAD + level * INDENT + GUIDE_AT }}
              />
            ))}
            <span className="devhub-editor-tree-twistie">
              {row.directory ? <Chevron open={row.expanded} /> : null}
            </span>
            <span className="devhub-editor-tree-icon">
              {row.directory ? (
                <FolderGlyph open={row.expanded} />
              ) : (
                <FileGlyph />
              )}
            </span>
            <span className="devhub-editor-tree-label">{row.name}</span>
            {row.status === "failed" ? (
              <span className="devhub-editor-tree-status">not readable</span>
            ) : null}
          </div>
        ))}
      </div>
      <div
        className="devhub-editor-tree-sash"
        aria-hidden
        onPointerDown={startDrag}
      />
    </div>
  );
}
