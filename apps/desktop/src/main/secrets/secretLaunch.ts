/**
 * A profile's secrets on their way to a program DevHub starts
 * (`docs/secrets.md`, "Delivery to a program"): the one place a profile becomes
 * a process's environment, for an Agent's session and for every program DevHub
 * runs beside it with the same profile.
 */

import { briefly } from "../runtime/briefly.js";
import { SECRET_FILE_MODES, SECRET_FILE_MODES_SAID } from "./secretFile.js";
import type { AgentProfileId } from "../../model/ids.js";
import { machineScript } from "../runtime/machineScript.js";
import { programSaid } from "../../model/programSaid.js";
import { LIVE_DIRECTORY } from "../runtime/machineHome.js";
import { randomBytes } from "node:crypto";

import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { failureText } from "../../model/failure.js";
import {
	plaintextSecretsProblem,
	SWEEP_MINUTES,
} from "../../model/profileSecrets.js";
import {
	type AgentProfile,
	isEnvironmentName,
	mustBeEnvironmentName,
} from "../../model/agentProfile.js";
import { secretRef } from "../../model/secretRef.js";
import { shellQuote } from "../../model/shellQuote.js";
import { privateDirectoryLines } from "../runtime/privateDirectory.js";
import { type Runtime } from "../runtime/runtime.js";
import { machinePrefix } from "../../model/machineName.js";
import {
	SecretMissing,
	SecretRefused,
	type SecretResolver,
} from "./resolver.js";
import type { SecretValue } from "./secretValue.js";
import { Refusal } from "../../model/refusal.js";
import { unreadReason } from "../failureReason.js";
import { succeeded } from "../../model/endedWords.js";

/** The file each variable's value is delivered in. */
export type SecretLocations = Readonly<Record<string, string>>;

const OF_ITS_MODE = SECRET_FILE_MODES.map(
	(mode) => `-perm ${mode.toString(8)}`,
).join(" -o ");

/**
 * `sh` lines that read each secret into its variable. Its file is deleted
 * whether or not it could be read, and a refusal names the variable and the
 * file, never what it holds.
 */
export function secretReaderLines(secrets: SecretLocations): string[] {
	return Object.entries(secrets).flatMap(([name, file]) => {
		mustBeEnvironmentName(name);
		const path = shellQuote(file);
		const refuse = (why: string) =>
			`{ rm -f -- ${path}; echo ${shellQuote(`DevHub が ${name} を渡すファイル ${file} を読めなかったため${why}、コマンドを始めませんでした。DevHub からもう一度起動してください (DevHub は起動のたびにこのファイルを置き直します)。`)} >&2; exit 1; }`;
		return [
			`[ -n "$(find ${path} -prune -type f -user "$(id -u)" \\( ${OF_ITS_MODE} \\) 2>/dev/null)" ] || ${refuse(` (ないか、このログインが持つ ${SECRET_FILE_MODES_SAID} のファイルではない)`)}`,
			`${name}=$(cat -- ${path}); devhub_read=$?; rm -f -- ${path}`,
			`[ "$devhub_read" = 0 ] && [ -n "$${name}" ] || ${refuse("")}`,
			`unset devhub_read`,
			`export ${name}`,
		];
	});
}

/**
 * `without`: variables the program must not find in the environment it
 * inherits, wherever they come from.
 */
export function withSecretReader(
	argv: readonly string[],
	secrets: SecretLocations,
	without: readonly string[] = [],
): readonly string[] {
	if (Object.keys(secrets).length === 0) return argv;
	return machineScript(
		[
			...(without.length === 0 ? [] : [`unset ${without.join(" ")}`]),
			...secretReaderLines(secrets),
			'exec "$@"',
		].join("\n"),
		argv,
		"devhub-secrets",
	);
}

const DELIVERY_FILE_MS = 30_000;

/** Take delivery files no start read away now, rather than at the next sweep. */
export async function dropSecrets(
	host: Pick<Runtime, "exec">,
	files: readonly string[],
): Promise<void> {
	if (files.length === 0) return;
	await host
		.exec({ argv: ["rm", "-f", "--", ...files], ...briefly(DELIVERY_FILE_MS) })
		.catch(() => undefined);
}

const OWN_FILE_ONLY = "DevHub はシークレットを自分のファイルにだけ書きます";

