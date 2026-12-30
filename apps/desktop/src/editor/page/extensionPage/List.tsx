import { entersBy } from "../../../shell/components/shell/entersBy";
import { leavesBy } from "../../../shell/components/shell/leavesBy";
import { useEffect, useRef } from "react";
import type { ListNode } from "../../../../../../packages/extension-api/devhub";
import { focusedAt, visibleRows, type ListState, partId } from "./model";
import { toneStyle } from "./tone";
import { useRows } from "./useRows";
import { PageIcon } from "./PageIcon";
import type { NodeViewProps } from "./surface";
import { LINE_EDITOR } from "../lineEditor";

/**
 * A page's text input (the filter, a form field), whose keys the surface's
 * listener leaves to it.
 */
export const PAGE_INPUT = "devhub-extension-page-input";

export function ListRegion({
  page,
  region,
  node,
  list,
  filtering,
  focused: keyed,
  label,
}: NodeViewProps<ListNode> & {
  readonly list: ListState | undefined;
  readonly filtering: boolean;
  readonly label: string;
}) {
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const rows = list === undefined ? [] : visibleRows(node, list);
  const focused = focusedAt(rows, list);
  const filter = list?.filter ?? "";

  useRows(page, rowsRef, { at: focused, length: rows.length, keyed });

  useEffect(() => {
    if (filtering) filterRef.current?.focus();
  }, [filtering]);

  const detail = rows[focused]?.row.detail;
  const id = (index: number) => partId(page, region, index);
  return (
    <>
      {filtering || filter !== "" ? (
        <div className="devhub-extension-page-filter">
          <input
            ref={filterRef}
            className={`mac-field ${PAGE_INPUT}`}
            aria-label={`${label} を絞り込み`}
            placeholder="絞り込み"
            value={filter}
            readOnly={!filtering}
            tabIndex={filtering ? 0 : -1}
            spellCheck={false}
            onChange={(event) => {
              page.filter(event.target.value);
            }}
            onKeyDown={(event) => {
              if (entersBy(event)) page.endFilter(true);
              else if (leavesBy(event)) page.endFilter(false);
            }}
          />
        </div>
      ) : null}
      <div
        ref={rowsRef}
        className="devhub-extension-page-rows"
        role="tree"
        aria-label={label}
        tabIndex={-1}
        aria-activedescendant={focused < 0 ? undefined : id(focused)}
      >
        {rows.map((one, index) => (
          <div
            key={one.row.id}
            id={id(index)}
            data-index={index}
            data-heading={one.heading ? "" : undefined}
            className="devhub-extension-page-item"
            role="treeitem"
            aria-level={one.depth + 1}
            aria-expanded={one.parent ? one.open : undefined}
            aria-selected={index === focused}
            data-current={keyed && index === focused ? "" : undefined}
            // Both are cut where there is no room.
            title={[one.row.label, one.row.description]
              .filter((part) => part !== undefined)
              .join("\n")}
            onClick={() => {
              page.click(region, one.row.id);
            }}
            onDoubleClick={() => {
              page.activate(region, one.row.id);
            }}
          >
            <div
              className="mac-list-row"
              style={{
                paddingLeft: `calc(var(--space-2) * ${String(one.heading ? 1 : one.depth + 1)})`,
              }}
            >
              <span
                className="mac-twisty"
                aria-hidden="true"
                data-leaf={one.parent ? undefined : ""}
              />
              {one.row.icon === undefined ? null : (
                <span className="mac-list-glyph">
                  <PageIcon icon={one.row.icon} />
                </span>
              )}
              <span
                className="devhub-extension-page-label"
                style={toneStyle(one.row.tone)}
              >
                {one.row.label}
              </span>
              {one.row.description === undefined ? null : (
                <span className="devhub-extension-page-description">
                  {one.row.description}
                </span>
              )}
              {one.row.badge === undefined ? null : (
                <span className="mac-badge">{one.row.badge}</span>
              )}
            </div>
          </div>
        ))}
      </div>
      {detail === undefined ? null : (
        <div className="devhub-extension-page-detail">{detail}</div>
      )}
    </>
  );
}

/** A page's field, or a `:` `/` `?` line in one. */
export const keysAreItsOwn = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  (target.classList.contains(PAGE_INPUT) ||
    target.closest(`.${LINE_EDITOR}`) !== null);
