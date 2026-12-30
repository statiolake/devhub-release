/**
 * DevHub's own pages heal themselves.
 *
 * A renderer can go away without DevHub having asked: macOS reclaims memory
 * from an app that has sat in the background for hours, a hang-up reaches an
 * orphaned process group, the GPU process dies across a sleep and takes a
 * renderer with it. A `WebContents` whose renderer is gone is not destroyed: it
 * stays in the window, keeps its bounds, and draws nothing, which is the whole
 * window gone white with nothing left that could notice.
 *
 * So every page DevHub owns, the window's one document and each window of its
 * own (`pageWindow.ts`), is put under `supervisePage`, and a renderer that is
 * gone, or that has hung for long, is answered by loading the page again, a
 * load like any other for the page and for main. A renderer that died or hung
 * is a DevHub bug, and each one is said.
 */

import { limitLength } from "../../model/amounts.js";
import { electron } from "../electron.js";

/** How long an `unresponsive` page is waited for before it is reloaded. */
export const UNRESPONSIVE_RELOAD_MS = 30_000;
/** A page that hangs within this long of a wake is catching up, not hung. */
export const WAKE_GRACE_MS = 15_000;
/** Reloads closer together than this count as one burst for the backoff. */
export const RELOAD_BURST_WINDOW_MS = 60_000;
export const MAX_RELOAD_DELAY_MS = 30_000;
/** After a forced crash, how long to wait for `render-process-gone` to say so. */
export const FORCED_CRASH_FALLBACK_MS = 5_000;
/** When pages are repainted after the GPU process went, and again. */
export const GPU_REPAINT_DELAYS_MS: readonly number[] = [500, 3_000];
export const WAKE_REPAINT_DELAY_MS = 1_000;

export type PageSignal =
	| ({ readonly kind: "gone" } & Pick<
			Electron.RenderProcessGoneDetails,
			"reason"
	  > &
			Partial<Pick<Electron.RenderProcessGoneDetails, "exitCode">>)
	| { readonly kind: "unresponsive" }
	| { readonly kind: "responsive" }
	/** The wait armed by `unresponsive` ran out with no `responsive`. */
	| { readonly kind: "unresponsive-elapsed" };

export interface PageSituation {
	/** Every ending is expected and nothing is restarted. */
	readonly quitting: boolean;
	/** The page was closed on purpose. */
	readonly destroyed: boolean;
	/** There is something to reload. */
	readonly loaded: boolean;
	readonly recentReloads: number;
	/** An `unresponsive` wait is running. */
	readonly waiting: boolean;
	readonly waitStartedAt?: number;
	/** `-Infinity`: not in this run. */
	readonly lastWakeAt: number;
	readonly now: number;
}

export type PageRecoveryAction =
	| { readonly kind: "nothing" }
	| { readonly kind: "reload"; readonly delayMs: number }
	| { readonly kind: "wait"; readonly delayMs: number }
	| { readonly kind: "stop-waiting" }
	/** Kill the hung renderer; its `render-process-gone` reloads it. */
	| { readonly kind: "kill" };

const WAIT = { kind: "wait", delayMs: UNRESPONSIVE_RELOAD_MS } as const;

/** The first reload is at once, each after it waits twice as long. */
export function reloadDelayMs(recentReloads: number): number {
	if (recentReloads <= 0) return 0;
	return Math.min(MAX_RELOAD_DELAY_MS, 1_000 * 2 ** (recentReloads - 1));
}

const endedByDevHub = ({ quitting, destroyed }: PageSituation): boolean =>
	quitting || destroyed;

/**
 * Every ending that is not DevHub's own doing is reloaded, a `clean-exit`
 * included, because a page DevHub did not close has no business exiting
 * cleanly.
 */
