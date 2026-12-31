/**
 * A side question of a Claude Agent's (`../aside.ts`), answered by a process of
 * its own that forks its session: docs/agent-gui.md, "A question on the side".
 */

import { textOf } from "./spoken.js";
import {
	CLAUDE_FLAGS,
	CLAUDE_SETTINGS,
} from "../../../../model/cliDefaults.js";
import type { ProgramRan } from "../../../../model/endedWords.js";
import { asRecord, listIn } from "../../../../model/record.js";
import { programSaid } from "../../../../model/programSaid.js";
import {
	ASIDE_TIMEOUT_MS,
	type AsideOutcome,
	ASK_IT_AGAIN,
	ASIDES_NAME,
} from "../../../../model/aside.js";
import { creditRefusal } from "../../../../model/providerWords.js";
import { withArgument, withRunsOn } from "../../../../model/cliDefaults.js";
import { inlineSettings } from "../../../../model/commandAsk.js";
import { Refusal } from "../../../../model/refusal.js";
import type { UsedTokens } from "../../../../model/tokenRequest.js";
import {
	SYNTHETIC_MODEL,
	claudeUsed,
	UNNAMED_MODEL,
} from "../../../../model/tokenTranscripts.js";
import { ranAsText, type ExecLimits } from "../../../runtime/runtime.js";
import { withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import type { AsideRan } from "../../claudeBilling.js";
import {
	asideAnswered,
	ASIDE_NEEDS_TOOLS,
	ASIDES_USE_NO_TOOLS,
	type AsideFork,
	type SessionForkPorts,
	ASK_IN_THE_CONVERSATION,
} from "../aside.js";
import { messagesOf } from "../bare.js";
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
				`答えが長すぎて受け取れませんでした。質問を絞って、${ASK_IT_AGAIN}`,
			),
	},
};

export async function claudeAside(
	{ sessionId: session, message, ...runsOn }: AsideFork,
	{ runtime, cwd, composed }: SessionForkPorts,
): Promise<AsideOutcome> {
	const own = await runtime.environment();
	const { cli, ended } = await composed(session, (args) =>
		claudeAsideArgs(args, runsOn),
	);
	// What it wrote up to a run that was stopped says what that used.
	const heard: Buffer[] = [];
	let written: Buffer | undefined;
	try {
		const ran = await runtime.exec({
			argv: withSecretReader([cli.file, ...cli.args], cli.secrets ?? {}),
			cwd,
			env: { ...own, ...cli.env },
			stdin: Buffer.from(claudeAsideInput(message)),
			deadline: OperationDeadline.in(ASIDE_TIMEOUT_MS),
			cancel: new CancellationToken(),
			limits: OUTPUT,
			onOutput: (chunk) => heard.push(chunk),
		});
		written = ran.stdout;
		return claudeAsideOutcome(ranAsText(ran));
	} finally {
		await ended(
			claudeAsideRan((written ?? Buffer.concat(heard)).toString("utf8")),
		);
	}
}

/**
 * A `PreToolUse` hook's command: exit code 2 blocks the call, and stderr is
 * told to the model.
 */
const REFUSE_TOOL = `echo 'DevHub: ${ASIDES_USE_NO_TOOLS}会話から分かることだけで答えてください。' >&2; exit 2`;

/**
 * The Agent's arguments (its profile's, its session's not among them) as the
 * fork's.
 */
export function claudeAsideArgs(
	args: readonly string[],
	{ model, effort }: Pick<AsideFork, "model" | "effort">,
): readonly string[] {
	const settings = inlineSettings(args);
	if (settings === undefined)
		throw new Refusal(
			"the profile gives Claude a settings file in --settings, and the hook that refuses every tool of a side question has to be in the one --settings Claude reads",
			`このプロファイルは Claude Code に設定ファイルを --settings で渡しているため、ツールを止めたまま${ASIDES_NAME}をすることができません。設定をファイルではなく JSON で渡すか、${ASK_IN_THE_CONVERSATION}`,
		);
	const hooks = settings["hooks"];
	const before = (hooks as Readonly<Record<string, unknown>> | undefined) ?? {};
	const preToolUse = before["PreToolUse"];
	const named =
		model === undefined ? args : withRunsOn("claude", args, "model", model);
	return [
		...withArgument(
			effort === undefined
				? named
				: withArgument(named, CLAUDE_FLAGS.effort, effort),
			CLAUDE_SETTINGS,
			JSON.stringify({
				...settings,
				hooks: {
					...before,
					PreToolUse: [
						...listIn(preToolUse),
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

export function claudeAsideInput(message: string): string {
	return `${JSON.stringify(userMessage([{ type: "text", text: message }]))}\n`;
}

const assistantMessages = (messages: ReturnType<typeof messagesOf>) =>
	messages.filter((message) => message["type"] === "assistant");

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
	const answer = assistantMessages(messages)
		.map((message) => asRecord(message["message"]))
		.filter((message) => message?.["model"] !== SYNTHETIC_MODEL)
		.at(-1);
	const result = resultOf(messages)?.raw;
	for (const said of [result, answer]) {
		const usage = asRecord(said?.["usage"]);
		if (usage === undefined) continue;
		const used = claudeUsed(usage);
		if (used === undefined) continue;
		// A result with no answer before it still names the one model it ran on.
		const ran = Object.keys(asRecord(result?.["modelUsage"]) ?? {});
		const model = answer?.["model"] ?? (ran.length === 1 ? ran[0] : undefined);
		return {
			model: typeof model === "string" ? model : UNNAMED_MODEL,
			...used,
		};
	}
	return undefined;
}

/** What its run came to, for what pays for it (`BesideAgent.ended`). */
export function claudeAsideRan(stdout: string): AsideRan {
	const last = assistantMessages(messagesOf(stdout)).at(-1);
	const error = last?.["error"];
	return {
		used: claudeAsideUse(stdout),
		creditRefused:
			typeof error === "string" &&
			creditRefusal(error, textOf(asRecord(last?.["message"])?.["content"])),
	};
}

/** The key it ran on is put out by then (`BesideAgent.ended`), so another asking is on the next. */
const NO_CREDIT =
	"API のクレジットの残高が不足しているため、答えられませんでした。設定にほかの API キーがあれば、もう一度聞くとそのキーで答えます。なければ、エージェントがサブスクリプションに戻ってから聞いてください。";

/** How much of the CLI's own words a failure says. */
const SAID_MAX = 400;

/** What came of it, read off its output: Claude Code's message of type `result`. */
export function claudeAsideOutcome(exit: ProgramRan): AsideOutcome {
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
			reason: `Claude Code が答えずに終わりました${said === "" ? `。${ASK_IT_AGAIN}` : `（CLI: ${said}）。`}`,
		};
	}
	return asideAnswered(result.text);
}
