/**
 * The SDK backend's program (`sdkBridge.ts`), as the host starts it in the
 * CLI's place: DevHub's Electron as Node, this module, where the API key is,
 * and then the CLI's argv (`sdkBackendCommand`):
 *
 *     <electron> sdkBridgeMain.js --devhub-api-key <kind> <where> -- <claude args>
 *
 * `<kind> <where>` is `keychain <service>`, `file <path>` or `env <NAME>`:
 * where the key is, never the key. It is read here, once, into the SDK's
 * `env` option only.
 */

import { execFile, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { runSdkBridge, type BridgeQueryFunction } from "./sdkBridge.js";
import {
	CLI_FLAG,
	FALLBACK_FLAG,
	KEY_FLAG,
	sdkEnvironment,
} from "./sdkOptions.js";

/** Where the key is, as the bridge's argv says it. */
export type KeyPlace =
	| { readonly kind: "keychain"; readonly service: string }
	| { readonly kind: "file"; readonly path: string }
	| { readonly kind: "env"; readonly name: string };

export { KEY_FLAG };

export function bridgeArgv(argv: readonly string[]): {
	readonly place: KeyPlace;
	readonly cli: readonly string[];
	/** The Claude CLI to run in the bridge's place without a key; absent: none. */
	readonly program?: string;
	/** The file written when it falls back to the CLI; absent: none. */
	readonly fallback?: string;
} {
	const [flag, kind, where, ...rest] = argv;
	const usage = `the SDK backend is started as ${KEY_FLAG} <keychain|file|env> <where> [${CLI_FLAG} <claude>] [${FALLBACK_FLAG} <file>] -- <claude arguments>`;
	if (flag !== KEY_FLAG || where === undefined) throw new Error(usage);
	let program: string | undefined;
	let fallback: string | undefined;
	let at = 0;
	while (rest[at] === CLI_FLAG || rest[at] === FALLBACK_FLAG) {
		const value = rest[at + 1];
		if (value === undefined) throw new Error(usage);
		if (rest[at] === CLI_FLAG) program = value === "" ? undefined : value;
		else fallback = value === "" ? undefined : value;
		at += 2;
	}
	if (rest[at] !== "--") throw new Error(usage);
	const cli = rest.slice(at + 1);
	const extra = {
		...(program === undefined ? {} : { program }),
		...(fallback === undefined ? {} : { fallback }),
	};
	switch (kind) {
		case "keychain":
			return { place: { kind, service: where }, cli, ...extra };
		case "file":
			return { place: { kind, path: where }, cli, ...extra };
		case "env":
			return { place: { kind, name: where }, cli, ...extra };
		default:
			throw new Error(`${String(kind)} is not a place an API key is kept`);
	}
}

/** Thrown when no key could be read: the bridge runs the CLI in its place. */
export class NoApiKey extends Error {}

/** The key, from where it is; refused, without it, when it cannot be read. */
export async function readApiKey(
	place: KeyPlace,
	environment: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
	let key: string | undefined;
	switch (place.kind) {
		case "env":
			key = environment[place.name];
			break;
		case "file": {
			const stat = await fs.stat(place.path).catch(() => undefined);
			if (stat !== undefined && (stat.mode & 0o077) !== 0)
				throw new NoApiKey(
					`${place.path} can be read by others; DevHub reads a secret only from a 0600 file`,
				);
			key =
				stat === undefined ? undefined : await fs.readFile(place.path, "utf8");
			break;
		}
		case "keychain":
			// A Keychain that asks the person may prompt; a denied or
			// cancelled prompt is an error like a missing item: no key.
			key = await new Promise<string | undefined>((resolve) => {
				execFile(
					"/usr/bin/security",
					["find-generic-password", "-s", place.service, "-w"],
					{ timeout: 10_000 },
					(error, stdout) =>
						resolve(error === null ? String(stdout) : undefined),
				);
			});
			break;
	}
	key = key?.trim();
	if (key === undefined || key === "")
		throw new NoApiKey(
			`no API key could be read from ${place.kind} ${place.kind === "keychain" ? place.service : place.kind === "file" ? place.path : place.name}`,
		);
	return key;
}

/**
 * No key could be read: run the Claude CLI in the bridge's place, on the same
 * argv (so the same session), on the subscription. The host's stdio is the
 * CLI's; its exit is the bridge's. The fallback file tells main.
 */
export async function runCliInstead(
	program: string,
	cli: readonly string[],
	fallback: string | undefined,
	ports: {
		readonly spawn: typeof spawn;
		readonly writeFile: (path: string) => Promise<void>;
		readonly complain: (text: string) => void;
		readonly environment: Readonly<Record<string, string | undefined>>;
	},
): Promise<number> {
	if (fallback !== undefined)
		await ports.writeFile(fallback).catch((error: unknown) => {
			ports.complain(
				`devhub-sdk-bridge: could not write ${fallback}: ${error instanceof Error ? error.message : String(error)}`,
			);
		});
	ports.complain(
		"devhub-sdk-bridge: no API key could be read; running the Claude CLI (subscription) on the same session instead",
	);
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(ports.environment))
		if (value !== undefined && name !== "ELECTRON_RUN_AS_NODE")
			env[name] = value;
	const child = ports.spawn(program, [...cli], { stdio: "inherit", env });
	for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const)
		process.on(signal, () => {
			child.kill(signal);
		});
	return new Promise<number>((resolve) => {
		child.once("error", (error) => {
			ports.complain(`devhub-sdk-bridge: ${error.message}`);
			resolve(127);
		});
		child.once("exit", (code, signal) => {
			resolve(code ?? (signal === null ? 1 : 128));
		});
	});
}

async function main(): Promise<void> {
	const { place, cli, program, fallback } = bridgeArgv(process.argv.slice(2));
	let key: string;
	try {
		key = await readApiKey(place);
	} catch (error: unknown) {
		if (!(error instanceof NoApiKey) || program === undefined) throw error;
		process.exit(
			await runCliInstead(program, cli, fallback, {
				spawn,
				writeFile: async (path) => {
					await fs.mkdir(dirname(path), { recursive: true });
					await fs.writeFile(path, "", { mode: 0o600 });
				},
				complain: (text) => process.stderr.write(`${text}\n`),
				environment: process.env,
			}),
		);
	}
	const env = sdkEnvironment(process.env, key);
	const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
	const bridge = await runSdkBridge({
		argv: cli,
		cwd: process.cwd(),
		env,
		query: query as unknown as BridgeQueryFunction,
		io: {
			lines: input,
			write: (line) => {
				process.stdout.write(`${line}\n`);
			},
			complain: (text) => {
				process.stderr.write(`${text}\n`);
			},
		},
	});
	process.once("SIGTERM", () => {
		bridge.stop();
		process.exit(143);
	});
	process.once("SIGHUP", () => {
		bridge.stop();
		process.exit(129);
	});
	const status = await bridge.done;
	process.exit(status);
}

// Run as the program, not when a test imports it.
if (process.argv[1]?.endsWith("sdkBridgeMain.js") === true) {
	main().catch((error: unknown) => {
		process.stderr.write(
			`devhub-sdk-bridge: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	});
}
