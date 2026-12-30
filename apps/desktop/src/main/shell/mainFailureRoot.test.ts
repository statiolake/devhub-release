import { describe, expect, it, vi } from "vitest";
import {
	errorWireAt,
	NamedFailure,
	cancelledFailure,
} from "../../model/failure.js";
import { installMainFailureRoot } from "./mainFailureRoot.js";
import { portFailure } from "../terminal/ports.js";

function processWithListeners() {
	const listeners = new Map<string, Set<(reason: unknown) => void>>();
	return {
		emit(event: string, reason: unknown) {
			for (const listener of listeners.get(event) ?? []) listener(reason);
		},
		listenerCount(event: string) {
			return listeners.get(event)?.size ?? 0;
		},
		on: (event: string, listener: (reason: unknown) => void) => {
			const set = listeners.get(event) ?? new Set();
			set.add(listener);
			listeners.set(event, set);
		},
		off: (event: string, listener: (reason: unknown) => void) => {
			listeners.get(event)?.delete(listener);
		},
	};
}

describe("a rejection nothing caught", () => {
	it("is raised where every other app-scoped failure is raised", () => {
		const raiseUnhandled = vi.fn();
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled }, host.on, host.off);

		const reason = new Error("the state file could not be written");
		host.emit("unhandledRejection", reason);

		expect(raiseUnhandled).toHaveBeenCalledWith(reason);
	});

	it("is still raised the tenth time, because nothing here de-duplicates", () => {
		const raiseUnhandled = vi.fn();
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled }, host.on, host.off);

		for (let i = 0; i < 10; i += 1) {
			host.emit("unhandledRejection", new Error("boom"));
		}

		expect(raiseUnhandled).toHaveBeenCalledTimes(10);
	});
});

describe("a rejection main already drew", () => {
	// Drawn by main and handed to the request, which nobody then awaited.
	it("is not raised again", () => {
		const raiseUnhandled = vi.fn();
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled }, host.on, host.off);

		host.emit(
			"unhandledRejection",
			new NamedFailure({
				...errorWireAt("agent_profile_unavailable"),
				reported: true,
			}),
		);

		expect(raiseUnhandled).not.toHaveBeenCalled();
	});
});

describe("an exception nothing caught", () => {
	it("is left alone, so the process still stops for it", () => {
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled: vi.fn() }, host.on, host.off);

		expect(host.listenerCount("uncaughtException")).toBe(0);
	});
});

describe("taking the root off again", () => {
	it("leaves the process as it found it", () => {
		const host = processWithListeners();
		const remove = installMainFailureRoot(
			{ raiseUnhandled: vi.fn() },
			host.on,
			host.off,
		);

		remove();

		expect(host.listenerCount("unhandledRejection")).toBe(0);
	});
});

describe("a cancellation nothing caught", () => {
	it("is not raised: somebody asked for it", () => {
		const raiseUnhandled = vi.fn();
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled }, host.on, host.off);

		host.emit("unhandledRejection", cancelledFailure("取りやめました。"));
		host.emit("unhandledRejection", portFailure("cancelled"));

		expect(raiseUnhandled).not.toHaveBeenCalled();
	});

	it("is not what an error that merely mentions cancelling is", () => {
		const raiseUnhandled = vi.fn();
		const host = processWithListeners();
		installMainFailureRoot({ raiseUnhandled }, host.on, host.off);

		const failure = new Error("the clone was cancelled by the server");
		host.emit("unhandledRejection", failure);
		expect(raiseUnhandled).toHaveBeenCalledWith(failure);
	});
});
