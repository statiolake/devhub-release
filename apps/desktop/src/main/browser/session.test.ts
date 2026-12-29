/** The profile, its downloads, and the address the person types. */

import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { personUrl } from "../../model/browserAddress.js";
import {
	chromiumUserAgent,
	downloadRefusal,
	downloadSite,
	saveDownloads,
	uniquePath,
	type DownloadHooks,
} from "./session.js";
import { navigationRefusal, pageNavigable } from "./policy.js";
import { fakeOf } from "../../model/fake.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

describe("the profile and the address", () => {
	it("goes to the web, asks before leaving for another app, and never follows devhub:", () => {
		expect(pageNavigable("https://example.com")).toBe("go");
		expect(pageNavigable("about:blank")).toBe("go");
		for (const url of [
			"data:text/html,x",
			"blob:https://a/b",
			"about:srcdoc",
		]) {
			// A page's own documents: a page goes there, an Agent takes none there.
			expect(pageNavigable(url), url).toBe("go");
			expect(navigationRefusal(url), url).toBeDefined();
		}
		expect(pageNavigable("mailto:a@b.c")).toBe("external");
		expect(pageNavigable("zoommtg://join")).toBe("external");
		expect(pageNavigable("devhub:workspace/x")).toBe("never");
		expect(pageNavigable("file:///etc")).toBe("never");
		expect(pageNavigable("javascript:alert(1)")).toBe("never");
	});

	it("reads what the person typed as an address, with no search engine to send words to", () => {
		expect(personUrl("example.com/a")).toBe("https://example.com/a");
		expect(personUrl("localhost:3000")).toBe("http://localhost:3000");
		expect(personUrl("https://x.test")).toBe("https://x.test");
		expect(personUrl("how to sign in")).toBeUndefined();
		expect(personUrl("  ")).toBeUndefined();
	});

	it("says Chromium, not Electron, and never overwrites a download", () => {
		expect(
			chromiumUserAgent(
				"Mozilla/5.0 (Macintosh) Chrome/152.0 Electron/44.12.2 Safari/537.36",
			),
		).toBe("Mozilla/5.0 (Macintosh) Chrome/152.0 Safari/537.36");
		const directory = makeTempDir("dl-");
		writeFileSync(join(directory, "report.pdf"), "");
		expect(uniquePath(directory, "report.pdf")).toBe(
			join(directory, "report (2).pdf"),
		);
		expect(uniquePath(directory, "../../escape.txt")).toBe(
			join(directory, "escape.txt"),
		);
		// A link to a file not there yet would be written through.
		symlinkSync(join(directory, "gone"), join(directory, "link.txt"));
		expect(uniquePath(directory, "link.txt")).toBe(
			join(directory, "link (2).txt"),
		);
		// A name no disk takes whole keeps its extension, twice over.
		const long = uniquePath(directory, `${"報告書".repeat(60)}.pdf`);
		expect(long).toMatch(/報\.pdf$|告\.pdf$|書\.pdf$/u);
		writeFileSync(long, "");
		writeFileSync(uniquePath(directory, `${"報告書".repeat(60)}.pdf`), "");
	});

	it("asks about a download by the page's site, the file's own only when the page is on none", () => {
		expect(
			downloadSite(
				"https://example.com/releases",
				"https://cdn.example.net/app.zip",
			),
		).toBe("https://example.com");
		expect(downloadSite("about:blank", "https://cdn.example.net/app.zip")).toBe(
			"https://cdn.example.net",
		);
		expect(
			downloadSite("about:blank", "blob:https://example.com/0f1e"),
		).toBeUndefined();
		expect(downloadRefusal("https://example.com:8443")).toBe(
			"マスターが example.com:8443 からのダウンロードを許可しなかった",
		);
		expect(downloadRefusal(undefined)).toBe(
			"マスターがこのダウンロードを許可しなかった",
		);
	});
});

