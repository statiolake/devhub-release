/**
 * The UI part runner's lifecycle in main (XT4) with a fake page: made at
 * the first part, made again after it went, `down` past the restart rule.
 * The runner itself, in Electron, is `test/extensionHost/`'s.
 */

import { describe, expect, it } from "vitest";
import type { UiPartStart } from "../../extensionUiRunner/protocol.js";
import type { MeshPort } from "../extensionHosts/hosts.js";
import { UiRunner, type RunnerPage } from "./uiRunner.js";

const START: UiPartStart = {
	repository: "me/ui",
	main: "/ext/dist/ui.js",
	source: "",
	format: "module",
	hangMs: 10_000,
};
const PORT = {} as MeshPort;

function fakePages(loaded: () => Promise<void> = () => Promise.resolve()) {
	const pages: {
		page: RunnerPage;
		gone: (reason: string) => void;
		ran: number;
	}[] = [];
	const open = (): RunnerPage => {
		let gone: (reason: string) => void = () => undefined;
		const entry = {
			ran: 0,
			gone: (reason: string) => gone(reason),
			page: undefined as unknown as RunnerPage,
		};
		entry.page = {
			loaded: loaded(),
			run: () => {
				entry.ran += 1;
			},
			endAll: () => undefined,
			onGone: (listener) => {
				gone = listener;
			},
			close: () => undefined,
		};
		pages.push(entry);
		return entry.page;
	};
	return { pages, open };
}

describe("the UI part runner in main", () => {
	it("is made once, again after it went, and down past the rule", async () => {
		const { pages, open } = fakePages();
		const logs: string[] = [];
		const runner = new UiRunner({
			open,
			now: () => 0,
			log: (l) => logs.push(l),
		});
		await runner.run(START, PORT);
		await runner.run(START, PORT);
		expect(pages).toHaveLength(1);
		expect(pages[0]?.ran).toBe(2);
		for (let death = 1; death <= 5; death += 1) {
			pages.at(-1)?.gone("exited (crashed, code 5)");
			expect(runner.state).toEqual({ state: "stopped" });
			await runner.run(START, PORT);
			expect(pages).toHaveLength(death + 1);
		}
		pages.at(-1)?.gone("exited (crashed, code 5)");
		expect(runner.state.state).toBe("down");
		await expect(runner.run(START, PORT)).rejects.toThrow(
			"the UI part runner is down: the UI part runner exited (crashed, code 5), and has been restarted as often as the rule allows (5 times in 3 minutes)",
		);
		expect(pages).toHaveLength(6);
	});

	it("refuses a part whose runner went before it loaded", async () => {
		let fail: (error: Error) => void = () => undefined;
		const { open } = fakePages(
			() =>
				new Promise<void>((_resolve, reject) => {
					fail = reject;
				}),
		);
		const runner = new UiRunner({ open, now: () => 0, log: () => undefined });
		const running = runner.run(START, PORT);
		fail(new Error("ERR_FAILED"));
		await expect(running).rejects.toThrow("ERR_FAILED");
		expect(runner.state).toEqual({ state: "stopped" });
	});
});
