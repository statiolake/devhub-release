import { hushed } from "../../model/console.testKit.js";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	installRendererRecovery,
	supervisePage,
	MAX_RELOAD_DELAY_MS,
	UNRESPONSIVE_RELOAD_MS,
	WAKE_GRACE_MS,
	gpuGoneAction,
	pageRecoveryAction,
	reloadDelayMs,
	type PageSituation,
} from "./pageRecovery.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({
	electron: {
		app: { on: () => undefined },
		powerMonitor: { on: () => undefined },
		webContents: { getAllWebContents: () => [] },
	},
}));

const NOW = 1_000_000;

const live = (overrides: Partial<PageSituation> = {}): PageSituation => ({
	quitting: false,
	destroyed: false,
	loaded: true,
	recentReloads: 0,
	waiting: false,
	lastWakeAt: Number.NEGATIVE_INFINITY,
	now: NOW,
	...overrides,
});

const REASONS: readonly Electron.RenderProcessGoneDetails["reason"][] = [
	"clean-exit",
	"abnormal-exit",
	"killed",
	"crashed",
	"oom",
	"launch-failed",
	"integrity-failure",
	"memory-eviction",
];

describe("a page whose renderer is gone", () => {
	it.each(REASONS)("is reloaded at once for %s", (reason) => {
		expect(
			pageRecoveryAction({ kind: "gone", reason, exitCode: 1 }, live()),
		).toEqual({ kind: "reload", delayMs: 0 });
	});

	it.each(REASONS)("is left alone at quit, for %s too", (reason) => {
		expect(
			pageRecoveryAction({ kind: "gone", reason }, live({ quitting: true })),
		).toEqual({ kind: "nothing" });
	});

	it("is left alone when DevHub closed it (destroyed)", () => {
		expect(
			pageRecoveryAction(
				{ kind: "gone", reason: "clean-exit" },
				live({ destroyed: true }),
			),
		).toEqual({ kind: "nothing" });
	});

	it("has nothing to reload before it was ever loaded", () => {
		expect(
			pageRecoveryAction(
				{ kind: "gone", reason: "crashed" },
				live({ loaded: false }),
			),
		).toEqual({ kind: "nothing" });
	});

	it("backs off when it keeps dying, never past the ceiling, never giving up", () => {
		const delays = [0, 1, 2, 3, 10, 100].map((recentReloads) =>
			pageRecoveryAction(
				{ kind: "gone", reason: "crashed" },
				live({ recentReloads }),
			),
		);
		expect(delays).toEqual([
			{ kind: "reload", delayMs: 0 },
			{ kind: "reload", delayMs: 1_000 },
			{ kind: "reload", delayMs: 2_000 },
			{ kind: "reload", delayMs: 4_000 },
			{ kind: "reload", delayMs: MAX_RELOAD_DELAY_MS },
			{ kind: "reload", delayMs: MAX_RELOAD_DELAY_MS },
		]);
		expect(reloadDelayMs(-1)).toBe(0);
	});
});

