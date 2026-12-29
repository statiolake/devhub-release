import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { WEB_HOST_CLOSED, webHostRefusal } from "../../model/webHost.js";
import { LOOPBACK } from "../loopback.js";
import { WebSessions } from "./webSessions.js";
import { opensWords, pageAddress, webStatus } from "./webSignIn.js";

it("listens on this machine alone at the address every such server has", () => {
	expect(WEB_HOST_CLOSED).toBe(LOOPBACK);
});

describe("a refused `[web] host`, in Settings → Phone", () => {
	const listening = {
		port: 8787,
		addresses: [WEB_HOST_CLOSED],
		failures: [],
	};
	const config = { enabled: true, host: WEB_HOST_CLOSED, port: 8787 };
	const why = webHostRefusal("0.0.0.0");

	it("says why, and that a phone cannot open the page", () => {
		expect(pageAddress(config, listening, why)).toEqual({
			url: "http://127.0.0.1:8787",
			warning: `スマートフォンからは開けません。${why}`,
		});
	});

	it("says why behind `tailscale serve` too, which reaches the loopback", () => {
		expect(
			pageAddress(
				{ ...config, url: "https://box.tail.ts.net" },
				listening,
				why,
			),
		).toEqual({ url: "https://box.tail.ts.net", warning: why });
	});
});

describe("what stands beside the switch in Settings → Phone", () => {
	const config = { enabled: false, port: 8787 };
	const signIn = "使うには、ここに出す QR コードでのサインインが必要。";

	it("names each address it answers on, and that signing in is needed", () => {
		expect(
			opensWords({
				config,
				addresses: ["127.0.0.1", "::1", "100.64.1.2"],
			}),
		).toBe(
			`このマシンの中（127.0.0.1:8787、[::1]:8787）と Tailscale（100.64.1.2:8787）だけで待ち受ける。${signIn}`,
		);
		expect(
			opensWords({
				config: { ...config, host: "100.64.1.2" },
				addresses: ["100.64.1.2"],
			}),
		).toBe(`Tailscale（100.64.1.2:8787）だけで待ち受ける。${signIn}`);
	});

	it("says when it is this machine alone, and what would add Tailscale", () => {
		expect(opensWords({ config, addresses: ["127.0.0.1"] })).toBe(
			`このマシンの中（127.0.0.1:8787）だけで待ち受ける。Tailscale に接続すると、そのアドレスでも待ち受ける。${signIn}`,
		);
		expect(
			opensWords({
				config: { ...config, host: "127.0.0.1" },
				addresses: ["127.0.0.1"],
			}),
		).toBe(`このマシンの中（127.0.0.1:8787）だけで待ち受ける。${signIn}`);
	});

	describe("while it is off", () => {
		let directory: string;
		beforeEach(() => {
			directory = makeScratchDir("web-sign-in");
		});
		afterEach(() => {
			removeScratchDir(directory);
		});

		it("says what it would open, and a refused `[web] host`", () => {
			const hostRefused = webHostRefusal("0.0.0.0");
			expect(
				webStatus({
					config: { ...config, host: WEB_HOST_CLOSED },
					addresses: [WEB_HOST_CLOSED],
					hostRefused,
					sessions: new WebSessions(join(directory, "web-sessions.json")),
				}),
			).toEqual({
				enabled: false,
				opens: `このマシンの中（127.0.0.1:8787）だけで待ち受ける。${signIn}`,
				problem: hostRefused,
				sessions: [],
			});
		});
	});
});
