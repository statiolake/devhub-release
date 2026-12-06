/**
 * A profile's secrets on their way to a program DevHub starts
 * (`[[agent_profiles]] secrets`): the one place a profile becomes a process's
 * environment, for an Agent's session and for every program DevHub runs
 * beside it with the same profile (a quick answer, a session listing, a usage
 * reader, an MCP sign-in).
 *
 * On this Mac DevHub never holds a value on the way. It says *where* each one
 * is (a `SecretLocation`), and a few lines of shell on the machine the program
 * runs on read it just before the program starts (`secretReaderLines`): in an
 * Agent's launch script, in a GUI Agent's host before each start of its CLI,
 * and in front of any other program (`withSecretReader`). On another machine
 * the place is a copy in DevHub's own directory there: DevHub reads the value
 * from this Mac's store and writes it over the connection's stdin
 * (`placeSecret`), never on a command line, and lets it go.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";

import type { ConfiguredAgentProfile } from "../../model/config.js";
import {
	plaintextSecretsProblem,
	type AgentProfile,
} from "../../model/domain.js";
import { shellQuote } from "../runtime/quote.js";
import { privateDirectoryLines } from "../runtime/privateDirectory.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { readSecretFile } from "./secretFile.js";
import type { SecretLocation, SecretStore } from "./secretStore.js";

/** Each variable, by where its value is on the machine the program runs on. */
export type SecretLocations = Readonly<Record<string, SecretLocation>>;

/** Where a secret is, in words for a message (never the value). */
export function describeLocation(location: SecretLocation): string {
	return location.kind === "keychain"
		? `the Keychain item ${location.service}`
		: `the file ${location.path}`;
}

/** What a shell can export: the names `secretReaderLines` may write. */
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/**
 * The lines that read each secret into its variable and export it, for `sh`.
 *
 * The file must be a regular file of this login's own, 0600 or 0400, as
 * `FileSecretStore` keeps it (and `secretUnreadable` asks the same); the
 * Keychain item is read with `security -w`. One that cannot be read, or reads
 * empty, stops the start with a sentence that names the variable and where it
 * looked, never what it holds.
 */
export function secretReaderLines(secrets: SecretLocations): string[] {
	return Object.entries(secrets).flatMap(([name, location]) => {
		if (!VARIABLE.test(name)) {
			throw new Error(
				`${JSON.stringify(name)} is not a name a shell can export`,
			);
		}
		const refuse = (why: string) =>
			`{ echo ${shellQuote(`DevHub could not read ${name} from ${describeLocation(location)}${why}, so it did not start the command`)} >&2; exit 1; }`;
		if (location.kind === "keychain") {
			return [
				`${name}=$(/usr/bin/security find-generic-password -s ${shellQuote(location.service)} -w) && [ -n "$${name}" ] || ${refuse("")}`,
				`export ${name}`,
			];
		}
		const path = shellQuote(location.path);
		return [
			`[ -n "$(find ${path} -prune -type f -user "$(id -u)" \\( -perm 600 -o -perm 400 \\) 2>/dev/null)" ] || ${refuse(": it is not a 0600 file of this login's own")}`,
			`${name}=$(cat -- ${path}) && [ -n "$${name}" ] || ${refuse("")}`,
			`export ${name}`,
		];
	});
}

/** `argv` behind the reader: `sh` reads the secrets, then becomes the program. */
export function withSecretReader(
	argv: readonly string[],
	secrets: SecretLocations,
): readonly string[] {
	if (Object.keys(secrets).length === 0) return argv;
	return [
		"/bin/sh",
		"-c",
		[...secretReaderLines(secrets), 'exec "$@"'].join("\n"),
		"devhub-secrets",
		...argv,
	];
}

/**
 * Why the secret at `location` cannot be read on this Mac by the reader's
 * own rule; none: it can. Asked before anything is started, where DevHub can
 * still say so: a refusal of the reader's own goes to a pane or a host that
 * ends with it. The value read to tell is let go at once.
 */
