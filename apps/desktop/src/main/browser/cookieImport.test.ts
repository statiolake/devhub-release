/**
 * The import, end to end over its ports: the person's two choices, only
 * the chosen sites' chosen kinds decrypted and set — cookies into the
 * profile, saved passwords into DevHub's login entries — and one notice
 * saying, each kind apart, what came in, what did not and why, and what
 * Agents may do with it. A password DevHub has already is not offered when it
 * is the same, and replaced only when the person chose that.
 */

import { createCipheriv } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type CookieSiteRow,
	type ImportChoice,
	importOffer,
} from "../../model/cookieSites.js";
import {
	CHROMIUM_BROWSERS,
	type ChromiumProfile,
	type StoredCookie,
	type StoredLogin,
} from "./chromiumStore.js";
import { planLoginImport, saveImportedLogins } from "../secrets/loginImport.js";
import { LoginBook } from "../secrets/logins.js";
import { Refusal } from "../../model/refusal.js";
import { devhubRef, type DevhubRef } from "../../model/secretRef.js";
import { chromiumKey, LINUX_ITERATIONS } from "./cookieCrypto.js";
import {
	type CookieImportPorts,
	expirationSeconds,
	type ImportSheet,
	importFromBrowser,
	loginCandidates,
	setDetails,
} from "./cookieImport.js";
import { KeyUnavailable } from "./cookieKeys.js";
import type { Wording } from "../../model/notice.js";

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

function login(over: Partial<StoredLogin>): StoredLogin {
	return {
		signonRealm: "https://github.com/",
		originUrl: "https://github.com/login",
		username: "alice@example.test",
		encrypted: v10("pa55-github"),
		...over,
	};
}

const profile: ChromiumProfile = {
	browser: CHROMIUM_BROWSERS[0]!,
	directory: "Default",
	name: "仕事",
	cookies: "/store/Cookies",
	logins: [],
};

let state = "";
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), "devhub-import-test-"));
});
afterEach(() => {
	rmSync(state, { recursive: true, force: true });
});

/** DevHub's store, in memory: what was set where. */
interface MemoryStore {
	values: Map<string, string>;
	set(ref: DevhubRef, value: string): Promise<void>;
	get(ref: DevhubRef): Promise<string | undefined>;
	list(namespace?: string): Promise<readonly DevhubRef[]>;
}

function memoryStore(): MemoryStore {
	const values = new Map<string, string>();
	const refs = new Map<string, DevhubRef>();
	return {
		values,
		set: async (ref, value) => {
			values.set(ref.uri, value);
			refs.set(ref.uri, ref);
		},
		get: async (ref) => values.get(ref.uri),
		list: async (namespace) =>
			[...refs.values()].filter(
				(ref) => namespace === undefined || ref.namespace === namespace,
			),
	};
}

