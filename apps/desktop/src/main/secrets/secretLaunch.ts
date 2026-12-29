/**
 * A profile's secrets on their way to a program DevHub starts
 * (`[[agent_profiles]] secret_env`, `[orchestrator] secret_env`): the one
 * place a profile becomes a process's environment, for an Agent's session and
 * for every program DevHub runs beside it with the same profile (a quick
 * answer, a session listing, a usage reader, an MCP sign-in).
 *
 * Main resolves each reference at each start (`resolver.ts`) and hands the
 * value over in a file of DevHub's own directory on the machine the program
 * runs on, `~/.devhub/secrets/<slot>.<VARIABLE>` (`placeSecret`): written
 * over the connection's stdin, never on a command line, 0600 in a 0700
 * directory. A few lines of shell there read it into its variable and delete
 * it just before the program starts (`secretReaderLines`): in an Agent's
 * launch script, in a GUI Agent's host before each start of its CLI, and in
 * front of any other program (`withSecretReader`). So the value is on the
 * machine's disk from its write until the launch reads it, not for the
 * program's life. A file left by a start that never read it is swept by the
 * next placement on that machine once it is `SWEEP_MINUTES` old.
 *
 * A GUI Agent's host reads its files at the same paths at every start of its
 * CLI (its reader is fixed when the host starts), so each of its starts
 * places them again under the Agent's own slot first (`profileProcess` with
 * the Agent's id); any other program gets a slot of its own, at random.
 */

import { SECRET_FILE_MODES, SECRET_FILE_MODES_SAID } from "./secretFile.js";
import { PROBE_LIMITS } from "../runtime/remoteScript.js";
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
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	SecretMissing,
	SecretRefused,
	type SecretResolver,
} from "./resolver.js";
import type { SecretValue } from "./secretValue.js";
import { Refusal } from "../../model/refusal.js";
import { unreadReason } from "../failureReason.js";

/**
 * Each variable, by the file its value is delivered in on the machine the
 * program runs on (`placeSecret`).
 */
export type SecretLocations = Readonly<Record<string, string>>;

const OF_ITS_MODE = SECRET_FILE_MODES.map(
	(mode) => `-perm ${mode.toString(8)}`,
).join(" -o ");

/**
 * The lines that read each secret into its variable, delete its file and
 * export it, for `sh`.
 *
 * The file must be a regular file of this login's own, 0600 or 0400, as
 * `placeSecret` writes it. It is deleted whether or not it could be read. One
 * that cannot be read, or reads empty, stops the start with a sentence that
 * names the variable and the file, never what it holds.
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
 * `argv` behind the reader: `sh` reads the secrets, then becomes the program.
 * `without` names variables the program must not find in the environment it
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

/** A small command on a delivery file: how long it may take, and how much it may say. */
const briefly = () =>
	({
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: PROBE_LIMITS,
	}) as const;

/** Take delivery files no start read away now, rather than at the next sweep. */
export async function dropSecrets(
	host: Pick<Runtime, "exec">,
	files: readonly string[],
): Promise<void> {
	if (files.length === 0) return;
	await host
		.exec({ argv: ["rm", "-f", "--", ...files], ...briefly() })
		.catch(() => undefined);
}

