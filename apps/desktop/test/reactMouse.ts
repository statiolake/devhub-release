/**
 * The mouse button, up again after each test.
 *
 * The page's files share one React (`test/sharedPage.ts`), and React keeps
 * whether the button is down in a variable of its own: while it is, it says
 * no `onSelect`. A test that presses and never lets go is enough, and every
 * later file in the worker finds a field that does not tell its caret.
 */

let down = false;

/** Hears the button from here on, for the file about to run. */
export function followMouse(): void {
  down = false;
  window.addEventListener("mousedown", () => (down = true), true);
  for (const up of ["mouseup", "dragend", "contextmenu"])
    window.addEventListener(up, () => (down = false), true);
}

/** Lets go of the button the test before left down: React hears it on a root of its own. */
export async function releaseMouse(): Promise<void> {
  if (!down) return;
  const { createRoot } = await import("react-dom/client");
  const place = document.createElement("div");
  document.body.append(place);
  const root = createRoot(place);
  place.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  root.unmount();
  place.remove();
}
