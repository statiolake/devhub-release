/**
 * A program an Agent (or the person) runs with secrets
 * (`devhub --tell secrets exec`; `docs/secrets.md`, "Programs";
 * `docs/decisions/secrets.md`, records 1 and 2): every value comes from a
 * reference of `[secrets] for_agents`, goes to the program as a variable
 * (`--env VAR=<reference>`) or on its stdin (`--stdin <reference>`), and
 * never into an argv, where any process of the machine could read it
 * (`ps`).
 *
 * In order, each refusal complete on its own (`CredentialRefused`):
 *
 * 1. An argv that holds a reference is refused: nothing is expanded in it.
 * 2. An Agent without `secrets_for_programs` is refused, the verb still
 *    there and saying how the grant is turned on. A caller that is not an
 *    Agent's terminal needs no grant (it has none to have), but is
 *    approved like any other: who a terminal is cannot be proven.
 * 3. Each reference must be one the person listed in `[secrets]
 *    for_agents` (`Credentials.agentRef`).
 * 4. The person approves this run (`Credentials.approveProgram`): the
 *    window's question naming the Agent, every reference, the whole argv
 *    and the directory, then Touch ID where there is one;
 *    `remember_until_quit` relaxes it.
 * 5. The grant is looked at again (it may have gone while the person was
 *    asked), and only then is each value resolved.
 * 6. The program runs on the machine the caller runs on, in the directory
 *    it ran in, in that machine's login environment, with no terminal (its
 *    output is not a TTY). Each variable is delivered as a launch's are
 *    (`secretLaunch.ts`): a 0600 file of DevHub's own that a few lines of
 *    shell read and delete just before the program starts; whatever the
 *    start leaves is removed after it. The stdin value goes down the
 *    program's stdin pipe.
 * 7. Its stdout and stderr come back as the answer, which `TellService.run`
 *    masks with main's redaction set as it masks every answer. An output cut
 *    at the cap drops the tail where a value's head could stand unmatched.
 *
 * Every run, approved or refused, is a line of `credentials-audit.jsonl`
 * (`secrets log`), with the argv, the directory and the references, never a
 * value.
 */

import {
	secretsForProgramsRefusal,
	type AgentGrant,
} from "../../model/browserAccess.js";
import type { SecretRef } from "../../model/secretRef.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import {
	CredentialRefused,
	quoteWord,
	type ApprovedVia,
	type Credentials,
} from "./credentials.js";
import {
	freshSlot,
	placeSecret,
	withSecretReader,
	type SecretLocations,
} from "./secretLaunch.js";
import type { SecretValue } from "./secretValue.js";

/** How long a program may run before DevHub stops it. */
export const EXEC_TIMEOUT_MS = 10 * 60_000;
/** How much of its stdout and stderr is read. */
export const EXEC_STDOUT_BYTES = 1024 * 1024;
export const EXEC_STDERR_BYTES = 256 * 1024;

/** What `secrets exec` asks for, as the CLI parsed it. */
export interface ExecAsk {
	/** The asking Agent; undefined: a terminal that is not an Agent's. */
	readonly agentId: string | undefined;
	/** Its name, or what a terminal that is not an Agent's is called. */
	readonly agentName: string;
	/** Where the question is shown. */
	readonly workspaceId: string;
	readonly env: readonly { readonly name: string; readonly ref: string }[];
	readonly stdin?: string;
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly gone?: AbortSignal;
}

export interface ExecPorts {
	readonly credentials: Credentials;
	/** The Agent's grants now (`BrowserHost.grants`). */
	grants(agentId: string): readonly AgentGrant[];
	/** How the person checks a grant, as the command line labels it. */
	toggle(grant: AgentGrant): string;
	/** The machine the caller runs on. */
	readonly runtime: Pick<Runtime, "exec" | "where">;
}

/** What the program did. */
export interface ExecOutcome {
	readonly command: string;
	readonly directory: string;
	readonly via: ApprovedVia;
	/** Its exit code; null when a signal ended it. */
	readonly code: number | null;
	readonly signal: string | null;
	readonly stdout: string;
	readonly stderr: string;
	/** Which output was cut at its cap. */
	readonly cut: readonly ("stdout" | "stderr")[];
}

/** A secret reference standing in an argv word: `devhub://…`, `op://…`. */
const REFERENCE_IN_WORD = /(?:^|[^A-Za-z0-9+.-])(?:devhub|op):\/\//u;

