/**
 * DevHub's own store of secrets (`docs/claude-billing.md#where-the-key-is`):
 * the Anthropic API key for the Agent SDK backend, the Admin API key for the Task
 * Manager's API spend. The person puts a key in with the `devhub` command
 * (`devhub --tell secrets set <name>`, reading it from what is piped in) and
 * the settings name it (`[claude] api_key_secret = "<name>"`).
 *
 * - **macOS**: the login Keychain, one generic password per secret, service
 *   `devhub.<name>`, account `devhub`. It is written through `security -i`,
 *   the command on its stdin with the value hex-encoded (`-X`), so the value
 *   is never in an argv.
 * - **Elsewhere** (Linux): one file per secret in `<state>/secrets/`, the
 *   directory 0700 and each file 0600, written to a 0600 temporary file and
 *   renamed into place. A file whose mode lets anyone else read it is refused.
 *
 * The values are never printed, logged, sent to a page or kept by DevHub: a
 * reader reads one when it needs it, for that one use.
 */

import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { join } from "node:path";

import { isSecretName } from "../../model/config.js";

export { isSecretName };

/** Where one secret is, said without it: what a launch shell reads it from. */
export type SecretLocation =
	| { readonly kind: "keychain"; readonly service: string }
	| { readonly kind: "file"; readonly path: string };

export interface SecretStore {
	/** `Keychain` or `file`, for messages. */
	readonly label: string;
	locate(name: string): SecretLocation;
	set(name: string, value: string): Promise<void>;
	get(name: string): Promise<string | undefined>;
	/** Whether there was one to delete. */
	delete(name: string): Promise<boolean>;
	/** The names held, sorted; never a value. */
	list(): Promise<readonly string[]>;
}

function checkName(name: string): void {
	if (!isSecretName(name))
		throw new Error(
			`${JSON.stringify(name)} is not a secret name (lower case letters, digits, . _ -; at most 64)`,
		);
}

// ---------------------------------------------------------------------------
// The file store.

export class FileSecretStore implements SecretStore {
	readonly label = "file";
	constructor(readonly directory: string) {}

	locate(name: string): SecretLocation {
		checkName(name);
		return { kind: "file", path: join(this.directory, name) };
	}

	async #ensureDirectory(): Promise<void> {
		await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
		await fs.chmod(this.directory, 0o700);
	}

	async set(name: string, value: string): Promise<void> {
		checkName(name);
		await this.#ensureDirectory();
		const path = join(this.directory, name);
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

	async get(name: string): Promise<string | undefined> {
		checkName(name);
		const path = join(this.directory, name);
		let stat;
		try {
			stat = await fs.stat(path);
		} catch {
			return undefined;
		}
		if ((stat.mode & 0o077) !== 0)
			throw new Error(
				`${path} can be read by others (mode ${(stat.mode & 0o777).toString(8)}); DevHub reads a secret only from a 0600 file`,
			);
		const value = await fs.readFile(path, "utf8");
		return value === "" ? undefined : value;
	}

	async delete(name: string): Promise<boolean> {
		checkName(name);
		try {
			await fs.unlink(join(this.directory, name));
			return true;
		} catch {
			return false;
		}
	}

	async list(): Promise<readonly string[]> {
		let names: string[];
		try {
			names = await fs.readdir(this.directory);
		} catch {
			return [];
		}
		return names.filter(isSecretName).sort();
	}
}

// ---------------------------------------------------------------------------
// The Keychain store.

/** What the Keychain store runs: `security`, with an optional stdin. */
export type SecurityRunner = (
	args: readonly string[],
	stdin?: string,
) => Promise<{ readonly code: number; readonly stdout: string }>;

export const SECURITY = "/usr/bin/security";
const ACCOUNT = "devhub";
const SERVICE_PREFIX = "devhub.";

export const runSecurity: SecurityRunner = (args, stdin) =>
	new Promise((resolve) => {
		if (stdin === undefined) {
			execFile(
				SECURITY,
				[...args],
				{ timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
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
		const child = spawn(SECURITY, [...args], {
			stdio: ["pipe", "pipe", "ignore"],
		});
		let stdout = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.on("error", () => resolve({ code: 1, stdout }));
		child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
		child.stdin.end(stdin);
	});

export class KeychainSecretStore implements SecretStore {
	readonly label = "Keychain";
	constructor(private readonly run: SecurityRunner = runSecurity) {}

	locate(name: string): SecretLocation {
		checkName(name);
		return { kind: "keychain", service: `${SERVICE_PREFIX}${name}` };
	}

	async set(name: string, value: string): Promise<void> {
		checkName(name);
		const hex = Buffer.from(value, "utf8").toString("hex");
		// `security -i` reads its command from stdin: the value is in no argv.
		const result = await this.run(
			["-i"],
			`add-generic-password -U -s ${SERVICE_PREFIX}${name} -a ${ACCOUNT} -X ${hex}\n`,
		);
		if (result.code !== 0)
			throw new Error(`the Keychain refused to keep ${name}`);
	}

	async get(name: string): Promise<string | undefined> {
		checkName(name);
		const result = await this.run([
			"find-generic-password",
			"-s",
			`${SERVICE_PREFIX}${name}`,
			"-a",
			ACCOUNT,
			"-w",
		]);
		const value = result.stdout.replace(/\n$/u, "");
		return result.code !== 0 || value === "" ? undefined : value;
	}

	async delete(name: string): Promise<boolean> {
		checkName(name);
		const result = await this.run([
			"delete-generic-password",
			"-s",
			`${SERVICE_PREFIX}${name}`,
			"-a",
			ACCOUNT,
		]);
		return result.code === 0;
	}

	async list(): Promise<readonly string[]> {
		// Without -d, `dump-keychain` prints the items' attributes, never a value.
		const result = await this.run(["dump-keychain"]);
		if (result.code !== 0) return [];
		const names = new Set<string>();
		for (const match of result.stdout.matchAll(
			/"svce"<blob>="devhub\.([^"]+)"/gu,
		))
			if (isSecretName(match[1]!)) names.add(match[1]!);
		return [...names].sort();
	}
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
