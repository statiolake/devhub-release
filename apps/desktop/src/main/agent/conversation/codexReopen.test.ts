/**
 * A Codex thread closed in one GUI Agent and reopened in another, end to end on
 * this machine: the real host, the real Codex adapter and conversation, and a
 * fake app-server that keeps Codex's writer lock (one live process per thread,
 * held until that process exits — `fake-codex-app-server.sh`).
 */

import { anAgentId } from "../../../model/ids.testKit.js";
import { aTrustOutcome } from "../../trust/folderTrust.testKit.js";
import { sessionId, type AgentId } from "../../../model/ids.js";
import { conversationWith } from "./ports.testKit.js";
import type { ChildProcess } from "node:child_process";
import {
	hangUpHostGroup,
	reapHostGroups,
	spawnHostGroup,
	noHostInPlace,
} from "./hostGroups.testKit.js";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { CodexAdapter } from "./codex/adapter.js";
import type { AgentConversation } from "./conversation.js";
import { hostOn } from "./conversationHost.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "./hostCommand.js";
import { HostLink } from "./hostLink.js";
import { withProjectTrust } from "../projectTrust.js";
import { codexStructuredArgs } from "./codex/sessionArgs.js";
import { resumeArgs, withSession } from "./sessionArgs.js";
import { until } from "./conversation.testKit.js";
import { hostedCli } from "./hostedAgent.testKit.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

const FAKE_APP_SERVER = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-codex-app-server.sh",
		import.meta.url,
	),
);
const HANDSHAKE = fileURLToPath(
	new URL("./codex/fixtures/handshake.handwritten.ndjson", import.meta.url),
);
const FIRST = sessionId("00000000-0000-7000-8000-0000000000c1");
const SECOND = sessionId("00000000-0000-7000-8000-0000000000c2");
const CWD = "/home/testuser/project";

const conversations: AgentConversation[] = [];

afterEach(async () => {
	for (const conversation of conversations.splice(0)) await conversation.stop();
	reapHostGroups();
});

const settled = (transcript: Transcript) =>
	transcript.state.kind === "broken" ||
	(transcript.state.kind === "ready" && transcript.state.turn === "none");

const profile = {
	kind: "codex",
	command: FAKE_APP_SERVER,
	args: [],
	env: new Map<string, string>(),
} as const;

/** One GUI Agent on `thread`: its host started as tmux would, and DevHub following it. */
function agent(
	home: string,
	locks: string,
	id: AgentId,
	thread: string,
): { readonly conversation: AgentConversation; readonly host: ChildProcess } {
	const directory = agentStateDirectory(home, "0123456789ab", id);
	mkdirSync(directory, { recursive: true });
	const command = hostedCli(directory, profile);
	const host = spawnHostGroup(command.file, command.args, {
		env: {
			...process.env,
			FAKE_CODEX_LOCKS: locks,
			FAKE_CODEX_HANDSHAKE: HANDSHAKE,
		},
	});
	const conversation = conversationWith({
		host: hostOn(
			new HostLink(new LocalRuntime(), directory),
			(session) => guiAgentCli(profile, { env: {} }, session),
			noHostInPlace,
		),
		adapter: new CodexAdapter({
			clientVersion: "0.1.0",
			cwd: CWD,
			resumeThreadId: thread,
		}),
	});
	conversations.push(conversation);
	conversation.start();
	return { conversation, host };
}

/** DevHub's Stop: tmux kills the session, which hangs up on the host and the CLI it runs. */
async function stop(
	conversation: AgentConversation,
	host: ChildProcess,
): Promise<void> {
	const gone = new Promise((resolve) => host.once("exit", resolve));
	hangUpHostGroup(host);
	await gone;
	await conversation.stop();
}

