/**
 * Where a GUI Agent's host keeps its files, and the one place that composes the
 * session command that starts it. The launch itself is `tmux.launchAgent`: a
 * GUI Agent's session is created, marked, listed and killed as every Agent's
 * is.
 */

import { PRIVATE_FILE } from "../../../model/atomicFile.js";
import { type AgentId, isId } from "../../../model/ids.js";
import {
	type AgentProfile,
	guiAgentKind,
} from "../../../model/agentProfile.js";
import { isProfileTag } from "../../runtime/profileTag.js";
import { LIVE_DIRECTORY } from "../../runtime/machineHome.js";
import { readText, writeText } from "../../runtime/wholeText.js";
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
import {
	HOST_FILE,
	HOST_NAME,
	HOST_SCRIPT,
	SECRET_READER,
} from "./hostScript.js";
import { cursorAcpCommand } from "./acp/cursor.js";
import { withCommandEnvironment } from "./codex/commandEnvironment.js";
import { codexStructuredArgs } from "./codex/sessionArgs.js";
import { opencodeAcpCommand } from "./opencode/launch.js";
import { withSession } from "./sessionArgs.js";
import { sideOf } from "./sessionWords.js";
import { listsSessions } from "./sessionReading.js";
import { isIdSpelled } from "../../../model/idNames.js";

/**
 * Per profile, like the `bin-<tag>` beside it, because two DevHubs (two
 * profiles on this Mac) reach the same home, and each accounts only for its own
 * Agents: a directory shared between them would be one whose every entry the
 * other profile's sweep takes for an Agent nobody has.
 */
function agentsDirectory(home: string, profileTag: string): string {
	if (!isProfileTag(profileTag)) {
		throw new Error(
			`${JSON.stringify(profileTag)} is not a profile tag DevHub makes, so it cannot name a directory`,
		);
	}
	return posix.join(home, LIVE_DIRECTORY.agents(profileTag));
}

/**
 * Built from `Runtime.home()` on this machine too, so there is one rule for
 * where a host's files are rather than one per machine.
 */
export function agentStateDirectory(
	home: string,
	profileTag: string,
	agentId: AgentId,
): string {
	// The ids are UUIDs DevHub mints, so anything else reaching here is a bug
	// and not a name to sanitise: a `/` or a `..` in it would put a host's
	// files, and a later `removeTree`, somewhere other than under `agents/`.
	if (!isIdSpelled(agentId)) {
		throw new Error(
			`${JSON.stringify(agentId)} is not an Agent id DevHub mints, so it cannot name a directory`,
		);
	}
	return posix.join(agentsDirectory(home, profileTag), agentId);
}

export interface HostDirectory {
	readonly agentId: AgentId;
	/** Its owner id (`terminal/owner.ts`); undefined: it does not say. */
	readonly owner: string | undefined;
}

/** One machine's GUI Agent host directories (`agentStateDirectory`). */
export interface AgentHostFiles {
	list(): Promise<readonly HostDirectory[]>;
	/** Say on one that says nothing that it is `owner`'s. */
	adopt(agentId: AgentId, owner: string): Promise<void>;
	remove(agentId: AgentId): Promise<void>;
}

/**
 * Where a host directory says whose it is. The profile tag in its path does not
 * (`docs/agent-gui.md`, "The host, the journal, and restarts").
 */
const HOST_OWNER = "owner";

export async function markHostOwner(
	runtime: Pick<Runtime, "saveFile" | "names">,
	directory: string,
	owner: string,
): Promise<void> {
	await writeText(
		runtime,
		posix.join(directory, HOST_OWNER),
		`${owner}\n`,
		PRIVATE_FILE,
	);
}

/**
 * Only a name DevHub could have made is listed: DevHub does not remove what it
 * did not make.
 */
export async function agentHostFiles(
	runtime: Runtime,
	profileTag: string,
): Promise<AgentHostFiles> {
	const home = await runtime.home();
	const root = agentsDirectory(home, profileTag);
	const at = (agentId: AgentId) =>
		agentStateDirectory(home, profileTag, agentId);
	return {
		async list() {
			if ((await runtime.stat(root)) === "absent") return [];
			const ids = (await runtime.readdir(root))
				.filter((entry) => entry.directory)
				.map((entry) => entry.name)
				.filter(isId<AgentId>);
			return Promise.all(
				ids.map(async (agentId) => {
					const said = await readText(
						runtime,
						posix.join(at(agentId), HOST_OWNER),
						1024,
					);
					return { agentId, owner: said?.trim() };
				}),
			);
		},
		adopt: (agentId, owner) => markHostOwner(runtime, at(agentId), owner),
		remove: (agentId) => runtime.removeTree(at(agentId)),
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
		[HOST_FILE.out]: lines.map((line) => `${line}\n`),
		[HOST_FILE.sent]: own.map((line) => writtenRecord(line, 0, now)),
	};
	for (const [name, head] of Object.entries(heads))
		if (head.length > 0)
			await writeText(
				runtime,
				posix.join(stateDirectory, name),
				head.join(""),
				PRIVATE_FILE,
			);
}

/**
 * The session command that runs `cli` under the host. The script rides in argv,
 * so there is nothing to install on any machine, and the CLI's own argv follows
 * it as positional words, so nothing in it is ever re-parsed by a shell.
 */
export function hostSessionCommand(
	stateDirectory: string,
	cli: AgentSessionCommand,
	/**
	 * The files the CLI's secrets are placed in on the host's machine
	 * (`profileProcess`, under the Agent's slot). `main/secrets/secretLaunch.ts`
	 * says who places and reads them, and when.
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
 * its adapter reads. Given `session`, it is the whole argv the host starts it
 * again with, on the session a rewind or a `/resume` picks (`withSession`).
 *
 * Its environment is the one `profileProcess` made (`started`), never the
 * profile's own: that is where a key given as plain text is refused.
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
			session === undefined || !listsSessions(profile.kind)
				? [...profile.args]
				: withSession(profile, session),
		env: { ...started.env },
	};
	switch (guiAgentKind(profile.kind)) {
		case "claude":
			return claudeStructuredCommand(
				cli,
				profile.bare === true,
				profile.devhubCli,
			);
		case "codex": {
			const codex = { ...cli, args: codexStructuredArgs(cli.args).args };
			// A bare one is given nothing of DevHub's.
			return profile.bare === true ? codex : withCommandEnvironment(codex);
		}
		case "opencode":
			return opencodeAcpCommand(cli);
		case "cursor":
			return cursorAcpCommand({ ...cli, args: sideOf(cli.args).rest });
		case "acp":
			// Any other ACP agent: the profile's command and arguments are the whole of
			// how it is started on stdio (`agy acp`), and DevHub adds nothing to them. A
			// key is a variable from the profile's `secret_env`, and the session is
			// named in the handshake.
			return { ...cli, args: sideOf(cli.args).rest };
	}
}
