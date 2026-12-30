import { describe, expect, it, vi } from "vitest";
import { FULL_SESSION } from "../../model/browserContainer.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { anAgentId, aPageId } from "../../model/ids.testKit.js";
import { agentCommand, logged } from "./agentAct.js";
import { type AuditedAct, AuditLog } from "./audit.js";
import type { BrowserTab } from "./types.js";

describe("an Agent's act", () => {
	it("is logged with where the page was, once its page is gone", async () => {
		const audit = new AuditLog(undefined);
		const said: AuditedAct[] = [];
		vi.spyOn(audit, "record").mockImplementation((act) => void said.push(act));
		let gone = false;
		const tab = fakeOf<BrowserTab>("BrowserTab", {
			id: aPageId("tab1"),
			number: 1,
			container: FULL_SESSION,
			unloaded: undefined,
			contents: {
				isDestroyed: () => gone,
				getURL: () => "https://example.com/last",
				getTitle: () => "",
			},
		});
		await logged(
			audit,
			{ agentId: anAgentId("a1"), road: "cli", action: "close" },
			async ({ about }) => {
				about(tab);
				gone = true;
			},
		);
		expect(said).toMatchObject([
			{ tab: 1, url: "https://example.com/last", outcome: "ok" },
		]);
	});

	it("is not sent past the guard, and has the page's documents counted from it on", () => {
		const watchDocuments = vi.fn(() => Promise.resolve());
		const guard = vi.fn();
		const tab = fakeOf<BrowserTab>("BrowserTab", {
			mux: { guard: { agentCommand: guard }, watchDocuments },
		});
		agentCommand(tab, "Runtime.evaluate", { expression: "1" }, "S");
		expect(guard).toHaveBeenCalledWith(
			"Runtime.evaluate",
			{ expression: "1" },
			"S",
		);
		expect(watchDocuments).toHaveBeenCalledOnce();
		guard.mockImplementation(() => {
			throw new Error("a secret is filled in");
		});
		expect(() => {
			agentCommand(tab, "Runtime.evaluate");
		}).toThrow("a secret is filled in");
		expect(watchDocuments).toHaveBeenCalledOnce();
	});
});
