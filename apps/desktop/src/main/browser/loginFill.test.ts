/** A fill where an Agent touched the site before: who is asked, and what is told. */

import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import type { Credentials, FillRequest } from "../secrets/credentials.js";
import { SecretValue } from "../secrets/secretValue.js";
import { DocumentGuard, SiteTouches } from "./documentGuard.js";
import { fillLogin, type FillContext } from "./loginFill.js";
import type { BrowserTab } from "./types.js";

// The clipboard of an app that does not run here (`clipboardKept.test.ts`).
vi.mock("./clipboardKept.js", () => ({
	keepClipboard: () => Promise.resolve(),
}));

const TOUCH = { what: "Runtime.evaluate", at: 0 };
const ANSWERS: Record<string, unknown> = {
	"Page.getFrameTree": { frameTree: { frame: { id: "f" } } },
	"Page.createIsolatedWorld": { executionContextId: 1 },
	"Runtime.callFunctionOn": { result: { objectId: "o", value: { ok: true } } },
	"DOM.describeNode": { node: { backendNodeId: 7 } },
	"DOM.resolveNode": { object: { objectId: "o" } },
};

/** A sign-in page; `asked`: what the person was asked, `meanwhile` as they were. */
function signIn(
	given: {
		warned?: boolean;
		touched?: boolean;
		meanwhile?: () => void;
		/** Runs while the keeper is asked for a value. */
		reading?: () => void;
	} = {},
) {
	const sites = new SiteTouches();
	if (given.touched === true) sites.keep(["example.com"], TOUCH);
	const typed: string[] = [];
	const asked: FillRequest[] = [];
	const opened: boolean[] = [];
	const cleared: string[] = [];
	const chosen = {
		source: "op://Work",
		item: "1",
		title: "",
		user: "alice",
		hints: [],
		origin: "https://example.com",
		exact: true,
		password: { uri: "op://Work/1/password" },
		otp: async () => {
			given.reading?.();
			return new SecretValue("123456");
		},
	};
	const context: FillContext = {
		tab: fakeOf<BrowserTab>("BrowserTab", {
			id: 1,
			contents: {
				getURL: () => "https://example.com/login",
				isDestroyed: () => false,
			},
			mux: {
				guard: new DocumentGuard(() => 0, {
					url: () => "https://example.com/login",
					sites,
					origins: () => [],
					cookieHosts: async () => [],
					certificates: false,
				}),
				devhub: async (method: string, params: { text?: string }) => {
					if (method === "Input.insertText") typed.push(params.text ?? "");
					return ANSWERS[method] ?? {};
				},
			},
		}),
		workspaceId: aWorkspaceId("w1"),
		agentId: anAgentId("a1"),
		agentName: "a1",
		road: "cli",
		grants: () => ["fill_logins"],
		clearSite: async (site) => {
			cleared.push(site);
		},
		credentials: fakeOf<Credentials>("Credentials", {
			record: () => undefined,
			logins: async () => ({ candidates: [chosen], unread: [] }),
			otpFor: () => ({ chosen, warned: given.warned === true }),
			openOtp: (one: Parameters<Credentials["openOtp"]>[0]) =>
				opened.push(one.warned),
			value: async () => {
				given.reading?.();
				return new SecretValue("for-tests-only");
			},
			approve: async (request: FillRequest) => {
				asked.push(request);
				given.meanwhile?.();
				return { chosen, via: "dialog" };
			},
		}),
	};
	return { context, sites, typed, asked, opened, cleared };
}

describe("a page that goes elsewhere while a value is read", () => {
	it("is given neither the password nor the code", async () => {
		for (const otp of [false, true]) {
			const page = signIn({
				reading: () => {
					page.context.tab.mux.guard.hear(
						"Page.frameNavigated",
						{ frame: { id: "f", url: "https://example.org/" } },
						undefined,
					);
				},
			});
			await expect(fillLogin(page.context, { otp })).rejects.toThrow(
				/値を読むあいだにページが変わった/u,
			);
			expect(page.typed).toEqual([]);
		}
	});
});

describe("a fill in a site an Agent touched before", () => {
	it("is asked with why, and the Agent is told so; its code is covered by that answer", async () => {
		const page = signIn({ touched: true });
		const { message } = await fillLogin(page.context, { otp: false });
		expect(page.asked).toHaveLength(1);
		expect(page.asked[0]!.warning).toContain("スクリプトを実行したことがある");
		expect(message).toContain("マスターに確かめました");
		expect(page.opened).toEqual([true]);
		// The person may have the site cleared instead.
		expect(page.asked[0]!.clearing?.site).toBe("example.com");
		await page.asked[0]!.clearing?.run();
		expect(page.cleared).toEqual(["example.com"]);
		const clean = signIn();
		const answer = await fillLogin(clean.context, { otp: false });
		expect(clean.asked[0]!.warning).toBeUndefined();
		expect(clean.asked[0]!.clearing).toBeUndefined();
		expect(answer.message).not.toContain("マスターに確かめました");
		expect(clean.opened).toEqual([false]);
	});

	it("is asked for a code by itself where its login was approved without knowing", async () => {
		for (const [given, asks] of [
			[{}, false],
			[{ touched: true, warned: true }, false],
			[{ touched: true }, true],
		] as const) {
			const page = signIn(given);
			await fillLogin(page.context, { otp: true });
			expect(page.asked.map((one) => one.kind)).toEqual(asks ? ["code"] : []);
			expect(page.typed).toEqual(["123456"]);
			expect(page.context.tab.mux.guard.locked()).toBe(true);
		}
	});

	it("is not made when the site was touched while the person was asked without that being said", async () => {
		const page = signIn({
			meanwhile: () => {
				page.sites.keep(["example.com"], TOUCH);
			},
		});
		await expect(fillLogin(page.context, { otp: false })).rejects.toThrow(
			/もう一度 fill-login/u,
		);
		expect(page.typed).toEqual([]);
	});
});
