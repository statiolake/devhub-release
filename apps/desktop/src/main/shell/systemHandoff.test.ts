import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../model/refusal.js";
import { navigationLine, openWithSystem } from "./systemHandoff.js";

/** A path that is there. */
const HERE = import.meta.dirname;

const openPath = vi.hoisted(() => vi.fn<(path: string) => Promise<string>>());
vi.mock("../electron.js", () => ({ electron: { shell: { openPath } } }));

const PAGE = "contents 7, https://example.slack.com/ssb/redirect (window)";

describe("a file or folder opened with the system", () => {
	it("is opened, and one the system would not open is refused with its path and why", async () => {
		openPath.mockResolvedValueOnce("");
		await expect(openWithSystem(HERE)).resolves.toBeUndefined();
		openPath.mockResolvedValueOnce("no application");
		const refused = await openWithSystem(HERE).catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(Refusal);
		expect((refused as Refusal).shown).toContain(
			`${HERE} を開けませんでした（no application）。`,
		);
	});

	it("is refused where it is not there, which the system says nothing of on Linux", async () => {
		openPath.mockClear();
		openPath.mockResolvedValue("");
		const gone = `${HERE}/not-there`;
		await expect(openWithSystem(gone)).rejects.toMatchObject({
			shown: expect.stringContaining(
				`${gone} を開けませんでした（ファイルかフォルダがありません）。`,
			) as string,
		});
		expect(openPath).not.toHaveBeenCalled();
	});
});

describe("a navigation to another app, said as it starts", () => {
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