export function pageRecoveryAction(
	signal: PageSignal,
	situation: PageSituation,
): PageRecoveryAction {
	if (endedByDevHub(situation)) return { kind: "nothing" };
	switch (signal.kind) {
		case "gone":
			if (!situation.loaded) return { kind: "nothing" };
			return {
				kind: "reload",
				delayMs: reloadDelayMs(situation.recentReloads),
			};
		case "unresponsive":
			if (situation.waiting) return { kind: "nothing" };
			return WAIT;
		case "responsive":
			return situation.waiting ? { kind: "stop-waiting" } : { kind: "nothing" };
		case "unresponsive-elapsed": {
			if (!situation.waiting) return { kind: "nothing" };
			// Asleep for part of the wait, or just woken: the renderer has been stopped
			// with the rest of the machine and is catching up.
			const started = situation.waitStartedAt ?? situation.now;
			if (
				situation.lastWakeAt >= started ||
				situation.now - situation.lastWakeAt < WAKE_GRACE_MS
			) {
				return WAIT;
			}
			if (!situation.loaded) return { kind: "stop-waiting" };
			return { kind: "kill" };
		}
	}
}

export type GpuGoneAction =
	| { readonly kind: "nothing" }
	| { readonly kind: "repaint" };

/**
 * Only the GPU process is this module's: Chromium starts it again by itself,
 * but what was on screen was composited by the one that died, and a view that
 * has nothing new to draw can stay blank until something invalidates it.
 */
export function gpuGoneAction(
	details: Pick<Electron.Details, "type" | "reason">,
	quitting: boolean,
): GpuGoneAction {
	if (quitting) return { kind: "nothing" };
	if (details.type !== "GPU") return { kind: "nothing" };
	return { kind: "repaint" };
}

function describe(reason: string, exitCode: number | undefined): string {
	return `${reason}, ${exitCode === undefined ? "no exit code" : String(exitCode)}`;
}

let lastWakeAt = Number.NEGATIVE_INFINITY;

let said: ((page: string, what: string) => void) | undefined;

function sayRecovered(page: string, what: string): void {
	if (said === undefined)
		throw new Error(
			`page '${page}' was recovered before page recovery was installed: ${what}`,
		);
	said(page, what);
}
const supervised = new WeakSet<Electron.WebContents>();

/**
 * Keep one page alive for as long as its contents exist. Supervising the same
 * contents twice is a no-op, so a page can be handed in from wherever it is
 * made.
 */
