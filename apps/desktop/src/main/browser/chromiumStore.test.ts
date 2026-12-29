/**
 * Chrome's and Edge's profiles found from their `Local State`, and a
 * cookie store read through a copy that is gone when the read is done.
 */

import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	browserDirectory,
	CHROMIUM_BROWSERS,
	chromiumProfiles,
	type OpenDatabase,
	profilesOfLocalState,
	readCookieStore,
	readLoginStore,
} from "./chromiumStore.js";

let home = "";
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "devhub-chromium-test-"));
});
afterEach(() => {
	rmSync(home, { recursive: true, force: true });
});

const [chrome, edge] = CHROMIUM_BROWSERS as [
	(typeof CHROMIUM_BROWSERS)[number],
	(typeof CHROMIUM_BROWSERS)[number],
];

describe("where the browsers keep their profiles", () => {
	it("is under Application Support on macOS and the config home on Linux", () => {
		expect(browserDirectory(chrome, "darwin", "/h", {})).toBe(
			"/h/Library/Application Support/Google/Chrome",
		);
		expect(browserDirectory(edge, "linux", "/h", {})).toBe(
			"/h/.config/microsoft-edge",
		);
		expect(
			browserDirectory(chrome, "linux", "/h", { XDG_CONFIG_HOME: "/x" }),
		).toBe("/x/google-chrome");
	});
});

describe("the profiles", () => {
	it("are Local State's, named as the browser names them", () => {
		expect(
			profilesOfLocalState(
				JSON.stringify({
					profile: {
						info_cache: {
							"Profile 1": { name: "仕事", user_name: "someone@example.com" },
							Default: { name: "" },
						},
					},
				}),
				"Local State",
			),
		).toEqual([
			{ directory: "Default", name: "Default" },
			{
				directory: "Profile 1",
				name: "仕事",
				account: "someone@example.com",
			},
		]);
	});

	it("say a Local State that cannot be read as one", () => {
		expect(() => profilesOfLocalState("{", "Local State")).toThrow(
			/JSON として読めません/u,
		);
		expect(() => profilesOfLocalState("{}", "Local State")).toThrow(
			/profile\.info_cache/u,
		);
	});

	it("are those with a cookie store or a password store, of the browsers that are here", async () => {
		const root = join(home, ".config", "google-chrome");
		mkdirSync(join(root, "Default", "Network"), { recursive: true });
		mkdirSync(join(root, "Profile 2"), { recursive: true });
		mkdirSync(join(root, "Profile 3"), { recursive: true });
		writeFileSync(
			join(root, "Local State"),
			JSON.stringify({
				profile: {
					info_cache: {
						Default: { name: "Person 1" },
						"Profile 2": { name: "Empty" },
						"Profile 3": { name: "Passwords only" },
					},
				},
			}),
		);
		writeFileSync(join(root, "Default", "Network", "Cookies"), "");
		writeFileSync(join(root, "Default", "Login Data For Account"), "");
		writeFileSync(join(root, "Default", "Login Data"), "");
		writeFileSync(join(root, "Profile 3", "Login Data"), "");
		const edge = join(home, ".config/microsoft-edge");
		mkdirSync(edge, { recursive: true });
		writeFileSync(join(edge, "Local State"), "{");
		const { profiles, unread } = await chromiumProfiles("linux", home, {});
		expect(unread.map(({ browser }) => browser.id)).toEqual(["edge"]);
		expect(
			profiles.map((profile) => [
				profile.browser.id,
				profile.name,
				profile.cookies,
				profile.logins,
			]),
		).toEqual([
			[
				"chrome",
				"Person 1",
				join(root, "Default", "Network", "Cookies"),
				[
					join(root, "Default", "Login Data"),
					join(root, "Default", "Login Data For Account"),
				],
			],
			[
				"chrome",
				"Passwords only",
				undefined,
				[join(root, "Profile 3", "Login Data")],
			],
		]);
	});
});

