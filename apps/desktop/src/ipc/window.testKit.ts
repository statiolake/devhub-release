/** What `ipc/window.ts` declares, whole, for the tests that make one. */

import type { LayoutState } from "../model/windowLayout.js";
import type { WindowArrangementWire } from "./window.js";

/** A window with nothing on it but its sidebar: a test names what its case is about. */
export const anArrangement = ({
	state,
	...over
}: Partial<Omit<WindowArrangementWire, "state">> & {
	readonly state?: Partial<LayoutState>;
} = {}): WindowArrangementWire => ({
	state: {
		titleBar: "shown",
		sidebar: { width: 248, collapsed: false },
		surface: { kind: "none" },
		keyboard: "sidebar",
		...state,
	},
	trees: [],
	sides: [],
	editors: [],
	...over,
});
