/**
 * Google Chrome's and Microsoft Edge's profiles on this computer, and the
 * cookie store of one of them, read (`docs/browser.md`, "Importing cookies
 * from Chrome or Edge"). macOS and Linux; the stable channel of each.
 *
 * The store is read from a **copy**: the browser may hold the file while
 * it runs. The copy is made in a directory of its own only this user can
 * open, read once, and deleted before anything else is done with what was
 * read, whether the read worked or not. Values stay encrypted here; what
 * decrypts them is `cookieCrypto.ts`, for the sites the person chose.
 */

import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

/** The platforms an import reads from. */
export type ImportPlatform = "darwin" | "linux";

export function isImportPlatform(
	platform: NodeJS.Platform,
): platform is ImportPlatform {
	return platform === "darwin" || platform === "linux";
}

/** One profile of one browser that has a cookie store. */
export interface ChromiumProfile {
	readonly browser: ChromiumBrowser;
	/** Its folder's name: `Default`, `Profile 1`. */
	readonly directory: string;
	/** What the browser calls it. */
	readonly name: string;
	/** The account signed in to the browser, when one is. */
	readonly account?: string;
	/** Its cookie store. */
	readonly cookies: string;
}

/** A browser's profiles folder on this platform. */
export function browserDirectory(
	browser: ChromiumBrowser,
	platform: ImportPlatform,
	home: string,
	environment: Readonly<Record<string, string | undefined>>,
): string {
	if (platform === "darwin") return join(home, browser.macDirectory);
	const config = environment.XDG_CONFIG_HOME;
	return join(
		config !== undefined && config.startsWith("/")
			? config
			: join(home, ".config"),
		browser.linuxDirectory,
	);
}

/**
 * Every profile of Chrome and Edge with a cookie store, from each
 * browser's `Local State`. A browser that is not here (no `Local State`)
 * has none; one whose `Local State` cannot be read as one is a failure.
 */
export async function chromiumProfiles(
	platform: ImportPlatform,
	home: string,
	environment: Readonly<Record<string, string | undefined>>,
): Promise<readonly ChromiumProfile[]> {
	const found: ChromiumProfile[] = [];
	for (const browser of CHROMIUM_BROWSERS) {
		const root = browserDirectory(browser, platform, home, environment);
		const localState = join(root, "Local State");
		let text: string;
		try {
			text = await readFile(localState, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		for (const profile of profilesOfLocalState(text, localState)) {
			const cookies = await cookieStoreOf(join(root, profile.directory));
			if (cookies === undefined) continue;
			found.push({ browser, ...profile, cookies });
		}
	}
	return found;
}

/** `Local State`'s `profile.info_cache`: each profile's folder and names. */
export function profilesOfLocalState(
	text: string,
	path: string,
): readonly {
	readonly directory: string;
	readonly name: string;
	readonly account?: string;
}[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (error) {
		throw new Error(
			`${path} を JSON として読めません: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const cache = (parsed as { profile?: { info_cache?: unknown } } | null)
		?.profile?.info_cache;
	if (typeof cache !== "object" || cache === null) {
		throw new Error(`${path} に profile.info_cache がありません`);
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
		.sort((a, b) => (a.directory < b.directory ? -1 : 1));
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
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return newest?.path;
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
 * Read a cookie store through a copy deleted at once. The journal files
 * beside it are copied too, so what the browser wrote last is read.
 */
export async function readCookieStore(
	file: string,
	open: OpenDatabase = openSqlite,
): Promise<CookieStore> {
	const directory = await mkdtemp(join(tmpdir(), "devhub-cookies-"));
	try {
		const copy = join(directory, "Cookies");
		await copyFile(file, copy);
		for (const suffix of ["-wal", "-journal"]) {
			try {
				await copyFile(`${file}${suffix}`, `${copy}${suffix}`);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		const database = open(copy);
		try {
			return readOpened(database);
		} finally {
			database.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

function readOpened(database: ReturnType<OpenDatabase>): CookieStore {
	const query = (sql: string) => {
		const statement = database.prepare(sql);
		statement.setReadBigInts(true);
		return statement.all();
	};
	const meta = query("SELECT value FROM meta WHERE key = 'version'")[0];
	const metaVersion = Number.parseInt(String(meta?.value ?? ""), 10);
	if (!Number.isInteger(metaVersion)) {
		throw new Error("Cookie データベースの meta.version を読めません");
	}
	const columns = new Set(
		query("PRAGMA table_info(cookies)").map((column) => String(column.name)),
	);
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
		throw new Error(
			`Cookie データベースの形式が想定と違います（列 ${[...missing, ...(secure === undefined ? ["is_secure"] : []), ...(httpOnly === undefined ? ["is_httponly"] : [])].join(", ")} がありません）`,
		);
	}
	const persistent = pick("is_persistent", "persistent", "has_expires");
	const sameSite = pick("samesite");
	const partition = pick("top_frame_site_key");
	const rows = query(
		`SELECT host_key, name, value, encrypted_value, path, expires_utc, ${secure} AS secure, ${httpOnly} AS http_only, ${persistent ?? "1"} AS persistent, ${sameSite ?? "-1"} AS same_site, ${partition ?? "''"} AS partition_key FROM cookies`,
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
