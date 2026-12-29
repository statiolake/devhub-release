/** A whole one of what `main/terminal/pty.ts` declares, for the tests that make them. */

import type { PtyLaunch } from "./pty.js";

/** A whole `PtyLaunch`: a test names what its case is about. */
export const aPtyLaunch = (over: Partial<PtyLaunch> = {}): PtyLaunch => ({
	cwd: "/srv/app",
	cols: 80,
	rows: 24,
	pixelWidth: 0,
	pixelHeight: 0,
	file: "/usr/bin/tmux",
	args: [],
	env: {},
	...over,
});
