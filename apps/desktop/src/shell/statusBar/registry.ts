/**
 * The status bar's registry (`docs/design-language.md`, "Status bar"): each
 * page's items, kept under its region's key (`regionKey`), and the one hint,
 * which is the pointer's and not a page's.
 */

import type { SegmentedProps } from "../components/Segmented";
import { hintKey, type HintSource } from "./hintSource";
import { Listeners } from "../../model/listeners";
import { PageParts } from "../pageParts";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

export type StatusTone = "warning" | "error" | "accent";

export interface StatusItem {
  readonly id: string;
  readonly side: "left" | "right";
  /** Counted from the outer edge of its side. */
  readonly order: number;
  /** The page's mode: first on the left whatever its order. */
  readonly mode?: true;
  /** A glyph (12), a status mark or a disc (8). */
  readonly icon?: ReactNode;
  readonly text?: string;
  readonly count?: number;
  readonly tone?: StatusTone;
  /** Its details, and its name for a screen reader. */
  readonly tooltip: string;
  readonly press?: () => void;
  /** The item is a switch: on or off. */
  readonly on?: boolean;
  /** Opened and closed by a press on the item, hung over it. */
  readonly card?: ReactNode;
  /**
   * A small set of exclusive choices, all of them shown
   * (`docs/design-language.md`, "Status bar"): such an item has no text,
   * command, switch or card.
   */
  readonly choices?: Pick<
    SegmentedProps<string>,
    "options" | "chosen" | "onChoose"
  >;
}

const registered = new PageParts<StatusItem>("status items", (one) => one.id);
const listeners = new Listeners<() => void>();

function told(): void {
  listeners.tell();
}

/** Replaces what `part` registered before; none: the part is gone. */
export function registerStatus(
  page: string,
  own: readonly StatusItem[],
  part = "",
): void {
  registered.declare(page, part, own);
  told();
}

export function statusItems(page: string | undefined): readonly StatusItem[] {
  return registered.of(page);
}

export function watchStatus(listener: () => void): () => void {
  return listeners.add(listener);
}

export function resetStatus(): void {
  registered.clear();
  hints.clear();
  told();
}

/**
 * By `hintKey`, what each source (the document's links, a terminal, a browser
 * tab) set and has not cleared; the bar shows the one set last.
 */
const hints = new Map<string, string>();
/** One reader: `linkRest.ts`. */
let hintMoved: (
  source: HintSource,
  destination: string | undefined,
) => void = () => undefined;

export function setStatusHint(
  source: HintSource,
  destination: string | undefined,
): void {
  const key = hintKey(source);
  if (hints.get(key) === destination) return;
  hints.delete(key);
  if (destination !== undefined && destination !== "")
    hints.set(key, destination);
  hintMoved(source, hints.get(key));
  told();
}

export function watchHint(
  listener: (source: HintSource, destination: string | undefined) => void,
): () => void {
  hintMoved = listener;
  return () => {
    hintMoved = () => undefined;
  };
}

export function statusHint(): string | undefined {
  let last: string | undefined;
  for (const one of hints.values()) last = one;
  return last;
}

/** The key of the page a component is drawn in (`PageApp`, the Agents' region). */
export const StatusPage = createContext<string | undefined>(undefined);

/**
 * The items `part` of the page has while the component is mounted. Outside a
 * page (a test, a preview) nothing is registered.
 */
export function useStatusItems(
  part: string,
  items: readonly StatusItem[],
): void {
  const page = useContext(StatusPage);
  const latest = useRef(items);
  latest.current = items;
  // What is drawn: everything but the callbacks. A card is drawn from what the
  // page gives each time it draws.
  const draws = useRef(0);
  draws.current += 1;
  const drawn =
    JSON.stringify(
      items.map(({ press, icon, card, ...rest }) => [
        rest,
        press !== undefined,
        iconKey(icon),
        card !== undefined,
      ]),
    ) + (items.some((one) => one.card !== undefined) ? draws.current : "");
  useEffect(() => {
    if (page === undefined) return;
    registerStatus(
      page,
      // The callbacks are read as they are when pressed.
      latest.current.map((one, index) => ({
        ...one,
        ...(one.press === undefined
          ? {}
          : { press: () => latest.current[index]?.press?.() }),
        ...(one.choices === undefined
          ? {}
          : {
              choices: {
                ...one.choices,
                onChoose: (id: string) =>
                  latest.current[index]?.choices?.onChoose(id),
              },
            }),
      })),
      part,
    );
    return () => {
      registerStatus(page, [], part);
    };
  }, [page, part, drawn]);
}

function iconKey(icon: ReactNode): string {
  if (icon === undefined || icon === null) return "";
  if (typeof icon === "object" && "type" in icon) {
    const type = icon.type as unknown;
    const name =
      typeof type === "string"
        ? type
        : typeof type === "function"
          ? type.name
          : "node";
    return `${name}:${JSON.stringify((icon.props as { className?: unknown }).className ?? "")}`;
  }
  return "node";
}
