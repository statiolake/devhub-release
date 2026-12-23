/**
 * Where a GUI Agent's host keeps its files, and the session command that
 * starts it.
 *
 * The launch itself is `tmux.launchAgent`, unchanged: a GUI Agent's session is
 * created, marked, listed and killed exactly as a TUI Agent's is. What differs
 * is only the command handed to it, and this is the one place that composes
 * it.
 */

import { isCanonicalUuid, type SessionId } from "../../../model/ids.js";
import type { AgentProfile } from "../../../model/agentProfile.js";
import { LIVE_DIRECTORY } from "../../runtime/machineHome.js";
import { writeText } from "../../runtime/wholeText.js";
import { writtenRecord } from "./hostLink.js";
import { posix } from "node:path";
import type { Runtime } from "../../runtime/runtime.js";
import type { AgentSessionCommand } from "../../terminal/ports.js";
import {
	secretReaderLines,
	type ProfileProcess,
	type SecretLocations,
} from "../../secrets/secretLaunch.js";
import { claudeStructuredCommand } from "./claude/argv.js";
import { FORK_AT, isForkAt, markLine } from "./journalMarks.js";
import { HOST_NAME, HOST_SCRIPT, SECRET_READER } from "./hostScript.js";
import { PROCESS_START } from "../../terminal/processTree.js";
import {
	codexStructuredArgs,
	OPENCODE_FORK_ARG,
	withSession,
} from "./sessionArgs.js";

/**
 * What an Agent id may look like to become a directory name.
 *
 * The ids are UUIDs DevHub mints, so anything else reaching here is a bug and
 * not a name to sanitise: a `/` or a `..` in it would put a host's files, and
 * a later `removeTree`, somewhere other than under `agents/`.
 */
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/u;

/** What a profile tag (`remoteProfileTag`) looks like: a hex digest. */
const PROFILE_TAG = /^[0-9a-f]+$/u;

/**
 * `<home>/.devhub/agents-<profile tag>`: one DevHub profile's host directories
 * on a machine.
 *
 * Per profile, like the `bin-<tag>` beside it, because two DevHubs — two
 * profiles on this Mac — reach the same home, and each accounts only for its
 * own Agents: a directory shared between them would be one whose every entry
 * the other profile's sweep takes for an Agent nobody has.
 */
function agentsDirectory(home: string, profileTag: string): string {
	if (!PROFILE_TAG.test(profileTag)) {
		throw new Error(
			`${JSON.stringify(profileTag)} is not a profile tag DevHub makes, so it cannot name a directory`,
		);
	}
	return posix.join(home, LIVE_DIRECTORY.agents(profileTag));
}

/**
 * `<home>/.devhub/agents-<profile tag>/<agentId>` on the Agent's machine.
 *
 * Beside `~/.devhub/terminal` and `~/.devhub/tmp`, which DevHub already keeps
 * on a far machine, and built from `Runtime.home()` on this one too, so there
 * is one rule for where a host's files are rather than one per machine.
 */
export function agentStateDirectory(
	home: string,
	profileTag: string,
	agentId: string,
): string {
	if (!AGENT_ID.test(agentId)) {
		throw new Error(
			`${JSON.stringify(agentId)} is not an Agent id DevHub mints, so it cannot name a directory`,
		);
	}
	return posix.join(agentsDirectory(home, profileTag), agentId);
}

/**
 * Every GUI Agent host directory on a machine, by Agent id, and the removal
 * of one.
 *
 * Only a name DevHub could have made is listed: anything else under
 * `agents/` is not a host directory, and DevHub does not remove what it did
 * not make.
 */
export async function agentHostFiles(
	runtime: Runtime,
	profileTag: string,
): Promise<{
	list(): Promise<readonly string[]>;
	remove(agentId: string): Promise<void>;
}> {
	const home = await runtime.home();
	const root = agentsDirectory(home, profileTag);
	return {
		async list() {
			if ((await runtime.stat(root)) === "absent") return [];
			return (
				(await runtime.readdir(root))
					// An Agent id DevHub mints is a canonical UUID, and nothing
					// else here is a host directory of this profile's.
					.filter((entry) => entry.directory && isCanonicalUuid(entry.name))
					.map((entry) => entry.name)
			);
		},
		remove: (agentId) =>
			runtime.removeTree(agentStateDirectory(home, profileTag, agentId)),
	};
}

/**
 * Put `lines` at the head of a new Agent's journal, before its host starts:
 * the one thing DevHub ever writes to `out`, and only while nothing else can.
 * `own`: the lines of DevHub's own it begins with (`ConversationFacts.carries`).
 */
export async function seedJournal(
	runtime: Runtime,
	stateDirectory: string,
	lines: readonly string[],
	own: readonly string[],
): Promise<void> {
	const now = Date.now();
	const heads = {
		out: lines.map((line) => `${line}\n`),
		"in.log": own.map((line) => writtenRecord(line, 0, now)),
	};
	for (const [name, head] of Object.entries(heads))
		if (head.length > 0)
			await writeText(
				runtime,
				posix.join(stateDirectory, name),
				head.join(""),
				0o600,
			);
}

/**
 * The session command that runs `cli` under the host.
 *
 * `/bin/sh -c <script> devhub-agent-host <state dir> <cli argv…>`: the script
 * rides in argv, so there is nothing to install on any machine, and the CLI's
 * own argv follows it as positional words, so nothing in it is ever
 * re-parsed by a shell. The profile's environment is the session's, as it is
 * for a TUI Agent.
 */
