/**
 * An agent declared `kind = "acp"`, end to end on this machine: the real
 * host, the real ACP adapter and conversation, and a fake agent written on
 * the official ACP SDK (`fake-acp-agent.mjs`), so every line DevHub writes is
 * read by the SDK's own validation and every line it reads is one the SDK
 * wrote. The profile is a declaration and nothing else — a command and its
 * arguments — as Antigravity's (`agy acp`) is.
 */

import { conversationWith } from "../ports.testKit.js";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type {
	NoticeEntry,
	Transcript,
	TranscriptEntry,
} from "../../../../model/conversation.js";
import { LocalRuntime } from "../../../runtime/local.js";
import type { AgentConversation } from "../conversation.js";
import { hostOn } from "../conversationHost.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "../hostCommand.js";
import {
	reapHostGroups,
	spawnHostGroup,
	noHostInPlace,
} from "../hostGroups.testKit.js";
import type { GoalJudge } from "../goalKeeper.js";
import { HostLink } from "../hostLink.js";
import { AcpAdapter } from "./adapter.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../../.spike/", import.meta.url),
);
const FAKE_ACP_AGENT = fileURLToPath(
	new URL(
		"../../../../../test/fixtures/agent-conversation/fake-acp-agent.mjs",
		import.meta.url,
	),
);

const scratch: string[] = [];
const conversations: AgentConversation[] = [];

