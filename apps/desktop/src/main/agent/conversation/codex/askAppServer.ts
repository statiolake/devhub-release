/** A short-lived `codex app-server`, started for its answers to a few requests. */

import { machineScript } from "../../../runtime/machineScript.js";
import type { Runtime } from "../../../runtime/runtime.js";
import { profileRun, withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { withSession } from "../sessionArgs.js";
import { codexStructuredArgs } from "./sessionArgs.js";
import { askMachine, type SessionProfile } from "../sessionReading.js";
import { programWhy } from "../../../../model/programSaid.js";
import { decodeLine } from "./decode.js";
import { codexInitialize, INITIALIZED } from "./initialize.js";
import { Reader } from "./reader.js";

/**
 * `app-server` answers on stdin that stays open: at end of input it exits
 * without answering what is still in flight. So the requests go in, and the
 * input is held open until every answer waited for has come out — or the
 * server has ended — and then closed, which ends the server. The
 * answer is recognised by its top-level id, first or last in the object and
 * however the JSON is spaced; a pattern tied to one serializer's spacing left
 * the input open until the deadline.
 */
const ASKING_SCRIPT = `want=$1
shift
d=$(mktemp -d) || exit 70
trap 'rm -rf "$d"' EXIT
{ cat; until [ -e "$d/done" ]; do sleep 0.1; done; } | "$@" | {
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

/** The id `initialize` goes out under; the questions take the ones after it. */
const GREETING = 1;

/** What app-server answered one question: its result, or why it gave none. */
export type AppServerAnswer =
	| { readonly result: unknown }
	| { readonly refusal: Error };

/** The result of `answer`; what app-server refused is thrown. */
export function granted(answer: AppServerAnswer): unknown {
	if ("refusal" in answer) throw answer.refusal;
	return answer.result;
}

/**
 * What app-server, started as `profile` starts it, answers each of
 * `questions`, in their order. Throws where it would not be greeted or ended
 * before it had answered them all.
 */
export async function askAppServer(
	runtime: Runtime,
	profile: SessionProfile,
	asked: {
		readonly questions: readonly {
			readonly method: string;
			readonly params: object;
		}[];
		/** Greeted for a turn's permission profiles too (`codexInitialize`). */
		readonly profiles?: boolean;
		/** Arguments beside the profile's. */
		readonly args?: readonly string[];
		/** What could not be done, when it is not answered. */
		readonly what: string;
		/** What that is thrown as. */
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
	const started = await profileRun(profile, runtime);
	const { stdout, stderr } = await askMachine(
		runtime,
		asked.what,
	)({
		argv: withSecretReader(
			machineScript(ASKING_SCRIPT, [
				questions.map(({ id }) => id).join(" "),
				profile.command,
				// It goes on with no thread: whichever the profile's arguments pick
				// (a resumed Agent's, a terminal profile's `resume --last`) is left
				// out.
				...codexStructuredArgs([
					...(asked.args ?? []),
					...withSession("codex", profile.args, []),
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
			stderrBytes: 16 * 1024,
			overflow: { kind: "fail", failure: () => new Error(asked.tooLong) },
		},
	});
	const answers = new Map<unknown, AppServerAnswer>();
	for (const line of stdout.toString("utf8").split("\n")) {
		if (line.trim() === "") continue;
		const message = decodeLine(new Reader(undefined), line);
		if (message.kind === "response")
			answers.set(message.id, { result: message.result });
		else if (message.kind === "error")
			answers.set(message.id, {
				refusal: new asked.failure(
					`${asked.what}: ${message.message} (${String(message.code)})`,
				),
			});
	}
	const greeted = answers.get(GREETING);
	if (greeted !== undefined) granted(greeted);
	return questions.map(({ id }) => {
		const answer = answers.get(id);
		if (answer !== undefined) return answer;
		const said = programWhy(stderr.toString("utf8"));
		throw new asked.failure(
			`${asked.what}: codex app-server が答えずに終了しました${said ? `: ${said}` : "。"}`,
		);
	});
}