/**
 * Write one secret into DevHub's own directory on `host` (this Mac or
 * another machine), `~/.devhub/secrets/<file>`, for the program about to start
 * there to read and delete (`secretReaderLines`), and say where it is: the
 * value on the connection's stdin (`umask 077; cat >`), never in an argv.
 * The directory is this login's own, 0700 and no link (`privateDirectoryLines`); the value
 * goes into a file of its own made there
 * (named by a random token DevHub sends, made exclusively), 0600, which is
 * renamed into place, so two placements at once each write whole and the
 * last one stays. The value's length goes ahead of it, as the first line of
 * stdin: what arrives short (a connection cut while it was sent) is refused,
 * never kept. One that fails, or is ended by a hang-up, an interrupt or a
 * termination, removes its temporary file: the clean-up is in place, knowing
 * the file's name, before the file is made. A kill no shell can catch
 * (SIGKILL) leaves it, as a dotted file the next placement sweeps.
 *
 * Each placement first sweeps the directory of files older than
 * `SWEEP_MINUTES`: a delivery is read within seconds, so an older one is a
 * start's that never read it (or a copy an earlier DevHub kept there).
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
		'[ ! -L "$f" ] || { printf "%s\\n" "$f はシンボリックリンクです。DevHub はシークレットを自分のファイルにだけ書きます" >&2; exit 1; }',
		'[ ! -d "$f" ] || { printf "%s\\n" "$f はフォルダです。DevHub はシークレットを自分のファイルにだけ書きます" >&2; exit 1; }',
		// The length, as the first line of stdin, then the value itself.
		'IFS= read -r want || { printf "%s\\n" "DevHub がシークレットの前に長さを送らなかったため、何も保存しませんでした" >&2; exit 1; }',
		// What came in its place is never said: it may be the secret itself.
		'case $want in "" | *[!0-9]*) printf "%s\\n" "DevHub がシークレットの前に送った長さを読めなかったため、何も保存しませんでした" >&2; exit 1 ;; esac',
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
		'[ "$n" = "$want" ] || { printf "%s\\n" "DevHub が送ったシークレットは $want バイトで、届いたのは $n バイトだったため、何も保存しませんでした" >&2; exit 1; }',
		'chmod 600 "$t" && mv -f "$t" "$f" || exit 1',
		"trap - EXIT HUP INT TERM",
		'printf "%s\\n" "$f"',
	].join("\n");
	const bytes = Buffer.from(value.reveal("program"), "utf8");
	const result = await host.exec({
		argv: machineScript(script, [file, freshSlot()], "devhub-secret"),
		stdin: Buffer.concat([Buffer.from(`${String(bytes.length)}\n`), bytes]),
		...briefly(),
	});
	const path = result.stdout.toString("utf8").trim();
	if (result.code !== 0 || path === "") {
		const said = programSaid(result.stderr.toString("utf8"));
		const failed = `DevHub はシークレットを渡すファイル ${file} を ${machinePrefix(host.names)}~/${LIVE_DIRECTORY.secrets} に置けませんでした`;
		throw new Refusal(
			`${failed}${said === "" ? "" : `: ${said}`}`,
			`${failed}。`,
		);
	}
	return path;
}

/**
 * Every variable of one start, placed under `slot`: all of them, or none
 * left on `host` when one cannot be.
 */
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

/** A slot for a program's own delivery files: at random. */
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

/** What a program started with a profile gets: its variables, and where its secrets are. */
export interface ProfileProcess {
	readonly env: Record<string, string>;
	readonly secrets: SecretLocations;
}

/** What of a profile its programs' environment is made from. */
export type ProcessProfile = Pick<
	AgentProfile,
	"displayName" | "env" | "args" | "secretEnv"
> & { readonly id: AgentProfileId };

/** A profile as settings have it, as `profileProcess` reads it. */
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

/**
 * A profile's own variables, without its secrets. One that gives a key as
 * plain text (`plaintextSecretsProblem`) is refused.
 */
export function profileEnvironment(
	profile: ProcessProfile,
): Record<string, string> {
	const env = Object.fromEntries(profile.env);
	const problem = plaintextSecretsProblem(profile, { env, args: profile.args });
	if (problem !== undefined) throw new PlaintextSecretRefused(problem);
	return env;
}

/**
 * A profile as the environment of a program DevHub starts with it on `host`:
 * the one place that is made. `host` is asked for only when the profile
 * names secrets: a profile without any needs nothing of the machine here.
 *
 * - A profile that gives a key as plain text (`plaintextSecretsProblem`) is
 *   refused, never started with it.
 * - Each of its `secretEnv` is resolved now and placed on `host` for the
 *   program's launch to read and delete: under `slot` (`<slot>.<VARIABLE>`),
 *   the Agent's id for a GUI Agent's host, whose reader reads the same paths
 *   at every start; a fresh one for any other program. One that cannot be
 *   resolved or placed is refused, saying which and why, and those placed
 *   before it are taken away again: no start will read them.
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