export function supervisePage(
	contents: Electron.WebContents | undefined,
	name: string,
	quitting: () => boolean,
): void {
	if (!contents || contents.isDestroyed() || supervised.has(contents)) return;
	supervised.add(contents);
	const reloads: number[] = [];
	let waitTimer: ReturnType<typeof setTimeout> | undefined;
	let waitStartedAt: number | undefined;
	let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
	let reloadTimer: ReturnType<typeof setTimeout> | undefined;
	/** The renderer's going is DevHub's own kill, already said. */
	let forcedCrash = false;

	const situation = (): PageSituation => {
		const now = Date.now();
		while (
			reloads.length > 0 &&
			now - (reloads[0] ?? now) > RELOAD_BURST_WINDOW_MS
		) {
			reloads.shift();
		}
		return {
			quitting: quitting(),
			destroyed: contents.isDestroyed(),
			loaded: !contents.isDestroyed() && contents.getURL() !== "",
			recentReloads: reloads.length,
			waiting: waitTimer !== undefined,
			waitStartedAt,
			lastWakeAt,
			now,
		};
	};
	const stopWaiting = (): void => {
		if (waitTimer !== undefined) clearTimeout(waitTimer);
		waitTimer = undefined;
		waitStartedAt = undefined;
	};
	const wait = (delayMs: number): void => {
		stopWaiting();
		waitStartedAt = Date.now();
		waitTimer = setTimeout(() => {
			act({ kind: "unresponsive-elapsed" });
		}, delayMs);
	};
	const reload = (): void => {
		reloadTimer = undefined;
		if (contents.isDestroyed() || quitting()) return;
		reloads.push(Date.now());
		contents.reload();
	};

	const act = (signal: PageSignal): void => {
		const action = pageRecoveryAction(signal, situation());
		switch (action.kind) {
			case "nothing":
				return;
			case "wait":
				if (signal.kind === "unresponsive") {
					console.warn(
						`[devhub] page '${name}' unresponsive: reloading if it stays so for ${limitLength(action.delayMs, "en")}`,
					);
				}
				wait(action.delayMs);
				return;
			case "stop-waiting":
				if (signal.kind === "responsive") {
					console.log(`[devhub] page '${name}' responsive again`);
				}
				stopWaiting();
				return;
			case "kill":
				stopWaiting();
				sayRecovered(
					name,
					`it did not respond for ${limitLength(UNRESPONSIVE_RELOAD_MS, "en")}; reloaded`,
				);
				forcedCrash = true;
				console.error(
					`[devhub] page '${name}' unresponsive for ${limitLength(UNRESPONSIVE_RELOAD_MS, "en")}: ending its renderer to reload it`,
				);
				// The renderer's going is what reloads it, through the one path every
				// ending takes. Should that never be said, it is reloaded anyway.
				fallbackTimer = setTimeout(() => {
					fallbackTimer = undefined;
					if (!contents.isDestroyed() && reloadTimer === undefined) reload();
				}, FORCED_CRASH_FALLBACK_MS);
				contents.forcefullyCrashRenderer();
				return;
			case "reload":
				if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
				fallbackTimer = undefined;
				if (reloadTimer !== undefined) return;
				reloadTimer = setTimeout(reload, action.delayMs);
				return;
		}
	};

	contents.on("render-process-gone", (_event, details) => {
		stopWaiting();
		const before = situation();
		const gone = {
			kind: "gone",
			reason: details.reason,
			exitCode: details.exitCode,
		} as const;
		const action = pageRecoveryAction(gone, before);
		if (!endedByDevHub(before)) {
			const what =
				action.kind === "reload"
					? action.delayMs === 0
						? "reloading"
						: `reloading in ${limitLength(action.delayMs, "en")}`
					: "not loaded yet, nothing to reload";
			console.error(
				`[devhub] page '${name}' renderer gone (${describe(details.reason, details.exitCode)}): ${what}`,
			);
			if (action.kind === "reload" && !forcedCrash)
				sayRecovered(
					name,
					`its renderer went (${describe(details.reason, details.exitCode)}); reloaded`,
				);
		}
		forcedCrash = false;
		act(gone);
	});
	contents.on("unresponsive", () => {
		act({ kind: "unresponsive" });
	});
	contents.on("responsive", () => {
		act({ kind: "responsive" });
	});
	contents.once("destroyed", () => {
		stopWaiting();
		if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
		if (reloadTimer !== undefined) clearTimeout(reloadTimer);
	});
}

function repaintEveryPage(): void {
	for (const contents of electron.webContents.getAllWebContents()) {
		if (!contents.isDestroyed()) contents.invalidate();
	}
}

let installed = false;

/**
 * The application-wide half: the GPU process, and waking up. Once per run: it
 * adds a `child-process-gone` listener to `app` (`APPLICATION_WIDE_LISTENERS`).
 * Needed from the first page loaded on.
 */
export function installRendererRecovery(
	quitting: () => boolean,
	sayReloaded: (page: string, what: string) => void,
): void {
	said = sayReloaded;
	if (installed) return;
	installed = true;
	const repaintAfter = (ms: number): void => {
		setTimeout(() => {
			if (!quitting()) repaintEveryPage();
		}, ms);
	};
	electron.app.on("child-process-gone", (_event, details) => {
		if (gpuGoneAction(details, quitting()).kind === "nothing") return;
		console.error(
			`[devhub] GPU process gone (${describe(details.reason, details.exitCode)}): Chromium restarts it; repainting every page`,
		);
		for (const delay of GPU_REPAINT_DELAYS_MS) {
			repaintAfter(delay);
		}
	});
	electron.powerMonitor.on("resume", () => {
		lastWakeAt = Date.now();
		repaintAfter(WAKE_REPAINT_DELAY_MS);
	});
}
