/**
 * The status bar's registry (`docs/design-language.md`, "Status bar"): the
 * one fact the window's bar is drawn from. A page registers its items under
 * its own key and replaces them as its state changes; it does not know
 * whether they are shown. The bar (`StatusBar.tsx`) shows the items of the
 * page that has the keys (`statusPage`, `model/windowLayout.ts`).
 *
 * Beside the pages' items the registry holds the one hint: where the link
 * under the pointer (or the link the keys are on) leads. It is the
 * pointer's, not a page's, so any surface sets it whichever pane has the
 * keys (`setStatusHint`; `linkHint.ts` sets it for every link of the
 * document).
 *
 * A page's key is its region's (`regionKey`): `page:<workspace>:<kind>:<page>`
 * for a page of a tree (a browser's: its pane, `regionPage`), `agents` for the Orchestrator row.
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";

export type StatusTone = "warning" | "error" | "accent";

/** One of an item's exclusive choices. */
export interface StatusChoice {
  readonly id: string;
  readonly label: string;
  /** What choosing it does. */
  readonly tooltip?: string;
}

export interface StatusItem {
  readonly id: string;
  /**
   * `left`: what the page is (its mode, its name, what calls the person).
   * `right`: where the caret is, what the content is, and the page's
   * switches.
   */
  readonly side: "left" | "right";
  /** Counted from the outer edge of its side. */
  readonly order: number;
  /** The page's mode: first on the left whatever its order. */
  readonly mode?: true;
  /** A glyph (12), a status mark or a disc (8); the tone colours it alone. */
  readonly icon?: ReactNode;
  readonly text?: string;
  readonly count?: number;
  readonly tone?: StatusTone;
  /** Required: its details, and its name for a screen reader. */
  readonly tooltip: string;
  /** Runs the item's command. */
  readonly press?: () => void;
  /** An item that is on or off: a switch. */
  readonly on?: boolean;
  /**
   * The item's own card: pressing the item opens it, hung over the item
   * above the bar, and pressing again, Escape or a press elsewhere closes
   * it.
   */
  readonly card?: ReactNode;
  /**
   * A small set of exclusive choices, all of them shown: the segmented
   * control at the bar's height, the one in force filled, one press to
   * choose another. Such an item is its choices, led by its glyph where a
   * page shows more than one set (no text, command, switch or card); the
   * tooltip names the set.
   */
  readonly choices?: {
    readonly options: readonly StatusChoice[];
    /** The id of the one in force. */
    readonly chosen: string;
    readonly choose: (id: string) => void;
    /**
     * Drawn as the shared select (`mac-popup`) instead: the one in force
     * shown, the others in its menu, led by the item's `text` saying what
     * they are of. For choices whose words must be whole sentences to say
     * what happens, which side by side would take the bar's width.
     */
    readonly popup?: true;
  };
}

const pages = new Map<string, readonly StatusItem[]>();
const listeners = new Set<() => void>();
const NONE: readonly StatusItem[] = [];

function told(): void {
  for (const listener of [...listeners]) listener();
}

/** A page's items, replacing what it registered before. */
export function registerStatus(
  page: string,
  items: readonly StatusItem[],
): void {
  const ids = new Set(items.map((one) => one.id));
  if (ids.size !== items.length)
    throw new Error(`status items of ${page} share an id`);
  pages.set(page, items);
  told();
}

/** The page is gone, and its items with it. */
export function clearStatus(page: string): void {
  if (pages.delete(page)) told();
}

export function statusItems(page: string | undefined): readonly StatusItem[] {
  return page === undefined ? NONE : (pages.get(page) ?? NONE);
}

export function watchStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: nothing registered. */
export function resetStatus(): void {
  pages.clear();
  hints.clear();
  told();
}

/**
 * The hint: where a link leads, while the pointer or the keys are on it.
 * Each source (the document's links, a terminal, a browser tab) sets its
 * own and clears it (`undefined`) when the pointer leaves; the bar shows
 * the one set last. It is the destination itself, never the link's text.
 */
const hints = new Map<string, string>();
/** The one reader of each source's hint as it changes (`linkRest.ts`). */
let hintMoved: (source: string, destination: string | undefined) => void = () =>
  undefined;

export function setStatusHint(
  source: string,
  destination: string | undefined,
): void {
  if (hints.get(source) === destination) return;
  hints.delete(source);
  if (destination !== undefined && destination !== "")
    hints.set(source, destination);
  hintMoved(source, hints.get(source));
  told();
}

/** Hear each source's hint as it changes. Returns the unwatching. */
export function watchHint(
  listener: (source: string, destination: string | undefined) => void,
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

/**
 * The key of the page a component is drawn in (`PageApp`, the Agents'
 * region): what its items are registered under.
 */
export const StatusPage = createContext<string | undefined>(undefined);

/**
 * The page's items while the component is mounted, under `part` (a page
 * drawn by several components registers each part; the bar sees them as
 * one page's). Outside a page (a test, a preview) nothing is registered.
 */
const parts = new Map<string, Map<string, readonly StatusItem[]>>();

function publish(page: string): void {
  const own = parts.get(page);
  if (own === undefined || own.size === 0) {
    parts.delete(page);
    clearStatus(page);
    return;
  }
  registerStatus(page, [...own.values()].flat());
}

export function useStatusItems(
  part: string,
  items: readonly StatusItem[],
): void {
  const page = useContext(StatusPage);
  const latest = useRef(items);
  latest.current = items;
  // What is drawn: everything but the callbacks, which are read as they
  // are when pressed.
  // A card is drawn from what the page gives each time it draws.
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
    const own = parts.get(page) ?? new Map<string, readonly StatusItem[]>();
    parts.set(page, own);
    own.set(
      part,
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
                choose: (id: string) =>
                  latest.current[index]?.choices?.choose(id),
              },
            }),
      })),
    );
    publish(page);
    return () => {
      own.delete(part);
      publish(page);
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
