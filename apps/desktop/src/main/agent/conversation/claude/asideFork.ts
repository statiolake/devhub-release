/**
 * A side question of a Claude Agent's (`../aside.ts`), answered by a process
 * of its own: Claude Code as the Agent's own would be started again now, on
 * its backend, account, model, tools and system prompt, but forking its
 * session (`--resume <session> --fork-session`), so that its one request
 * reads what the Agent's have put in the prompt cache. It is given the
 * question on stdin and ends with its answer.
 *
 * - **Nothing is kept of it**: `--no-session-persistence`, so there is no
 *   session file, nothing in `/resume`, and the Agent's session is only read.
 * - **One turn**: `--max-turns 1`.
 * - **No tool runs**, though all are listed: taking them out of the list
 *   (`--tools ""`, `--disallowedTools`) changes the start of the request and
 *   the whole conversation is paid for again. A `PreToolUse` hook refuses
 *   every one instead (exit code 2 blocks the call), handed on in
 *   `--settings`; whatever still asks for permission has nobody to give it,
 *   for stdin has ended. A turn that called one ends at `--max-turns` with no
 *   answer, which is said (`ASIDE_NEEDS_TOOLS`).
 *
 * Claude Code has a request of its own for this, which the public Agent SDK
 * does not declare: DevHub does not use it.
 */

