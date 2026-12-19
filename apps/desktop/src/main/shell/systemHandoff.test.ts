import { describe, expect, it, vi } from "vitest";
import { navigationLine } from "./systemHandoff.js";

vi.mock("../electron.js", () => ({ electron: {} }));

const PAGE = "contents 7, https://example.slack.com/ssb/redirect (window)";

describe("a navigation to another app, said as it starts (#370)", () => {
	it("says a frame's navigation to an app's scheme, with its page and initiator", () => {
		const line = navigationLine(
			{
				url: "slack://channel?team=T1",
				isMainFrame: false,
				isSameDocument: false,
				frameUrl: "https://example.slack.com/ssb/redirect",
				initiator: "https://example.slack.com",
			},
			PAGE,
			true,
		);
		expect(line).toBe(
			`[devhub] handoff: a navigation to slack://channel?team=T1 starts in ${PAGE}, a subframe (https://example.slack.com/ssb/redirect), started by the page https://example.slack.com`,
		);
	});

	it("says one the browser started, and a session not held as the anomaly", () => {
		const line = navigationLine(
			{ url: "slack://open", isMainFrame: true, isSameDocument: false },
			PAGE,
			false,
		);
		expect(line).toContain("the main frame");
		expect(line).toContain("no initiating frame");
		expect(line).toContain("its session is NOT held");
	});

	it("says nothing of the web, a blank page, or a same-document move", () => {
		for (const url of [
			"https://app.slack.com/client",
			"about:blank",
			"data:text/html,x",
		])
			expect(
				navigationLine(
					{ url, isMainFrame: true, isSameDocument: false },
					PAGE,
					true,
				),
			).toBeUndefined();
		expect(
			navigationLine(
				{ url: "slack://open", isMainFrame: true, isSameDocument: true },
				PAGE,
				true,
			),
		).toBeUndefined();
	});
});