describe("a Codex thread closed in one GUI Agent and reopened in another", () => {
	it("is free once the Agent has gone on with another thread (/resume), and once the Agent is stopped", async () => {
		const home = makeTempDir("devhub-codex-reopen-");
		const locks = join(home, "thread-writer-locks");

		const a = agent(
			home,
			locks,
			anAgentId("00000000-0000-4000-8000-0000000000f1"),
			FIRST,
		);
		await until(a.conversation, settled);
		expect(a.conversation.reading().transcript.state).toEqual({
			kind: "ready",
			turn: "none",
		});
		await a.conversation.resumeSession(SECOND, []);
		const resumed = a.conversation.reading().transcript;
		expect(resumed.session.sessionId).toBe(SECOND);
		expect(resumed.state).toEqual({ kind: "ready", turn: "none" });

		const b = agent(
			home,
			locks,
			anAgentId("00000000-0000-4000-8000-0000000000f2"),
			FIRST,
		);
		await until(b.conversation, settled);
		expect(b.conversation.reading().transcript.state).toEqual({
			kind: "ready",
			turn: "none",
		});
		expect(b.conversation.reading().transcript.session.sessionId).toBe(FIRST);

		const c = agent(
			home,
			locks,
			anAgentId("00000000-0000-4000-8000-0000000000f3"),
			SECOND,
		);
		await until(c.conversation, settled);
		expect(c.conversation.reading().transcript.state).toMatchObject({
			kind: "broken",
			failure: {
				code: "refused",
				detail: expect.stringMatching(
					/already has an active writer \(-32600\)。別の Codex プロセスがこのスレッドを開いています/,
				) as string,
			},
		});

		// Try again is a restart.
		await stop(a.conversation, a.host);
		await c.conversation.restart();
		const reopened = c.conversation.reading().transcript;
		expect(reopened.state).toEqual({ kind: "ready", turn: "none" });
		expect(reopened.session.sessionId).toBe(SECOND);
	}, 30_000);
});

describe("a resumed Codex GUI Agent's launch", () => {
	// A resumed launch's argv ends with `resume <thread>` (`withSession`), and the
	// launch puts the project's trust after it (`withProjectTrust`).
	it("runs app-server on the thread, not the terminal UI, with the project's trust after the thread", async () => {
		const home = makeTempDir("devhub-codex-resume-");
		const resumed = {
			...profile,
			args: withSession(
				{ kind: "codex", args: profile.args },
				resumeArgs("codex", FIRST),
			),
		};
		// As the launch composes it (`agentStarts.ts`, a GUI Agent's).
		const trusted = withProjectTrust(
			resumed,
			aTrustOutcome({ projectRoot: CWD }),
		);
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			anAgentId("00000000-0000-4000-8000-0000000000f4"),
		);
		mkdirSync(directory, { recursive: true });
		const command = hostSessionCommand(
			directory,
			guiAgentCli(trusted, { env: {} }),
		);
		spawnHostGroup(command.file, command.args, {
			env: {
				...process.env,
				FAKE_CODEX_LOCKS: join(home, "locks"),
				FAKE_CODEX_HANDSHAKE: HANDSHAKE,
			},
		});
		const conversation = conversationWith({
			host: hostOn(
				new HostLink(new LocalRuntime(), directory),
				(session) => guiAgentCli(trusted, { env: {} }, session),
				noHostInPlace,
			),
			adapter: new CodexAdapter({
				clientVersion: "0.1.0",
				cwd: CWD,
				resumeThreadId: codexStructuredArgs(resumed.args).resumeThreadId,
			}),
		});
		conversations.push(conversation);
		conversation.start();
		// The TUI's exit is the host's end: wait for that too, to say why.
		for (let tries = 0; tries < 200; tries += 1) {
			const reading = conversation.reading();
			if (settled(reading.transcript) || reading.lost !== undefined) break;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		expect(readFileSync(join(directory, "err"), "utf8")).not.toMatch(
			/stdin is not a terminal/u,
		);
		expect(conversation.reading().transcript.state).toEqual({
			kind: "ready",
			turn: "none",
		});
		expect(conversation.reading().transcript.session.sessionId).toBe(FIRST);
	}, 30_000);
});