/**
 * Write one secret into DevHub's own directory on `host`, and say where it is:
 * the value on the connection's stdin, never in an argv.
 *
 * It goes into a file of its own, renamed into place, so two placements at once
 * each write whole and the last one stays. Its length goes ahead of it: what
 * arrives short (a connection cut while it was sent) is refused, never kept. A
 * kill no shell can catch (SIGKILL) leaves the file, a dotted one the next
 * placement sweeps.
 *
 * A delivery is read within seconds, so one older than `SWEEP_MINUTES` is a
 * start's that never read it.
 */
export async function placeSecret(
	host: Pick<Runtime, "exec" | "names">,
	file: string,
	value: SecretValue,
): Promise<string> {
	if (!isDeliveryFile(file))
		throw new Error(`${JSON.stringify(file)} is not a delivery file's name`);
	const script = [
		"set -u",
		"umask 077",
		`d="$HOME/${LIVE_DIRECTORY.secrets}"`,
		...privateDirectoryLines('"$d"', "secrets"),
		`find "$d" -type f -mmin +${String(SWEEP_MINUTES)} -exec rm -f {} + 2>/dev/null`,
		'f="$d/$1"',
		`[ ! -L "$f" ] || { printf "%s\\n" "$f はシンボリックリンクです。${OWN_FILE_ONLY}" >&2; exit 1; }`,
		`[ ! -d "$f" ] || { printf "%s\\n" "$f はフォルダです。${OWN_FILE_ONLY}" >&2; exit 1; }`,
		'IFS= read -r want || { printf "%s\\n" "DevHub がシークレットの前に長さを送らなかったため、何も保存しませんでした" >&2; exit 1; }',
		// What came in its place is never said: it may be the secret itself.
		'case $want in "" | *[!0-9]*) printf "%s\\n" "DevHub がシークレットの前に送った長さを読めなかったため、何も保存しませんでした" >&2; exit 1 ;; esac',
		// Made exclusively: a name taken fails, never overwrites. A random token
		// DevHub sends (`$2`) names it, since a process id is unique only in one
		// PID namespace and two hosts may share this home; and the clean-up knows
		// the name before the file is made, so no hang-up between the two leaves it
		// behind, as one with `t=$(mktemp …)` would.
		't="$d/.devhub-secret.$2"',
		"trap 'rm -f \"$t\"' EXIT",
		"trap 'rm -f \"$t\"; exit 129' HUP",
		"trap 'rm -f \"$t\"; exit 130' INT",
		"trap 'rm -f \"$t\"; exit 143' TERM",
		'(set -C && : >"$t") || exit 1',
		'cat >"$t" || exit 1',
		'n=$(wc -c <"$t" | tr -d " ")',
		'[ "$n" = "$want" ] || { printf "%s\\n" "DevHub が送ったシークレットは $want バイトで、届いたのは $n バイトだったため、何も保存しませんでした" >&2; exit 1; }',
		'chmod 600 "$t" && mv -f "$t" "$f" || exit 1',
		"trap - EXIT HUP INT TERM",
		'printf "%s\\n" "$f"',
	].join("\n");
	const bytes = Buffer.from(value.reveal("program"), "utf8");
	const result = await host.exec({
		argv: machineScript(script, [file, freshSlot()], "devhub-secret"),
		stdin: Buffer.concat([Buffer.from(`${String(bytes.length)}\n`), bytes]),
		...briefly(DELIVERY_FILE_MS),
	});
	const path = result.stdout.toString("utf8").trim();
	if (!succeeded(result) || path === "") {
		const said = programSaid(result.stderr.toString("utf8"));
		const failed = `DevHub はシークレットを渡すファイル ${file} を ${machinePrefix(host.names)}~/${LIVE_DIRECTORY.secrets} に置けませんでした`;
		throw new Refusal(
			`${failed}${said === "" ? "" : `: ${said}`}`,
			`${failed}。`,
		);
	}
	return path;
}

/** All of them, or none left on `host` when one cannot be placed. */
export async function placeSecrets(
	host: Pick<Runtime, "exec" | "names">,
	slot: string,
	values: readonly (readonly [string, SecretValue])[],
): Promise<SecretLocations> {
	const placed: Record<string, string> = {};
	try {
		for (const [name, value] of values)
			placed[name] = await placeSecret(host, `${slot}.${name}`, value);
	} catch (failure: unknown) {
		await dropSecrets(host, Object.values(placed));
		throw failure;
	}
	return placed;
}

/** A delivery file's name: `<slot>.<VARIABLE>`, nothing a path could climb out of. */
function isDeliveryFile(file: string): boolean {
	const dot = file.indexOf(".");
	return (
		/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(file.slice(0, Math.max(0, dot))) &&
		isEnvironmentName(file.slice(dot + 1))
	);
}

