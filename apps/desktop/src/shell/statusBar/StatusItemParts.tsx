/**
 * What a status item is, wherever it is drawn: its glyph, words and count,
 * its set of choices, and what kind of control it is to a screen reader. The
 * window's bar (`StatusBar.tsx`) and the phone's sheet (`web/StatusSheet.tsx`)
 * lay it out, each in its own classes, and say where its card opens.
 */

import type { ReactNode } from "react";
import { Count } from "../motion";
import type { StatusItem } from "./registry";

/** The classes an item is drawn in, by where it is: `status-bar`, `web-status`. */
type Place = "status-bar" | "web-status";

export function StatusGlyph({
  item,
  place,
}: {
  readonly item: StatusItem;
  readonly place: Place;
}): ReactNode {
  return item.icon === undefined ? null : (
    <span className={`${place}-icon`} aria-hidden="true">
      {item.icon}
    </span>
  );
}

export function StatusWords({
  item,
  place,
}: {
  readonly item: StatusItem;
  readonly place: Place;
}): ReactNode {
  return (
    <>
      <StatusGlyph item={item} place={place} />
      {item.text === undefined ? null : <span>{item.text}</span>}
      {item.count === undefined ? null : (
        <Count className={`${place}-count`} text={String(item.count)} />
      )}
    </>
  );
}

/**
 * A set of choices, the chosen one pressed. In the bar no choice is a stop
 * of the keyboard's (`inBar`): the bar's own keys walk it.
 */
export function StatusChoices({
  choices: { options, chosen, choose },
  tooltip,
  className,
  inBar = false,
  id,
}: {
  readonly choices: NonNullable<StatusItem["choices"]>;
  readonly tooltip: string;
  readonly className: string;
  readonly inBar?: boolean;
  readonly id?: string;
}): ReactNode {
  return (
    <span
      className={`mac-segmented ${className}`}
      role="radiogroup"
      title={inBar ? tooltip : undefined}
      aria-label={tooltip}
      data-item={id}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          tabIndex={inBar ? -1 : undefined}
          className="mac-button"
          data-size={inBar ? "small" : undefined}
          role="radio"
          aria-checked={option.id === chosen}
          title={option.tooltip}
          data-choice={option.id}
          onClick={() => {
            if (option.id !== chosen) choose(option.id);
          }}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}

/** Whether a press on the item does anything: else it is only read. */
export function isPressable(item: StatusItem): boolean {
  return (
    item.press !== undefined || item.on !== undefined || item.card !== undefined
  );
}

/** What kind of control a pressable item is, and whether its card (`open`) is. */
export function controlOf(
  item: StatusItem,
  open: boolean,
): {
  readonly role?: "switch";
  readonly "aria-checked"?: boolean;
  readonly "aria-expanded"?: boolean;
} {
  return {
    ...(item.on === undefined
      ? {}
      : { role: "switch" as const, "aria-checked": item.on }),
    ...(item.card === undefined ? {} : { "aria-expanded": open }),
  };
}