describe("a download, allowed by the person first", () => {
	function downloadOf(
		allow: DownloadHooks["allow"],
		folder = makeTempDir("dl-"),
	) {
		let handler!: (event: unknown, item: unknown, contents: unknown) => void;
		const session = fakeOf<Electron.Session>("Session", {
			on: (_name: string, listener: typeof handler) => {
				handler = listener;
			},
		});
		const item = {
			getFilename: () => "report.pdf",
			getURL: () => "https://cdn.example.net/report.pdf",
			setSavePath: vi.fn(),
			pause: vi.fn(),
			resume: vi.fn(),
			cancel: vi.fn(),
			once: (_name: string, listener: typeof ended) => {
				ended = listener;
			},
		};
		let ended: (event: unknown, state: string) => void = () => undefined;
		const answered = vi.fn();
		const started = vi.fn((..._args: unknown[]) => answered);
		saveDownloads(session, {
			folder: () => folder,
			allow,
			started,
		});
		handler(undefined, item, { getURL: () => "https://example.com/docs" });
		return {
			folder,
			item,
			started,
			answered,
			end: (state: string) => {
				ended(undefined, state);
			},
		};
	}

	it("goes on at once for a site allowed for good, its path set before anything else", () => {
		const { folder, item, started } = downloadOf(() => true);
		expect(item.setSavePath).toHaveBeenCalledWith(join(folder, "report.pdf"));
		expect(item.pause).not.toHaveBeenCalled();
		expect(started).toHaveBeenCalledWith(
			expect.anything(),
			item,
			join(folder, "report.pdf"),
		);
	});

	it("has a path of its own beside another of its name still under way, allowed or asked about", async () => {
		const first = downloadOf(() => true);
		const { folder } = first;
		const second = downloadOf(() => true, folder);
		expect(second.item.setSavePath).toHaveBeenCalledWith(
			join(folder, "report (2).pdf"),
		);
		const asked = downloadOf(() => Promise.resolve(true), folder);
		expect(asked.started.mock.calls[0]?.[2]).toBe(
			join(folder, "report (3).pdf"),
		);
		// One that came to nothing gives its name back.
		first.end("cancelled");
		await Promise.resolve();
		const next = downloadOf(() => true, folder);
		expect(next.item.setSavePath).toHaveBeenCalledWith(
			join(folder, "report.pdf"),
		);
	});

	it("is cancelled, said why, for a site refused for good", () => {
		const { item, started } = downloadOf(() => false);
		expect(item.cancel).toHaveBeenCalled();
		expect(started.mock.calls[0]).toContain(
			"マスターが example.com からのダウンロードを許可しなかった",
		);
	});

	it("waits paused for the person's answer: resumed on a yes, cancelled on a no", async () => {
		let answer!: (yes: boolean) => void;
		const asked = () =>
			new Promise<boolean>((resolve) => {
				answer = resolve;
			});
		const yes = downloadOf(asked);
		// The path is set even while asking: Chromium shows its own dialog
		// for a download left without one.
		expect(yes.item.setSavePath).toHaveBeenCalled();
		expect(yes.item.pause).toHaveBeenCalled();
		expect(yes.started.mock.calls[0]?.[4]).toBe(true);
		answer(true);
		await Promise.resolve();
		expect(yes.item.resume).toHaveBeenCalled();
		expect(yes.answered).toHaveBeenCalledWith();
		const no = downloadOf(asked);
		answer(false);
		await Promise.resolve();
		expect(no.item.resume).not.toHaveBeenCalled();
		expect(no.item.cancel).toHaveBeenCalled();
		expect(no.answered).toHaveBeenCalledWith(
			"マスターが example.com からのダウンロードを許可しなかった",
		);
	});

	/** Where the download the person is asked about is kept meanwhile. */
	const keptAt = (one: ReturnType<typeof downloadOf>): string =>
		one.item.setSavePath.mock.calls[0]![0] as string;

	it("has no name of the page's until the person says yes, whichever ends first", async () => {
		let answer!: (yes: boolean) => void;
		const asked = () =>
			new Promise<boolean>((resolve) => {
				answer = resolve;
			});
		for (const endsFirst of [true, false]) {
			const one = downloadOf(asked);
			const named = join(one.folder, "report.pdf");
			expect(basename(keptAt(one))).toMatch(/^\.devhub-asked-[\da-f-]+$/u);
			writeFileSync(keptAt(one), "bytes");
			if (endsFirst) one.end("completed");
			expect(existsSync(named)).toBe(false);
			answer(true);
			await Promise.resolve();
			if (!endsFirst) {
				expect(existsSync(named)).toBe(false);
				one.end("completed");
			}
			expect(readFileSync(named, "utf8")).toBe("bytes");
			expect(existsSync(keptAt(one))).toBe(false);
			expect(one.answered.mock.calls).toEqual(endsFirst ? [[undefined]] : [[]]);
		}
	});

	it("goes over no file that took its name meanwhile, and says where it is", async () => {
		const one = downloadOf(() => Promise.resolve(true));
		writeFileSync(keptAt(one), "bytes");
		writeFileSync(join(one.folder, "report.pdf"), "another");
		one.end("completed");
		await Promise.resolve();
		expect(readFileSync(join(one.folder, "report.pdf"), "utf8")).toBe(
			"another",
		);
		expect(one.answered.mock.calls[0]?.[0]).toContain(keptAt(one));
	});

	it("leaves nothing behind on a no that comes after it was saved, and resumes nothing ended", async () => {
		let answer!: (yes: boolean) => void;
		const asked = () =>
			new Promise<boolean>((resolve) => {
				answer = resolve;
			});
		const no = downloadOf(asked);
		const saved = keptAt(no);
		writeFileSync(saved, "bytes");
		no.end("completed");
		answer(false);
		await Promise.resolve();
		expect(existsSync(saved)).toBe(false);
		expect(no.item.cancel).not.toHaveBeenCalled();
		const yes = downloadOf(asked);
		yes.end("interrupted");
		answer(true);
		await Promise.resolve();
		expect(yes.item.resume).not.toHaveBeenCalled();
		expect(yes.answered).toHaveBeenCalledWith();
	});
});
