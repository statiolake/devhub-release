/**
 * A collection, shown the way a Mac shows one: the list on the left, the
 * inspector for the selected entry on the right, and `+`/`−` under the list.
 *
 * The stacked form this replaces put every entry's whole form on one scrolling
 * page. With two sources that is merely long; with six it is a page on which
 * nothing can be found, every field is the fifth copy of a field with the same
 * label, and there is no way to say which entry you are looking at. A list and
 * an inspector answer all three at once: the list is the index, the selection
 * is the answer to "which one", and the inspector is one form rather than n.
 *
 * The scaffold owns the list, the selection and the keyboard; the caller owns
 * the words, the rows of the inspector, and what `+` and `−` mean. There is one
 * of these, used by every collection, so no two can drift apart.
 */

import { Empty } from "../shell/components/shell/SurfaceState";
import { Answers } from "../shell/components/shell/Answers";
import { PathLabel } from "../shell/components/shell/PathLabel";
import {
  Fragment,
  useCallback,
  useState,
  type ReactElement,
  type ReactNode,
  type CSSProperties,
} from "react";
import { entryNames, keyEdits, listEdits } from "../model/settingsChange";
import {
  ChevronDownGlyph,
  ChevronUpGlyph,
  MinusGlyph,
  PlusGlyph,
  useLeave,
  ScreenHead,
} from "./controls";
import type { ApplyEdits } from "./SettingRow";
import { named } from "../shell/components/named";

export interface CollectionEntry {
  /** Stable within one render — the list is keyed and focused by it. */
  readonly key: string;
  readonly title: string;
  /** The one fact that tells two entries apart at a glance. */
  readonly note?: string;
  /** What of it does not work here, said in place of its note. */
  readonly problem?: string;
  /**
   * The folder the entry is about, in place of a note: it gives way in the
   * middle, so what names it is read whole (`PathLabel`). An entry that is a
   * folder has its last name for a title (`folderName`).
   */
  readonly path?: string;
  readonly glyph: ReactNode;
  /** What the glyph says, where no other word of the entry does. */
  readonly kind?: string;
  /**
   * The heading this entry sits under, for a list that is a shallow tree.
   *
   * Optional, and a list where nobody passes one is exactly the flat list it
   * was. Where it is passed, entries with the same group must be adjacent —
   * the caller has already put them in the order it wants, and the heading is
   * drawn when the group changes rather than by re-sorting behind its back.
   *
   * Headings are not entries: they are not selectable, the arrows do not stop
   * on them, and the indices the caller sees are still positions in `entries`.
   * A tree whose branches could be selected would need a second answer to
   * "what does the inspector show", and there is only one inspector.
   */
  readonly group?: string;
  /**
   * How far in it is drawn under the entry above it, for a tree with one
   * more level than its group headings (Trust: a folder under the parent
   * grant that covers it). 0 or absent: not indented.
   */
  readonly depth?: number;
}

/**
 * Which entry of a list is selected, by its key: a list that is put in
 * another order, or has one added above, keeps the same entry selected. Where
 * the entry is gone, what stands in its place is.
 *
 * `form` is the selected entry's own form, for as long as it is selected: a
 * renamed entry keeps its form, and another entry has another, so that what
 * is typed for one is never in a field of the next.
 */
export function useSelection(keys: readonly string[]) {
  const [wanted, want] = useState<{
    readonly key: string | undefined;
    readonly at: number;
    /** Its key before it was renamed: a rename that was refused has it again. */
    readonly was?: string;
    readonly form: number;
  }>({ key: undefined, at: 0, form: 0 });
  /** Select the entry `key`, which is or will be at `at`. */
  const select = useCallback((key: string | undefined, at: number) => {
    want((now) =>
      key !== undefined && key === now.key
        ? { ...now, at }
        : { key, at, form: now.form + 1 },
    );
  }, []);
  /** The list was narrowed: what was selected may not be in it, so the first is. */
  const selectFirst = useCallback(() => {
    select(undefined, 0);
  }, [select]);
  /** The selected entry, `was`, is called `key` from now on. */
  const rename = useCallback((was: string, key: string) => {
    if (was !== key) want((now) => ({ ...now, key, was }));
  }, []);
  const found = Math.max(
    wanted.key === undefined ? -1 : keys.indexOf(wanted.key),
    wanted.was === undefined || keys.includes(wanted.key ?? "")
      ? -1
      : keys.indexOf(wanted.was),
  );
  const selected =
    keys.length === 0
      ? undefined
      : found === -1
        ? Math.min(wanted.at, keys.length - 1)
        : found;
  // What is selected without having been chosen (the first) is held too.
  if (wanted.key === undefined && selected !== undefined)
    want({ key: keys[selected], at: selected, form: wanted.form });
  const form =
    found === -1 && selected !== undefined && wanted.key !== undefined
      ? // Another one, in the place of the one that is gone.
        `${String(wanted.form)} ${keys[selected]!}`
      : String(wanted.form);
  return { selected, form, select, selectFirst, rename };
}

