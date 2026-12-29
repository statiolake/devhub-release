/**
 * Google Chrome's and Microsoft Edge's profiles on this computer, and the
 * cookie store and saved-password stores of one of them, read
 * (`docs/browser.md`, "Importing cookies and passwords from Chrome or
 * Edge"). macOS and Linux; the stable channel of each.
 *
 * A store is read from a **copy**: the browser may hold the file while
 * it runs. The copy is made in a directory of its own only this user can
 * open, read once, and deleted before anything else is done with what was
 * read, whether the read worked or not. Values stay encrypted here; what
 * decrypts them is `cookieCrypto.ts`, for the sites the person chose.
 */

import { byCodeUnit } from "../../model/nameOrder.js";
import { isRecord } from "../../model/record.js";
import { isMissing } from "../../model/isMissing.js";
import { copyFile, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { inTemporaryFolder } from "../temporaryFolder.js";
import { xdgFolder } from "../../model/profile.js";

export type ChromiumBrowserId = "chrome" | "edge";

export interface ChromiumBrowser {
	readonly id: ChromiumBrowserId;
	/** Its name, as the person knows it. */
	readonly label: string;
	/** Where its profiles live under the home folder (macOS). */
	readonly macDirectory: string;
	/** Where its profiles live under `$XDG_CONFIG_HOME` (Linux). */
	readonly linuxDirectory: string;
	/**
	 * The name its Safe Storage password is kept under: the Keychain's
	 * account and `<name> Safe Storage` service on macOS; on Linux the
	 * keyring item's `<name> Safe Storage` label and KWallet's `<name> Keys`
	 * folder (Edge on Linux is "Chromium" there, as yt-dlp's table has it).
	 */
	readonly macKeyName: string;
	readonly linuxKeyName: string;
}

export const CHROMIUM_BROWSERS: readonly ChromiumBrowser[] = [
	{
		id: "chrome",
		label: "Google Chrome",
		macDirectory: "Library/Application Support/Google/Chrome",
		linuxDirectory: "google-chrome",
		macKeyName: "Chrome",
		linuxKeyName: "Chrome",
	},
	{
		id: "edge",
		label: "Microsoft Edge",
		macDirectory: "Library/Application Support/Microsoft Edge",
		linuxDirectory: "microsoft-edge",
		macKeyName: "Microsoft Edge",
		linuxKeyName: "Chromium",
	},
];

/** The platforms an import reads from, as the person knows them. */
const IMPORT_PLATFORMS = { darwin: "macOS", linux: "Linux" } as const;

export type ImportPlatform = keyof typeof IMPORT_PLATFORMS;

/** Those platforms, in a sentence. */
export const IMPORT_PLATFORM_NAMES =
	Object.values(IMPORT_PLATFORMS).join(" と ");

/** What the browser's key is kept as: the Keychain's service, the keyring's label. */
export function safeStorageOf(
	browser: ChromiumBrowser,
	platform: ImportPlatform,
): string {
	return `${platform === "darwin" ? browser.macKeyName : browser.linuxKeyName} Safe Storage`;
}

export function isImportPlatform(
	platform: NodeJS.Platform,
): platform is ImportPlatform {
	return Object.hasOwn(IMPORT_PLATFORMS, platform);
}

/** One profile of one browser that has a cookie store or a password store. */
export interface ChromiumProfile {
	readonly browser: ChromiumBrowser;
	/** Its folder's name: `Default`, `Profile 1`. */
	readonly directory: string;
	/** What the browser calls it. */
	readonly name: string;
	/** The account signed in to the browser, when one is. */
	readonly account?: string;
	/** Its cookie store, when it has one. */
	readonly cookies?: string;
	/**
	 * Its saved-password stores that are there: `Login Data` (the profile's)
	 * first, then `Login Data For Account` (the signed-in account's).
	 */
	readonly logins: readonly string[];
}

/** What `chromiumProfiles` found, and the browsers whose profiles did not read. */
export interface ProfilesFound {
	readonly profiles: readonly ChromiumProfile[];
	readonly unread: readonly {
		readonly browser: ChromiumBrowser;
		readonly failure: unknown;
	}[];
}

/** A browser's profiles folder on this platform. */
export function browserDirectory(
	browser: ChromiumBrowser,
	platform: ImportPlatform,
	home: string,
	environment: Readonly<Record<string, string | undefined>>,
): string {
	if (platform === "darwin") return join(home, browser.macDirectory);
	return join(
		xdgFolder(environment, "XDG_CONFIG_HOME", home, ".config"),
		browser.linuxDirectory,
	);
}

/**
 * Every profile of Chrome and Edge with a cookie store or a password
 * store, from each browser's `Local State`. A browser that is not here (no `Local State`)
 * has none; one whose `Local State` cannot be read as one is `unread`, and
 * keeps the other's from nobody.
 */
export async function chromiumProfiles(
	platform: ImportPlatform,
	home: string,
	environment: Readonly<Record<string, string | undefined>>,
): Promise<ProfilesFound> {
	const profiles: ChromiumProfile[] = [];
	const unread: ProfilesFound["unread"][number][] = [];
	for (const browser of CHROMIUM_BROWSERS) {
		const root = browserDirectory(browser, platform, home, environment);
		const localState = join(root, "Local State");
		let listed: ReturnType<typeof profilesOfLocalState>;
		try {
			listed = profilesOfLocalState(
				await readFile(localState, "utf8"),
				localState,
			);
		} catch (error) {
			if (!isMissing(error)) unread.push({ browser, failure: error });
			continue;
		}
		for (const profile of listed) {
			const folder = join(root, profile.directory);
			const cookies = await cookieStoreOf(folder);
			const logins = await loginStoresOf(folder);
			if (cookies === undefined && logins.length === 0) continue;
			profiles.push({
				browser,
				...profile,
				...(cookies === undefined ? {} : { cookies }),
				logins,
			});
		}
	}
	return { profiles, unread };
}

/** `Local State`'s `profile.info_cache`: each profile's folder and names. */
export function profilesOfLocalState(
	text: string,
	path: string,
): readonly Pick<ChromiumProfile, "directory" | "name" | "account">[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new Refusal(
			`${path} を JSON として読めません: ${failureText(error)}`,
			`${path} を JSON として読めません。`,
		);
	}
	const cache = (parsed as { profile?: { info_cache?: unknown } } | null)
		?.profile?.info_cache;
	if (!isRecord(cache)) {
		throw new Refusal(`${path} に profile.info_cache がありません`);
	}
	return Object.entries(cache as Record<string, unknown>)
		.map(([directory, info]) => {
			const { name, user_name: account } = (info ?? {}) as {
				name?: unknown;
				user_name?: unknown;
			};
			return {
				directory,
				name: typeof name === "string" && name !== "" ? name : directory,
				...(typeof account === "string" && account !== "" ? { account } : {}),
			};
		})
		.sort((a, b) => byCodeUnit(a.directory, b.directory));
}

