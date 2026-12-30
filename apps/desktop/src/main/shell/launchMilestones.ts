/**
 * The moment at launch the first terminal is drawn: what the person waits for
 * after the window. Work that is on nobody's way but would compete with it
 * waits for it, or for `waitMs` at most, so a launch with no terminal to show
 * is not held up.
 */

import { startupTrace } from "../diagnostics/startupTrace.js";

let attached = false;
const waiting = new Set<() => void>();

export function terminalShown(): void {
	if (attached) return;
	attached = true;
	startupTrace("launch:terminal-shown");
	const ready = [...waiting];
	waiting.clear();
	for (const fn of ready) fn();
}

export function afterFirstTerminal(fn: () => void, waitMs: number): void {
	if (attached) {
		fn();
		return;
	}
	let done = false;
	const run = () => {
		if (done) return;
		done = true;
		waiting.delete(run);
		clearTimeout(timer);
		fn();
	};
	const timer = setTimeout(run, waitMs);
	waiting.add(run);
}
