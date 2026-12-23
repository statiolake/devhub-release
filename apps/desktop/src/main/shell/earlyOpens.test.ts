import { describe, expect, it, vi } from "vitest";
import { EarlyOpens } from "./earlyOpens.js";

describe("what the system asks for before DevHub is ready", () => {
	it("holds paths that arrive before there is anything to open them in", () => {
		const opens = new EarlyOpens();

		opens.offer("/tmp/one.md");
		opens.offer("/tmp/two.md");

		expect(opens.queued).toBe(2);
	});

	it("opens everything that was waiting, in the order it arrived", async () => {
		const opens = new EarlyOpens();
		const opened: string[] = [];
		opens.offer("/tmp/one.md");
		opens.offer("/tmp/two.md");

		opens.answerWith(async (path) => {
			opened.push(path);
		}, vi.fn());
		await turns();

		expect(opened).toEqual(["/tmp/one.md", "/tmp/two.md"]);
		expect(opens.queued).toBe(0);
	});

	it("opens paths that arrive afterwards straight away", async () => {
		const opens = new EarlyOpens();
		const opened: string[] = [];
		opens.answerWith(async (path) => {
			opened.push(path);
		}, vi.fn());

		opens.offer("/tmp/later.md");
		await turns();

		expect(opened).toEqual(["/tmp/later.md"]);
	});

	it("runs one open at a time, so two files cannot race for the selection", async () => {
		const opens = new EarlyOpens();
		const events: string[] = [];
		let releaseFirst = (): void => {};
		const first = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		opens.offer("/tmp/one.md");
		opens.offer("/tmp/two.md");

		opens.answerWith(async (path) => {
			events.push(`start ${path}`);
			if (path === "/tmp/one.md") await first;
			events.push(`done ${path}`);
		}, vi.fn());
		await turns();

		expect(events).toEqual(["start /tmp/one.md"]);
		releaseFirst();
		await turns();
		expect(events).toEqual([
			"start /tmp/one.md",
			"done /tmp/one.md",
			"start /tmp/two.md",
			"done /tmp/two.md",
		]);
	});

	it("reports a failure and still opens the next file", async () => {
		const opens = new EarlyOpens();
		const opened: string[] = [];
		const report = vi.fn();
		opens.offer("/tmp/broken.md");
		opens.offer("/tmp/fine.md");

		opens.answerWith(async (path) => {
			if (path === "/tmp/broken.md") throw new Error("no such file");
			opened.push(path);
		}, report);
		await turns();

		expect(report).toHaveBeenCalledTimes(1);
		expect((report.mock.calls[0]?.[0] as Error).message).toBe("no such file");
		expect(opened).toEqual(["/tmp/fine.md"]);
	});

	it("refuses a second opener, because that would be a second rule", () => {
		const opens = new EarlyOpens();
		opens.answerWith(async () => undefined, vi.fn());

		expect(() => {
			opens.answerWith(async () => undefined, vi.fn());
		}).toThrow(/already has something answering/);
	});
});

/** Let every chained promise the queue made run to its end. */
async function turns(): Promise<void> {
	for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}
