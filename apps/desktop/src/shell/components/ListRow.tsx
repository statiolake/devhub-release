/**
 * A row of a list under a typed field, and what such a list does whatever
 * it lists (`docs/design-language.md`, "Completion menu and its details"):
 * the one picker's rows, a field's options (`OptionList.tsx`), the rows
 * under the command line (`editor/page/CommandLine.tsx`). What a row says,
 * and where the list is mounted, are the list's own; its order is
 * `model/picker.ts` `bestFirst`, where a key takes the highlight `movedTo`.
 */

import {
  useEffect,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

/** The id of row `index` of the list `list`; nothing for none (-1). */
export function rowId(list: string, index: number): string | undefined {
  return index < 0 ? undefined : `${list}-${String(index)}`;
}

/**
 * What says, on the field that keeps the keyboard, which list it walks and
 * which row of it is highlighted: a screen reader reads that row as the
 * highlight moves, though the focus stays. `list` is undefined while there is
 * none.
 */
export function walks(
  list: string | undefined,
  highlighted: number,
): {
  readonly "aria-controls": string | undefined;
  readonly "aria-activedescendant": string | undefined;
} {
  return {
    "aria-controls": list,
    "aria-activedescendant":
      list === undefined ? undefined : rowId(list, highlighted),
  };
}

/** The keyboard stays in the field: a press on a row takes it, never the focus. A disabled one takes nothing. */
export function ListRow({
  current,
  disabled = false,
  lines = 1,
  className = "",
  onTake,
  children,
  ...rest
}: {
  readonly current: boolean;
  readonly disabled?: boolean;
  readonly lines?: 1 | 2;
  readonly onTake: (event: React.MouseEvent) => void;
  readonly children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "onClick" | "onMouseDown"> & {
    readonly "data-id"?: string;
  }) {
  return (
    <div
      {...rest}
      role="option"
      aria-selected={current}
      data-current={current ? "" : undefined}
      aria-disabled={disabled ? true : undefined}
      data-lines={lines === 2 ? "2" : undefined}
      className={`mac-list-row ${className}`.trimEnd()}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={onTake}
    >
      {children}
    </div>
  );
}

/** Keeps the highlighted row in sight as the highlight or the rows change. */
export function useCurrentInSight(
  list: RefObject<HTMLElement | null>,
  highlighted: number,
  rows: unknown,
): void {
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [list, highlighted, rows]);
}

/** Rows a page moves in `list`: as many as it shows, less one. */
export function rowsPerPage(list: Element | null | undefined): number {
  const row = list?.querySelector<HTMLElement>("[role=option]");
  if (!list || !row || row.offsetHeight === 0) return 8;
  return Math.max(1, Math.floor(list.clientHeight / row.offsetHeight) - 1);
}
