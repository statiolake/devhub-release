/** A short-lived `codex app-server`, started for its answers to a few requests. */

import { machineScript } from "../../../runtime/machineScript.js";
import type { Runtime } from "../../../runtime/runtime.js";
import { profileRun, withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { codexStructuredArgs, withSession } from "../sessionArgs.js";
import { askMachine, type SessionProfile } from "../sessionReading.js";

/**
 * `app-server` answers on stdin that stays open: at end of input it exits
 * without answering what is still in flight. So the requests go in, and the
 * input is held open until the answer to `thread/list` (id 2) has come out —
 * or the server has ended — and then closed, which ends the server. The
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

/** What app-server, started as `profile` starts it, writes for `requests`. */
export async function askAppServer(
	runtime: Runtime,
	profile: SessionProfile,
	asked: {
		readonly requests: readonly object[];
		/** The ids of the requests whose answers are waited for. */
		readonly answers: readonly number[];
		/** Arguments beside the profile's. */
		readonly args?: readonly string[];
		/** What could not be done, when the machine does not answer. */
		readonly what: string;
		readonly tooLong: string;
	},
): ReturnType<Runtime["exec"]> {
	const started = await profileRun(profile, runtime);
	return askMachine(
		runtime,
		asked.what,
	)({
		argv: withSecretReader(
			machineScript(ASKING_SCRIPT, [
				asked.answers.join(" "),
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
			asked.requests.map((each) => `${JSON.stringify(each)}\n`).join(""),
		),
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 16 * 1024 * 1024,
			stderrBytes: 16 * 1024,
			overflow: { kind: "fail", failure: () => new Error(asked.tooLong) },
		},
	});
}
