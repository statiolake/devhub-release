/**
 * How OpenCode is started for a GUI Agent: the words of its terminal mode that
 * pick a session, `opencode acp`, which takes none, and the cut of a rewind,
 * made with OpenCode's server before it.
 */

import type { SessionId } from "../../../../model/ids.js";
import { PROCESS_START } from "../../../terminal/processTree.js";
import type { AgentSessionCommand } from "../../../terminal/ports.js";
import { markLine } from "../journalMarks.js";
import {
	hasValueAfter,
	sessionPicks,
	type SessionWords,
} from "../sessionWords.js";

/** What OpenCode's ids look like, as both a RegExp and grep read them. */
const IDS = {
	session: "ses_[A-Za-z0-9][A-Za-z0-9]*",
	message: "msg_[A-Za-z0-9][A-Za-z0-9]*",
} as const;
const SESSION_ID = new RegExp(`^${IDS.session}$`, "u");
const MESSAGE_ID = new RegExp(`^${IDS.message}$`, "u");

/** Whether `id`, a message's in ACP, is one OpenCode's server knows it by. */
export const isOpencodeMessage = (id: string): boolean => MESSAGE_ID.test(id);

/**
 * Where OpenCode's session is cut: at the person's message, or at a reply to
 * it, whose parent it is (ACP names the replies of a live turn, not the
 * person's message).
 */
export interface ForkAt {
	readonly by: "user" | "reply";
	/** The message's id, as OpenCode's server knows it. */
	readonly message: string;
}

/**
 * A cut as the word it is in an argv: the edge is the command line, since the
 * argument passes to the Agent's host and `OPENCODE_FORK_SCRIPT`, each a
 * process of its own. `forkCut` writes it and `opencodeAcpCommand` checks it.
 */
const FORK_WORD = {
	user: "user:",
	reply: "reply:",
} as const satisfies Record<ForkAt["by"], string>;
const FORK_WORDS = new RegExp(
	`^(?:${Object.values(FORK_WORD).join("|")})${IDS.message}$`,
	"u",
);

/** Whether `word` is a cut as `forkCut` writes one. */
export const isForkWord = (word: string): boolean => FORK_WORDS.test(word);

/**
 * The argument a rewind of an OpenCode GUI Agent starts its host on, before
 * the session and the message to cut it at: `opencodeAcpCommand` forks the session
 * there before `opencode acp` starts.
 */
export const OPENCODE_FORK_ARG = "--devhub-fork-at";

/** The arguments that start a host on `session` cut before `at`. */
export function forkCut(session: string, at: ForkAt): readonly string[] {
	return [OPENCODE_FORK_ARG, session, `${FORK_WORD[at.by]}${at.message}`];
}

export const OPENCODE_SESSION_WORDS: SessionWords = {
	resume: "--session",
	// The TUI's `--session <id>`, `--continue` and `--fork`, and the cut a
	// rewind starts a GUI Agent's host on.
	taken(args, at) {
		const word = args[at]!;
		if (["--continue", "-c", "--fork"].includes(word)) return 1;
		if (word.startsWith("--session=")) return 1;
		if (word === "--session" || word === "-s")
			return hasValueAfter(args, at) ? 2 : 1;
		return word === OPENCODE_FORK_ARG ? 3 : 0;
	},
};

/**
 * `opencode acp` for a GUI Agent: the Agent Client Protocol on stdio, the
 * profile's own arguments after it, for `acp`'s options (`--pure`,
 * `--log-level`). `acp` takes no session: a launch's `--session` is taken
 * out here and named in the handshake by the adapter (`resumedSession`).
 *
 * A rewind's cut (`OPENCODE_FORK_ARG <session> <cut>`, `forkCut`) is
 * carried out first, by `OPENCODE_FORK_SCRIPT`, which then runs `acp`.
 */
