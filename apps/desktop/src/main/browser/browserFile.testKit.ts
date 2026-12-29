/** A whole one of what `main/browser/browserFile.ts` declares, for the tests that make them. */

import { aBrowserTabId } from "../../model/ids.testKit.js";
import type { KeptTabs } from "./browserFile.js";

/** A whole `KeptTabs`: a test names what its case is about. */
export const aKeptTabs = (over: Partial<KeptTabs> = {}): KeptTabs => ({
	urls: ["https://team.slack.example/archives/C1"],
	ids: [aBrowserTabId(3)],
	titles: ["A"],
	trails: [],
	front: 0,
	...over,
});
