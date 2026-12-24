/**
 * A bare profile's one-shot run (`bare.ts`), of whichever CLI it is: its argv,
 * and the reading of what it wrote, or why there is no answer.
 */

import { CLI_WORDS } from "../../../model/cliDefaults.js";
import type { KindTaking } from "../../../model/agentProfile.js";
import { endedAs } from "../../../model/endedWords.js";
import type { JsonObject } from "../../../model/jsonValue.js";
import { programSaid } from "../../../model/programSaid.js";
import { Refusal } from "../../../model/refusal.js";
import { scrubSecrets } from "../../../model/secretShapes.js";
import {
	messagesOf,
	type OneShotCli,
	type OneShotExit,
	type OneShotRead,
	type OneShotReply,
} from "./bare.js";
import { CLAUDE_ONE_SHOT } from "./claude/bare.js";
import { CODEX_ONE_SHOT } from "./codex/bare.js";

/**
 * The CLIs a bare profile is (`configTables/agentProfiles.ts` refuses `bare` on any other kind),
 * each with a one-shot mode DevHub runs a bare question in.
 */
export type OneShotKind = KindTaking<"bare">;

const ONE_SHOT: Readonly<Record<OneShotKind, OneShotCli>> = {
	claude: CLAUDE_ONE_SHOT,
	codex: CODEX_ONE_SHOT,
};

/** The argv after the program of a bare profile's one-shot run (`OneShotCli.args`). */
export const oneShotArgs = (
	kind: OneShotKind,
	...run: Parameters<OneShotCli["args"]>
): readonly string[] => ONE_SHOT[kind].args(...run);

/**
 * The answer of a one-shot run of `kind`, from its output; refuses — with the
 * CLI's own words — when it failed: a non-zero exit, an error result, or no
 * answer among what it wrote (`unanswered`).
 */
export function oneShotReply(
	kind: OneShotKind,
	exit: OneShotExit,
): OneShotReply {
	const messages = messagesOf(exit.stdout);
	const ended = endedAs(exit);
	const stderr = programSaid(exit.stderr);
	const said = (why: string) =>
		`${kind} ${programSaid(why)} (${ended})${stderr === "" ? "" : `: ${stderr}`}`;
	const read: OneShotRead = {
		messages,
		failed: exit.code !== 0,
		fail: (why) => {
			throw new Refusal(
				said(why),
				`${CLI_WORDS[kind]} がエラーを返しました。サインインしているか、利用上限に達していないかを確かめてください。`,
			);
		},
		unanswered: (why) => {
			throw new Refusal(
				`${said(why)}. ${writtenInstead(kind, exit.stdout, messages)}`,
				`${CLI_WORDS[kind]} の出力に答えが見つかりませんでした。プロファイルのコマンドが ${CLI_WORDS[kind]} をそのまま起動しているかを確かめ、${CLI_WORDS[kind]} を更新してください。`,
			);
		},
	};
	return ONE_SHOT[kind].reply(read);
}

/** How much of the output a refusal quotes. */
const QUOTED_OUTPUT = 200;

/**
 * The rest of a refusal whose run left no answer: what it wrote instead (each
 * message's type, and how it starts, without secrets), why that may be, and
 * what to do.
 */
function writtenInstead(
	kind: OneShotKind,
	stdout: string,
	messages: readonly JsonObject[],
): string {
	const types = messages.map(({ type, subtype }) =>
		[typeof type === "string" ? type : "no type", subtype]
			.filter((part) => typeof part === "string")
			.join("/"),
	);
	// Before it is cut: half a key would not be known for one.
	const text = scrubSecrets(stdout.trim());
	const why = `DevHub reads the answer from ${ONE_SHOT[kind].answer}. Without one, the run was cut short, the profile's command is a wrapper that writes something else, or this version of the CLI writes a form DevHub does not know. Ask again; if it stays, check the profile's command and args, update the CLI, or choose another profile for the step in [orchestrator.purposes], and report this message as a DevHub bug.`;
	if (text === "") return `It wrote nothing on stdout. ${why}`;
	const wrote =
		types.length === 0
			? "It wrote no JSON message."
			: `It wrote these messages: ${[...new Set(types)].join(", ")}.`;
	return `${wrote} ${why} Its output starts: ${text.slice(0, QUOTED_OUTPUT)}${text.length > QUOTED_OUTPUT ? "…" : ""}`;
}
