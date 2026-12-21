/**
 * DevHub's own store of secrets (`docs/secrets.md`), addressed by reference:
 * `devhub://<namespace>/<name>` (`model/secretRef.ts`). The person puts a
 * value in with the `devhub` command (`devhub --tell secrets set <reference>`,
 * reading it from what is piped in) or the command line's
 * `save_clipboard_as_secret` (the clipboard's text), both through
 * `storeSecret`, and a setting of the type "secret reference" names it.
 *
 * - **macOS**: the login Keychain, one generic password per secret, service
 *   the reference itself (`devhub://work/anthropic-api-key`), account
 *   `devhub`. It is written through `security -i`, the command on its stdin
 *   with the value hex-encoded (`-X`), so the value is never in an argv;
 *   read with `find-generic-password -w`; probed with the same command
 *   without `-w` (the item's attributes only: no prompt and no value).
 * - **Elsewhere** (Linux): `<state>/secrets/<namespace>/<name>`, each
 *   directory 0700 and each file 0600, written to a 0600 temporary file and
 *   renamed into place. A file whose mode lets anyone else read it is refused
 *   (`secretFile.ts`).
 *
 * Every read is main's, for the resolver (`resolver.ts`), which hands the
 * value on as a `SecretValue`. No value is printed, logged or sent to a page.
 *
 * `legacy` is the store before references — Keychain items `devhub.<name>`,
 * files `<state>/secrets/<name>` — for `devhub --tell secrets migrate`
 * (`migrate.ts`) alone, which moves each to `devhub://local/<name>`.
 */

import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { childEnvironment } from "../shell/loginEnvironment.js";

import {
	devhubRef,
	isSecretName,
	parseSecretRef,
	type DevhubRef,
} from "../../model/secretRef.js";
import { readSecretFile, SECRET_FILE_BYTES } from "./secretFile.js";
import { MIN_MASKED } from "../../model/redactions.js";

/** What of the store before references `secrets migrate` reads and removes. */
export interface LegacySecrets {
	/** The old names held, sorted; never a value. */
	list(): Promise<readonly string[]>;
	/**
	 * Whether the old item `name` is still there, asked without its value
	 * (no prompt): for the resolver to name `secrets migrate` rather than
	 * `secrets set` when a `devhub://local/<name>` has not been moved yet.
	 */
	has(name: string): Promise<boolean>;
	get(name: string): Promise<string | undefined>;
	delete(name: string): Promise<boolean>;
}

/**
 * Store `value` at `ref` and say so, never the value: `secrets set` and
 * the command line's `save_clipboard_as_secret`, the one way a value goes
 * in. An empty value is the caller's to refuse (each says where it read
 * nothing from).
 */
export async function storeSecret(
	store: Pick<SecretStore, "label" | "set">,
	ref: DevhubRef,
	value: string,
): Promise<string> {
	await store.set(ref, value);
	// The resolver reads it trimmed; one that short is never masked.
	const unmaskable =
		value.trim().length < MIN_MASKED
			? ` ${String(MIN_MASKED)} 文字より短い値は伏せ字にできません: この値がエージェントの見る出力に出ても、そのまま見えます。`
			: "";
	return `${ref.uri} を ${store.label} に保存しました (${String(value.length)} 文字)。${unmaskable}`;
}

export interface SecretStore {
	/** `Keychain` or `file`, for messages. */
	readonly label: string;
	set(ref: DevhubRef, value: string): Promise<void>;
	get(ref: DevhubRef): Promise<string | undefined>;
	/** Whether a value is there, asked without reading it (no prompt, no value). */
	has(ref: DevhubRef): Promise<boolean>;
	/** Whether there was one to delete. */
	delete(ref: DevhubRef): Promise<boolean>;
	/** The references held, of `namespace` or of all, sorted; never a value. */
	list(namespace?: string): Promise<readonly DevhubRef[]>;
	readonly legacy: LegacySecrets;
}

/** A value no store keeps: over what DevHub reads a secret from (`SECRET_FILE_BYTES`). */
function checkValue(ref: DevhubRef, value: string): void {
	const bytes = Buffer.byteLength(value, "utf8");
	if (bytes > SECRET_FILE_BYTES)
		throw new Error(
			`${ref.uri} の値は ${String(bytes)} バイトで、DevHub がシークレットとして保存する上限 ${String(SECRET_FILE_BYTES)} バイトを超えているため、保存しませんでした。`,
		);
	if (value === "")
		throw new Error(
			`${ref.uri} の値が空のため、保存しませんでした。値は標準入力から渡してください。`,
		);
}

function checkLegacyName(name: string): void {
	if (!isSecretName(name))
		throw new Error(
			`${JSON.stringify(name)} は以前のシークレットの名前ではありません (英小文字・数字・. _ - で 64 文字まで)`,
		);
}

function sorted(refs: Iterable<DevhubRef>): DevhubRef[] {
	return [...refs].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
}

// ---------------------------------------------------------------------------
// The file store.

