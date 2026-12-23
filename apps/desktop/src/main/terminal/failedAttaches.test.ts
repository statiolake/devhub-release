import { describe, expect, it, vi } from "vitest";
import {
	onTailscaleSignInChanged,
	tailscaleSignInChanged,
} from "../runtime/tailscaleCheck.js";
import {
	attachFailed,
	FailedAttaches,
	reviveOnConnect,
	reviveWhenSettled,
} from "./failedAttaches.js";
import { portFailure } from "./ports.js";
import { terminalFailureFromPort } from "./surfaces.js";
import { bothRead } from "../../model/refusal.js";
import { machineOfHost } from "../../model/machineId.js";

/** A page that records what it was told; "closed" is a page gone. */
function pages() {
	const sent: string[] = [];
	return {
		sent,
		page: {
			gone: (page: string) => page === "closed",
			revive: (page: string, surfaceKey: string) =>
				sent.push(`${page}:${surfaceKey}`),
		},
	};
}

describe("terminals whose attach failed", () => {
	it("are told to attach again when their own machine connects, once", () => {
		const failed = new FailedAttaches<string>();
		failed.failed("pane-a", machineOfHost("devbox"), "window");
		failed.failed("pane-b", machineOfHost("other"), "window");
		expect(failed.connected(machineOfHost("devbox"))).toEqual([
			{ surfaceKey: "pane-a", page: "window" },
		]);
		// Told: off the list until it fails again.
		expect(failed.connected(machineOfHost("devbox"))).toEqual([]);
		expect(failed.connected(machineOfHost("other"))).toEqual([
			{ surfaceKey: "pane-b", page: "window" },
		]);
	});

	it("leave the list when they attach, or their page goes", () => {
		const failed = new FailedAttaches<string>();
		failed.failed("pane-a", machineOfHost("devbox"), "window");
		failed.failed("pane-b", machineOfHost("devbox"), "gone");
		failed.attached("pane-a");
		failed.pageGone("gone");
		expect(failed.connected(machineOfHost("devbox"))).toEqual([]);
	});
});

describe("a machine connecting, to its waiting terminals", () => {
	it("revives each by its own key on its own page, and skips a page gone", () => {
		const failed = new FailedAttaches<string>();
		failed.failed("pane-a", machineOfHost("devbox"), "window");
		failed.failed("pane-b", machineOfHost("devbox"), "closed");
		failed.failed("pane-c", machineOfHost("other"), "window");
		const sent: string[] = [];
		const connected = reviveOnConnect(failed, {
			gone: (page) => page === "closed",
			revive: (page, surfaceKey) => sent.push(`${page}:${surfaceKey}`),
		});
		connected(machineOfHost("devbox"));
		expect(sent).toEqual(["window:pane-a"]);
		connected(machineOfHost("other"));
		expect(sent).toEqual(["window:pane-a", "window:pane-c"]);
	});
});

describe("a machine's sign-in moving, to its waiting terminals", () => {
	it("revives each failed pane once per move", () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		const stop = onTailscaleSignInChanged(reviveOnConnect(failed, page));
		try {
			failed.failed("pane-a", machineOfHost("devbox"), "window");
			failed.failed("pane-b", machineOfHost("devbox"), "window");
			tailscaleSignInChanged(machineOfHost("devbox"));
			expect(sent).toEqual(["window:pane-a", "window:pane-b"]);
			// Nothing moved again: nothing more is said.
			tailscaleSignInChanged(machineOfHost("other"));
			expect(sent).toHaveLength(2);
		} finally {
			stop();
		}
	});

	it("does not revive a pane refused again while latched until the next move", () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		const stop = onTailscaleSignInChanged(reviveOnConnect(failed, page));
		try {
			failed.failed("pane-a", machineOfHost("devbox"), "window");
			tailscaleSignInChanged(machineOfHost("devbox"));
			// Revived, asked again, refused again by the latch that stands.
			failed.failed("pane-a", machineOfHost("devbox"), "window");
			expect(sent).toEqual(["window:pane-a"]);
			// Sign In Again: the latch goes, and that is a move.
			tailscaleSignInChanged(machineOfHost("devbox"));
			expect(sent).toEqual(["window:pane-a", "window:pane-a"]);
		} finally {
			stop();
		}
	});
});

