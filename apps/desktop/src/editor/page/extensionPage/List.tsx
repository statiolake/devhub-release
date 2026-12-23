/**
 * A `list` drawn: Explorer's structure in the one row (`.mac-list-row`) with
 * its twisty, the description dimmed and a badge. A section is a
 * sticky heading (its title, a badge, a chevron) over its rows; `m` or
 * `<S-F10>` opens the focused row's menu in the quick pick (`model.ts`).
 */

import { isImeComposing } from "../../../model/ime";
import { useEffect, useRef } from "react";
import type { ListNode } from "../../../../../../packages/extension-api/devhub";
import { visibleRows, type ListState } from "./model";
import { useRows } from "./useRows";
import { PageIcon } from "./PageIcon";
import type { ExtensionPage } from "./surface";

/** The class of a page's text input (the filter, a form field), whose keys the surface's listener leaves to it. */
export const PAGE_INPUT = "devhub-extension-page-input";

export function ListRegion({
  page,
  region,
  node,
  list,
  filtering,
  focused: keyed,
  label,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly node: ListNode;
  readonly list: ListState | undefined;
  readonly filtering: boolean;
  /** The page has the keys and this list is the region. */
  readonly focused: boolean;
  readonly label: string;
}) {
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);
  const rows = list === undefined ? [] : visibleRows(node, list);
  const focused = rows.findIndex((one) => one.row.id === list?.focus);
  const filter = list?.filter ?? "";

  useRows(page, rowsRef, { at: focused, count: rows.length, keyed });

  useEffect(() => {
    if (filtering) filterRef.current?.focus();
  }, [filtering]);

  const detail = rows[focused]?.row.detail;
  const id = (index: number) =>
    `devhub-page-${page.id}-${region}-${String(index)}`;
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
              if (isImeComposing(event.nativeEvent)) return;
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                page.endFilter(event.key === "Enter");
              }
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
            data-tone={one.row.tone}
            title={one.row.description ?? one.row.label}
            onClick={() => {
              page.click(region, one.row.id);
            }}
            onDoubleClick={() => {
              if (!one.parent && !one.heading) {
                page.act("activate", { node: node.id, row: one.row.id });
              }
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
                {...(one.parent
                  ? one.open
                    ? { "data-open": "" }
                    : {}
                  : { "data-leaf": "" })}
              />
              {one.row.icon === undefined ? null : (
                <span className="mac-list-glyph">
                  <PageIcon icon={one.row.icon} />
                </span>
              )}
              <span className="devhub-extension-page-label">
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
