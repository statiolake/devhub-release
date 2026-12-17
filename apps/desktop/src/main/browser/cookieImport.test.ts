/**
 * The import, end to end over its ports: the person's two choices, only
 * the chosen sites decrypted and set, and one notice saying what came in,
 * what did not and why — and what Agents at Full may do with it.
 */

import { createCipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CookieSiteRow } from "../../model/cookieSites.js";
import {
	CHROMIUM_BROWSERS,
	type ChromiumProfile,
	type StoredCookie,
} from "./chromiumStore.js";
import { chromiumKey, LINUX_ITERATIONS } from "./cookieCrypto.js";
import {
	type CookieImportPorts,
	expirationSeconds,
	type ImportNotice,
	importBrowserCookies,
	setDetails,
} from "./cookieImport.js";
import { KeyUnavailable } from "./cookieKeys.js";

const peanuts = chromiumKey("peanuts", LINUX_ITERATIONS);
const NOW = 1_800_000_000;
/** Unix seconds as Chromium stores them: microseconds since 1601. */
const chromiumTime = (seconds: number) =>
	(BigInt(seconds) + 11_644_473_600n) * 1_000_000n;

function v10(value: string): Uint8Array {
	const cipher = createCipheriv("aes-128-cbc", peanuts, Buffer.alloc(16, " "));
	return Buffer.concat([
		Buffer.from("v10"),
		cipher.update(value, "utf8"),
		cipher.final(),
	]);
}

function cookie(over: Partial<StoredCookie>): StoredCookie {
	return {
		hostKey: ".github.com",
		name: "user_session",
		value: "",
		encrypted: v10("s3cret"),
		path: "/",
		expiresUtc: chromiumTime(NOW + 3600),
		persistent: true,
		secure: true,
		httpOnly: true,
		sameSite: 1,
		partitioned: false,
		...over,
	};
}

const profile: ChromiumProfile = {
	browser: CHROMIUM_BROWSERS[0]!,
	directory: "Default",
	name: "仕事",
	cookies: "/store/Cookies",
};

function ports(
	cookies: readonly StoredCookie[],
	answer: (rows: readonly CookieSiteRow[]) => readonly string[] | undefined,
	more: Partial<CookieImportPorts> = {},
): {
	ports: CookieImportPorts;
	set: Electron.CookiesSetDetails[];
	said: ImportNotice[];
	offered: (readonly CookieSiteRow[])[];
} {
	const set: Electron.CookiesSetDetails[] = [];
	const said: ImportNotice[] = [];
	const offered: (readonly CookieSiteRow[])[] = [];
	return {
		set,
		said,
		offered,
		ports: {
			platform: "linux",
			profiles: async () => [profile],
			chooseProfile: async (profiles) => profiles[0],
			readStore: async () => ({ metaVersion: 23, cookies }),
			chooseSites: async (_source, rows) => {
				offered.push(rows);
				return answer(rows);
			},
			keys: async () => ({ keys: { v10: [peanuts], v11: [] } }),
			setCookie: async (details) => {
				set.push(details);
			},
			flush: async () => undefined,
			nowSeconds: () => NOW,
			say: (notice) => {
				said.push(notice);
			},
			...more,
		},
	};
}

