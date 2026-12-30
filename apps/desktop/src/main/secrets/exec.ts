/**
 * A program an Agent (or the person) runs with secrets (`docs/secrets.md`,
 * "Programs").
 *
 * A caller that is not an Agent's terminal needs no grant (it has none to
 * have), but is approved like any other: who a terminal is cannot be proven.
 */

import type { TellAnswer } from "../cli/tell/ports.js";
import { answerPart, resultPart } from "../cli/answerPart.js";
import type { SecretOutcome } from "../browser/audit.js";
import type { OutputStream } from "../terminal/childRun.js";
import { endedWords, type ProgramRan } from "../../model/endedWords.js";
import { failureText } from "../../model/failure.js";
import { MASK_FORM } from "../../model/redactions.js";
import {
	SECRET_NOT_HANDED,
	secretsForProgramsRefusal,
} from "../../model/grants.js";
import { type SecretRef, holdsReference } from "../../model/secretRef.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { handedOut } from "./handedOut.js";
import { handOut, type HandOutPorts } from "./handOut.js";
import {
	CredentialRefused,
	programWords,
	viaWords,
	type ApprovedVia,
	type ProgramRequest,
	type AskedVariable,
	approvedBy,
} from "./credentials.js";
import {
	freshSlot,
	dropSecrets,
	placeSecrets,
	withSecretReader,
	type SecretLocations,
} from "./secretLaunch.js";
import type { SecretValue } from "./secretValue.js";
import { EXEC_TIMEOUT_MS } from "../../model/verbCards.js";

export const EXEC_STDOUT_BYTES = 1024 * 1024;
export const EXEC_STDERR_BYTES = 256 * 1024;

/**
 * What the CLI parsed: its references are text. Once each is known to be one an
 * Agent may use, it is the `ProgramRequest` everything after goes by.
 */
export interface ExecAsk
	extends Omit<ProgramRequest, "env" | "stdin" | "machine"> {
	readonly env: readonly AskedVariable[];
	readonly stdin?: string;
}

export interface ExecPorts extends HandOutPorts {
	/** The machine the caller runs on. */
	readonly runtime: Pick<Runtime, "exec" | "names">;
}

export interface ExecOutcome extends ProgramRan {
	readonly command: string;
	readonly directory: string;
	readonly via: ApprovedVia;
	readonly cut: readonly OutputStream[];
}

export function argvReference(argv: readonly string[]): string | undefined {
	return argv.find(holdsReference);
}

export function argvReferenceRefusal(word: string): string {
	return `コマンドの引数 ${JSON.stringify(word)} にシークレットの参照があるため、実行しませんでした。DevHub は引数の中の参照を値に置き換えません: 引数はマシンのどのプロセスからも見える (ps) ため、シークレットは引数には入れません。値は --env <VAR>=<参照> で環境変数として、または --stdin <参照> で標準入力として渡し、プログラムにはそこから読ませてください (curl なら、ヘッダーの行全体を保存した参照を --stdin で渡し -H @- で読む)。引数でしか受け取れないプログラムには、secrets exec では渡せません。`;
}

/**
 * Throws a `CredentialRefused` for every refusal; a program that ran comes back
 * whatever its exit code.
 */
export async function execWithSecrets(
	ports: ExecPorts,
	ask: ExecAsk,
): Promise<ExecOutcome> {
	const { credentials } = ports;
	const { command, directory, given } = programWords(ask, ports.runtime.names);
	const log = (outcome: SecretOutcome, detail: string) => {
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
		give: async ({ request, via }, still) => {
			const value = (ref: SecretRef) =>
				credentials.resolveRef(
					ref,
					`${request.agentName} の secrets exec (${request.argv[0] ?? ""})`,
					"実行していません",
				);
			const values: GivenVariable[] = [];
			let stdin: SecretValue | undefined;
			try {
				for (const one of request.env)
					values.push({ name: one.name, value: await value(one.ref) });
				if (request.stdin !== undefined) stdin = await value(request.stdin);
				still();
			} catch (failure: unknown) {
				refused(failure);
				throw failure;
			}
			const approved = approvedBy(via);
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

interface GivenVariable {
	readonly name: string;
	readonly value: SecretValue;
}

async function run(
	runtime: Pick<Runtime, "exec" | "names">,
	request: ProgramRequest,
	values: readonly GivenVariable[],
	stdin: SecretValue | undefined,
): Promise<Omit<ExecOutcome, "command" | "directory" | "via">> {
	let locations: SecretLocations = {};
	const cancel = new CancellationToken();
	const stop = () => {
		cancel.cancel();
	};
	request.gone?.addEventListener("abort", stop, { once: true });
	try {
		locations = await placeSecrets(
			runtime,
			freshSlot(),
			values.map(({ name, value }) => [name, value] as const),
		);
		const result = await runtime.exec({
			argv: withSecretReader(request.argv, locations),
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
		// The end of a cut output may be a value's beginning, which no mask
		// matches.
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
		// the program was stopped first) leaves them: gone now, not after
		// `EXEC_TIMEOUT_MS`.
		await dropSecrets(runtime, Object.values(locations));
	}
}

export function execAnswer(outcome: ExecOutcome): TellAnswer {
	const section = (name: string, text: string) =>
		text === ""
			? answerPart(name, `(なし)`)
			: answerPart(name, text.replace(/\n$/u, ""));
	return {
		message: [
			resultPart(
				`${outcome.command} を ${outcome.directory} でシークレットを渡して実行しました (${viaWords(outcome.via)})。${endedWords(outcome)} で終了しました。出力の中のシークレットの値は ${MASK_FORM} に置き換えています。`,
			),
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