/** A new 0600 file at `path`, written whole and renamed into place. */
async function writePrivateFile(path: string, value: string): Promise<void> {
	const temporary = `${path}.${String(process.pid)}.new`;
	const handle = await fs.open(temporary, "w", 0o600);
	try {
		await handle.chmod(0o600);
		await handle.writeFile(value, "utf8");
	} finally {
		await handle.close();
	}
	await fs.rename(temporary, path);
}

async function readText(path: string): Promise<string | undefined> {
	const read = await readSecretFile(path);
	if (read.kind === "absent") return undefined;
	if (read.kind === "refused") throw new Error(read.why);
	return read.text === "" ? undefined : read.text;
}

export class FileSecretStore implements SecretStore {
	readonly label = "file";
	constructor(readonly directory: string) {}

	#path(ref: DevhubRef): string {
		return join(this.directory, ref.namespace, ref.name);
	}

	async #ensureDirectory(path: string): Promise<void> {
		await fs.mkdir(path, { recursive: true, mode: 0o700 });
		const stat = await fs.lstat(path);
		if (!stat.isDirectory())
			throw new Error(
				`${path} がディレクトリではないため、DevHub はそこにシークレットを保存できません。以前の形の項目なら \`devhub --tell secrets migrate\` で移してください。`,
			);
		await fs.chmod(path, 0o700);
	}

	async set(ref: DevhubRef, value: string): Promise<void> {
		checkValue(ref, value);
		await this.#ensureDirectory(this.directory);
		await this.#ensureDirectory(join(this.directory, ref.namespace));
		await writePrivateFile(this.#path(ref), value);
	}

	get(ref: DevhubRef): Promise<string | undefined> {
		return readText(this.#path(ref));
	}

	async has(ref: DevhubRef): Promise<boolean> {
		try {
			return (await this.get(ref)) !== undefined;
		} catch {
			return false;
		}
	}

	async delete(ref: DevhubRef): Promise<boolean> {
		try {
			await fs.unlink(this.#path(ref));
			return true;
		} catch {
			return false;
		}
	}

	async list(namespace?: string): Promise<readonly DevhubRef[]> {
		const namespaces =
			namespace === undefined
				? await this.#entries(this.directory, "directory")
				: [namespace];
		const refs: DevhubRef[] = [];
		for (const each of namespaces) {
			if (!isSecretName(each)) continue;
			for (const name of await this.#entries(
				join(this.directory, each),
				"file",
			))
				if (isSecretName(name)) refs.push(devhubRef(each, name));
		}
		return sorted(refs);
	}

	/** The names in `directory` of what is a `kind` there; none: it is not there. */
	async #entries(
		directory: string,
		kind: "file" | "directory",
	): Promise<string[]> {
		try {
			const entries = await fs.readdir(directory, { withFileTypes: true });
			return entries
				.filter((entry) =>
					kind === "file" ? entry.isFile() : entry.isDirectory(),
				)
				.map((entry) => entry.name);
		} catch {
			return [];
		}
	}

	readonly legacy: LegacySecrets = {
		list: async () =>
			(await this.#entries(this.directory, "file")).filter(isSecretName).sort(),
		has: async (name) => {
			checkLegacyName(name);
			try {
				return (await fs.lstat(join(this.directory, name))).isFile();
			} catch {
				return false;
			}
		},
		get: async (name) => {
			checkLegacyName(name);
			return readText(join(this.directory, name));
		},
		delete: async (name) => {
			checkLegacyName(name);
			try {
				const path = join(this.directory, name);
				if (!(await fs.lstat(path)).isFile()) return false;
				await fs.unlink(path);
				return true;
			} catch {
				return false;
			}
		},
	};
}

// ---------------------------------------------------------------------------
// The Keychain store.

/**
 * What the Keychain store runs: `security`, with an optional stdin. A run
 * that did not happen as asked (it could not start, or stopped reading
 * its stdin) has a non-zero code and says why (`failure`), never what
 * was on its stdin.
 */
export type SecurityRunner = (
	args: readonly string[],
	stdin?: string,
) => Promise<{
	readonly code: number;
	readonly stdout: string;
	readonly failure?: string;
}>;

export const SECURITY = "/usr/bin/security";
const ACCOUNT = "devhub";
/** The service of an item of the store before references. */
const LEGACY_PREFIX = "devhub.";

export const runSecurity: SecurityRunner = (args, stdin) =>
	runProgram(SECURITY, args, stdin);

/** `program` run as `runSecurity` runs `security` (its tests run others). */
export function runProgram(
	program: string,
	args: readonly string[],
	stdin?: string,
): ReturnType<SecurityRunner> {
	return new Promise((resolve) => {
		if (stdin === undefined) {
			execFile(
				program,
				[...args],
				{
					env: childEnvironment(),
					timeout: 10_000,
					maxBuffer: 16 * 1024 * 1024,
				},
				(error, stdout) => {
					resolve({
						code:
							error === null
								? 0
								: typeof error.code === "number"
									? error.code
									: 1,
						stdout: String(stdout),
					});
				},
			);
			return;
		}
		const child = spawn(program, [...args], {
			env: childEnvironment(),
			stdio: ["pipe", "pipe", "ignore"],
		});
		let stdout = "";
		// Why it did not run as asked: the first reason found.
		let failure: string | undefined;
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			failure ??= `${program} could not run (${error.message})`;
			resolve({ code: 1, stdout, failure });
		});
		// It stopped reading before it had its stdin (EPIPE): what it was to
		// do was not all given to it, whatever it exits with. Without this
		// listener the pipe's error would end the main process.
		child.stdin.on("error", (error) => {
			failure ??= `${program} stopped reading its input (${error.message})`;
		});
		child.on("close", (code) =>
			resolve(
				failure === undefined
					? { code: code ?? 1, stdout }
					: { code: code === 0 || code === null ? 1 : code, stdout, failure },
			),
		);
		child.stdin.end(stdin);
	});
}

