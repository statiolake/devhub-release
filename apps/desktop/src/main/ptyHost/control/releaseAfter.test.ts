import { describe, expect, it, vi } from "vitest";
import { releaseAfter } from "./controlClient.js";

describe("keys held while a binding is worked out", () => {
	it("go on when the binding's work is done", async () => {
		const release = vi.fn();
		const failed = vi.fn();
		await releaseAfter(Promise.resolve(), failed, release);
		expect(release).toHaveBeenCalledOnce();
		expect(failed).not.toHaveBeenCalled();
	});

	it("go on when it failed, which is said", async () => {
		const release = vi.fn();
		const failed = vi.fn();
		await releaseAfter(Promise.reject(new Error("menu")), failed, release);
		expect(failed).toHaveBeenCalledWith(new Error("menu"));
		expect(release).toHaveBeenCalledOnce();
	});
});