export function hostSessionCommand(
	stateDirectory: string,
	cli: AgentSessionCommand,
	/**
	 * The files the CLI's secrets are placed in on the host's machine
	 * (`profileProcess`, under the Agent's slot). The host reads and deletes
	 * them before each start of its CLI (`SECRET_READER`), and DevHub places
	 * them again before each, so a restart takes a key put in the store since.
	 */
	secrets: SecretLocations = {},
): AgentSessionCommand {
	const reader = secretReaderLines(secrets);
	return {
		file: "/bin/sh",
		args: ["-c", HOST_SCRIPT, HOST_NAME, stateDirectory, cli.file, ...cli.args],
		env:
			reader.length === 0
				? cli.env
				: { ...cli.env, [SECRET_READER]: reader.join("\n") },
	};
}

/**
 * The CLI a GUI Agent's host runs: `profile`'s command in the structured mode
 * its adapter reads, on the session its record picks — or, given `session`,
 * on the one a rewind or a `/resume` picks in its place (`withSession`), which
 * is the whole argv the host starts it again with. Its environment is the
 * profile's as `profileProcess` made it (`started`), never the profile's own:
 * that is where a key given as plain text is refused.
 *
 * Only the GUI kinds (`GUI_AGENT_KINDS`) can be GUI Agents — the domain refuses any other kind
 * a GUI presentation — so reaching another kind here is that rule broken.
 */
export function guiAgentCli(
	profile: Pick<AgentProfile, "kind" | "command" | "args"> &
		Partial<Pick<AgentProfile, "bare">> & {
			/** The `/devhub` launcher on the Agent's machine (`DevhubSkill.cli`), named in Claude's instructions. */
			readonly devhubCli?: string;
		},
	started: Pick<ProfileProcess, "env">,
	session?: readonly string[],
): AgentSessionCommand {
	const cli: AgentSessionCommand = {
		file: profile.command,
		args:
			session === undefined ||
			profile.kind === "cursor" ||
			profile.kind === "acp"
				? [...profile.args]
				: withSession(profile.kind, profile.args, session),
		env: { ...started.env },
	};
	switch (profile.kind) {
		case "claude":
			return claudeStructuredCommand(
				cli,
				profile.bare === true,
				profile.devhubCli,
			);
		case "codex":
			return { ...cli, args: codexStructuredArgs(cli.args).args };
		case "opencode":
			return opencodeAcpCommand(cli);
		case "cursor":
			// `cursor-agent [root options] acp`: the profile's arguments are
			// the root command's (`-e`), so they come before `acp`. A key is
			// not one of them: it is `CURSOR_API_KEY` from the profile's
			// `secret_env`, read by the launch script, never an argument.
			// A restart starts a new session: DevHub resumes none of Cursor's.
			return { ...cli, args: [...cli.args, "acp"] };
		case "acp":
			// Any other ACP agent: the profile's command and arguments are the
			// whole of how it is started on stdio (`agy acp`), and DevHub adds
			// nothing to them. A key is never one of them: it is a variable
			// from the profile's `secret_env`, read by the launch script. The
			// session is named in the handshake, never on the command line.
			return cli;
		default:
			throw new Error(`a ${profile.kind} Agent cannot be a GUI Agent`);
	}
}

/**
 * `opencode acp` for a GUI Agent: the Agent Client Protocol on stdio, the
 * profile's own arguments after it, for `acp`'s options (`--pure`,
 * `--log-level`). `acp` takes no session: a launch's `--session` is taken
 * out here and named in the handshake by the adapter (`resumedSession`).
 *
 * A rewind's cut (`OPENCODE_FORK_ARG <session> <cut>`, `FORK_AT`) is
 * carried out first, by `OPENCODE_FORK_SCRIPT`, which then runs `acp`.
 */
function opencodeAcpCommand(cli: AgentSessionCommand): AgentSessionCommand {
	const at = cli.args.indexOf(OPENCODE_FORK_ARG);
	const fork = at < 0 ? undefined : cli.args.slice(at + 1, at + 3);
	const args = withSession("opencode", cli.args, []);
	if (fork === undefined) return { ...cli, args: ["acp", ...args] };
	const [session, message] = fork;
	if (
		session === undefined ||
		message === undefined ||
		!/^ses_[A-Za-z0-9]+$/u.test(session) ||
		!isForkAt(message)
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
 * named itself or by a reply to it (`FORK_AT`), whose `parentID` is it. The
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
	${FORK_AT.user}*) message=\${at#${FORK_AT.user}} ;;
	*)
		message=$(ask "$url/session/$session/message/\${at#${FORK_AT.reply}}" | grep -o '"parentID":"msg_[A-Za-z0-9]*"' | head -n 1 | cut -d'"' -f4)
		[ -n "$message" ] || reason="OpenCode did not say which message of the session the reply answered"
		;;
	esac
fi
if [ -z "$reason" ]; then
	forked=$(ask -X POST -H 'content-type: application/json' -d "{\\"messageID\\":\\"$message\\"}" "$url/session/$session/fork" | grep -o '"id":"ses_[A-Za-z0-9]*"' | head -n 1 | cut -d'"' -f4)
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