export function freshSlot(): string {
	return randomBytes(12).toString("hex");
}

/** The resolver launches resolve through: main's (`appController`). */
let installed: Pick<SecretResolver, "resolve"> | undefined;

export function installSecretResolver(
	resolver: Pick<SecretResolver, "resolve"> | undefined,
): void {
	installed = resolver;
}

export interface ProfileProcess {
	readonly env: Record<string, string>;
	readonly secrets: SecretLocations;
}

export type ProcessProfile = Pick<
	AgentProfile,
	"displayName" | "env" | "args" | "secretEnv"
> & { readonly id: AgentProfileId };

export function processProfileOf(
	profile: ConfiguredAgentProfile,
): ProcessProfile {
	return {
		id: profile.id,
		displayName: profile.display_name,
		env: new Map(Object.entries(profile.env)),
		args: profile.args,
		secretEnv: new Map(Object.entries(profile.secret_env ?? {})),
	};
}

/**
 * `profileProcess`'s refusal of a profile that gives a key as plain text
 * (`plaintextSecretsProblem`): a fact of the settings, which a standing
 * notice already says (`profile-plaintext:<id>`), so a caller that asks
 * again and again (the usage readers) can tell it from a failure to say.
 */
export class PlaintextSecretRefused extends Refusal {
	constructor(message: string) {
		super(message);
		this.name = "PlaintextSecretRefused";
	}
}

export function profileEnvironment(
	profile: ProcessProfile,
): Record<string, string> {
	const env = Object.fromEntries(profile.env);
	const problem = plaintextSecretsProblem(profile, { env, args: profile.args });
	if (problem !== undefined) throw new PlaintextSecretRefused(problem);
	return env;
}

/**
 * `machine` is asked for only when the profile names secrets: one without any
 * needs nothing of the machine here. `slot` is the Agent's id for a GUI Agent's
 * host, whose reader reads the same paths at every start.
 */
export async function profileProcess(
	profile: ProcessProfile,
	machine: () => Pick<Runtime, "exec" | "names">,
	slot: string = freshSlot(),
	resolver = installed,
): Promise<ProfileProcess> {
	const env = profileEnvironment(profile);
	if (profile.secretEnv.size === 0) return { env, secrets: {} };
	if (resolver === undefined) {
		throw new Refusal(
			`${profile.displayName} はシークレットを使いますが、この DevHub にはシークレットを読む仕組みがまだ用意されていないため、始めませんでした。DevHub の起動が終わってから、もう一度試してください。`,
		);
	}
	const host = machine();
	const values: (readonly [string, SecretValue])[] = [];
	for (const [variable, ref] of profile.secretEnv) {
		let value: SecretValue;
		try {
			value = await resolver.resolve(
				secretRef(ref),
				`${profile.displayName} の secret_env.${variable}`,
			);
		} catch (failure: unknown) {
			const refused = `DevHub は ${machinePrefix(host.names)}${profile.displayName} を始めませんでした。`;
			const message = `${refused}${failureText(failure)}`;
			const shown = `${refused}${unreadReason(failure, `secret_env.${variable} of ${profile.displayName}`)}`;
			throw failure instanceof SecretMissing
				? new SecretMissing(failure.ref, message, shown)
				: new SecretRefused(message, shown);
		}
		values.push([variable, value]);
	}
	return { env, secrets: await placeSecrets(host, slot, values) };
}

/**
 * What a program of `profile`'s runs with where DevHub starts it itself, by no
 * session's own environment: a CLI asked for its limits or its sessions, a
 * one-shot run. The machine's launch environment, `under` over it (what the
 * profile may say otherwise: an Agent's shell), and the profile's own last. An
 * Agent and a terminal have the machine's from the session they run in.
 *
 * `CLAUDE_CODE_SHELL` (`Runtime.claudeShell`) is for a Claude that runs
 * commands: one only asked something is started without it, and so does not
 * fail where DevHub's bash is missing.
 */
export async function profileRun(
	profile: ProcessProfile,
	runtime: Pick<Runtime, "exec" | "names" | "environment">,
	under: Readonly<Record<string, string>> = {},
): Promise<ProfileProcess> {
	const started = await profileProcess(profile, () => runtime);
	return {
		env: { ...(await runtime.environment()), ...under, ...started.env },
		secrets: started.secrets,
	};
}
