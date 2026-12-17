/**
 * Restart session inside a GUI Agent, end to end on this machine: the real
 * host, the fake agent playing a Claude stopped in the middle of a turn and
 * started again with `--resume` on the same session
 * (`claude-restart.*.ndjson`), the real Claude adapter and conversation — and
 * a second DevHub attaching to what the first left.
 */

import {
	hangUpHostGroup,
	reapHostGroups,
	spawnHostGroup,
	noHostInPlace,
} from "./hostGroups.testKit.js";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Transcript } from "../../../model/conversation.js";
import { LocalRuntime } from "../../runtime/local.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { resumeOff } from "./limitResumeTestKit.js";
import { AgentConversation, hostOn } from "./conversation.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "./hostCommand.js";
import { HostLink, type RestartedCli } from "./hostLink.js";
import { startsAnotherHost, type HostStart } from "./hostStart.js";
import { AgentProfile, agentProfileId } from "../../../model/domain.js";
import { NOTICE_WORDS } from "../../../model/noticeWords.js";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);
const FAKE_AGENT = fileURLToPath(
	new URL(
		"../../../../test/fixtures/agent-conversation/fake-agent.sh",
		import.meta.url,
	),
);
const FIXTURES = fileURLToPath(
	new URL("../../../../test/fixtures/agent-conversation/", import.meta.url),
);
const SESSION = "00000000-0000-4000-8000-0000000000e5";

const scratch: string[] = [];