/**
 * A profile's cookie store: `Network/Cookies` (where Chromium keeps it
 * now) or `Cookies` (where it was); of both, the one written last.
 */
async function cookieStoreOf(profile: string): Promise<string | undefined> {
	let newest: { path: string; at: number } | undefined;
	for (const path of [
		join(profile, "Network", "Cookies"),
		join(profile, "Cookies"),
	]) {
		try {
			const { mtimeMs } = await stat(path);
			if (newest === undefined || mtimeMs > newest.at)
				newest = { path, at: mtimeMs };
		} catch (error) {
			if (!isMissing(error)) throw error;
		}
	}
	return newest?.path;
}

/** The password stores Chromium keeps in a profile's folder, in this order. */
export const LOGIN_STORES = ["Login Data", "Login Data For Account"] as const;

async function loginStoresOf(profile: string): Promise<readonly string[]> {
	const found: string[] = [];
	for (const name of LOGIN_STORES) {
		const path = join(profile, name);
		try {
			await stat(path);
			found.push(path);
		} catch (error) {
			if (!isMissing(error)) throw error;
		}
	}
	return found;
}

/** One row of the store, its value still as stored. */
export interface StoredCookie {
	readonly hostKey: string;
	readonly name: string;
	/** The plaintext column: a value stored unencrypted, else empty. */
	readonly value: string;
	readonly encrypted: Uint8Array;
	readonly path: string;
	/** Microseconds since 1601-01-01; 0 for a session cookie. */
	readonly expiresUtc: bigint;
	readonly persistent: boolean;
	readonly secure: boolean;
	readonly httpOnly: boolean;
	/** Chromium's: -1 unspecified, 0 none, 1 lax, 2 strict. */
	readonly sameSite: number;
	/** Partitioned (CHIPS): kept per top-level site. */
	readonly partitioned: boolean;
}

export interface CookieStore {
	/** `meta.version`: from 24 a value starts with its host's hash. */
	readonly metaVersion: number;
	readonly cookies: readonly StoredCookie[];
}

/** What a store's copy is opened with: `node:sqlite`'s, as a port for tests. */
export type OpenDatabase = (path: string) => {
	prepare(sql: string): {
		setReadBigInts(enabled: boolean): unknown;
		all(): readonly Record<string, unknown>[];
	};
	close(): void;
};

/** `node:sqlite`, loaded when an import first reads a store. */
export const openSqlite: OpenDatabase = (path) => {
	const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
	return new DatabaseSync(path);
};

/**
 * Read a SQLite store of the browser's through a copy deleted at once. The
 * journal files beside it are copied too, so what the browser wrote last
 * is read.
 */
function readCopy<T>(
	file: string,
	open: OpenDatabase,
	read: (database: ReturnType<OpenDatabase>) => T,
): Promise<T> {
	return inTemporaryFolder("browser-store", async (directory) => {
		const copy = join(directory, basename(file));
		await copyFile(file, copy);
		for (const suffix of ["-wal", "-journal"]) {
			try {
				await copyFile(`${file}${suffix}`, `${copy}${suffix}`);
			} catch (error) {
				if (!isMissing(error)) throw error;
			}
		}
		const database = open(copy);
		try {
			return read(database);
		} finally {
			database.close();
		}
	});
}