export async function secretUnreadable(
	location: SecretLocation,
	security: typeof execFile = execFile,
): Promise<string | undefined> {
	if (location.kind === "keychain") {
		return new Promise<string | undefined>((resolve) => {
			try {
				security(
					"/usr/bin/security",
					["find-generic-password", "-s", location.service, "-w"],
					{ timeout: 10_000 },
					(error, stdout) =>
						resolve(
							error !== null
								? `the Keychain did not give it: ${error.message}`
								: String(stdout).replace(/\n+$/u, "") === ""
									? "it is empty"
									: undefined,
						),
				);
			} catch (failure: unknown) {
				resolve(
					`the Keychain could not be asked: ${failure instanceof Error ? failure.message : String(failure)}`,
				);
			}
		});
	}
	const read = await readSecretFile(location.path);
	switch (read.kind) {
		case "absent":
			return "there is no such file";
		case "refused":
			return read.why;
		case "read":
			return read.text.replace(/\n+$/u, "") === "" ? "it is empty" : undefined;
	}
}

/**
 * Write one secret into DevHub's own directory on another machine,
 * `~/.devhub/secrets/<name>`, and say where it is there: the value on the
 * connection's stdin (`umask 077; cat >`), never in an argv. The directory is
 * this login's own, 0700 and not a symlink (`privateDirectoryLines`); the
 * value goes into a file of its own made there (named by a random token
 * DevHub sends, made exclusively), 0600, which is renamed over the last
 * copy, so two launches at once each write whole and the last one stays. The value's length goes ahead of it, as the first
 * line of stdin: what arrives short (a connection cut while it was sent) is
 * refused, never kept. One that fails, or is ended by a hang-up, an
 * interrupt or a termination, removes its temporary file: the clean-up is
 * in place, knowing the file's name, before the file is made. A kill no shell can catch (SIGKILL)
 * leaves it, as a dotted file beside the secrets that nothing reads.
 */
export async function placeSecret(
	host: Pick<Runtime, "exec" | "where">,
	name: string,
	value: string,
): Promise<SecretLocation> {
	const script = [
		"set -u",
		"umask 077",
		'd="$HOME/.devhub/secrets"',
		...privateDirectoryLines('"$d"'),
		'f="$d/$1"',
		'[ ! -L "$f" ] || { printf "%s\\n" "$f is a symlink, and DevHub writes a secret only into a file of its own" >&2; exit 1; }',
		'[ ! -d "$f" ] || { printf "%s\\n" "$f is a directory, and DevHub writes a secret only into a file of its own" >&2; exit 1; }',
		// The length, as the first line of stdin, then the value itself.
		'IFS= read -r want || { printf "%s\\n" "DevHub sent no length ahead of the secret, so it kept none" >&2; exit 1; }',
		// What came in its place is never said: it may be the secret itself.
		'case $want in "" | *[!0-9]*) printf "%s\\n" "DevHub sent no length it can read ahead of the secret, so it kept none" >&2; exit 1 ;; esac',
		// The copy's own file, named before it exists by a random token
		// DevHub sends (`$2`; a process id is unique only in one PID
		// namespace, and two hosts may share this home), made exclusively:
		// a name taken fails, never overwrites. Gone however this ends
		// before the rename: an exit, or a hang-up of the connection, an
		// interrupt or a kill, each as its own code. The clean-up knows the
		// name before the file is made, so no moment leaves it behind —
		// `t=$(mktemp …)` did: a hang-up between the file made and its name
		// kept left it.
		't="$d/.devhub-secret.$2"',
		"trap 'rm -f \"$t\"' EXIT",
		"trap 'rm -f \"$t\"; exit 129' HUP",
		"trap 'rm -f \"$t\"; exit 130' INT",
		"trap 'rm -f \"$t\"; exit 143' TERM",
		'(set -C && : >"$t") || exit 1',
		'cat >"$t" || exit 1',
		'n=$(wc -c <"$t" | tr -d " ")',
		'[ "$n" = "$want" ] || { printf "%s\\n" "DevHub sent $want bytes of the secret and $n arrived, so it kept none" >&2; exit 1; }',
		'chmod 600 "$t" && mv -f "$t" "$f" || exit 1',
		"trap - EXIT HUP INT TERM",
		'printf "%s\\n" "$f"',
	].join("\n");
	const bytes = Buffer.from(value, "utf8");
	const result = await host.exec({
		argv: [
			"/bin/sh",
			"-c",
			script,
			"devhub-secret",
			name,
			randomBytes(12).toString("hex"),
		],
		stdin: Buffer.concat([Buffer.from(`${String(bytes.length)}\n`), bytes]),
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
	const path = result.stdout.toString("utf8").trim();
	if (result.code !== 0 || path === "") {
		const said = result.stderr.toString("utf8").trim();
		throw new Error(
			`DevHub could not put the secret ${name} in ~/.devhub/secrets${host.where}${said === "" ? "" : `: ${said}`}`,
		);
	}
	return { kind: "file", path };
}

/** The store launches read from: DevHub's own (`appController`). */
let installed: Pick<SecretStore, "locate" | "get" | "label"> | undefined;

export function installSecretStore(
	store: Pick<SecretStore, "locate" | "get" | "label"> | undefined,
): void {
	installed = store;
}

/** What a program started with a profile gets: its variables, and where its secrets are. */
export interface ProfileProcess {
	readonly env: Record<string, string>;
	readonly secrets: SecretLocations;
}

/** What of a profile its programs' environment is made from. */
export type ProcessProfile = Pick<
	AgentProfile,
	"displayName" | "env" | "args" | "secrets"
> & { readonly id: string };

/** A profile as settings have it, as `profileProcess` reads it. */
export function processProfileOf(
	profile: ConfiguredAgentProfile,
): ProcessProfile {
	return {
		id: profile.id,
		displayName: profile.display_name,
		env: new Map(Object.entries(profile.env)),
		args: profile.args,
		secrets: new Map(Object.entries(profile.secrets ?? {})),
	};
}

/**
 * `profileProcess`'s refusal of a profile that gives a key as plain text
 * (`plaintextSecretsProblem`): a fact of the settings, which a standing
 * notice already says (`profile-plaintext:<id>`), so a caller that asks
 * again and again (the usage readers) can tell it from a failure to say.
 */
export class PlaintextSecretRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "PlaintextSecretRefused";
	}
}

