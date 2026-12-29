/**
 * What the notices never cover (`besidePages.ts`), where it stands on screen
 * now: the foot of a conversation, where the person writes and answers; the
 * status bar; the words they have just asked for, a float at the Editor's
 * cursor (`editor/page/Float.tsx`); and the field the keys go to, which
 * stands at the cursor in a terminal (`grid/imeTextarea.ts`) and the Editor.
 * That one is read when the notices are placed, as they are when the keys go
 * elsewhere, and not followed: they do not move as the person types.
 */

import { hasNoArea } from "../../model/geometry";
import { typesText } from "../typesText";
import { isSeen } from "../window/focusAt";
import { onResize } from "../onResize";
import { Listeners } from "../../model/listeners";
import { useLayoutEffect, type RefObject } from "react";
import type { LayoutRect } from "../../model/geometry";

const kept = new Set<HTMLElement>();
const heard = new Listeners<() => void>();

function tell(): void {
  heard.tell();
}

/** Those drawn now: one in a region that is kept and not drawn is nowhere. */
export function clearPlacesNow(stack: HTMLElement): readonly LayoutRect[] {
  const keys = document.activeElement;
  const typed =
    keys !== null && typesText(keys) && !stack.contains(keys) ? [keys] : [];
  return [...kept, ...typed].flatMap((element) => {
    if (!isSeen(element)) return [];
    const box = element.getBoundingClientRect();
    const { x, y, width, height } = box;
    return hasNoArea(box) ? [] : [{ x, y, width, height }];
  });
}

/** Hear them come, go and change their size, or that of what they stand in. */
export function onClearPlaces(listener: () => void): () => void {
  return heard.add(listener);
}

/** `element` is kept clear while it is drawn: a `ref`, or called where it moves. */
export function keptClear(
  element: HTMLElement | null,
): (() => void) | undefined {
  if (element === null) return undefined;
  kept.add(element);
  tell();
  const { parentElement } = element;
  const off = onResize(
    parentElement === null ? [element] : [element, parentElement],
    tell,
  );
  return () => {
    off();
    kept.delete(element);
    tell();
  };
}

/** The same of a float; `at` changes as its place does, undefined: it has none yet. */
export function useKeptClear(
  element: RefObject<HTMLElement | null>,
  at: string | undefined,
): void {
  useLayoutEffect(() => {
    return at === undefined ? undefined : keptClear(element.current);
  }, [element, at]);
}