/**
 * The entries of the list `part` of the settings and which of them is
 * selected: what a screen that edits one gives `Collection`. What it changes
 * is of the entry by its name (`entryNames`), whatever its place is by then.
 */
export function useEntries<T extends { readonly id: string }>(
  part: string,
  entries: readonly T[],
  change: ApplyEdits,
) {
  const names = entryNames(entries);
  const { selected, form, select, rename } = useSelection(names);
  const at = (entry: string) => [part, { entry }];
  return {
    selected,
    form,
    select: (at: number) => {
      const one = entries[at];
      if (one !== undefined) select(one.id, at);
    },
    entry: selected === undefined ? undefined : entries[selected],
    /** Make the selected entry `next`: what of it differs. */
    replace: (next: T) => {
      if (selected === undefined) return;
      rename(names[selected]!, next.id);
      change(keyEdits(at(names[selected]!), entries[selected]!, next));
    },
    /** Add `next` as the entry at `index`, and select it. */
    insert: (index: number, next: T) => {
      select(next.id, index);
      change(
        listEdits([part], entries, [
          ...entries.slice(0, index),
          next,
          ...entries.slice(index),
        ]),
      );
    },
    /** Take the selected entry out. */
    remove: () => {
      if (selected === undefined) return;
      select(undefined, selected);
      change([{ kind: "remove", at: at(names[selected]!) }]);
    },
  };
}

/** `prefix` and the first number that makes a name nobody has, so a new entry is never a duplicate. */
export function freeName(prefix: string, taken: readonly string[]): string {
  for (let n = 1; ; n += 1) {
    const candidate = `${prefix}${String(n)}`;
    if (!taken.includes(candidate)) return candidate;
  }
}