describe("reading a store", () => {
	it("reads a copy and deletes it, whether the read worked or not", async () => {
		const store = join(home, "Cookies");
		writeFileSync(store, "the store");
		writeFileSync(`${store}-journal`, "its journal");
		const before = new Set(readdirSync(tmpdir()));
		const copies: string[] = [];
		const fake =
			(
				rows: Record<string, readonly Record<string, unknown>[]>,
			): OpenDatabase =>
			(path) => {
				copies.push(path);
				expect(readdirSync(join(path, ".."))).toEqual(
					expect.arrayContaining(["Cookies", "Cookies-journal"]),
				);
				return {
					prepare: (sql) => ({
						setReadBigInts: () => undefined,
						all: () => {
							const key = Object.keys(rows).find((start) =>
								sql.startsWith(start),
							);
							if (key === undefined) throw new Error(`no such table: ${sql}`);
							return rows[key] ?? [];
						},
					}),
					close: () => undefined,
				};
			};
		const read = await readCookieStore(
			store,
			fake({
				"SELECT value FROM meta": [{ value: "24" }],
				PRAGMA: [
					"host_key",
					"name",
					"value",
					"encrypted_value",
					"path",
					"expires_utc",
					"is_secure",
					"is_httponly",
					"is_persistent",
					"samesite",
					"top_frame_site_key",
				].map((name) => ({ name })),
				"SELECT host_key": [
					{
						host_key: ".example.com",
						name: "sid",
						value: "",
						encrypted_value: new Uint8Array([1, 2, 3]),
						path: "/",
						expires_utc: 13_400_000_000_000_000n,
						secure: 1n,
						http_only: 1n,
						persistent: 1n,
						same_site: -1n,
						partition_key: "",
					},
				],
			}),
		);
		expect(read.metaVersion).toBe(24);
		expect(read.cookies).toEqual([
			{
				hostKey: ".example.com",
				name: "sid",
				value: "",
				encrypted: new Uint8Array([1, 2, 3]),
				path: "/",
				expiresUtc: 13_400_000_000_000_000n,
				persistent: true,
				secure: true,
				httpOnly: true,
				sameSite: -1,
				partitioned: false,
			},
		]);
		// An unknown shape is said, and its copy is gone too.
		await expect(
			readCookieStore(
				store,
				fake({
					"SELECT value FROM meta": [{ value: "24" }],
					PRAGMA: [{ name: "host_key" }],
				}),
			),
		).rejects.toThrow(/形式が想定と違います/u);
		expect(copies).toHaveLength(2);
		const left = readdirSync(tmpdir()).filter(
			(name) => !before.has(name) && name.startsWith("devhub-browser-store-"),
		);
		expect(left).toEqual([]);
	});

	it("reads Chromium's schema with node:sqlite", async () => {
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
		const store = join(home, "Cookies");
		const database = new DatabaseSync(store);
		database.exec(`
			CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
			INSERT INTO meta VALUES ('version', '23');
			CREATE TABLE cookies(creation_utc INTEGER, host_key TEXT, top_frame_site_key TEXT,
				name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER,
				is_secure INTEGER, is_httponly INTEGER, last_access_utc INTEGER,
				has_expires INTEGER, is_persistent INTEGER, priority INTEGER, samesite INTEGER);
			INSERT INTO cookies VALUES (0, 'example.com', '', 'plain', 'v', x'', '/a',
				13400000000000000, 0, 0, 0, 1, 1, 1, 1);
			INSERT INTO cookies VALUES (0, '.chips.com', 'https://top.com', 'p', '', x'763130', '/',
				0, 1, 0, 0, 0, 0, 1, 0);
		`);
		database.close();
		const read = await readCookieStore(store);
		expect(read.metaVersion).toBe(23);
		expect(
			read.cookies.map((cookie) => [
				cookie.hostKey,
				cookie.value,
				cookie.expiresUtc,
				cookie.sameSite,
				cookie.partitioned,
				cookie.persistent,
			]),
		).toEqual([
			["example.com", "v", 13_400_000_000_000_000n, 1, false, true],
			[".chips.com", "", 0n, 0, true, false],
		]);
	});
});

describe("reading a password store", () => {
	it("reads Chromium's logins table with node:sqlite, without the never-save entries, through a copy that is gone", async () => {
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
		const store = join(home, "Login Data");
		const database = new DatabaseSync(store);
		database.exec(`
			CREATE TABLE logins (origin_url VARCHAR NOT NULL, action_url VARCHAR,
				username_element VARCHAR, username_value VARCHAR, password_element VARCHAR,
				password_value BLOB, submit_element VARCHAR, signon_realm VARCHAR NOT NULL,
				date_created INTEGER NOT NULL, blacklisted_by_user INTEGER NOT NULL,
				scheme INTEGER NOT NULL);
			INSERT INTO logins VALUES ('https://example.test/login', '', 'u', 'alice', 'p',
				x'7631300102', '', 'https://example.test/', 0, 0, 0);
			INSERT INTO logins VALUES ('https://never.example.test/', '', '', '', '',
				x'', '', 'https://never.example.test/', 0, 1, 0);
		`);
		database.close();
		const before = new Set(readdirSync(tmpdir()));
		const read = await readLoginStore(store);
		expect(read).toEqual([
			{
				signonRealm: "https://example.test/",
				originUrl: "https://example.test/login",
				username: "alice",
				encrypted: new Uint8Array([0x76, 0x31, 0x30, 0x01, 0x02]),
			},
		]);
		const left = readdirSync(tmpdir()).filter(
			(name) => !before.has(name) && name.startsWith("devhub-browser-store-"),
		);
		expect(left).toEqual([]);
	});

	it("says a logins table of another shape", async () => {
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
		const store = join(home, "Login Data");
		const database = new DatabaseSync(store);
		database.exec("CREATE TABLE logins (origin_url VARCHAR);");
		database.close();
		await expect(readLoginStore(store)).rejects.toThrow(
			/列 signon_realm, username_value, password_value がありません/u,
		);
	});
});
