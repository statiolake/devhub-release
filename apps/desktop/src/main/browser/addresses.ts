/** Which links clicked in DevHub its browser opens; what the person types is `model/browserAddress.ts`'s. */

import { outsideLink } from "../../model/outsideLinks.js";

export function opensInTheBrowser(url: string): boolean {
	return outsideLink(url).kind === "web";
}