afterEach(async () => {
	for (const conversation of conversations.splice(0)) await conversation.stop();
	reapHostGroups();
	for (const directory of scratch.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

/** An `acp` profile, as `[[agent_profiles]]` declares one: a command and its arguments. */
const profile = {
	kind: "acp",
	command: process.execPath,
	args: [FAKE_ACP_AGENT],
	env: new Map<string, string>(),
} as const;

interface Started {
	readonly conversation: AgentConversation;
	readonly host: ChildProcess;
	readonly directory: string;
	/** The Agent's Workspace: its working directory. */
	readonly workspace: string;
	/** A folder beside the Workspace, outside it. */
	readonly outside: string;
}

/** One GUI Agent on the fake agent: its host started as tmux would, and DevHub following it. */
function start(
	env: Readonly<Record<string, string>> = {},
	judge?: GoalJudge,
): Started {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	const home = mkdtempSync(join(SCRATCH_ROOT, "devhub-acp-"));
	scratch.push(home);
	const workspace = join(home, "workspace");
	const outside = join(home, "outside");
	mkdirSync(workspace);
	mkdirSync(outside);
	const directory = agentStateDirectory(
		home,
		"0123456789ab",
		"00000000-0000-4000-8000-0000000000a1",
	);
	mkdirSync(directory, { recursive: true });
	const command = hostSessionCommand(
		directory,
		guiAgentCli(profile, { env: {} }),
	);
	const host = spawnHostGroup(command.file, command.args, {
		cwd: workspace,
		env: { ...process.env, ...env },
	});
	const conversation = conversationWith({
		host: hostOn(
			new HostLink(new LocalRuntime(), directory),
			(session) => guiAgentCli(profile, { env: {} }, session),
			noHostInPlace,
		),
		adapter: new AcpAdapter({
			clientVersion: "0.1.0",
			cwd: workspace,
			resumeSessionId: undefined,
			kind: "acp",
		}),
		judge,
	});
	conversations.push(conversation);
	conversation.start();
	return { conversation, host, directory, workspace, outside };
}

async function until(
	conversation: AgentConversation,
	done: (transcript: Transcript) => boolean,
): Promise<Transcript> {
	for (let tries = 0; tries < 400; tries += 1) {
		const { transcript } = conversation.reading();
		if (done(transcript)) return transcript;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(
		`the conversation did not get there: ${JSON.stringify(conversation.reading())}`,
	);
}

const idle = (transcript: Transcript) =>
	transcript.state.phase === "ready" && transcript.state.turn === "none";

/** The number of turns ended so far. */
const turnsEnded = (transcript: Transcript) =>
	transcript.entries.filter((entry) => entry.kind === "turn-end").length;

/** Send `words` as the person and wait for the turn they start to end. */
async function turn(
	conversation: AgentConversation,
	words: string,
): Promise<Transcript> {
	const before = turnsEnded(conversation.reading().transcript);
	await conversation.submit(words, []);
	return until(
		conversation,
		(transcript) => turnsEnded(transcript) > before && idle(transcript),
	);
}

/** What the agent said in text, every assistant entry's words. */
function said(transcript: Transcript): string[] {
	return transcript.entries.flatMap((entry: TranscriptEntry) =>
		entry.kind === "assistant"
			? entry.blocks.flatMap((block) =>
					block.kind === "text" ? [block.markdown] : [],
				)
			: [],
	);
}

function notices(transcript: Transcript): NoticeEntry[] {
	return transcript.entries.filter(
		(entry): entry is NoticeEntry => entry.kind === "notice",
	);
}

function lastTurnEnd(transcript: Transcript) {
	return transcript.entries.filter((entry) => entry.kind === "turn-end").at(-1);
}

describe("an agent declared by its ACP command alone", () => {
	it("is greeted, opens a session, and streams a turn's words", async () => {
		const { conversation } = start();
		const ready = await until(conversation, idle);
		// It is known by what it said of itself in `initialize`.
		expect(ready.session.agentVersion).toBe("0.0.1");
		expect(ready.session.sessionId).toBe("sess-1");
		// ACP has no request to take turns back, and DevHub lists no past
		// sessions of an agent it knows nothing of.
		expect(ready.session.canRewind).toBe(false);
		expect(ready.session.commands.map((command) => command.name)).toEqual([
			"restart",
			"goal",
		]);

		const after = await turn(conversation, "hello");
		expect(said(after)).toEqual(["Hello"]);
		expect(lastTurnEnd(after)).toMatchObject({ outcome: "completed" });
		expect(notices(after)).toEqual([]);
	}, 30_000);

	it("puts a permission to the person, and runs or refuses the call by the answer", async () => {
		const { conversation } = start();
		await until(conversation, idle);

		for (const [choice, status] of [
			["allow", "succeeded"],
			["reject", "denied"],
		] as const) {
			const before = turnsEnded(conversation.reading().transcript);
			await conversation.submit("edit", []);
			const asking = await until(
				conversation,
				(transcript) => transcript.requests.length > 0,
			);
			const [request] = asking.requests;
			// The permission is DevHub's own request, with the agent's choices:
			// what the page and `devhub --tell agent answer` both answer.
			expect(request).toMatchObject({
				entry: "tool/call-1",
				choices: [
					{ id: "allow", label: "Allow", tone: "allow" },
					{ id: "reject", label: "Reject", tone: "deny" },
				],
			});
			await conversation.command({
				kind: "answer",
				request: request!.id,
				answer: { kind: "choice", choiceId: choice, text: undefined },
			});
			const after = await until(
				conversation,
				(transcript) => turnsEnded(transcript) > before && idle(transcript),
			);
			expect(after.requests).toEqual([]);
			expect(
				after.entries.find(
					(entry) => entry.kind === "tool" && entry.id === "tool/call-1",
				),
			).toMatchObject({ status });
		}
	}, 30_000);

	it("refuses files and terminals, inside the Workspace or out, and says so", async () => {
		const { conversation, workspace, outside } = start();
		await until(conversation, idle);
		const inside = join(workspace, "a.txt");
		const beside = join(outside, "b.txt");

		for (const words of [
			`read ${inside}`,
			`read ${beside}`,
			`write ${inside}`,
			`write ${beside}`,
			"terminal",
		]) {
			const after = await turn(conversation, words);
			// The agent was told no, with JSON-RPC's "method not found".
			expect(said(after).at(-1)).toMatch(/^refused: -32601 /u);
		}
		// Nothing was written for it, in the Workspace or beside it.
		expect(existsSync(inside)).toBe(false);
		expect(existsSync(beside)).toBe(false);
		// Each kind of request is said once, as a warning.
		const refused = notices(conversation.reading().transcript);
		expect(
			refused.map((notice) => [
				notice.level,
				noticeAccount(notice).split(",")[0],
			]),
		).toEqual([
			["warning", "Fake ACP Agent 0.0.1 asked DevHub for `fs/read_text_file`"],
			["warning", "Fake ACP Agent 0.0.1 asked DevHub for `fs/write_text_file`"],
			["warning", "Fake ACP Agent 0.0.1 asked DevHub for `terminal/create`"],
		]);
	}, 30_000);

	it("says what it sends that DevHub does not know: a notification, and a request it refuses", async () => {
		const { conversation } = start();
		await until(conversation, idle);
		const after = await turn(conversation, "odd");
		expect(said(after).at(-1)).toMatch(/^refused: -32601 /u);
		expect(notices(after).map((notice) => noticeAccount(notice))).toEqual([
			"Fake ACP Agent 0.0.1 reported `_fake/odd_notice`",
			"Fake ACP Agent 0.0.1 asked DevHub for `_fake/odd_request`, which DevHub does not serve; DevHub refused it.",
		]);
	}, 30_000);

	it("cancels a running turn", async () => {
		const { conversation } = start();
		await until(conversation, idle);
		await conversation.submit("wait", []);
		await until(conversation, (transcript) =>
			said(transcript).includes("waiting"),
		);
		await conversation.command({ kind: "interrupt" });
		const after = await until(
			conversation,
			(transcript) => turnsEnded(transcript) === 1 && idle(transcript),
		);
		expect(lastTurnEnd(after)).toMatchObject({ outcome: "interrupted" });
	}, 30_000);

	it("is started again on its session, by session/resume, as it advertised", async () => {
		const { conversation } = start();
		await until(conversation, idle);
		await turn(conversation, "hello");
		await conversation.restart();
		const after = await until(
			conversation,
			(transcript) =>
				idle(transcript) &&
				notices(transcript).some(
					(notice) => notice.text === NOTICE_WORDS.restarted().text,
				),
		);
		expect(after.session.sessionId).toBe("sess-1");
		expect(notices(after).filter((notice) => notice.level !== "info")).toEqual(
			[],
		);
		expect(said(await turn(conversation, "hello"))).toEqual(["Hello", "Hello"]);
	}, 30_000);

	it("works toward a goal DevHub keeps, until a check finds it met", async () => {
		const verdicts = ["NOT_YET: 1 つ残っている", "MET: 終わった"];
		const { conversation } = start(
			{},
			{
				ready: () => Promise.resolve(),
				ask: () => Promise.resolve(verdicts.shift() ?? ""),
			},
		);
		const { session } = await until(conversation, idle);
		expect(session.goals).toEqual({ by: "devhub", pause: true, budget: false });
		expect(session.commands).toContainEqual(
			expect.objectContaining({ name: "goal", route: "goal" }),
		);
		await conversation.command({
			kind: "goal",
			request: { action: "set", objective: "work", tokenBudget: undefined },
		});
		const transcript = await until(
			conversation,
			({ goal }) => goal?.status === "complete",
		);
		expect(transcript.goal).toMatchObject({ checks: 1, tokensUsed: 2000 });
		// Its words are DevHub's, and read back as DevHub's: the protocol's `_meta`.
		expect(
			transcript.entries.flatMap((entry) =>
				entry.kind === "user" ? [entry.origin] : [],
			),
		).toEqual(["goal", "goal"]);
		expect(transcript.session.goals?.budget).toBe(true);
	});

	it("starts no goal nothing could judge", async () => {
		const { conversation } = start();
		await until(conversation, idle);
		await expect(
			conversation.command({
				kind: "goal",
				request: { action: "set", objective: "work", tokenBudget: undefined },
			}),
		).rejects.toThrow(/the goal was not started/u);
		expect(conversation.reading().transcript.goal).toBeUndefined();
	});

	it("not signed in, stops with the sign-in methods it advertised", async () => {
		const { conversation } = start({ FAKE_ACP_AUTH: "required" });
		const broken = await until(
			conversation,
			(transcript) => transcript.state.phase === "broken",
		);
		expect(broken.state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		const detail =
			broken.state.phase === "broken" ? broken.state.failure.detail : "";
		expect(detail).toContain("Fake ACP Agent 0.0.1 の応答: “");
		expect(detail).toContain(
			"`fake-login` (Fake login: Run `fake-acp-agent --login` in a terminal)",
		);
	}, 30_000);

	it("crashing mid-turn ends its host with the exit code and its last words", async () => {
		const { conversation, directory } = start();
		await until(conversation, idle);
		await conversation.submit("crash", []);
		const link = new HostLink(new LocalRuntime(), directory);
		let ending: Awaited<ReturnType<HostLink["ending"]>> | undefined;
		for (let tries = 0; tries < 400 && ending === undefined; tries += 1) {
			ending = await link.ending();
			if (ending === undefined)
				await new Promise((resolve) => setTimeout(resolve, 25));
		}
		// What the conversation says of it is made of (`hostOver.ts`).
		expect(ending).toMatchObject({ kind: "exited", code: 3 });
		expect(ending?.kind === "exited" ? ending.stderrTail : "").toContain(
			"fake agent crashed on purpose",
		);
	}, 30_000);
});