describe("a terminal refused while its host was opened", () => {
	it("is told to attach again when the opening settles, once, whichever way", async () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		let settle: () => void = () => undefined;
		const settled = new Promise<void>((resolve) => {
			settle = resolve;
		});
		const serial = failed.failed("pane-a", machineOfHost("devbox"), "window");
		reviveWhenSettled(failed, "pane-a", serial, settled, page);
		await Promise.resolve();
		expect(sent).toEqual([]);
		settle();
		await settled;
		await Promise.resolve();
		expect(sent).toEqual(["window:pane-a"]);
		// Told: the machine connecting later finds nothing left to tell.
		expect(failed.connected(machineOfHost("devbox"))).toEqual([]);
	});

	it("tells nothing to a pane that attached, or whose page went, meanwhile", async () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		const a = failed.failed("pane-a", machineOfHost("devbox"), "window");
		const b = failed.failed("pane-b", machineOfHost("devbox"), "closed");
		const settled = Promise.resolve();
		reviveWhenSettled(failed, "pane-a", a, settled, page);
		reviveWhenSettled(failed, "pane-b", b, settled, page);
		failed.attached("pane-a");
		await settled;
		await Promise.resolve();
		expect(sent).toEqual([]);
	});

	it("leaves a later failure of the pane, for another reason, to its own", async () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		const refused = failed.failed("pane-a", machineOfHost("devbox"), "window");
		const settled = Promise.resolve();
		reviveWhenSettled(failed, "pane-a", refused, settled, page);
		// Asked again meanwhile, and refused by something else (the latch).
		failed.failed("pane-a", machineOfHost("devbox"), "window");
		await settled;
		await Promise.resolve();
		expect(sent).toEqual([]);
		expect(failed.connected(machineOfHost("devbox"))).toHaveLength(1);
	});

	it("says a revive that threw, rather than leave it unhandled", async () => {
		const failed = new FailedAttaches<string>();
		const errors: unknown[] = [];
		const spy = vi
			.spyOn(console, "error")
			.mockImplementation((...args: unknown[]) => errors.push(args));
		try {
			const serial = failed.failed("pane-a", machineOfHost("devbox"), "window");
			const settled = Promise.resolve();
			reviveWhenSettled(failed, "pane-a", serial, settled, {
				gone: () => false,
				revive: () => {
					throw new Error("the page went mid-send");
				},
			});
			await vi.waitFor(() => {
				expect(errors).toHaveLength(1);
			});
		} finally {
			spy.mockRestore();
		}
	});

	it("is told once, from the refusal as an attach meets it: a pty refused, the gate's words as its cause", async () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		let settle: () => void = () => undefined;
		const opening = new Promise<void>((resolve) => {
			settle = resolve;
		});
		// What `#ptyGate` throws, as `surfaces.ts` hands it to the service: the
		// machine's refusal, never the pty host's.
		const failure = terminalFailureFromPort(
			portFailure("unavailable", {
				reason: bothRead("DevHub is opening its connection to devbox."),
				settled: opening,
			}),
		);
		expect(failure.code).toBe("runtime_unavailable");
		attachFailed(
			failed,
			"pane-a",
			machineOfHost("devbox"),
			"window",
			failure,
			page,
		);
		await Promise.resolve();
		expect(sent).toEqual([]);
		settle();
		await vi.waitFor(() => {
			expect(sent).toEqual(["window:pane-a"]);
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(sent).toEqual(["window:pane-a"]);
	});

	it("is not told on a failure with no opening to wait on", async () => {
		const failed = new FailedAttaches<string>();
		const { sent, page } = pages();
		attachFailed(
			failed,
			"pane-a",
			machineOfHost("devbox"),
			"window",
			terminalFailureFromPort(portFailure("unavailable")),
			page,
		);
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(sent).toEqual([]);
		expect(failed.connected(machineOfHost("devbox"))).toHaveLength(1);
	});
});
