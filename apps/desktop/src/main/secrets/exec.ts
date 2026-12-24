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
 *    masks (`handedOut.ts`) as it masks every answer. An output cut
 *    at the cap drops the tail where a value's head could stand unmatched.
 *
 * Every run, approved or refused, is a line of `credentials-audit.jsonl`
 * (`secrets log`), with the argv, the directory and the references, never a
 * value.
 */

import type { OutputStream } from "../terminal/childRun.js";
import { type ProgramEnded, endedWords } from "../../model/endedWords.js";
import { failureText } from "../../model/failure.js";
import {
	SECRET_NOT_HANDED,
	secretsForProgramsRefusal,
	type AgentGrant,
} from "../../model/grants.js";
import { type SecretRef, holdsReference } from "../../model/secretRef.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { handedOut } from "./handedOut.js";
import { handOut } from "./handOut.js";
import {
	CredentialRefused,
	programWords,
	viaWords,
	type ApprovedVia,
	type Credentials,
	type ProgramRequest,
} from "./credentials.js";
import {
	freshSlot,
	dropSecrets,
	placeSecret,
	withSecretReader,
	type SecretLocations,
} from "./secretLaunch.js";
import type { SecretValue } from "./secretValue.js";
import { EXEC_TIMEOUT_MS } from "../../model/verbCards.js";

/** How much of its stdout and stderr is read. */
export const EXEC_STDOUT_BYTES = 1024 * 1024;
export const EXEC_STDERR_BYTES = 256 * 1024;

/**
 * What `secrets exec` asks for, as the CLI parsed it: its references are text.
 * Once each is known to be one an Agent may use, it is the `ProgramRequest`
 * everything after goes by.
 */
export interface ExecAsk {
	/** The asking Agent; undefined: a terminal that is not an Agent's. */
	readonly agentId: string | undefined;
	/** Its name, or what a terminal that is not an Agent's is called. */
	readonly agentName: string;
	/** Where it asks from; undefined: no Workspace of DevHub's. */
	readonly workspaceId: string | undefined;
	readonly env: readonly { readonly name: string; readonly ref: string }[];
	readonly stdin?: string;
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly gone?: AbortSignal;
}

export interface ExecPorts {
	readonly credentials: Credentials;
	/** The Agent's grants now (`BrowserAgents.grants`). */
	grants(agentId: string): readonly AgentGrant[];
	/** How the person checks a grant, as the command line labels it. */
	toggle(grant: AgentGrant): string;
	/** The machine the caller runs on. */
	readonly runtime: Pick<Runtime, "exec" | "names">;
}

/** What the program did. */
export interface ExecOutcome extends ProgramEnded {
	readonly command: string;
	readonly directory: string;
	readonly via: ApprovedVia;
	readonly stdout: string;
	readonly stderr: string;
	/** Which output was cut at its cap. */
	readonly cut: readonly OutputStream[];
}

/** The first word of `argv` that holds a secret reference, if one does. */
export function argvReference(argv: readonly string[]): string | undefined {
	return argv.find(holdsReference);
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
	const { command, directory, given } = programWords(ask, ports.runtime.names);
	const log = (outcome: Outcome, detail: string) => {
		credentials.record({
			by:
				ask.agentId === undefined
					? { kind: "terminal" }
					: { kind: "agent", agentId: ask.agentId },
			road: "cli",
			action: "secrets-exec",
			url: directory,
			target: `${command} [${given}]`,
			outcome,
			detail,
		});
	};
	const refused = (failure: unknown) => {
		log("refused", failureText(failure));
	};

	const word = argvReference(ask.argv);
	if (word !== undefined) {
		const failure = new CredentialRefused(argvReferenceRefusal(word));
		refused(failure);
		throw failure;
	}
	return handOut({
		noGrant: () =>
			ask.agentId === undefined ||
			ports.grants(ask.agentId).includes("secrets_for_programs")
				? undefined
				: secretsForProgramsRefusal(ask.agentName, given, ports.toggle),
		approve: async () => {
			const { stdin, ...rest } = ask;
			const request: ProgramRequest = {
				...rest,
				env: ask.env.map((one) => ({
					name: one.name,
					ref: credentials.agentRef(one.ref, SECRET_NOT_HANDED),
				})),
				...(stdin === undefined
					? {}
					: { stdin: credentials.agentRef(stdin, SECRET_NOT_HANDED) }),
				machine: ports.runtime.names,
			};
			return { request, via: await credentials.approveProgram(request) };
		},
		refused,
		give: async ({ request, via }) => {
			const value = (ref: SecretRef) =>
				credentials.resolveRef(
					ref,
					`${request.agentName} の secrets exec (${request.argv[0] ?? ""})`,
					"実行していません",
				);
			const values: { readonly name: string; readonly value: SecretValue }[] =
				[];
			let stdin: SecretValue | undefined;
			try {
				for (const one of request.env)
					values.push({ name: one.name, value: await value(one.ref) });
				if (request.stdin !== undefined) stdin = await value(request.stdin);
			} catch (failure: unknown) {
				refused(failure);
				throw failure;
			}
			const approved = `承認: ${viaWords(via)}`;
			try {
				const outcome = await run(ports.runtime, request, values, stdin);
				log("ok", `${approved}、${endedWords(outcome)}`);
				return { command, directory, via, ...outcome };
			} catch (failure: unknown) {
				const message = failureText(failure);
				log("failed", `${approved}、${message}`);
				throw new CredentialRefused(
					`${command} を ${directory} で実行できませんでした: ${message}`,
				);
			}
		},
	});
}

/** The program itself: delivered, run, its delivery files gone after. */
async function run(
	runtime: Pick<Runtime, "exec" | "names">,
	request: ProgramRequest,
	values: readonly { readonly name: string; readonly value: SecretValue }[],
	stdin: SecretValue | undefined,
): Promise<Omit<ExecOutcome, "command" | "directory" | "via">> {
	const slot = freshSlot();
	const locations: Record<string, string> = {};
	const cancel = new CancellationToken();
	const stop = () => {
		cancel.cancel();
	};
	request.gone?.addEventListener("abort", stop, { once: true });
	try {
		for (const { name, value } of values)
			locations[name] = await placeSecret(runtime, `${slot}.${name}`, value);
		const result = await runtime.exec({
			argv: withSecretReader(request.argv, locations as SecretLocations),
			cwd: request.cwd,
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
		const held = Math.max(0, handedOut.longest() - 1);
		const cut: OutputStream[] = [];
		const text = (bytes: Buffer, cap: number, which: OutputStream): string => {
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
		request.gone?.removeEventListener("abort", stop);
		// A start that never read its files (the directory was not there,
		// the program was stopped first) leaves them: gone now, not in ten
		// minutes.
		await dropSecrets(runtime, Object.values(locations));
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
	const section = (name: string, text: string) =>
		text === ""
			? `### ${name}\n(なし)`
			: `### ${name}\n${text.replace(/\n$/u, "")}`;
	return {
		message: [
			`### Result\n${outcome.command} を ${outcome.directory} でシークレットを渡して実行しました (${viaWords(outcome.via)})。${endedWords(outcome)} で終了しました。出力の中のシークレットの値は ●●●● (n 文字) に置き換えています。`,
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