/** The first word of `argv` that holds a secret reference, if one does. */
export function argvReference(argv: readonly string[]): string | undefined {
	return argv.find((word) => REFERENCE_IN_WORD.test(word));
}

/** What an Agent reads when a word of its argv holds a reference. */
export function argvReferenceRefusal(word: string): string {
	return `コマンドの引数 ${JSON.stringify(word)} にシークレットの参照があるため、実行しませんでした。DevHub は引数の中の参照を値に置き換えません: 引数はマシンのどのプロセスからも見える (ps) ため、シークレットは引数には入れません。値は --env <VAR>=<参照> で環境変数として、または --stdin <参照> で標準入力として渡し、プログラムにはそこから読ませてください (curl なら、ヘッダーの行全体を保存した参照を --stdin で渡し -H @- で読む)。引数でしか受け取れないプログラムには、secrets exec では渡せません。`;
}

/** `ok` on the log, or why not. */
type Outcome = "ok" | "refused" | "failed";

/**
 * Run `ask.argv` with its secrets, after the checks and the person's
 * approval above. Throws a `CredentialRefused` for every refusal; a program
 * that ran comes back whatever its exit code.
 */
export async function execWithSecrets(
	ports: ExecPorts,
	ask: ExecAsk,
): Promise<ExecOutcome> {
	const { credentials } = ports;
	const command = ask.argv.map((word) => quoteWord(word)).join(" ");
	const directory = `${ask.cwd}${ports.runtime.where}`;
	const given = [
		...ask.env.map((one) => `${one.name}=${one.ref}`),
		...(ask.stdin === undefined ? [] : [`標準入力=${ask.stdin}`]),
	].join("、");
	const log = (outcome: Outcome, detail: string) => {
		credentials.record({
			agentId: ask.agentId ?? "(エージェントでない端末)",
			road: "cli",
			action: "secrets-exec",
			url: directory,
			target: `${command} [${given}]`,
			outcome,
			detail,
		});
	};
	const refuse = (message: string): never => {
		log("refused", message);
		throw new CredentialRefused(message);
	};
	const granted = () =>
		ask.agentId === undefined ||
		ports.grants(ask.agentId).includes("secrets_for_programs");

	const word = argvReference(ask.argv);
	if (word !== undefined) refuse(argvReferenceRefusal(word));
	if (!granted())
		refuse(secretsForProgramsRefusal(ask.agentName, given, ports.toggle));
	let env: { readonly name: string; readonly ref: SecretRef }[];
	let stdinRef: SecretRef | undefined;
	try {
		const notDone = "渡しませんでした (何も実行していません)";
		env = ask.env.map((one) => ({
			name: one.name,
			ref: credentials.agentRef(one.ref, notDone),
		}));
		stdinRef =
			ask.stdin === undefined
				? undefined
				: credentials.agentRef(ask.stdin, notDone);
	} catch (failure: unknown) {
		return refuse(failure instanceof Error ? failure.message : String(failure));
	}

	let via: ApprovedVia;
	try {
		via = await credentials.approveProgram({
			agentId: ask.agentId,
			agentName: ask.agentName,
			workspaceId: ask.workspaceId,
			env,
			...(stdinRef === undefined ? {} : { stdin: stdinRef }),
			argv: ask.argv,
			cwd: ask.cwd,
			where: ports.runtime.where,
			...(ask.gone === undefined ? {} : { gone: ask.gone }),
		});
	} catch (failure: unknown) {
		return refuse(failure instanceof Error ? failure.message : String(failure));
	}
	// The grant may have gone while the person was asked.
	if (!granted())
		refuse(secretsForProgramsRefusal(ask.agentName, given, ports.toggle));

	const why = `${ask.agentName} の secrets exec (${ask.argv[0] ?? ""})`;
	let values: { readonly name: string; readonly value: SecretValue }[];
	let stdin: SecretValue | undefined;
	try {
		values = [];
		for (const one of env)
			values.push({
				name: one.name,
				value: await credentials.resolveRef(one.ref, why, "実行していません"),
			});
		stdin =
			stdinRef === undefined
				? undefined
				: await credentials.resolveRef(stdinRef, why, "実行していません");
	} catch (failure: unknown) {
		return refuse(failure instanceof Error ? failure.message : String(failure));
	}

	const approved = `承認: ${viaWords(via)}`;
	try {
		const outcome = await run(ports.runtime, ask, values, stdin, credentials);
		log(
			"ok",
			`${approved}、${outcome.signal === null ? `終了コード ${String(outcome.code)}` : `シグナル ${outcome.signal}`}`,
		);
		return { command, directory, via, ...outcome };
	} catch (failure: unknown) {
		const message =
			failure instanceof Error ? failure.message : String(failure);
		log("failed", `${approved}、${message}`);
		throw new CredentialRefused(
			`${command} を ${directory} で実行できませんでした: ${message}`,
		);
	}
}