afterEach(() => {
	reapHostGroups();
	for (const directory of scratch.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

/** The conversation as a reader follows it: words, calls and DevHub's notices. */
function lines(transcript: Transcript): string[] {
	return transcript.entries.flatMap((entry) => {
		switch (entry.kind) {
			case "user":
				return [`> ${entry.text}`];
			case "assistant":
				return entry.blocks.flatMap((block) =>
					block.kind === "text" ? [`< ${block.markdown}`] : [],
				);
			case "tool":
				return [`${entry.tool} ${entry.status}`];
			case "notice":
				return [`-- ${entry.text}`];
			default:
				return [];
		}
	});
}

async function until(
	conversation: AgentConversation,
	done: (transcript: Transcript) => boolean,
): Promise<void> {
	for (let tries = 0; tries < 200; tries += 1) {
		if (done(conversation.reading().transcript)) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(
		`the conversation did not get there: ${JSON.stringify(conversation.reading())}`,
	);
}

const idle = (transcript: Transcript) =>
	transcript.state.phase === "ready" && transcript.state.turn === "none";

describe("Restart session through a real host", () => {
	it("stops the fake Claude mid-turn, starts it again on the same session under a quiet divider, and a new DevHub replays to the same", async () => {
		mkdirSync(SCRATCH_ROOT, { recursive: true });
		const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-restart-"));
		scratch.push(home);
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			"00000000-0000-4000-8000-0000000000e4",
		);
		mkdirSync(directory, { recursive: true });
		const profile = {
			kind: "claude",
			command: "/bin/sh",
			args: [FAKE_AGENT],
			env: new Map<string, string>(),
		} as const;
		const command = hostSessionCommand(
			directory,
			guiAgentCli(profile, { env: {} }),
		);
		const hosted = (link: HostLink) =>
			hostOn(
				link,
				(session) => guiAgentCli(profile, { env: {} }, session),
				noHostInPlace,
			);
		spawnHostGroup(command.file, command.args, {
			env: {
				...process.env,
				FAKE_AGENT_SCRIPT: join(FIXTURES, "claude-restart.first.ndjson"),
				// Started again on any other session, the fake exits instead.
				FAKE_AGENT_RESUME_SCRIPT: join(
					FIXTURES,
					"claude-restart.restarted.ndjson",
				),
				FAKE_AGENT_RESUME_SESSION: SESSION,
			},
		});

		const conversation = new AgentConversation(
			hosted(new HostLink(new LocalRuntime(), directory)),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await until(conversation, idle);
		const say = (text: string) =>
			conversation.command({
				kind: "send",
				images: [],
				text,
				origin: "person",
			});
		await say("Say one");
		await until(
			conversation,
			(transcript) => idle(transcript) && lines(transcript).includes("< One."),
		);
		await say("Keep going");
		await until(conversation, (transcript) =>
			lines(transcript).includes("Bash running"),
		);

		await conversation.restart();
		const restarted = conversation.reading().transcript;
		expect(restarted.session.sessionId).toBe(SESSION);
		expect(restarted.state).toEqual({ phase: "ready", turn: "none" });
		expect(lines(restarted)).toEqual([
			"> Say one",
			"< One.",
			"> Keep going",
			"Bash interrupted",
			`-- ${NOTICE_WORDS.restarted().text}`,
		]);

		await say("Go on");
		await until(
			conversation,
			(transcript) =>
				idle(transcript) && lines(transcript).at(-1) === "< Going on.",
		);
		const live = conversation.reading().transcript;
		expect(live.session.sessionId).toBe(SESSION);
		expect(lines(live).slice(-3)).toEqual([
			`-- ${NOTICE_WORDS.restarted().text}`,
			"> Go on",
			"< Going on.",
		]);
		await conversation.stop();

		const link = new HostLink(new LocalRuntime(), directory);
		const written = (await link.sentLog()).length;
		const again = new AgentConversation(
			hosted(link),
			new ClaudeAdapter("boot-b"),
			() => undefined,
			resumeOff(),
		);
		again.start();
		await until(
			again,
			// The whole past read: what it shows is all of it (`restoring`).
			(transcript) =>
				transcript.entries.length === live.entries.length &&
				!transcript.restoring,
		);
		expect(again.reading().transcript).toEqual(live);
		expect(await link.sentLog()).toHaveLength(written);
		await again.stop();
	}, 30_000);

	it("starts nothing when the profile is refused at the restart, says why, and the CLI that runs goes on", async () => {
		mkdirSync(SCRATCH_ROOT, { recursive: true });
		const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-restart-"));
		scratch.push(home);
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			"00000000-0000-4000-8000-0000000000e6",
		);
		mkdirSync(directory, { recursive: true });
		const profile = {
			kind: "claude",
			command: "/bin/sh",
			args: [FAKE_AGENT],
		} as const;
		const command = hostSessionCommand(
			directory,
			guiAgentCli(profile, { env: {} }),
		);
		spawnHostGroup(command.file, command.args, {
			env: {
				...process.env,
				FAKE_AGENT_SCRIPT: join(FIXTURES, "claude-restart.first.ndjson"),
			},
		});
		// As main's restart is when `profileProcess` refuses the profile now.
		const refusal =
			"The profile Claude gives a key as plain text (env OPENAI_API_KEY), so DevHub will not start it.";
		const conversation = new AgentConversation(
			hostOn(
				new HostLink(new LocalRuntime(), directory),
				() => Promise.reject(new Error(refusal)),
				noHostInPlace,
			),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await until(conversation, idle);
		await expect(conversation.restart()).rejects.toThrow(refusal);
		expect(lines(conversation.reading().transcript)).not.toContain(
			`-- ${NOTICE_WORDS.restarted().text}`,
		);
		await conversation.command({
			kind: "send",
			images: [],
			text: "Say one",
			origin: "person",
		});
		await until(
			conversation,
			(transcript) => idle(transcript) && lines(transcript).includes("< One."),
		);
		await conversation.stop();
	}, 30_000);
	it("starts the CLI under the next account's CLAUDE_CONFIG_DIR when the account moves: in a host of its own, the in-place restart keeping the old one", async () => {
		mkdirSync(SCRATCH_ROOT, { recursive: true });
		const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-restart-"));
		scratch.push(home);
		const directory = agentStateDirectory(
			home,
			"0123456789ab",
			"00000000-0000-4000-8000-0000000000e7",
		);
		mkdirSync(directory, { recursive: true });
		const seen = join(home, "config-dirs.seen");
		// The fake Claude, writing down the account its environment names.
		const wrapper = join(home, "fake-claude.sh");
		writeFileSync(
			wrapper,
			`printf '%s\\n' "$CLAUDE_CONFIG_DIR" >>${JSON.stringify(seen)}\nexec /bin/sh ${JSON.stringify(FAKE_AGENT)} "$@"\n`,
		);
		const profile = {
			kind: "claude",
			command: "/bin/sh",
			args: [wrapper],
		} as const;
		const domainProfile = AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"/bin/sh",
		);
		// What `ClaudeAccounts` says the Agent is on: a, then b once moved.
		let account = "a";
		const composed = (session?: readonly string[]): RestartedCli => ({
			...guiAgentCli(
				profile,
				{
					env: {
						CLAUDE_CONFIG_DIR: `/accounts/${account}`,
						FAKE_AGENT_SCRIPT: join(FIXTURES, "claude-restart.first.ndjson"),
						FAKE_AGENT_RESUME_SCRIPT: join(
							FIXTURES,
							"claude-restart.restarted.ndjson",
						),
						FAKE_AGENT_RESUME_SESSION: SESSION,
					},
				},
				session,
			),
		});
		const started = (cli: RestartedCli) => {
			const command = hostSessionCommand(directory, {
				file: cli.file,
				args: cli.args,
				env: cli.env ?? {},
			});
			return spawnHostGroup(command.file, command.args, {
				env: { ...process.env, ...command.env },
			});
		};
		const now = (): HostStart => ({ profile: domainProfile, account });
		let hostStart = now();
		let host = started(composed());
		const link = new HostLink(new LocalRuntime(), directory);
		const conversation = new AgentConversation(
			hostOn(
				link,
				(session) => ({
					...composed(session),
					...(startsAnotherHost(hostStart, now())
						? { freshHost: true as const }
						: {}),
				}),
				// As main's `replaceHost`: the pane respawned with a new host.
				async (cli, mark) => {
					await link.beginReplacement(mark);
					hangUpHostGroup(host);
					host = started(cli);
					hostStart = now();
				},
			),
			new ClaudeAdapter("boot-a"),
			() => undefined,
			resumeOff(),
		);
		conversation.start();
		await until(conversation, idle);
		await conversation.command({
			kind: "send",
			images: [],
			text: "Say one",
			origin: "person",
		});
		await until(
			conversation,
			(transcript) => idle(transcript) && lines(transcript).includes("< One."),
		);

		// The account it was on is out: it is moved, and restarted.
		account = "b";
		await conversation.restart();
		await until(conversation, (transcript) =>
			lines(transcript).includes(`-- ${NOTICE_WORDS.restarted().text}`),
		);
		expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual([
			"/accounts/a",
			"/accounts/b",
		]);
		expect(conversation.reading().transcript.session.sessionId).toBe(SESSION);
		await conversation.stop();
	}, 30_000);
});