import { programSaid } from "../../../../model/programSaid.js";
import {
	ASIDE_TIMEOUT_MS,
	type AsideOutcome,
} from "../../../../model/aside.js";
import { creditRefusal } from "../../../../model/providerWords.js";
import { withArgument, withModel } from "../../../../model/agentModel.js";
import { inlineSettings } from "../../../../model/commandAsk.js";
import { Refusal } from "../../../../model/refusal.js";
import type { UsedTokens } from "../../../../model/tokenRequest.js";
import {
	SYNTHETIC_MODEL,
	claudeCounts,
	emptyCounts,
} from "../../../../model/tokenTranscripts.js";
import type { ExecLimits } from "../../../runtime/runtime.js";
import { withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import type { AsideRan } from "../../claudeBilling.js";
import {
	ASIDE_EMPTY,
	ASIDE_NEEDS_TOOLS,
	type AsideFork,
	type ForkPorts,
} from "../aside.js";
import { messagesOf, type OneShotExit } from "../bare.js";
import { resultOf } from "./decode.js";
import { userMessage } from "./userMessage.js";

/**
 * The most it writes: its answer comes again and again as it grows, and last.
 * Past it the end is lost, so it is a failure.
 */
const OUTPUT: ExecLimits = {
	stdoutBytes: 32 * 1024 * 1024,
	stderrBytes: 1024 * 1024,
	overflow: {
		kind: "fail",
		failure: () =>
			new Refusal(
				"the fork that answers a side question wrote more than DevHub reads",
				"答えが長すぎて受け取れませんでした。質問を絞って、もう一度聞いてください。",
			),
	},
};

/** Forks the session, asks, and ends the fork (`AsidePorts.fork`). */
export async function claudeAside(
	{ session, message, ...runsOn }: AsideFork,
	{ runtime, cwd, composed }: ForkPorts,
): Promise<AsideOutcome> {
	const own = await runtime.environment();
	const { cli, ended } = await composed(session, (args) =>
		claudeAsideArgs(args, runsOn),
	);
	// What it wrote up to a run that was stopped says what that used.
	const heard: Buffer[] = [];
	let written: Buffer | undefined;
	try {
		const { stdout, stderr, code, signal } = await runtime.exec({
			argv: withSecretReader([cli.file, ...cli.args], cli.secrets ?? {}),
			cwd,
			env: { ...own, ...cli.env },
			stdin: Buffer.from(claudeAsideInput(message)),
			deadline: OperationDeadline.in(ASIDE_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits: OUTPUT,
			onOutput: (chunk) => heard.push(chunk),
		});
		written = stdout;
		return claudeAsideOutcome({
			stdout: stdout.toString("utf8"),
			stderr: stderr.toString("utf8"),
			code,
			signal,
		});
	} finally {
		await ended(
			claudeAsideRan((written ?? Buffer.concat(heard)).toString("utf8")),
		);
	}
}

/** What the hook says to the model of a call it blocks, and with what it blocks it. */
const REFUSE_TOOL =
	"echo 'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。' >&2; exit 2";

/**
 * The Agent's arguments (its profile's, its session's not among them) as the
 * fork's. Refuses a profile that hands Claude a settings file: Claude reads
 * one `--settings`, and the hook that refuses tools has to be in it.
 */
export function claudeAsideArgs(
	args: readonly string[],
	{ model, effort }: Pick<AsideFork, "model" | "effort">,
): readonly string[] {
	const settings = inlineSettings(args);
	if (settings === undefined)
		throw new Refusal(
			"the profile gives Claude a settings file in --settings, and the hook that refuses every tool of a side question has to be in the one --settings Claude reads",
			"このプロファイルは Claude Code に設定ファイルを --settings で渡しているため、ツールを止めたまま横の質問をすることができません。設定をファイルではなく JSON で渡すか、メインの会話で聞いてください。",
		);
	const hooks = settings["hooks"];
	const before = (hooks as Readonly<Record<string, unknown>> | undefined) ?? {};
	const preToolUse = before["PreToolUse"];
	const named = model === undefined ? args : withModel(args, model);
	return [
		...withArgument(
			effort === undefined ? named : withArgument(named, "--effort", effort),
			"--settings",
			JSON.stringify({
				...settings,
				hooks: {
					...before,
					PreToolUse: [
						...(Array.isArray(preToolUse) ? (preToolUse as unknown[]) : []),
						{
							matcher: "*",
							hooks: [{ type: "command", command: REFUSE_TOOL }],
						},
					],
				},
			}),
		),
		"--no-session-persistence",
		...withArgument([], "--max-turns", "1"),
	];
}

/** Its stdin, whole: the one message. */
export function claudeAsideInput(message: string): string {
	return `${JSON.stringify(userMessage([{ type: "text", text: message }]))}\n`;
}

/**
 * What its request used, read off its output; undefined: it does not say.
 *
 * The `result` message's `usage` is this run's. Its `modelUsage` is not: a
 * forked session goes on from the totals its transcript kept, so it has the
 * Agent's own turns in it. A run stopped before its result has only the
 * answer's own message, whose output is counted as of when it began.
 */
export function claudeAsideUse(
	stdout: string,
): Omit<UsedTokens, "at"> | undefined {
	const messages = messagesOf(stdout);
	const answer = messages
		.filter((message) => message["type"] === "assistant")
		.map((message) => record(message["message"]))
		.filter((message) => message?.["model"] !== SYNTHETIC_MODEL)
		.at(-1);
	const result = resultOf(messages)?.raw;
	for (const said of [result, answer]) {
		const usage = record(said?.["usage"]);
		if (usage === undefined) continue;
		const counts = claudeCounts(usage);
		if (emptyCounts(counts)) continue;
		// A result with no answer before it still names the one model it ran on.
		const ran = Object.keys(record(result?.["modelUsage"]) ?? {});
		const model = answer?.["model"] ?? (ran.length === 1 ? ran[0] : undefined);
		return {
			// With no name it has no price, and counts at the dearest.
			model: typeof model === "string" ? model : "unknown",
			counts,
			...(usage["speed"] === "fast" ? { fast: true as const } : {}),
		};
	}
	return undefined;
}

/** What its run came to, for what pays for it (`BesideAgent.ended`). */
export function claudeAsideRan(stdout: string): AsideRan {
	const last = messagesOf(stdout)
		.filter((message) => message["type"] === "assistant")
		.at(-1);
	const error = last?.["error"];
	return {
		used: claudeAsideUse(stdout),
		creditRefused:
			typeof error === "string" &&
			creditRefusal(error, textOf(last?.["message"])),
	};
}

function textOf(message: unknown): string {
	const content = record(message)?.["content"];
	return (Array.isArray(content) ? (content as unknown[]) : [])
		.map((block) => record(block)?.["text"])
		.filter((text) => typeof text === "string")
		.join(" ");
}

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: undefined;
}

/** The key it ran on is put out by then (`BesideAgent.ended`), so another asking is on the next. */
const NO_CREDIT =
	"API のクレジットの残高が不足しているため、答えられませんでした。設定にほかの API キーがあれば、もう一度聞くとそのキーで答えます。なければ、エージェントがサブスクリプションに戻ってから聞いてください。";

/** How much of the CLI's own words a failure says. */
const SAID_MAX = 400;

/** What came of it, read off its output: Claude Code's message of type `result`. */
export function claudeAsideOutcome(exit: OneShotExit): AsideOutcome {
	const result = resultOf(messagesOf(exit.stdout));
	if (result?.subtype === "error_max_turns")
		return { kind: "failed", reason: ASIDE_NEEDS_TOOLS };
	if (claudeAsideRan(exit.stdout).creditRefused)
		return { kind: "failed", reason: NO_CREDIT };
	if (result === undefined || result.isError) {
		const said = programSaid(result?.words.join(" ") || exit.stderr).slice(
			-SAID_MAX,
		);
		return {
			kind: "failed",
			reason: `Claude Code が答えずに終わりました${said === "" ? "。もう一度聞いてください。" : `（CLI: ${said}）。`}`,
		};
	}
	return result.text === ""
		? { kind: "failed", reason: ASIDE_EMPTY }
		: { kind: "answered", answer: result.text };
}
