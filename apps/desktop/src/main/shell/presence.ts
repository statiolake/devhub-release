/**
 * The person's presence, as Electron tells it, into the poll cadence
 * (`pollCadence.ts`).
 *
 * No platform pushes "the person is back" (macOS's `user-did-become-active` is
 * fast user switching, not input), so idleness is read: while active, once at
 * the earliest moment it could begin; while idle, every `IDLE_CHECK_MS`. A
 * platform that cannot say (`unknown`) is active: nothing is stretched on a
 * guess.
 */

import { onWindowSeen, isWindowSeen } from "../onWindowSeen.js";
import { electron } from "../electron.js";
import { IDLE_SECONDS, type PollCadence } from "./pollCadence.js";

/** How often idleness is read while idle: how soon a return is noticed. */
export const IDLE_CHECK_MS = 1_000;

export function nextIdleCheckMs(idle: boolean, idleSeconds: number): number {
	if (idle) return IDLE_CHECK_MS;
	return Math.max(IDLE_CHECK_MS, (IDLE_SECONDS - idleSeconds) * 1_000);
}

export function followPresence(cadence: PollCadence): () => void {
	const { app, BrowserWindow, powerMonitor } = electron;
	const stops: (() => void)[] = [];
	const on = (
		target: {
			on(event: string, listener: () => void): unknown;
			off(event: string, listener: () => void): unknown;
		},
		event: string,
		listener: () => void,
	): void => {
		target.on(event, listener);
		stops.push(() => target.off(event, listener));
	};

	const windows = (): void => {
		const all = BrowserWindow.getAllWindows().filter(
			(one) => !one.isDestroyed(),
		);
		cadence.set({
			focused: BrowserWindow.getFocusedWindow() !== null,
			visible: all.some(isWindowSeen),
		});
	};
	const watchWindow = (window: Electron.BrowserWindow): void => {
		onWindowSeen(window, windows);
		window.once("closed", () => {
			setImmediate(windows);
		});
	};
	for (const window of BrowserWindow.getAllWindows()) watchWindow(window);
	const created = (_event: unknown, window: Electron.BrowserWindow): void => {
		watchWindow(window);
		windows();
	};
	app.on("browser-window-created", created);
	stops.push(() => app.off("browser-window-created", created));
	on(app as never, "browser-window-focus", windows);
	const blurred = (): void => {
		// Moving between DevHub's own windows blurs one before it focuses the other.
		setImmediate(windows);
	};
	on(app as never, "browser-window-blur", blurred);

	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	const idle = (): void => {
		if (idleTimer !== undefined) clearTimeout(idleTimer);
		const state = powerMonitor.getSystemIdleState(IDLE_SECONDS);
		const now = state === "idle" || state === "locked";
		cadence.set({ idle: now });
		idleTimer = setTimeout(
			idle,
			nextIdleCheckMs(now, powerMonitor.getSystemIdleTime()),
		);
		idleTimer.unref();
	};
	for (const event of ["lock-screen", "unlock-screen", "resume"])
		on(powerMonitor as never, event, idle);
	stops.push(() => {
		if (idleTimer !== undefined) clearTimeout(idleTimer);
	});

	const battery = (): void => {
		cadence.set({ onBattery: powerMonitor.isOnBatteryPower() });
	};
	on(powerMonitor as never, "on-battery", battery);
	on(powerMonitor as never, "on-ac", battery);

	windows();
	idle();
	battery();
	return () => {
		for (const stop of stops) stop();
	};
}