/** How an approval was given, as the log and the answer say it. */
function viaWords(via: ApprovedVia): string {
	switch (via) {
		case "touch-id":
			return "Touch ID";
		case "dialog":
			return "ダイアログのボタン";
		case "remembered":
			return "DevHub を終えるまで覚えた承認";
	}
}

/** The program itself: delivered, run, its delivery files gone after. */
async function run(
	runtime: Pick<Runtime, "exec" | "where">,
	ask: ExecAsk,
	values: readonly { readonly name: string; readonly value: SecretValue }[],
	stdin: SecretValue | undefined,
	credentials: Credentials,
): Promise<Omit<ExecOutcome, "command" | "directory" | "via">> {
	const slot = freshSlot();
	const locations: Record<string, string> = {};
	const cancel = new CancellationToken();
	const stop = () => {
		cancel.cancel();
	};
	ask.gone?.addEventListener("abort", stop, { once: true });
	try {
		for (const { name, value } of values)
			locations[name] = await placeSecret(runtime, `${slot}.${name}`, value);
		const result = await runtime.exec({
			argv: withSecretReader(ask.argv, locations as SecretLocations),
			cwd: ask.cwd,
			stdin:
				stdin === undefined
					? new Uint8Array()
					: Buffer.from(stdin.reveal("program"), "utf8"),
			deadline: OperationDeadline.in(EXEC_TIMEOUT_MS),
			cancel,
			limits: {
				stdoutBytes: EXEC_STDOUT_BYTES,
				stderrBytes: EXEC_STDERR_BYTES,
				overflow: { kind: "truncate" },
			},
		});
		const held = Math.max(0, credentials.redactions.longest() - 1);
		const cut: ("stdout" | "stderr")[] = [];
		const text = (
			bytes: Buffer,
			cap: number,
			which: "stdout" | "stderr",
		): string => {
			const read = bytes.toString("utf8");
			if (bytes.length < cap) return read;
			cut.push(which);
			return `${read.slice(0, Math.max(0, read.length - held))}\n… (${String(cap)} バイトで切り詰めました)`;
		};
		return {
			code: result.code,
			signal: result.signal,
			stdout: text(result.stdout, EXEC_STDOUT_BYTES, "stdout"),
			stderr: text(result.stderr, EXEC_STDERR_BYTES, "stderr"),
			cut,
		};
	} finally {
		ask.gone?.removeEventListener("abort", stop);
		// A start that never read its files (the directory was not there,
		// the program was stopped first) leaves them: gone now, not in ten
		// minutes.
		const left = Object.values(locations);
		if (left.length > 0)
			await runtime
				.exec({
					argv: ["rm", "-f", "--", ...left],
					deadline: OperationDeadline.in(30_000),
					cancel: new CancellationToken(),
					limits: {
						stdoutBytes: 4096,
						stderrBytes: 4096,
						overflow: { kind: "truncate" },
					},
				})
				.catch(() => undefined);
	}
}

/**
 * The answer an Agent reads: what ran, how it was approved, how it ended,
 * and its output. Masked by `TellService.run` on its way out.
 */
export function execAnswer(outcome: ExecOutcome): {
	readonly message: string;
	readonly data: Record<string, unknown>;
} {
	const ended =
		outcome.signal === null
			? `終了コード ${String(outcome.code)}`
			: `シグナル ${outcome.signal} で終了`;
	const section = (name: string, text: string) =>
		text === ""
			? `### ${name}\n(なし)`
			: `### ${name}\n${text.replace(/\n$/u, "")}`;
	return {
		message: [
			`### Result\n${outcome.command} を ${outcome.directory} でシークレットを渡して実行しました (${viaWords(outcome.via)})。${ended}。出力の中のシークレットの値は ●●●● (n 文字) に置き換えています。`,
			section("stdout", outcome.stdout),
			section("stderr", outcome.stderr),
		].join("\n"),
		data: {
			command: outcome.command,
			directory: outcome.directory,
			approvedVia: outcome.via,
			exitCode: outcome.code,
			signal: outcome.signal,
			stdout: outcome.stdout,
			stderr: outcome.stderr,
			cut: outcome.cut,
		},
	};
}
