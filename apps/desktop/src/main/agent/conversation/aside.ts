/**
 * How a side question (`model/aside.ts`) is answered: what the one that
 * answers is told, how long it may take, and what the conversation is handed
 * to have a session of DevHub's own answer (`AsidePorts`).
 *
 * `AsideQueue` has them answered, one at a time, and is the only place that
 * knows there are two ways (`AsideWay`).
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

/** An Agent whose CLI has no way to answer one. */
export const ASIDE_UNSUPPORTED: Reason = {
	message: `このエージェントは${ASIDES_NAME}に対応していません（ACP の session/fork を持たないため、会話を分岐できません）。${ASK_IN_THE_CONVERSATION}`,
	shown: `このエージェントは${ASIDES_NAME}に対応していません。${ASK_IN_THE_CONVERSATION}`,
};

/** Nothing said yet, so there is no conversation to answer from. */
export const ASIDE_NOTHING_YET = `まだ会話がないため、${ASIDES_NAME}に答えられません。最初のメッセージを送ってから聞いてください。`;

/** For who waits for an answer the person took away (`AgentConversation.clearAsides`). */
export const ASIDE_TAKEN_AWAY = `答えが届く前に、${ASIDES_NAME}の履歴が消されました。必要なら${ASK_IT_AGAIN}`;

/** An answer that would have needed a tool. */
export const ASIDE_NEEDS_TOOLS = `この質問に答えるにはツールが要りますが、${ASIDES_NAME}ではツールを使えません。${ASK_IN_THE_CONVERSATION}`;

/** An answer of no words. */
export const ASIDE_EMPTY = `空の答えが返りました。${ASK_ASIDE_AGAIN}`;

/** Why `cli` gave no answer, by what it said. */
export const asideFailed = (cli: string, said: string): string =>
	`${cli} が${ASIDES_NAME}に答えられませんでした${saidBy(cli, said)}。${ASK_ASIDE_AGAIN}`;

/** What a session of DevHub's own, forked off the Agent's, is asked. */
export interface AsideFork {
	/** The Agent's session, as its CLI names it. */
	readonly session: SessionId;
	/** What the Agent's session runs on now; undefined: what its profile says. */
	readonly model: string | undefined;
	readonly effort: string | undefined;
	/** Its one message (`asideMessage`). */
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
	 * The CLI as the Agent's own would be started again now, but off `session`
	 * and with `args` of its arguments. `ended` is to be told what the process
	 * came to, however it ended.
	 */
	composed(
		session: SessionId,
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

/**
 * What sets a side question apart from the conversation above it: that is
 * there to be read, not to be gone on with. The Agent at work never sees it.
 */
export function asideBoundary(tools: AsideTools): string {
	return [
		`ここから先は、上の会話とは別の「${ASIDES_NAME}」です。`,
		"上の会話は参考にするだけで、続きをしない。途中の作業や頼まれていることは、別のところで進んでいる。",
		"下の質問に一度だけ、短く直接答える。",
		TOOLS[tools],
	].join("\n");
}

/** The questions and answers before this one, as text; undefined for none. */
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

/** A question as one message: the boundary, the questions before it, and it. */
export function asideMessage(
	question: string,
	history: readonly AsidePair[],
	tools: AsideTools,
): string {
	return [asideBoundary(tools), asideHistory(history), `質問: ${question}`]
		.filter((part) => part !== undefined)
		.join("\n\n");
}