export class KeychainSecretStore implements SecretStore {
	readonly label = "Keychain";
	constructor(private readonly run: SecurityRunner = runSecurity) {}

	async #add(service: string, what: string, value: string): Promise<void> {
		const hex = Buffer.from(value, "utf8").toString("hex");
		// `security -i` reads its command from stdin: the value is in no argv.
		const result = await this.run(
			["-i"],
			`add-generic-password -U -s ${service} -a ${ACCOUNT} -X ${hex}\n`,
		);
		if (result.code !== 0)
			throw new Error(
				`キーチェーンが ${what} の保存を断りました${result.failure === undefined ? "" : ` (${result.failure})`}。キーチェーンがロックされていないか確かめてから、もう一度試してください。`,
			);
	}

	async #get(service: string): Promise<string | undefined> {
		const result = await this.run([
			"find-generic-password",
			"-s",
			service,
			"-a",
			ACCOUNT,
			"-w",
		]);
		const value = result.stdout.replace(/\n$/u, "");
		return result.code !== 0 || value === "" ? undefined : value;
	}

	async #delete(service: string): Promise<boolean> {
		const result = await this.run([
			"delete-generic-password",
			"-s",
			service,
			"-a",
			ACCOUNT,
		]);
		return result.code === 0;
	}

	/** The services of the login Keychain's items, by `dump-keychain`'s attributes (never a value). */
	async #services(): Promise<string[]> {
		// Without -d, `dump-keychain` prints the items' attributes, never a value.
		const result = await this.run(["dump-keychain"]);
		if (result.code !== 0) return [];
		return [...result.stdout.matchAll(/"svce"<blob>="([^"]+)"/gu)].map(
			(match) => match[1]!,
		);
	}

	async set(ref: DevhubRef, value: string): Promise<void> {
		checkValue(ref, value);
		await this.#add(ref.uri, ref.uri, value);
	}

	get(ref: DevhubRef): Promise<string | undefined> {
		return this.#get(ref.uri);
	}

	async has(ref: DevhubRef): Promise<boolean> {
		// Without -w: the item's attributes only, so no prompt and no value.
		const result = await this.run([
			"find-generic-password",
			"-s",
			ref.uri,
			"-a",
			ACCOUNT,
		]);
		return result.code === 0;
	}

	delete(ref: DevhubRef): Promise<boolean> {
		return this.#delete(ref.uri);
	}

	async list(namespace?: string): Promise<readonly DevhubRef[]> {
		const refs = new Map<string, DevhubRef>();
		for (const service of await this.#services()) {
			if (!service.startsWith("devhub://")) continue;
			const parsed = parseSecretRef(service);
			if ("problem" in parsed || parsed.scheme !== "devhub") continue;
			if (namespace === undefined || parsed.namespace === namespace)
				refs.set(parsed.uri, parsed);
		}
		return sorted(refs.values());
	}

	readonly legacy: LegacySecrets = {
		list: async () => {
			const names = new Set<string>();
			for (const service of await this.#services())
				if (service.startsWith(LEGACY_PREFIX)) {
					const name = service.slice(LEGACY_PREFIX.length);
					if (isSecretName(name)) names.add(name);
				}
			return [...names].sort();
		},
		has: async (name) => {
			checkLegacyName(name);
			// Without -w, as `has`: no prompt and no value.
			const result = await this.run([
				"find-generic-password",
				"-s",
				`${LEGACY_PREFIX}${name}`,
				"-a",
				ACCOUNT,
			]);
			return result.code === 0;
		},
		get: async (name) => {
			checkLegacyName(name);
			return this.#get(`${LEGACY_PREFIX}${name}`);
		},
		delete: async (name) => {
			checkLegacyName(name);
			return this.#delete(`${LEGACY_PREFIX}${name}`);
		},
	};
}

/** This machine's store: the Keychain on macOS, 0600 files elsewhere. */
export function platformSecretStore(
	stateDirectory: string,
	platform: NodeJS.Platform = process.platform,
): SecretStore {
	return platform === "darwin"
		? new KeychainSecretStore()
		: new FileSecretStore(join(stateDirectory, "secrets"));
}