describe("a page that stops responding", () => {
	it("is waited for first", () => {
		expect(pageRecoveryAction({ kind: "unresponsive" }, live())).toEqual({
			kind: "wait",
			delayMs: UNRESPONSIVE_RELOAD_MS,
		});
	});

	it("does not start the wait over on a second unresponsive", () => {
		expect(
			pageRecoveryAction(
				{ kind: "unresponsive" },
				live({ waiting: true, waitStartedAt: NOW - 1 }),
			),
		).toEqual({ kind: "nothing" });
	});

	it("is forgiven when it answers again", () => {
		expect(
			pageRecoveryAction({ kind: "responsive" }, live({ waiting: true })),
		).toEqual({ kind: "stop-waiting" });
		expect(pageRecoveryAction({ kind: "responsive" }, live())).toEqual({
			kind: "nothing",
		});
	});

	it("is ended (and so reloaded) when the wait runs out", () => {
		expect(
			pageRecoveryAction(
				{ kind: "unresponsive-elapsed" },
				live({ waiting: true, waitStartedAt: NOW - UNRESPONSIVE_RELOAD_MS }),
			),
		).toEqual({ kind: "kill" });
	});

	it("is waited for again when the Mac slept during the wait", () => {
		const started = NOW - UNRESPONSIVE_RELOAD_MS;
		expect(
			pageRecoveryAction(
				{ kind: "unresponsive-elapsed" },
				live({
					waiting: true,
					waitStartedAt: started,
					lastWakeAt: started + 5,
				}),
			),
		).toEqual({ kind: "wait", delayMs: UNRESPONSIVE_RELOAD_MS });
	});

	it("is waited for again just after a wake", () => {
		expect(
			pageRecoveryAction(
				{ kind: "unresponsive-elapsed" },
				live({
					waiting: true,
					waitStartedAt: NOW - 1,
					lastWakeAt: NOW - WAKE_GRACE_MS - 10,
				}),
			).kind,
		).toBe("kill");
		expect(
			pageRecoveryAction(
				{ kind: "unresponsive-elapsed" },
				live({
					waiting: true,
					waitStartedAt: NOW - 1,
					lastWakeAt: NOW - WAKE_GRACE_MS + 10,
				}),
			).kind,
		).toBe("wait");
	});

	it("is left alone at quit", () => {
		for (const kind of [
			"unresponsive",
			"responsive",
			"unresponsive-elapsed",
		] as const) {
			expect(
				pageRecoveryAction(
					{ kind },
					live({ quitting: true, waiting: true, waitStartedAt: 0 }),
				),
			).toEqual({ kind: "nothing" });
		}
	});

	it("ignores a stale elapse after the wait was stopped", () => {
		expect(
			pageRecoveryAction({ kind: "unresponsive-elapsed" }, live()),
		).toEqual({ kind: "nothing" });
	});
});

describe("a child process gone", () => {
	it("repaints every page when it was the GPU process", () => {
		for (const reason of REASONS) {
			expect(gpuGoneAction({ type: "GPU", reason }, false)).toEqual({
				kind: "repaint",
			});
		}
	});

	it("is not this module's otherwise", () => {
		expect(
			gpuGoneAction({ type: "Utility", reason: "crashed" }, false),
		).toEqual({ kind: "nothing" });
	});

	it("is nothing at quit", () => {
		expect(gpuGoneAction({ type: "GPU", reason: "crashed" }, true)).toEqual({
			kind: "nothing",
		});
	});
});

/** A page's contents as `supervisePage` listens to them. */
function fakePage() {
	const events = new EventEmitter();
	const page = Object.assign(events, {
		isDestroyed: () => false,
		getURL: () => "devhub-app://shell/sidebar.html",
		reload: vi.fn(),
		forcefullyCrashRenderer: vi.fn(() => {
			events.emit("render-process-gone", undefined, {
				reason: "killed",
				exitCode: 9,
			});
		}),
	});
	return page;
}

describe("a page DevHub reloads", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it("is said, not healed silently: its renderer went", () => {
		hushed("error");
		const said = vi.fn();
		installRendererRecovery(() => false, said);
		const page = fakePage();
		supervisePage(
			fakeOf<Electron.WebContents>("WebContents", page),
			"sidebar",
			() => false,
		);
		page.emit("render-process-gone", undefined, {
			reason: "crashed",
			exitCode: 11,
		});
		expect(said).toHaveBeenCalledWith(
			"sidebar",
			"its renderer went (crashed, 11); reloaded",
		);
	});

	it("is said once when DevHub ended its hung renderer itself", () => {
		vi.useFakeTimers();
		hushed("error");
		hushed("warn");
		const said = vi.fn();
		installRendererRecovery(() => false, said);
		const page = fakePage();
		supervisePage(
			fakeOf<Electron.WebContents>("WebContents", page),
			"agents",
			() => false,
		);
		page.emit("unresponsive");
		vi.advanceTimersByTime(UNRESPONSIVE_RELOAD_MS);
		expect(page.forcefullyCrashRenderer).toHaveBeenCalledTimes(1);
		expect(said.mock.calls).toEqual([
			["agents", "it did not respond for 30 s; reloaded"],
		]);
	});

	it("is not said when DevHub is quitting", () => {
		const said = vi.fn();
		installRendererRecovery(() => true, said);
		const page = fakePage();
		supervisePage(
			fakeOf<Electron.WebContents>("WebContents", page),
			"picker",
			() => true,
		);
		page.emit("render-process-gone", undefined, {
			reason: "killed",
			exitCode: 9,
		});
		expect(said).not.toHaveBeenCalled();
	});
});