describe("an import", () => {
	it("sets only the chosen sites' cookies, decrypted, and says so with the Full note", async () => {
		const {
			ports: p,
			set,
			said,
			offered,
		} = ports(
			[
				cookie({}),
				cookie({ hostKey: "mail.google.com", name: "SID" }),
				cookie({
					hostKey: "example.com",
					name: "plain",
					value: "v",
					encrypted: new Uint8Array(),
				}),
			],
			(rows) =>
				rows
					.filter((row) => row.sensitive === undefined)
					.map((row) => row.site),
		);
		await importBrowserCookies(p);
		expect(offered[0]).toEqual([
			{ site: "example.com", cookies: 1 },
			{ site: "github.com", cookies: 1 },
			{ site: "google.com", cookies: 1, sensitive: "identity" },
		]);
		expect(
			set.map((details) => [details.url, details.name, details.value]),
		).toEqual([
			["https://github.com/", "user_session", "s3cret"],
			["https://example.com/", "plain", "v"],
		]);
		expect(said).toHaveLength(1);
		expect(said[0]!.level).toBe("info");
		expect(said[0]!.summary).toBe(
			"Google Chrome（仕事） から 2 サイトの Cookie 2 件を取り込みました。",
		);
		expect(said[0]!.detail).toContain("Full");
		// No value anywhere in what is said.
		expect(JSON.stringify(said)).not.toContain("s3cret");
	});

	it("skips expired and partitioned cookies and says how many", async () => {
		const {
			ports: p,
			set,
			said,
		} = ports(
			[
				cookie({ expiresUtc: chromiumTime(NOW - 1) }),
				cookie({ name: "chips", partitioned: true }),
				cookie({ name: "kept" }),
			],
			(rows) => rows.map((row) => row.site),
		);
		await importBrowserCookies(p);
		expect(set.map((details) => details.name)).toEqual(["kept"]);
		expect(said[0]!.detail).toMatch(
			/期限切れの 1 件と.*Partitioned.*1 件は取り込んでいません/u,
		);
	});

	it("says what could not be decrypted, and why the keyring gave no key", async () => {
		const cipher = createCipheriv(
			"aes-128-cbc",
			chromiumKey("x", 1),
			Buffer.alloc(16, " "),
		);
		const v11 = Buffer.concat([
			Buffer.from("v11"),
			cipher.update("abc"),
			cipher.final(),
		]);
		const { ports: p, said } = ports(
			[cookie({}), cookie({ name: "v11", encrypted: v11 })],
			(rows) => rows.map((row) => row.site),
			{
				keys: async () => ({
					keys: { v10: [peanuts], v11: [chromiumKey("", 1)] },
					keyringProblem: "secret-tool がインストールされていません。",
				}),
			},
		);
		await importBrowserCookies(p);
		expect(said[0]!.level).toBe("error");
		expect(said[0]!.summary).toContain("一部は取り込めませんでした");
		expect(said[0]!.detail).toContain("1 件は復号できませんでした");
		expect(said[0]!.detail).toContain(
			"secret-tool がインストールされていません",
		);
	});

	it("does nothing when the person cancels either question", async () => {
		const cancelled = ports([cookie({})], () => undefined);
		await importBrowserCookies(cancelled.ports);
		expect(cancelled.set).toEqual([]);
		expect(cancelled.said).toEqual([]);
		const noProfile = ports(
			[cookie({})],
			(rows) => rows.map((row) => row.site),
			{
				chooseProfile: async () => undefined,
			},
		);
		await importBrowserCookies(noProfile.ports);
		expect(noProfile.offered).toEqual([]);
	});

	it("says a key it could not have, and a browser that is not here", async () => {
		const refused = ports([cookie({})], (rows) => rows.map((row) => row.site), {
			keys: async () => {
				throw new KeyUnavailable(
					"キーチェーンの「Chrome Safe Storage」を読めませんでした。",
				);
			},
		});
		await importBrowserCookies(refused.ports);
		expect(refused.set).toEqual([]);
		expect(refused.said[0]).toEqual({
			level: "error",
			summary: "Google Chrome（仕事） の Cookie を取り込めませんでした。",
			detail: "キーチェーンの「Chrome Safe Storage」を読めませんでした。",
		});
		const none = ports([], () => undefined, { profiles: async () => [] });
		await importBrowserCookies(none.ports);
		expect(none.said[0]!.summary).toContain(
			"プロファイルが見つかりませんでした",
		);
	});
});

describe("a cookie as Electron sets it", () => {
	it("keeps a domain cookie's domain and leaves a host-only one host-only", () => {
		expect(setDetails(cookie({}), "v", 10)).toEqual({
			url: "https://github.com/",
			name: "user_session",
			value: "v",
			path: "/",
			secure: true,
			httpOnly: true,
			sameSite: "lax",
			domain: ".github.com",
			expirationDate: 10,
		});
		const hostOnly = setDetails(
			cookie({
				hostKey: "app.example.com",
				name: "__Host-id",
				secure: true,
				sameSite: -1,
				path: "/x",
			}),
			"v",
			undefined,
		);
		expect(hostOnly.domain).toBeUndefined();
		expect(hostOnly.expirationDate).toBeUndefined();
		expect(hostOnly.url).toBe("https://app.example.com/x");
		expect(hostOnly.sameSite).toBe("unspecified");
	});

	it("reads Chromium's 1601 microseconds as Unix seconds, and a session cookie as none", () => {
		expect(expirationSeconds(cookie({ expiresUtc: chromiumTime(NOW) }))).toBe(
			NOW,
		);
		expect(expirationSeconds(cookie({ persistent: false }))).toBeUndefined();
		expect(expirationSeconds(cookie({ expiresUtc: 0n }))).toBeUndefined();
	});
});
