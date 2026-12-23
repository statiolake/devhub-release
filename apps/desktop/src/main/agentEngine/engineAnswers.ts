/**
 * What main answers the engine about one conversation: where its host is,
 * what its CLI starts with, what is kept of it, a command on its machine
 * (`EngineQuestion`). `client.ts` carries the question and the answer.
 */

import type { CodexNow } from "../agent/conversation/agentAdapter.js";
import type { AsidePorts } from "../agent/conversation/aside.js";
import type { MayWrite } from "../agent/conversation/conversation.js";
import type {
	ConversationHost,
	ReplaceHost,
} from "../agent/conversation/conversationHost.js";
import type { HeldRecord } from "../agent/conversation/heldRecord.js";
import type { GoalJudge } from "../agent/conversation/goalKeeper.js";
import type {
	HostRuntime,
	RestartedCli,
} from "../agent/conversation/hostLink.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import type {
	EngineQuestion,
	ExecAnswer,
	JournalPlace,
	PreparedHost,
} from "./protocol.js";

/** What main answers for one conversation when the engine asks. */
export interface ConversationServices {
	/** Where the host of an Agent on this machine is, and what its CLI is. */
	prepareHost(): Promise<PreparedHost>;
	/** A host started in the place of that one (`ReplaceHost`). */
	replaceHost: ReplaceHost;
	/** The CLI its host starts now on the session these arguments pick (`cli`), at each start. */
	cli(session: readonly string[]): Promise<RestartedCli>;
	/** Its host started that CLI in place of the one it ran. */
	cliStarted(): void;
	/** Whether what it runs on may be asked for more now. */
	readonly mayWrite: MayWrite;
	/** The host of an Agent on another machine, which main reaches. */
	host(): ConversationHost;
	/** That host's machine and state directory: what its journal is followed on. */
	journal(): Promise<{
		readonly runtime: HostRuntime;
		readonly directory: string;
	}>;
	/** Whether `quick_text` can judge a goal now, and one such question (`GoalJudge`). */
	readonly goalJudge: Pick<GoalJudge, "ready" | "ask">;
	/** What Codex's adapter asks for, now. */
	codex(): CodexNow | undefined;
	/** How a side question is answered from a fork of its session. */
	readonly asides: AsidePorts;
}

/** A command overflowed a cap under `overflow: "fail"`, which the engine words. */
class Overflowed extends Error {}

/** The answer to `question`; `held`: what is held for the Agent; `host`: the host of an Agent on another machine. */
export async function answerQuestion(
	question: EngineQuestion,
	services: ConversationServices,
	held: HeldRecord,
	host: () => ConversationHost,
): Promise<unknown> {
	if (question.kind === "prepare-host") {
		return services.prepareHost();
	}
	if (question.kind === "replace-host") {
		await services.replaceHost(question.cli, question.mark, question.why);
		return null;
	}
	if (question.kind === "cli") {
		return await services.cli(question.session);
	}
	if (question.kind === "cli-started") {
		services.cliStarted();
		return null;
	}
	if (question.kind === "may-write") {
		return (await services.mayWrite(question.atRest)) ?? null;
	}
	if (question.kind === "keep-held") {
		held.keep(question.records, question.gone);
		return null;
	}
	if (question.kind === "aside-fork") {
		return await services.asides.fork(question.request);
	}
	if (question.kind === "goal-ready") {
		await services.goalJudge.ready();
		return null;
	}
	if (question.kind === "goal-check") {
		return await services.goalJudge.ask(question.prompt);
	}
	if (question.kind === "journal") {
		const { runtime, directory } = await services.journal();
		return { directory, machine: runtime.names } satisfies JournalPlace;
	}
	if (question.kind === "exec") {
		return await execFor((await services.journal()).runtime, question);
	}
	const to = host();
	const call = to[question.method] as (...given: unknown[]) => Promise<unknown>;
	return await call.apply(to, [...question.args]);
}

/** A command on an Agent's machine, for the engine, answered as data. */
async function execFor(
	runtime: HostRuntime,
	question: Extract<EngineQuestion, { kind: "exec" }>,
): Promise<ExecAnswer> {
	try {
		const result = await runtime.exec({
			argv: question.argv,
			...(question.cwd === undefined ? {} : { cwd: question.cwd }),
			...(question.env === undefined ? {} : { env: question.env }),
			...(question.stdin === undefined ? {} : { stdin: question.stdin }),
			deadline: OperationDeadline.in(question.timeoutMs),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: question.stdoutBytes,
				stderrBytes: question.stderrBytes,
				overflow:
					question.overflow === "fail"
						? { kind: "fail", failure: () => new Overflowed() }
						: { kind: "truncate" },
			},
		});
		return {
			kind: "result",
			code: result.code,
			signal: result.signal,
			stdout: new Uint8Array(result.stdout),
			stderr: new Uint8Array(result.stderr),
		};
	} catch (failure: unknown) {
		if (failure instanceof Overflowed) return { kind: "overflow" };
		throw failure;
	}
}
