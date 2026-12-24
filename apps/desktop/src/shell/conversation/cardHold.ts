/**
 * A card has the keys while the composer has the focus.
 *
 * A page is given what an input method composes only in a field, and from the
 * key that starts it: a letter pressed with the focus on a card, and the focus
 * moved to the composer as it goes down, is there as the bare letter. So the
 * card itself, and an option of its question, never keep the focus: whatever
 * puts it on one (a click, Tab, `focus()`) leaves it in the composer, which
 * gives that element its keys first (`at`, `requestKeys.ts`) until something
 * is written there. What takes the focus for what it is keeps it: a card's
 * buttons, its fields, the band that scrolls what it acts on.
 *
 * It is drawn where the keys are (`data-held`, and `data-lent` on the
 * composer), and told to a screen reader as the composer's active descendant.
 *
 * The element keeps the keys while the focus is out of the conversation, and
 * has them again when it comes back, as a focused one would. They are the
 * composer's again once words are in it or an input method composes there, at
 * a press on it, and when the person goes to anything else here.
 */

import { type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { raisesKeyboard } from "../window/keyboard";
import { CONVERSATION } from "./chunkElements";
import { OPTION } from "./requestKeys";

/** What of a card gives its focus to the composer: itself, and a question's options. */
const HOLDS = `.conversation-request, ${OPTION}`;

let ids = 0;

export interface CardHold {
  /** What of a card has the keys the composer gets; undefined: they are the composer's. */
  readonly at: () => HTMLElement | undefined;
  /** Whether `card` has the keyboard, by its own focus or by the composer's. */
  readonly has: (card: Element) => boolean;
  /** The keys are the composer's own again. */
  readonly release: () => void;
  /** The focus is really put on what had the keys, for a key that starts from there (Tab). */
  readonly step: () => void;
  /** What has the focus itself and is one that lends it (the composer could not take it, or a press ended there) gives it to the composer. */
  readonly settle: () => void;
}

export function useCardHold(
  surface: RefObject<HTMLElement | null>,
  composer: RefObject<HTMLTextAreaElement | null>,
  /** Where the person who arrives by the focus that came to `target` has the keyboard, `held` having had the keys before; undefined: they do not arrive. */
  belongs: (
    target: HTMLElement,
    held: HTMLElement | undefined,
  ) => HTMLElement | undefined,
): CardHold {
  const held = useRef<HTMLElement | undefined>(undefined);
  const drawn = useRef<HTMLElement | undefined>(undefined);
  /** The focus is moved by this very code, or a press is under way. */
  const still = useRef(false);

  const tools = useMemo(() => {
    const at = () => {
      if (held.current?.isConnected === false) held.current = undefined;
      return held.current;
    };
    /** Say on the page who has the keys now. */
    const draw = () => {
      const field = composer.current;
      const now = document.activeElement === field ? at() : undefined;
      if (drawn.current !== now) delete drawn.current?.dataset["held"];
      drawn.current = now;
      if (now !== undefined) now.dataset["held"] = "";
      if (field === null) return;
      if (now === undefined) {
        // Only what was lent is taken back: the composer's own list names
        // its highlighted row there too.
        if (field.dataset["lent"] === undefined) return;
        delete field.dataset["lent"];
        field.removeAttribute("aria-activedescendant");
      } else {
        field.dataset["lent"] = "";
        if (now.id === "") now.id = `card-held-${String((ids += 1))}`;
        field.setAttribute("aria-activedescendant", now.id);
      }
    };
    const release = () => {
      held.current = undefined;
      draw();
    };
    const hold = (element: HTMLElement) => {
      const field = composer.current;
      if (field === null || field.disabled || raisesKeyboard(field)) return;
      still.current = true;
      field.focus({ preventScroll: true });
      still.current = false;
      if (document.activeElement !== field) {
        element.focus({ preventScroll: true });
        return;
      }
      held.current = element;
      draw();
    };
    const settle = () => {
      const active = document.activeElement;
      if (
        !(active instanceof HTMLElement) ||
        !active.matches(HOLDS) ||
        active.closest(CONVERSATION) !== surface.current
      )
        return;
      // Words selected on it are copied from where they are.
      if (window.getSelection()?.isCollapsed === false) return;
      hold(active);
    };
    return {
      draw,
      hold,
      settle,
      at,
      release,
      has: (card: Element) => {
        const active = document.activeElement;
        return card.contains(
          active !== null && active === composer.current
            ? (at() ?? null)
            : active,
        );
      },
      step: () => {
        const element = at();
        still.current = true;
        element?.focus({ preventScroll: true });
        still.current = false;
        release();
      },
    };
  }, [surface, composer]);

  // Native, and not React's: a card that goes hands the keyboard on while
  // React commits, when it tells of no event.
  useLayoutEffect(() => {
    const root = surface.current;
    if (root === null) return;
    const { at, draw, hold, release, settle } = tools;
    let pressed = false;
    const focused = (event: FocusEvent) => {
      const { target } = event;
      if (
        still.current ||
        !(target instanceof HTMLElement) ||
        target.closest(CONVERSATION) !== root
      )
        return;
      const to = belongs(target, at());
      if (to !== undefined && to === composer.current) release();
      if (to !== undefined && to !== target) {
        to.focus({ preventScroll: true });
        return;
      }
      if (target === composer.current) draw();
      // A press may be selecting the card's words: it is asked at its end.
      else if (pressed || !target.matches(HOLDS)) release();
      else hold(target);
    };
    const blurred = (event: FocusEvent) => {
      if (event.target === composer.current && !still.current)
        // Not the composer's any more, which the document says only after this.
        queueMicrotask(draw);
    };
    const down = (event: PointerEvent) => {
      pressed = true;
      if ((event.target as Element).closest(".conversation-composer") !== null)
        release();
    };
    const up = () => {
      pressed = false;
    };
    root.addEventListener("focusin", focused);
    root.addEventListener("focusout", blurred);
    root.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    root.addEventListener("click", settle);
    return () => {
      root.removeEventListener("focusin", focused);
      root.removeEventListener("focusout", blurred);
      root.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      root.removeEventListener("click", settle);
    };
  }, [surface, composer, belongs, tools]);

  // A card that is gone has no keys, whoever took it away.
  useLayoutEffect(() => tools.draw());

  return tools;
}