export function Collection({
  label,
  entries,
  selected,
  form,
  onSelect: choose,
  addLabel,
  onAdd: add,
  removeLabel,
  onRemove,
  removable = true,
  whyKept,
  moves,
  another,
  empty,
  reset,
  filter,
  emptyBody,
  children,
}: {
  readonly label: string;
  readonly entries: readonly CollectionEntry[];
  /** The selected position, or nothing when the collection is empty. */
  readonly selected: number | undefined;
  /** The selected entry's own form (`useSelection`): another entry's is made anew. */
  readonly form: string;
  readonly onSelect: (index: number) => void;
  /**
   * Adding and removing, when the membership is the person's to change.
   *
   * Absent for a collection that lists what DevHub *has* rather than what
   * somebody made: the actions an agent can be sent are built in, so there is
   * no plus and no minus, and the buttons are not merely disabled — a disabled
   * control says "not now", and the right answer here is "not ever".
   */
  readonly addLabel?: string;
  readonly onAdd?: () => void;
  readonly removeLabel?: string;
  readonly onRemove?: () => void;
  /** Whether the selected entry can be removed; absent, any can. */
  readonly removable?: boolean;
  /** Why the selected entry cannot be removed, said by the button that would. */
  readonly whyKept?: string;
  /**
   * What moves the selected entry one place, where its position means
   * something; undefined where it has nowhere to go that way.
   *
   * Given a direction rather than a pair of indices: what "one place up" means
   * inside a grouped list is the caller's business (it is a swap within the
   * group, not across it), and a scaffold that computed the target index would
   * be deciding that for it.
   */
  readonly moves?: (direction: -1 | 1) => (() => void) | undefined;
  /**
   * A button that brings entries in another way than `+` (passwords from a
   * browser). At the top of the inspector whatever is selected, and beside
   * the empty state's own button while there is nothing to inspect: a list
   * is seldom empty, and the person looks for it either way.
   */
  readonly another?: ReactElement;
  readonly empty: { readonly title: string; readonly message: string };
  /**
   * "Reset to defaults" for the screen, at the top of the inspector.
   *
   * Above the inspector rather than inside it, because it is about the
   * collection and not about the entry: a screen whose list is empty is exactly
   * the screen somebody wants to put back to its defaults, and a control that
   * lived in the inspector would be missing at that moment. It is drawn either
   * way, which is what `sf-screen-head` sitting outside the `is-empty` branch
   * below is for.
   */
  readonly reset?: ReactNode;
  /**
   * A field that narrows the list, above it: for a collection that is a
   * record of what happened rather than a short list somebody made. The
   * caller narrows `entries`; what is typed that matches none is said here.
   */
  readonly filter?: {
    /** What the entries are, in words. */
    readonly what: string;
    readonly query: string;
    readonly onQuery: (query: string) => void;
  };
  /**
   * What the inspector shows while nothing is selected, in place of the
   * empty message: a form `+` opened that is not an entry yet (Trust's
   * "everything under a folder").
   */
  readonly emptyBody?: ReactNode;
  /** The inspector for the selected entry. */
  readonly children: ReactNode;
}) {
  // The list has the keys while the focus is in it: its selected row is then
  // the current one.
  const [focused, setFocused] = useState(false);
  // Another entry's form takes the place of what is being typed in this one's.
  const leave = useLeave();
  const onAdd =
    add &&
    (() => {
      leave(add);
    });

  const query = filter?.query.trim() ?? "";
  const nothing =
    filter === undefined || query === ""
      ? empty
      : {
          title: "一致するものはありません",
          message: `「${query}」を含む${filter.what}はありません。`,
        };
  const isEmpty = selected === undefined && emptyBody === undefined;

  return (
    <div className="sf-split">
      <div className="sf-list-pane">
        {filter === undefined ? null : (
          <div className="sf-list-filter">
            <input
              type="search"
              className="mac-field"
              aria-label={`${filter.what}を絞り込む`}
              placeholder="絞り込み"
              value={filter.query}
              onChange={(event) => {
                const next = event.target.value;
                leave(() => {
                  filter.onQuery(next);
                });
              }}
            />
          </div>
        )}
        <div
          className="sf-list"
          role="listbox"
          aria-label={label}
          onFocus={() => {
            setFocused(true);
          }}
          onBlur={() => {
            setFocused(false);
          }}
        >
          {entries.map((entry, index) => (
            <Fragment key={entry.key}>
              {entry.group !== undefined &&
              entry.group !== entries[index - 1]?.group ? (
                <div className="mac-list-heading" role="presentation">
                  {entry.group}
                </div>
              ) : null}
              <div
                role="option"
                aria-selected={index === selected}
                data-current={index === selected && focused ? "" : undefined}
                tabIndex={index === selected ? 0 : -1}
                className="mac-list-row sf-list-row"
                data-lines={
                  entry.problem || entry.note || entry.path ? "2" : undefined
                }
                style={{ "--depth": entry.depth ?? 0 } as CSSProperties}
                // Moving to an entry selects it: the arrows walk the list
                // (`accessibility/roleKeys.ts`), and it is one stop of Tab.
                onFocus={() => {
                  if (index !== selected)
                    leave(() => {
                      choose(index);
                    });
                }}
                onClick={() => {
                  leave(() => {
                    choose(index);
                  });
                }}
              >
                <span
                  className="mac-list-glyph"
                  {...(entry.kind === undefined
                    ? {}
                    : {
                        role: "img",
                        "aria-label": entry.kind,
                        title: entry.kind,
                      })}
                >
                  {entry.glyph}
                </span>
                <span className="mac-list-text">
                  <span className="mac-list-title">{entry.title}</span>
                  {entry.problem ? (
                    <span className="mac-list-subtitle">
                      <span
                        className="picker-note-failure"
                        data-level="warning"
                      >
                        {entry.problem}
                      </span>
                    </span>
                  ) : entry.path ? (
                    <span className="mac-list-subtitle">
                      <PathLabel path={entry.path} />
                    </span>
                  ) : entry.note ? (
                    <span className="mac-list-subtitle">{entry.note}</span>
                  ) : null}
                </span>
              </div>
            </Fragment>
          ))}
        </div>
        {/* The two actions sit under the list they act on, joined, the way a
            Mac's list controls do — not scattered at the end of a form. */}
        {onAdd && onRemove ? (
          <div className="sf-list-actions">
            <button
              type="button"
              className="mac-icon-button"
              {...named(addLabel ?? "追加")}
              onClick={onAdd}
            >
              <PlusGlyph />
            </button>
            <button
              type="button"
              className="mac-icon-button"
              aria-label={removeLabel}
              title={removable ? removeLabel : (whyKept ?? removeLabel)}
              disabled={selected === undefined || !removable}
              onClick={onRemove}
            >
              <MinusGlyph />
            </button>
            {moves ? (
              <>
                <button
                  type="button"
                  className="mac-icon-button"
                  {...named("上に移動")}
                  disabled={moves(-1) === undefined}
                  onClick={moves(-1)}
                >
                  <ChevronUpGlyph />
                </button>
                <button
                  type="button"
                  className="mac-icon-button"
                  {...named("下に移動")}
                  disabled={moves(1) === undefined}
                  onClick={moves(1)}
                >
                  <ChevronDownGlyph />
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={`sf-detail${isEmpty ? " is-empty" : ""}`}>
        <ScreenHead>{reset}</ScreenHead>
        {isEmpty ? (
          <Empty
            glyph={
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <rect x="3" y="5" width="18" height="14" rx="2.5" />
                <path d="M3 10h18" />
              </svg>
            }
            title={nothing.title}
            message={nothing.message}
          >
            {onAdd ? (
              <Answers
                className="mac-empty-actions"
                by={{
                  alternative: another,
                  default: (
                    <button
                      type="button"
                      className="mac-button"
                      data-kind="primary"
                      onClick={onAdd}
                    >
                      {addLabel}
                    </button>
                  ),
                }}
              />
            ) : null}
          </Empty>
        ) : (
          <div className="sf-detail-column">
            <ScreenHead>{another}</ScreenHead>
            {selected === undefined ? (
              emptyBody
            ) : (
              <Fragment key={form}>{children}</Fragment>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
