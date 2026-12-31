/**
 * What the one that answers a side question is told (`model/aside.ts`), and
 * what the conversation is handed to have a session of DevHub's own answer
 * (`AsidePorts`).
 */

import type { SessionId } from "../../../model/ids.js";
import type {
	Aside,
	AsideOutcome,
	AsidePair,
	AsideTools,
} from "../../../model/aside.js";
import {
	ASIDE_TIMEOUT_MS,
	ASIDES_NAME,
	ASK_IT_AGAIN,
} from "../../../model/aside.js";
import { timeLength } from "../../../model/amounts.js";
import type { Reason } from "../../../model/refusal.js";
import type { Runtime } from "../../runtime/runtime.js";
import type { AgentSessionCommand } from "../../terminal/ports.js";
import type { BesideAgent } from "../claudeBilling.js";
import { saidBy } from "../../process/lineProcess.js";

export const ASK_IN_THE_CONVERSATION = "メインの会話で聞いてください。";

export const ASK_ASIDE_AGAIN = `もう一度聞くか、${ASK_IN_THE_CONVERSATION}`;

export const ASIDE_TIMED_OUT = `${timeLength(ASIDE_TIMEOUT_MS)}待っても答えが返らなかったため、待つのをやめました。${ASK_ASIDE_AGAIN}`;

const NO_ASIDES = `このエージェントは${ASIDES_NAME}に対応していません`;

export const ASIDE_UNSUPPORTED: Reason = {
	message: `${NO_ASIDES}（ACP の session/fork を持たないため、会話を分岐できません）。${ASK_IN_THE_CONVERSATION}`,
	shown: `${NO_ASIDES}。${ASK_IN_THE_CONVERSATION}`,
};

export const ASIDE_NOTHING_YET = `まだ会話がないため、${ASIDES_NAME}に答えられません。最初のメッセージを送ってから聞いてください。`;

/** For who waits for an answer the person took away (`AgentConversation.clearAsides`). */
export const ASIDE_TAKEN_AWAY = `答えが届く前に、${ASIDES_NAME}の履歴が消されました。必要なら${ASK_IT_AGAIN}`;

/** What the model that answers one is told of a tool it calls, and the person of an answer that needed one. */
export const ASIDES_USE_NO_TOOLS = `${ASIDES_NAME}ではツールを使えません。`;

export const ASIDE_NEEDS_TOOLS = `この質問に答えるにはツールが要りますが、${ASIDES_USE_NO_TOOLS}${ASK_IN_THE_CONVERSATION}`;

export const ASIDE_EMPTY = `空の答えが返りました。${ASK_ASIDE_AGAIN}`;

export function asideAnswered(words: string): AsideOutcome {
	const answer = words.trim();
	return answer === ""
		? { kind: "failed", reason: ASIDE_EMPTY }
		: { kind: "answered", answer };
}

export const asideFailed = (cli: string, said: string): string =>
	`${cli} が${ASIDES_NAME}に答えられませんでした${saidBy(cli, said)}。${ASK_ASIDE_AGAIN}`;

/** What a session of DevHub's own, forked off the Agent's, is asked. */
export interface AsideFork {
	/** The Agent's session, as its CLI names it. */
	readonly sessionId: SessionId;
	/** What the Agent's session runs on now; undefined: what its profile says. */
	readonly model: string | undefined;
	readonly effort: string | undefined;
	readonly message: string;
}

export interface AsidePorts {
	/**
	 * Fork the session, ask, and end the fork: what came of it. The Agent's
	 * own CLI and session are not touched. Rejects when it could not be asked.
	 */
	fork(request: AsideFork): Promise<AsideOutcome>;
}

/** A CLI to run off a session, and who is told how its process ended. */
export interface ComposedFork {
	readonly cli: AgentSessionCommand;
	readonly ended: BesideAgent["ended"];
}

/** What a CLI's adapter forks an Agent's session with, for `AsidePorts.fork`. */
export interface SessionForkPorts {
	/** The Agent's machine, and the folder it works in there. */
	readonly runtime: Runtime;
	readonly cwd: string;
	/**
	 * The CLI as the Agent's own would be started again now, but off `session` and
	 * with `args` of its arguments.
	 */
	composed(
		sessionId: SessionId,
		args: (args: readonly string[]) => readonly string[],
	): Promise<ComposedFork>;
}

/** The answered questions before `id`, as the next answer is given them. */
export function pairsBefore(
	asides: readonly Aside[],
	id: string,
): readonly AsidePair[] {
	const at = asides.findIndex((each) => each.id === id);
	return asides
		.slice(0, at < 0 ? undefined : at)
		.flatMap(({ question, outcome }) =>
			outcome?.kind === "answered"
				? [{ question, answer: outcome.answer }]
				: [],
		);
}

const TOOLS: Readonly<Record<AsideTools, string>> = {
	none: "ツールは使えない (呼んでも断られ、答えずに終わったことになる)。ツールで調べないと答えられないなら、そう答える。",
	read: "ファイルを読んで調べることはできるが、何も変更しない。変更しないと答えられないなら、そう答える。",
};

export function asideBoundary(tools: AsideTools): string {
	return [
		`ここから先は、上の会話とは別の「${ASIDES_NAME}」です。`,
		"上の会話は参考にするだけで、続きをしない。途中の作業や頼まれていることは、別のところで進んでいる。",
		"下の質問に一度だけ、短く直接答える。",
		TOOLS[tools],
	].join("\n");
}

export function asideHistory(
	history: readonly AsidePair[],
): string | undefined {
	return history.length === 0
		? undefined
		: [
				`これまでの${ASIDES_NAME}と答え:`,
				...history.map(
					({ question, answer }) => `質問: ${question}\n答え: ${answer}`,
				),
			].join("\n\n");
}

export function asideMessage(
	question: string,
	history: readonly AsidePair[],
	tools: AsideTools,
): string {
	return [asideBoundary(tools), asideHistory(history), `質問: ${question}`]
		.filter((part) => part !== undefined)
		.join("\n\n");
}
