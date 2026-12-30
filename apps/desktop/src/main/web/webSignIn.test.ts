import { join } from "node:path";
import { WEB_SIGN_IN_CALLS } from "../../ipc/web.js";
import { beforeEach, describe, expect, it } from "vitest";
import { WEB_HOST_CLOSED, webHostRefusal } from "../../model/webHost.js";
import { LOOPBACK } from "../loopback.js";
import { WebSessions } from "./webSessions.js";
import { opensWords, pageAddress, webStatus } from "./webSignIn.js";
import { makeTempDir } from "../../model/temp.testKit.js";

it("listens on this machine alone at the address every such server has", () => {
	expect(WEB_HOST_CLOSED).toBe(LOOPBACK);
});

it("shows a code to the Settings window alone", () => {
	for (const call of [
		WEB_SIGN_IN_CALLS.showCode,
		WEB_SIGN_IN_CALLS.signOutAll,
		WEB_SIGN_IN_CALLS.onStatus,
	])
		expect(call.asker).toBe("settings");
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
			`このマシンの中（127.0.0.1:8787）だけで待ち受ける。Tailscale を起動して接続すると、5 秒以内にそのアドレスでも待ち受ける。${signIn}`,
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
			directory = makeTempDir("web-sign-in-");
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
