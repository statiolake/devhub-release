import { aPageId } from "../../model/ids.testKit.js";
import type { KeptTab, KeptTabs } from "./browserFile.js";

/** Its page is `tab3` for number 3. */
export const aKeptTab = (
	number: number,
	url = "https://team.slack.example/archives/C1",
	title = "",
	more: Partial<KeptTab> = {},
): KeptTab => ({
	id: aPageId(`tab${String(number)}`),
	number,
	url,
	title,
	...more,
});

/** The first in front. */
export const keptWith = (...tabs: readonly KeptTab[]): KeptTabs => ({
	tabs,
	...(tabs[0] === undefined ? {} : { frontId: tabs[0].id }),
});
