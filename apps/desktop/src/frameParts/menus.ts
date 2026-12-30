/**
 * The keys of a menu in a frame (`<div popover role="menu">`), which the
 * platform opens, places and puts away. It is put away before the page hears of
 * a choice: the keys are then back where the menu was opened from, and what the
 * choice opens (a dialog) gives them back there. A checked row stays, as in
 * every menu of DevHub's.
 */

import { MEMBERS } from "../shell/accessibility/roleKeys";

export function installMenus(document: Document): () => void {
  const onToggle = (event: Event): void => {
    const menu = event.target;
    if (
      !(menu instanceof HTMLElement) ||
      menu.getAttribute("role") !== "menu" ||
      (event as ToggleEvent).newState !== "open"
    )
      return;
    menu
      .querySelector<HTMLElement>(`:is(${MEMBERS.menu}):not(:disabled)`)
      ?.focus();
  };
  const onClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"]',
    );
    if (item === null || item.getAttribute("aria-disabled") === "true") return;
    item
      .closest<HTMLElement>('[popover][role="menu"]:popover-open')
      ?.hidePopover();
  };
  // `toggle` does not bubble: heard on its way down.
  document.addEventListener("toggle", onToggle, true);
  document.addEventListener("click", onClick, true);
  return () => {
    document.removeEventListener("toggle", onToggle, true);
    document.removeEventListener("click", onClick, true);
  };
}
