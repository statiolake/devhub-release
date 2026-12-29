/**
 * A long press is a right click on the phone (`docs/web-ui.md`, "Menus,
 * files and the desktop"): held still for `LONG_PRESS_MS`, a finger raises
 * a `contextmenu` where it is, so every row that has a menu on the desktop
 * (`onContextMenu`) opens it on the phone with nothing of its own to add.
 *
 * Android raises one by itself and iOS does not: whichever comes first is
 * the one, the other is let go. Only a press something answered (its
 * `contextmenu` was taken: `defaultPrevented`) takes the tap that ends it,
 * so a long press on a message's words still selects them.
 */

import { HELD_MS } from "../model/hand";
import type { Point } from "../model/geometry";

export const LONG_PRESS_MS = HELD_MS;
/** How far a finger may wander and still be holding still, in CSS pixels. */
export const LONG_PRESS_SLOP = 10;

/** Listen on `doc` for long presses; the returned function stops. */
export function installLongPress(doc: Document): () => void {
  let press:
    | (Point & {
        readonly pointer: number;
        readonly target: EventTarget;
        timer: ReturnType<typeof setTimeout> | undefined;
        /** The press raised its menu (ours or the browser's). */
        menu: boolean;
        /** And something took it: the tap that ends it is no tap. */
        taken: boolean;
      })
    | undefined;
  let swallowClick = false;

  const stop = () => {
    if (press?.timer !== undefined) clearTimeout(press.timer);
    if (press !== undefined) press.timer = undefined;
  };

  const down = (event: PointerEvent) => {
    stop();
    press = undefined;
    swallowClick = false;
    if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
    if (!event.isPrimary || event.target === null) return;
    const held = {
      pointer: event.pointerId,
      target: event.target,
      x: event.clientX,
      y: event.clientY,
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      menu: false,
      taken: false,
    };
    held.timer = setTimeout(() => {
      held.timer = undefined;
      if (press !== held || held.menu) return;
      held.menu = true;
      const raised = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        composed: true,
        button: 2,
        buttons: 0,
        clientX: held.x,
        clientY: held.y,
        screenX: held.x,
        screenY: held.y,
      });
      held.taken = !held.target.dispatchEvent(raised);
    }, LONG_PRESS_MS);
    press = held;
  };

  const move = (event: PointerEvent) => {
    if (press === undefined || event.pointerId !== press.pointer) return;
    if (
      Math.hypot(event.clientX - press.x, event.clientY - press.y) >
      LONG_PRESS_SLOP
    )
      stop();
  };

  const up = (event: PointerEvent) => {
    if (press === undefined || event.pointerId !== press.pointer) return;
    stop();
    swallowClick = press.taken;
    if (event.type === "pointercancel") press = undefined;
  };

  const menu = (event: MouseEvent) => {
    // Ours, as it is raised: let it go to the row.
    if (!event.isTrusted) return;
    if (press === undefined) return;
    if (press.menu) {
      // The browser's own, after ours: one menu per press.
      if (press.taken) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    // The browser's own came first (Android): it is the one.
    stop();
    press.menu = true;
    // Whether a row took it is known once every listener has heard it.
    const held = press;
    setTimeout(() => {
      held.taken = event.defaultPrevented;
    }, 0);
  };

  const click = (event: MouseEvent) => {
    press = undefined;
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const options = { capture: true } as const;
  doc.addEventListener("pointerdown", down, options);
  doc.addEventListener("pointermove", move, options);
  doc.addEventListener("pointerup", up, options);
  doc.addEventListener("pointercancel", up, options);
  doc.addEventListener("contextmenu", menu, options);
  doc.addEventListener("click", click, options);
  return () => {
    stop();
    doc.removeEventListener("pointerdown", down, options);
    doc.removeEventListener("pointermove", move, options);
    doc.removeEventListener("pointerup", up, options);
    doc.removeEventListener("pointercancel", up, options);
    doc.removeEventListener("contextmenu", menu, options);
    doc.removeEventListener("click", click, options);
  };
}