/**
 * A profile as the environment of a program DevHub starts with it on `host`:
 * the one place that is made. `host` is asked for only when the profile
 * names secrets: a profile without any needs nothing of the machine here.
 *
 * - A profile that gives a key as plain text (`plaintextSecretsProblem`) is
 *   refused, never started with it.
 * - Each of its `secrets` is where the reader on `host` finds it: this Mac's
 *   store itself here, which must be readable now by the reader's rule; a
 *   copy written from it into DevHub's directory there on another machine.
 *   One that cannot be is refused, by the variable and the place.
 */
export async function profileProcess(
	profile: ProcessProfile,
	machine: () => Pick<Runtime, "id" | "exec" | "where">,
	store = installed,
	unreadable: (
		location: SecretLocation,
	) => Promise<string | undefined> = secretUnreadable,
): Promise<ProfileProcess> {
	const problem = plaintextSecretsProblem(profile, profile);
	if (problem !== undefined) throw new PlaintextSecretRefused(problem);
	const env = Object.fromEntries(profile.env);
	if (profile.secrets.size === 0) return { env, secrets: {} };
	if (store === undefined) {
		throw new Error(
			`${profile.displayName} names secrets, and this DevHub has no secret store to find them in`,
		);
	}
	const host = machine();
	const secrets: Record<string, SecretLocation> = {};
	for (const [variable, name] of profile.secrets) {
		const here = store.locate(name);
		const why = await unreadable(here);
		if (why !== undefined) {
			throw new Error(
				`${variable} could not be read from ${describeLocation(here)} (${why}), so DevHub did not start ${profile.displayName} (put it there with: pbpaste | devhub --tell secrets set ${name})`,
			);
		}
		if (host.id === "local") {
			secrets[variable] = here;
			continue;
		}
		const value = await store.get(name);
		if (value === undefined || value === "") {
			throw new Error(
				`${variable} could not be read from DevHub's ${store.label} store, so DevHub did not start ${profile.displayName}${host.where} (put it there with: pbpaste | devhub --tell secrets set ${name})`,
			);
		}
		secrets[variable] = await placeSecret(host, name, value);
	}
	return { env, secrets };
}
