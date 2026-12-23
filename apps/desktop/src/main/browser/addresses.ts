/** Which links clicked in DevHub its browser opens; what the person types is `model/browserAddress.ts`'s. */

import { outsideLink } from "../../model/outsideLinks.js";

/** Whether a clicked link is a web page, for DevHub's browser to open (`outsideLink`). */
export function opensInTheBrowser(url: string): boolean {
	return outsideLink(url).kind === "web";
}
