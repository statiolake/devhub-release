/**
 * A frame's half of the UI parts that takes a script (`/.devhub/parts.js`,
 * an ES module): the keys of the roles, the menus, the elements, and the
 * two motions a frame plays itself; and while the page is off screen, what
 * turns for ever stands still. The looks are `/.devhub/parts.css`, and
 * need nothing of this.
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
