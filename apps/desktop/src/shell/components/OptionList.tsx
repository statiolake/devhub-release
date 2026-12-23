/**
 * What an input offers, as a list to choose from: the commands and skills a
 * composer completes, the members a group's message can name, the servers
 * of the MCP panel, the pages a browser's address can go to. One component for every input that is not the Editor's
 * (`docs/design-language.md`, "Completion menu and its details" says why
 * those have a list of their own).
 *
 * The keyboard stays in the input, so the input owns which option is
 * highlighted and asks `optionKey` what a key does; this draws the options,
 * keeps the highlighted one in sight, and hears the pointer. Where the list
 * stands (a float over the field, a column of a panel) is the site's.
 *
 * An option is always the one row: its name, a hint and as much of its
 * description as fits, cut with an ellipsis, so the arrows walk rows of one
 * height. What a cut description goes on to say is under the list, for the
 * highlighted option alone. A list whose options have a `subtitle` has a
 * second line on each instead.
 */

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { placeCommandOf } from "../../editor/page/personKeymap";
import { movedTo } from "../../model/picker";
import { ListRow, rowsPerPage, rowId, useCurrentInSight } from "./ListRow";
import { stepTo } from "../accessibility/roleKeys";

export interface Option {
  readonly id: string;
  /** What choosing it types, or what it is called. */
  readonly name: string;
  readonly glyph?: ReactNode;
  /** The words that go with it (a command's arguments), after the name. */
  readonly hint?: string | undefined;
  readonly description?: string | undefined;
  /** The second line. A list has one on every option or on none. */
  readonly subtitle?: string;
}

/**
 * Where the one picker's keys (`picker` in the binding table) lead in a list
 * of `count` rows from row `at` (-1: none is highlighted): by a row, wrapping
 * at the ends, or by a page of `list`, its id: what has the keyboard names it
 * (`aria-controls`) unless it is said. In a list with no text field over it (`ends`), Home and
 * End are its ends. Nothing for any other key, and nothing for an input
 * method's.
 */
export function optionKeyMove(
  event: KeyboardEvent,
  at: number,
  count: number,
  {
    ends = false,
    list = event.currentTarget.getAttribute("aria-controls") ?? "",
  }: { readonly ends?: boolean; readonly list?: string } = {},
): number | undefined {
  if (count === 0) return undefined;
  const page = () => rowsPerPage(document.getElementById(list));
  switch (placeCommandOf("picker", event.nativeEvent)) {
    case "down":
      return movedTo(at, count, 1);
    case "up":
      return movedTo(at, count, -1);
    case "pageDown":
      return movedTo(at, count, page());
    case "pageUp":
      return movedTo(at, count, -page());
  }
  const plain =
    !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  return ends && plain && (event.key === "Home" || event.key === "End")
    ? stepTo(event.key, at, count)
    : undefined;
}

/**
 * What a key does to the list under a text field: moves the highlight
 * (`optionKeyMove`), or takes the highlighted option, by the keys that choose a
 * picker's row or put its text in the field. A list may have none
 * highlighted (-1), as an address's until an arrow: the taking keys are then
 * the input's.
 */
export function optionKey(
  event: KeyboardEvent,
  highlighted: number,
  count: number,
):
  | { readonly kind: "move"; readonly to: number }
  | { readonly kind: "take" }
  | undefined {
  const to = optionKeyMove(event, highlighted, count);
  if (to !== undefined) return { kind: "move", to };
  const does = placeCommandOf("picker", event.nativeEvent);
  return count > 0 &&
    highlighted >= 0 &&
    (does === "choose" || does === "complete")
    ? { kind: "take" }
    : undefined;
}

export function OptionList({
  id,
  label,
  options,
  highlighted,
  onChoose,
}: {
  /** The listbox's id, for the input's `aria-controls`. */
  readonly id: string;
  readonly label: string;
  readonly options: readonly Option[];
  readonly highlighted: number;
  readonly onChoose: (index: number) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useCurrentInSight(list, highlighted, options);
  const more = options[highlighted]?.description;
  const moreId = `${id}-detail`;
  return (
    <div className="mac-options">
      <ul
        ref={list}
        id={id}
        className="mac-list"
        role="listbox"
        aria-label={label}
      >
        {options.map((option, index) => {
          const current = index === highlighted;
          return (
            <li key={option.id} role="presentation">
              <ListRow
                id={rowId(id, index)}
                current={current}
                lines={option.subtitle === undefined ? 1 : 2}
                aria-describedby={current && more ? moreId : undefined}
                onTake={() => {
                  onChoose(index);
                }}
              >
                {option.glyph === undefined ? null : (
                  <span className="mac-list-glyph" aria-hidden="true">
                    {option.glyph}
                  </span>
                )}
                {option.subtitle === undefined ? (
                  <>
                    <span className="mac-option-name">{option.name}</span>
                    {option.hint ? (
                      <span className="mac-option-hint">{option.hint}</span>
                    ) : null}
                    {option.description ? (
                      <span className="mac-option-description">
                        {option.description}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="mac-list-text">
                    <span className="mac-list-title">{option.name}</span>
                    <span className="mac-list-subtitle">{option.subtitle}</span>
                  </span>
                )}
              </ListRow>
            </li>
          );
        })}
      </ul>
      {more ? (
        <p id={moreId} className="mac-option-more mac-caption">
          {more}
        </p>
      ) : null}
    </div>
  );
}
