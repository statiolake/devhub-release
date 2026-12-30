/**
 * The script of the UI parts (`/.devhub/parts.js`; `docs/extensions.md`, "The
 * UI parts"). While the page is off screen, what turns for ever stands still.
 */

import { holdStill } from "../shell/heldStill";
import { installRoleKeys } from "../shell/accessibility/roleKeys";
import { defineElements } from "./elements";
import { installMenus } from "./menus";

export { arrive, leave } from "../shell/motion";

installRoleKeys(document);
installMenus(document);
defineElements();

let goOn: (() => void) | undefined;
const follow = (): void => {
  goOn?.();
  goOn = document.hidden ? holdStill(document.documentElement) : undefined;
};
document.addEventListener("visibilitychange", follow);
follow();