/** Read a cookie store through a copy deleted at once. */
export function readCookieStore(
	file: string,
	open: OpenDatabase = openSqlite,
): Promise<CookieStore> {
	return readCopy(file, open, readOpened);
}

/** A statement's rows, with integers as bigints. */
function queryOf(database: ReturnType<OpenDatabase>) {
	return (sql: string) => {
		const statement = database.prepare(sql);
		statement.setReadBigInts(true);
		return statement.all();
	};
}

/** The columns `table` has. */
const columnsOf = (
	query: ReturnType<typeof queryOf>,
	table: string,
): ReadonlySet<string> =>
	new Set(
		query(`PRAGMA table_info(${table})`).map((column) => String(column.name)),
	);

const wrongShape = (what: string, missing: readonly string[]): Refusal =>
	new Refusal(
		`${what}の形式が想定と違います（列 ${missing.join(", ")} がありません）`,
	);

function readOpened(database: ReturnType<OpenDatabase>): CookieStore {
	const query = queryOf(database);
	const meta = query("SELECT value FROM meta WHERE key = 'version'")[0];
	const metaVersion = Number.parseInt(String(meta?.value ?? ""), 10);
	if (!Number.isInteger(metaVersion)) {
		throw new Refusal("Cookie データベースの meta.version を読めません");
	}
	const columns = columnsOf(query, "cookies");
	const pick = (...names: string[]) => names.find((name) => columns.has(name));
	const required = [
		"host_key",
		"name",
		"value",
		"encrypted_value",
		"path",
		"expires_utc",
	];
	const secure = pick("is_secure", "secure");
	const httpOnly = pick("is_httponly", "httponly");
	const missing = required.filter((name) => !columns.has(name));
	if (missing.length > 0 || secure === undefined || httpOnly === undefined) {
		throw wrongShape("Cookie データベース", [
			...missing,
			...(secure === undefined ? ["is_secure"] : []),
			...(httpOnly === undefined ? ["is_httponly"] : []),
		]);
	}
	const persistent = pick("is_persistent", "persistent", "has_expires");
	const sameSite = pick("samesite");
	const partition = pick("top_frame_site_key");
	const rows = query(
		`SELECT ${required.join(", ")}, ${secure} AS secure, ${httpOnly} AS http_only, ${persistent ?? "1"} AS persistent, ${sameSite ?? "-1"} AS same_site, ${partition ?? "''"} AS partition_key FROM cookies`,
	);
	return {
		metaVersion,
		cookies: rows.map((row) => ({
			hostKey: String(row.host_key),
			name: String(row.name),
			value: String(row.value ?? ""),
			encrypted:
				row.encrypted_value instanceof Uint8Array
					? row.encrypted_value
					: new Uint8Array(),
			path: String(row.path),
			expiresUtc: BigInt(row.expires_utc as bigint | number),
			persistent: Number(row.persistent) !== 0,
			secure: Number(row.secure) !== 0,
			httpOnly: Number(row.http_only) !== 0,
			sameSite: Number(row.same_site),
			partitioned: String(row.partition_key ?? "") !== "",
		})),
	};
}

/**
 * One saved password of a store (`logins`, as Chromium's
 * `login_database.cc` declares it), its value still as stored. "Never
 * save" entries (`blacklisted_by_user`) are not read.
 */
export interface StoredLogin {
	/** What the password is for: `https://example.com/` for a form, other schemes for apps and federation. */
	readonly signonRealm: string;
	/** The page the form was on. */
	readonly originUrl: string;
	readonly username: string;
	readonly encrypted: Uint8Array;
}

/** Read a password store (`Login Data`, `Login Data For Account`) through a copy deleted at once. */
export function readLoginStore(
	file: string,
	open: OpenDatabase = openSqlite,
): Promise<readonly StoredLogin[]> {
	return readCopy(file, open, readLogins);
}

/** The columns a saved password is read from. */
const LOGIN_COLUMNS = [
	"origin_url",
	"signon_realm",
	"username_value",
	"password_value",
] as const;

function readLogins(database: ReturnType<OpenDatabase>): StoredLogin[] {
	const query = queryOf(database);
	const columns = columnsOf(query, "logins");
	const missing = LOGIN_COLUMNS.filter((name) => !columns.has(name));
	if (missing.length > 0) {
		throw wrongShape("パスワードのデータベース", missing);
	}
	const never = columns.has("blacklisted_by_user")
		? " WHERE blacklisted_by_user = 0"
		: "";
	return query(`SELECT ${LOGIN_COLUMNS.join(", ")} FROM logins${never}`).map(
		(row) => ({
			signonRealm: String(row.signon_realm ?? ""),
			originUrl: String(row.origin_url ?? ""),
			username: String(row.username_value ?? ""),
			encrypted:
				row.password_value instanceof Uint8Array
					? row.password_value
					: new Uint8Array(),
		}),
	);
}