function ports(
	cookies: readonly StoredCookie[],
	/** What is chosen: a list is each kind those sites have, and nothing replaced. */
	answer: (
		rows: readonly CookieSiteRow[],
	) => readonly string[] | Partial<ImportChoice> | undefined,
	more: Partial<CookieImportPorts> = {},
	stores: Readonly<Record<string, readonly StoredLogin[]>> = {},
	/** DevHub's logins as an earlier import left them. */
	kept?: { readonly book: LoginBook; readonly store: MemoryStore },
): {
	ports: CookieImportPorts;
	set: Electron.CookiesSetDetails[];
	said: Wording[];
	offered: (readonly CookieSiteRow[])[];
	/** What was said of the key as the profile was chosen. */
	keyNotes: string[];
	book: LoginBook;
	store: MemoryStore;
} {
	const set: Electron.CookiesSetDetails[] = [];
	const said: Wording[] = [];
	const offered: (readonly CookieSiteRow[])[] = [];
	const keyNotes: string[] = [];
	const book = kept?.book ?? new LoginBook(join(state, "logins.json"));
	const store = kept?.store ?? memoryStore();
	const files = Object.keys(stores);
	return {
		set,
		said,
		offered,
		keyNotes,
		book,
		store,
		ports: {
			platform: "linux",
			profiles: async () => ({
				profiles: [{ ...profile, logins: files }],
				unread: [],
			}),
			chooseProfile: async (profiles, keyNote) => {
				keyNotes.push(keyNote);
				return profiles[0];
			},
			readStore: async () => ({ metaVersion: 23, cookies }),
			readLogins: async (file) => stores[file] ?? [],
			chooseSites: async ({ sites: rows }) => {
				offered.push(rows);
				const chosen = answer(rows);
				if (chosen === undefined) return undefined;
				if (!Array.isArray(chosen))
					return { cookies: [], passwords: [], replace: [], ...chosen };
				const offer = importOffer(rows);
				const has = (kind: "cookies" | "passwords") =>
					offer[kind].filter((site) => chosen.includes(site));
				return {
					cookies: has("cookies"),
					passwords: has("passwords"),
					replace: [],
				};
			},
			keys: async () => ({ keys: { v10: [peanuts], v11: [] } }),
			setCookie: async (details) => {
				set.push(details);
			},
			flush: async () => undefined,
			planLogins: (namespace, logins, passwordOf) =>
				planLoginImport(book, store, namespace, logins, passwordOf),
			saveLogins: (namespace, logins, hint) =>
				saveImportedLogins(book, store, namespace, logins, hint),
			credentialSources: () => ["devhub://web"],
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
		await importFromBrowser(p);
		expect(offered[0]).toEqual([
			{ site: "example.com", cookies: 1, passwords: 0 },
			{ site: "github.com", cookies: 1, passwords: 0 },
			{ site: "google.com", cookies: 1, passwords: 0, sensitive: "identity" },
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
			"Google Chrome（仕事） から Cookie 2 件（2 サイト）を取り込みました。",
		);
		expect(said[0]!.detail).toContain("Full Session");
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
		await importFromBrowser(p);
		expect(set.map((details) => details.name)).toEqual(["kept"]);
		expect(said[0]!.detail).toMatch(
			/Cookie のうち期限切れの 1 件と.*Partitioned.*1 件は取り込んでいません/u,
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
		await importFromBrowser(p);
		expect(said[0]!.level).toBe("error");
		expect(said[0]!.summary).toContain("一部は取り込めませんでした");
		expect(said[0]!.detail).toContain("Cookie 1 件は復号できませんでした");
		expect(said[0]!.detail).toContain(
			"secret-tool がインストールされていません",
		);
	});

	it("does nothing when the person cancels either question", async () => {
		const cancelled = ports([cookie({})], () => undefined);
		await importFromBrowser(cancelled.ports);
		expect(cancelled.set).toEqual([]);
		expect(cancelled.said).toEqual([]);
		const noProfile = ports(
			[cookie({})],
			(rows) => rows.map((row) => row.site),
			{
				chooseProfile: async () => undefined,
			},
		);
		await importFromBrowser(noProfile.ports);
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
		await importFromBrowser(refused.ports);
		expect(refused.set).toEqual([]);
		expect(refused.said[0]).toEqual({
			summary: "Google Chrome（仕事） の Cookie を取り込めませんでした。",
			detail: "キーチェーンの「Chrome Safe Storage」を読めませんでした。",
		});
		const none = ports([], () => undefined, {
			profiles: async () => ({ profiles: [], unread: [] }),
		});
		await importFromBrowser(none.ports);
		expect(none.said[0]!.summary).toContain(
			"プロファイルが見つかりませんでした",
		);
	});

	it("says which browser's profiles did not read, beside the other's or alone", async () => {
		const unread = [
			{ browser: profile.browser, failure: new Error("not JSON") },
		];
		const beside = ports([], () => undefined, {
			profiles: async () => ({ profiles: [profile], unread }),
		});
		await importFromBrowser(beside.ports);
		expect(beside.keyNotes[0]).toContain("not JSON");
		const alone = ports([], () => undefined, {
			profiles: async () => ({ profiles: [], unread }),
		});
		await importFromBrowser(alone.ports);
		expect(alone.said[0]!.summary).not.toContain("見つかりません");
	});
});

describe("saved passwords", () => {
	const both = {
		"/store/Login Data": [
			login({}),
			login({
				signonRealm: "https://console.example.test/",
				username: "admin",
				encrypted: v10("pa55-admin"),
			}),
			// The same origin and id in the account's store: once.
			login({ encrypted: v10("other") }),
			login({ signonRealm: "android://hash@com.example.app/" }),
			login({ signonRealm: "https://nouser.example.test/", username: "" }),
			login({
				signonRealm: "https://federated.example.test/",
				encrypted: new Uint8Array(),
			}),
			login({ signonRealm: "https://accounts.google.com/" }),
		],
		"/store/Login Data For Account": [login({ encrypted: v10("other") })],
	};

	it("become DevHub login entries in devhub://web, for the chosen sites only, said without a value", async () => {
		const run = ports(
			[cookie({})],
			(rows) =>
				rows
					.filter((row) => row.sensitive === undefined)
					.map((row) => row.site),
			{},
			both,
		);
		await importFromBrowser(run.ports);
		expect(run.offered[0]).toEqual([
			{ site: "example.test", cookies: 0, passwords: 1 },
			{ site: "github.com", cookies: 1, passwords: 1 },
			{ site: "google.com", cookies: 0, passwords: 1, sensitive: "identity" },
		]);
		expect(run.book.list()).toEqual([
			{
				ref: devhubRef("web", "github.com-1"),
				origins: ["https://github.com"],
				user: "alice@example.test",
				hints: ["imported from Google Chrome（仕事）"],
			},
			{
				ref: devhubRef("web", "example.test-1"),
				origins: ["https://console.example.test"],
				user: "admin",
				hints: ["imported from Google Chrome（仕事）"],
			},
		]);
		// The profile's own store wins over the account's for the same login.
		expect(Object.fromEntries(run.store.values)).toEqual({
			"devhub://web/github.com-1": "pa55-github",
			"devhub://web/example.test-1": "pa55-admin",
		});
		const notice = run.said[0]!;
		expect(notice.level).toBe("info");
		expect(notice.summary).toBe(
			"Google Chrome（仕事） から Cookie 1 件（1 サイト）とパスワード 2 件（2 サイト）を取り込みました。",
		);
		expect(notice.detail).toContain(
			"パスワードは devhub://web に保存しました（新しく 2 件、置き換え 0 件）",
		);
		expect(notice.detail).toContain(
			"アプリ用やフェデレーションなど Web のオリジンのない 1 件、ユーザー ID のない 1 件、パスワードの保存されていない 1 件は取り込んでいません",
		);
		expect(notice.detail).not.toContain("[credentials] sources");
		const said = JSON.stringify(run.said);
		for (const value of ["pa55", "other", "s3cret"])
			expect(said).not.toContain(value);
	});

	it("count one saved empty as not saved, and the others come in", async () => {
		const run = ports(
			[],
			(rows) => rows.map((row) => row.site),
			{},
			{
				"/store/Login Data": [
					login({ encrypted: v10("") }),
					login({ username: "bob", encrypted: v10("pa55-bob") }),
				],
			},
		);
		await importFromBrowser(run.ports);
		expect([...run.store.values.values()]).toEqual(["pa55-bob"]);
		expect(run.said[0]!.technical).toContain("パスワードが空です");
	});

	it("come in alone when only passwords are chosen, the cookies untouched and unsaid", async () => {
		const run = ports(
			[cookie({})],
			() => ({ cookies: [], passwords: ["github.com"] }),
			{},
			both,
		);
		await importFromBrowser(run.ports);
		expect(run.set).toEqual([]);
		expect(run.book.list().map((record) => record.ref.uri)).toEqual([
			"devhub://web/github.com-1",
		]);
		const notice = run.said[0]!;
		expect(notice.summary).toBe(
			"Google Chrome（仕事） からパスワード 1 件（1 サイト）を取り込みました。",
		);
		expect(notice.detail).not.toContain("Full Session");
		expect(notice.detail).not.toContain("Cookie");
	});

	it("are left alone when only cookies are chosen, and not said", async () => {
		const run = ports(
			[cookie({})],
			() => ({ cookies: ["github.com"], passwords: [] }),
			{},
			both,
		);
		await importFromBrowser(run.ports);
		expect(run.set.map((details) => details.name)).toEqual(["user_session"]);
		expect(run.book.list()).toEqual([]);
		expect([...run.store.values.keys()]).toEqual([]);
		const notice = run.said[0]!;
		expect(notice.summary).toBe(
			"Google Chrome（仕事） から Cookie 1 件（1 サイト）を取り込みました。",
		);
		expect(notice.detail).not.toContain("パスワード");
	});

	it("bring in nothing, and ask for no key, when no kind of any site is chosen", async () => {
		let asked = false;
		const run = ports(
			[cookie({})],
			() => ({ cookies: [], passwords: [] }),
			{
				keys: async () => {
					asked = true;
					return { keys: { v10: [peanuts], v11: [] } };
				},
			},
			both,
		);
		await importFromBrowser(run.ports);
		expect(asked).toBe(false);
		expect(run.set).toEqual([]);
		expect(run.said).toEqual([]);
	});

	/** The first import of `both`, and another of `logins` after it. */
	async function importedAgain(
		logins: readonly StoredLogin[],
		answer: Parameters<typeof ports>[1],
		more: Partial<CookieImportPorts> = {},
	) {
		const first = ports([], (rows) => rows.map((row) => row.site), {}, both);
		await importFromBrowser(first.ports);
		first.book.edit("devhub://web/github.com-1", {
			hints: ["imported from Google Chrome（仕事）", "admin test user"],
		});
		const again = ports(
			[],
			answer,
			more,
			{ "/store/Login Data": logins },
			first,
		);
		await importFromBrowser(again.ports);
		return again;
	}
	const changed = login({ encrypted: v10("changed") });
	const GITHUB = "devhub://web/github.com-1";

	it("replace DevHub's only where the person chose it, never doubling it, and keep the person's hints", async () => {
		const again = await importedAgain([changed], () => ({
			replace: [GITHUB],
		}));
		expect(again.offered[0]).toEqual([
			{
				site: "github.com",
				cookies: 0,
				passwords: 1,
				replaces: {
					ref: GITHUB,
					host: "github.com",
					user: "alice@example.test",
				},
			},
		]);
		expect(again.book.list()).toHaveLength(3);
		expect(again.book.find(GITHUB)?.hints).toEqual([
			"imported from Google Chrome（仕事）",
			"admin test user",
		]);
		expect(again.store.values.get(GITHUB)).toBe("changed");
		expect(again.said[0]!.detail).toContain("新しく 0 件、置き換え 1 件");
		expect(again.said[0]!.detail).toContain(
			"置き換えたもの: alice@example.test（github.com）",
		);
		for (const value of ["pa55", "changed"])
			expect(JSON.stringify([again.said, again.offered])).not.toContain(value);
	});

	it("leave DevHub's where the person did not, though its site was chosen, and say which", async () => {
		const again = await importedAgain(
			[
				changed,
				login({ username: "carol", encrypted: v10("pa55-carol") }),
				login({
					signonRealm: "https://console.example.test/",
					username: "admin",
					encrypted: v10("pa55-admin"),
				}),
			],
			() => ({ passwords: ["github.com"] }),
		);
		expect(again.store.values.get(GITHUB)).toBe("pa55-github");
		expect(again.store.values.get("devhub://web/github.com-2")).toBe(
			"pa55-carol",
		);
		const { detail } = again.said[0]!;
		expect(detail).toContain("新しく 1 件、置き換え 0 件");
		expect(detail).toContain(
			"そのまま残したもの: alice@example.test（github.com）",
		);
		expect(detail).toContain("1 件は、DevHub にあるものと同じです");
	});

	it("are not asked about at all when they are the same, and nothing else is there to bring in", async () => {
		const again = await importedAgain([login({})], () => undefined);
		expect(again.offered).toEqual([]);
		expect(again.said).toEqual([
			{
				level: "info",
				summary: "Google Chrome（仕事） に新しく取り込むものはありません。",
				detail:
					"保存されたパスワードのうち 1 件は、DevHub にあるものと同じです。",
			},
		]);
	});

	it("ask for the key before the sheet only to compare, once, and stop there when it is refused", async () => {
		let asked = 0;
		let atTheSheet = 0;
		const keys = async () => {
			asked += 1;
			return { keys: { v10: [peanuts], v11: [] } };
		};
		const again = await importedAgain(
			[changed],
			() => {
				atTheSheet = asked;
				return { replace: [GITHUB] };
			},
			{ keys },
		);
		expect([atTheSheet, asked]).toEqual([1, 1]);
		// Said as the profile was chosen, before macOS or the keyring asks.
		expect(again.keyNotes[0]).toContain("Safe Storage」");

		const refused = await importedAgain([changed], () => undefined, {
			keys: async () => {
				throw new KeyUnavailable("鍵を読めませんでした。");
			},
		});
		expect(refused.offered).toEqual([]);
		expect(refused.said[0]).toMatchObject({
			detail: "鍵を読めませんでした。",
		});
	});

	describe("while DevHub's own logins cannot be read", () => {
		const UNREAD = "{ not json";
		function unreadable(): LoginBook {
			const path = join(state, "unreadable.json");
			writeFileSync(path, UNREAD);
			return new LoginBook(path);
		}
		const all = (rows: readonly CookieSiteRow[]) => rows.map((row) => row.site);

		it("stay out, said on the sheet and after it with what to do, and the cookies come in", async () => {
			const kept = { book: unreadable(), store: memoryStore() };
			const sheets: ImportSheet[] = [];
			let keys = 0;
			let keysAtTheSheet = 0;
			const run = ports(
				[cookie({})],
				all,
				{
					chooseSites: async (sheet) => {
						sheets.push(sheet);
						keysAtTheSheet = keys;
						return { cookies: ["github.com"], passwords: [], replace: [] };
					},
					keys: async () => {
						keys += 1;
						return { keys: { v10: [peanuts], v11: [] } };
					},
				},
				both,
				kept,
			);
			await importFromBrowser(run.ports);
			expect(sheets).toHaveLength(1);
			expect(sheets[0]!.sites).toEqual([
				{ site: "github.com", cookies: 1, passwords: 0 },
			]);
			expect(sheets[0]!.keptOut?.count).toBe(3);
			expect(sheets[0]!.keptOut?.reason.shown).toContain(
				"このファイルを直してください",
			);
			// Nothing to compare: no key is asked for before the sheet.
			expect([keysAtTheSheet, keys]).toEqual([0, 1]);
			expect(run.set).toHaveLength(1);
			expect(run.said).toHaveLength(1);
			expect(run.said[0]!.level).toBe("error");
			expect(run.said[0]!.summary).toContain(
				"Cookie 1 件（1 サイト）を取り込みました",
			);
			expect(run.said[0]!.detail).toContain(
				"保存されたパスワード 3 件は取り込んでいません。",
			);
			expect(run.said[0]!.detail).toContain("このファイルを直してください");
			// What could not be read is as it was.
			expect(readFileSync(kept.book.path, "utf8")).toBe(UNREAD);
			expect(kept.store.values.size).toBe(0);
		});

		it("end the import where there is nothing else to bring in, with why", async () => {
			const run = ports([], all, {}, both, {
				book: unreadable(),
				store: memoryStore(),
			});
			await importFromBrowser(run.ports);
			expect(run.offered).toEqual([]);
			expect(run.said).toHaveLength(1);
			expect(run.said[0]).toMatchObject({
				summary: "Google Chrome（仕事） の パスワードを取り込めませんでした。",
			});
			expect(run.said[0]!.detail).toContain("このファイルを直してください");
		});

		it("are not spoken of where the browser has none", async () => {
			const run = ports(
				[cookie({})],
				all,
				{},
				{},
				{
					book: unreadable(),
					store: memoryStore(),
				},
			);
			await importFromBrowser(run.ports);
			expect(run.said).toHaveLength(1);
			expect(run.said[0]!.level).toBe("info");
			expect(run.said[0]!.detail).not.toContain("パスワード");
		});
	});

	it("that could not be saved are said apart from the cookies that are in", async () => {
		const refuses = {
			saveLogins: async () => {
				throw new Refusal("保存先を読めませんでした。");
			},
		};
		const run = ports(
			[cookie({})],
			(rows) => rows.map((row) => row.site),
			refuses,
			both,
		);
		await importFromBrowser(run.ports);
		expect(run.set).toHaveLength(1);
		expect(run.said).toHaveLength(1);
		expect(run.said[0]!.level).toBe("error");
		expect(run.said[0]!.summary).toContain(
			"Cookie 1 件（1 サイト）を取り込みました",
		);
		expect(run.said[0]!.detail).toContain(
			"件は取り込んでいません。保存先を読めませんでした。",
		);

		// Chosen alone, that is how the import ended.
		const alone = ports(
			[],
			(rows) => rows.map((row) => row.site),
			refuses,
			both,
		);
		await importFromBrowser(alone.ports);
		expect(alone.said).toEqual([
			{
				summary: "Google Chrome（仕事） の パスワードを取り込めませんでした。",
				detail: "保存先を読めませんでした。",
			},
		]);
	});

	it("say the line to add when devhub://web is not a credentials source", async () => {
		const run = ports(
			[],
			(rows) => rows.map((row) => row.site),
			{ credentialSources: () => ["op://Private"] },
			{ "/store/Login Data": [login({})] },
		);
		await importFromBrowser(run.ports);
		expect(run.said[0]!.detail).toContain(
			'settings.toml の [credentials] sources に "devhub://web" を加えてください',
		);
	});

	it("say a password that could not be decrypted, and import the rest", async () => {
		const run = ports(
			[],
			(rows) => rows.map((row) => row.site),
			{},
			{
				"/store/Login Data": [
					login({}),
					login({
						signonRealm: "https://bad.example.test/",
						encrypted: Buffer.from("v20xxxxxxxxxxxxxxxx"),
					}),
				],
			},
		);
		await importFromBrowser(run.ports);
		expect(run.book.list().map((record) => record.ref.uri)).toEqual([
			"devhub://web/github.com-1",
		]);
		expect(run.said[0]!.level).toBe("error");
		expect(run.said[0]!.detail).toContain(
			"パスワード 1 件は復号できませんでした（うち 1 件は対応していない暗号化形式）",
		);
	});
});

describe("which saved passwords can be entries", () => {
	it("are web origins with a user id and a password, each once", () => {
		const { candidates, leftOut } = loginCandidates([
			[
				login({ signonRealm: "https://App.Example.test:8443/" }),
				login({ signonRealm: "http://plain.example.test/realm" }),
				login({ signonRealm: "federation://example.test/idp.example.test" }),
			],
			[login({ signonRealm: "https://app.example.test:8443/" })],
		]);
		expect(candidates.map((one) => [one.origin, one.site, one.user])).toEqual([
			["https://app.example.test:8443", "example.test", "alice@example.test"],
			["http://plain.example.test", "example.test", "alice@example.test"],
		]);
		expect(leftOut).toEqual({ notWeb: 1, noUser: 0, noPassword: 0 });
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
