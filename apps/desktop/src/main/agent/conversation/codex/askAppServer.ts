import { type Result, ok, refused } from "../../../../model/result.js";
/** A short-lived `codex app-server`, started for its answers to a few requests. */

import { machineScript } from "../../../runtime/machineScript.js";
import { profileRun, withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { TICK_FUNCTION } from "../../../terminal/processTree.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { withSession } from "../sessionArgs.js";
import { codexStructuredArgs } from "./sessionArgs.js";
import { askMachine, type ProfileOnMachine } from "../sessionReading.js";
import { programWhy, STDERR_KEPT } from "../../../../model/programSaid.js";
import { decodeLine, refusalWords } from "./decode.js";
import { codexInitialize, INITIALIZED } from "./initialize.js";
import { Reader } from "./reader.js";
import type { ProtocolCall } from "../protocolAdapter.js";

/**
 * `app-server` answers on stdin that stays open: at end of input it exits
 * without answering what is still in flight. So the requests go in, and the
 * input is held open until every answer waited for has come out — or the server
 * has ended — and then closed, which ends the server. The answer is recognised
 * by its top-level id, first or last in the object and however the JSON is
 * spaced; a pattern tied to one serializer's spacing leaves the input open
 * until the deadline.
 */
const ASKING_SCRIPT = `${TICK_FUNCTION}
want=$1
shift
d=$(mktemp -d) || exit 70
trap 'rm -rf "$d"' EXIT
{ cat; until [ -e "$d/done" ]; do tick; done; } | "$@" | {
	left=$want
	while IFS= read -r l; do
		printf '%s\\n' "$l"
		rest=
		for id in $left; do
			printf '%s\\n' "$l" | grep -Eq "^[{][[:space:]]*\\"id\\"[[:space:]]*:[[:space:]]*$id[[:space:]]*[,}]|[,{][[:space:]]*\\"id\\"[[:space:]]*:[[:space:]]*$id[[:space:]]*[}][[:space:]]*\\$" || rest="$rest $id"
		done
		left=$rest
		[ -n "$left" ] || break
	done
	: >"$d/done"
}
`;

const GREETING = 1;

export type AppServerAnswer = Result<unknown, Error>;

export function granted(answer: AppServerAnswer): unknown {
	if (answer.kind === "refused") throw answer.refusal;
	return answer.value;
}

/**
 * What app-server, started as `profile` starts it, answers each of
 * `questions`, in their order. Throws where it would not be greeted or ended
 * before it had answered them all.
 */
export async function askAppServer(
	at: ProfileOnMachine,
	asked: {
		readonly questions: readonly ProtocolCall[];
		/** `codexInitialize`'s. */
		readonly profiles?: boolean;
		/** Arguments beside the profile's. */
		readonly args?: readonly string[];
		/** What could not be done, when it is not answered. */
		readonly what: string;
		readonly failure: new (reason: string) => Error;
		readonly tooLong: string;
	},
): Promise<readonly AppServerAnswer[]> {
	const questions = asked.questions.map((question, at) => ({
		id: GREETING + 1 + at,
		...question,
	}));
	const requests = [
		{
			id: GREETING,
			method: "initialize",
			// This is asked where DevHub's version is not known, and Codex only
			// puts it in its user agent.
			params: codexInitialize("0", asked.profiles),
		},
		INITIALIZED,
		...questions,
	];
	const started = await profileRun(at.profile, at.runtime);
	const { stdout, stderr } = await askMachine(
		at.runtime,
		asked.what,
	)({
		argv: withSecretReader(
			machineScript(ASKING_SCRIPT, [
				questions.map(({ id }) => id).join(" "),
				at.profile.command,
				// It goes on with no thread, whichever the profile's arguments pick.
				...codexStructuredArgs([
					...(asked.args ?? []),
					...withSession({ kind: "codex", args: at.profile.args }, []),
				]).args,
			]),
			started.secrets,
		),
		env: started.env,
		stdin: Buffer.from(
			requests.map((each) => `${JSON.stringify(each)}\n`).join(""),
		),
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 16 * 1024 * 1024,
			stderrBytes: STDERR_KEPT,
			overflow: { kind: "fail", failure: () => new Error(asked.tooLong) },
		},
	});
	const answers = new Map<unknown, AppServerAnswer>();
	for (const line of stdout.toString("utf8").split("\n")) {
		if (line.trim() === "") continue;
		const message = decodeLine(new Reader(undefined), line);
		if (message.kind === "response")
			answers.set(message.id, ok(message.result));
		else if (message.kind === "error")
			answers.set(
				message.id,
				refused(new asked.failure(`${asked.what}: ${refusalWords(message)}`)),
			);
	}
	const greeted = answers.get(GREETING);
	if (greeted !== undefined) granted(greeted);
	return questions.map(({ id }) => {
		const answer = answers.get(id);
		if (answer !== undefined) return answer;
		const said = programWhy(stderr);
		throw new asked.failure(
			`${asked.what}: codex app-server が答えずに終了しました${said ? `: ${said}` : "。"}`,
		);
	});
}