export function opencodeAcpCommand(
	cli: AgentSessionCommand,
): AgentSessionCommand {
	const at = cli.args.indexOf(OPENCODE_FORK_ARG);
	const fork = at < 0 ? undefined : cli.args.slice(at + 1, at + 3);
	const args = sessionPicks(OPENCODE_SESSION_WORDS, cli.args).rest;
	if (fork === undefined) return { ...cli, args: ["acp", ...args] };
	const [session, message] = fork;
	if (
		session === undefined ||
		message === undefined ||
		!SESSION_ID.test(session) ||
		!isForkWord(message)
	) {
		throw new Error(
			`${JSON.stringify(fork)} is not an OpenCode session and message to cut it at`,
		);
	}
	return {
		file: "/bin/sh",
		args: [
			"-c",
			OPENCODE_FORK_SCRIPT,
			"devhub-opencode-fork",
			cli.file,
			session,
			message,
			...args,
		],
		env: cli.env,
	};
}

/**
 * The cut of an OpenCode rewind, before `opencode acp` starts: `$1` is the
 * CLI, `$2` the session, `$3` the message the conversation is cut before —
 * named itself or by a reply to it (`ForkAt`), whose `parentID` is it. The
 * rest are `acp`'s own arguments.
 *
 * ACP has no request that takes turns back, so this asks OpenCode's own
 * server (`opencode serve`, documented, on loopback, with a password of its
 * own that is never in an argv) to fork the session at that message
 * (`POST /session/<id>/fork` with `messageID`: everything before it is
 * copied into a new session). It prints one line of DevHub's own — the new
 * session (`devhub_forked`), or why there is none (`devhub_fork_failed`) —
 * and runs `opencode acp`, which the adapter has go on with the new session,
 * or the old one when the cut failed. The session cut is not changed.
 */
export const OPENCODE_FORK_SCRIPT = `oc=$1 session=$2 at=$3
shift 3
${PROCESS_START}
reason= server= log= pw=
command -v curl >/dev/null 2>&1 || reason="there is no curl on this machine to ask OpenCode's server with"
if [ -z "$reason" ]; then
	pw=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \\n')
	log=$(mktemp) || reason="mktemp failed"
fi
if [ -z "$reason" ]; then
	OPENCODE_SERVER_PASSWORD=$pw "$oc" serve --port 0 --hostname 127.0.0.1 >"$log" 2>&1 </dev/null &
	server=$!
	ss=$(started "$server")
	url= i=0
	while [ "$i" -lt 300 ]; do
		url=$(sed -n 's/.*listening on \\(http:[^ ]*\\).*/\\1/p' "$log" | head -n 1)
		[ -n "$url" ] && break
		same "$server" "$ss" || break
		sleep 0.1
		i=$((i + 1))
	done
	[ -n "$url" ] || reason="opencode serve did not start"
fi
ask() { printf 'user = "opencode:%s"\n' "$pw" | curl -fsS -K - "$@" 2>/dev/null; }
if [ -z "$reason" ]; then
	case $at in
	${FORK_WORD.user}*) message=\${at#${FORK_WORD.user}} ;;
	*)
		message=$(ask "$url/session/$session/message/\${at#${FORK_WORD.reply}}" | grep -o '"parentID":"${IDS.message}"' | head -n 1 | cut -d'"' -f4)
		[ -n "$message" ] || reason="OpenCode did not say which message of the session the reply answered"
		;;
	esac
fi
if [ -z "$reason" ]; then
	forked=$(ask -X POST -H 'content-type: application/json' -d "{\\"messageID\\":\\"$message\\"}" "$url/session/$session/fork" | grep -o '"id":"${IDS.session}"' | head -n 1 | cut -d'"' -f4)
	[ -n "$forked" ] || reason="OpenCode did not fork the session"
fi
if [ -n "$server" ]; then
	same "$server" "$ss" && kill "$server" 2>/dev/null
	wait "$server" 2>/dev/null
fi
[ -n "$log" ] && rm -f "$log"
if [ -n "$reason" ]; then
	printf '${markLine({ type: "devhub_fork_failed", reason: "%s" })}\n' "$reason"
else
	printf '${markLine({ type: "devhub_forked", session: "%s" as SessionId })}\n' "$forked"
fi
exec "$oc" acp "$@"
`;
