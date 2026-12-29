/** An Agent's CLI by hand in a plain terminal: signing in, and going on (`agentCliTerminal.ts`). */

import { fakeOf } from "../../model/fake.testKit.js";
import { describe, expect, it } from "vitest";
import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import {
	AgentProfile,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import { agentProfileId, sessionId } from "../../model/ids.js";
import {
	openCliTerminal,
	openSignInTerminal,
	type AgentCliPlace,
	type CliTerminals,
} from "./agentCliTerminal.js";

function place(
	kind: AgentProfileKind,
	more: {
		readonly command?: string;
		readonly env?: ReadonlyMap<string, string>;
		readonly account?: Readonly<Record<string, string>>;
		readonly args?: readonly string[];
		readonly secrets?: ReadonlyMap<string, string>;
		readonly onApiKey?: boolean;
	} = {},
): AgentCliPlace {
	return {
		agent: fakeOf<Agent>("Agent", {
			profile: AgentProfile.create(
				agentProfileId(kind),
				"Work",
				kind,
				more.command ?? `/opt/bin/${kind}`,
				more.args ?? ["--model", "large"],
				more.env ?? new Map(),
				undefined,
				more.secrets ?? new Map(),
			),
		}),
		workspace: fakeOf<Workspace>("Workspace", { id: "w1", root: "/work/app" }),
		runtime: { claudeShell: () => Promise.resolve({ SHELL: "/bin/zsh" }) },
		...(more.account === undefined ? {} : { account: more.account }),
		onApiKey: more.onApiKey === true,
	};
}

/** The terminals, each thing asked of them in order. */
function terminals(quiet = true) {
	const asked: unknown[] = [];
	const port: CliTerminals = {
		open(workspaceId, terminal) {
			asked.push(["open", workspaceId, terminal]);
			return Promise.resolve("p7");
		},
		term(workspaceId, words) {
			asked.push([...words]);
			expect(workspaceId).toBe("w1");
			return !quiet && words[0] === "wait"
				? Promise.reject(new Error("まだ静かになっていません"))
				: Promise.resolve();
		},
	};
	return { asked, port };
}

describe("signing in to an Agent's CLI", () => {
	it("opens a login shell in the Agent's folder and runs the CLI's own sign-in there", async () => {
		const { asked, port } = terminals();
		await openSignInTerminal(
			place("claude", {
				env: new Map([["CLAUDE_CONFIG_DIR", "/work/.claude"]]),
				account: { CLAUDE_CONFIG_DIR: "/work/.claude-b" },
			}),
			port,
		);
		expect(asked).toEqual([
			[
				"open",
				"w1",
				{
					title: "Work のサインイン",
					command: [],
					cwd: "/work/app",
					// The account it is on now, over its profile's own.
					env: { SHELL: "/bin/zsh", CLAUDE_CONFIG_DIR: "/work/.claude-b" },
				},
			],
			["wait", "p7", "--idle", "1", "--timeout", "5"],
			["type", "p7", "--", "/opt/bin/claude auth login"],
			["keys", "p7", "<CR>"],
		]);
	});

	it("types all the same into a shell that never goes quiet, quoting what a shell reads", async () => {
		const { asked, port } = terminals(false);
		await openSignInTerminal(
			place("codex", { command: "/opt/my tools/codex" }),
			port,
		);
		expect(asked.slice(2)).toEqual([
			["type", "p7", "--", "'/opt/my tools/codex' login"],
			["keys", "p7", "<CR>"],
		]);
	});

	it("opens nothing for a CLI whose sign-in DevHub does not know, and says what to do", async () => {
		const { asked, port } = terminals();
		await expect(openSignInTerminal(place("acp"), port)).rejects.toThrow(
			/サインインしてから、再試行/u,
		);
		expect(asked).toEqual([]);
	});
});

describe("going on with an Agent's conversation in its CLI", () => {
	it.each([
		["claude", "/opt/bin/claude --model large --resume S1"],
		["codex", "/opt/bin/codex --model large resume S1"],
		["opencode", "/opt/bin/opencode --model large --session S1"],
	] as const)(
		"types %s's own resume command and leaves it for the person to run",
		async (kind, line) => {
			const { asked, port } = terminals();
			const said = await openCliTerminal(place(kind), sessionId("S1"), port);
			expect(asked.at(-1)).toEqual(["type", "p7", "--", line]);
			expect(said.summary).toMatch(/Return を押すと始まります/u);
			expect(said.detail).toMatch(/先にエージェントを閉じて/u);
		},
	);

	it("goes on with the session asked for, not the one the profile was started on", async () => {
		const { asked, port } = terminals();
		await openCliTerminal(
			place("claude", { args: ["--resume", "first"] }),
			sessionId("S1"),
			port,
		);
		expect(asked.at(-1)).toEqual([
			"type",
			"p7",
			"--",
			"/opt/bin/claude --resume S1",
		]);
	});

	it("types the CLI alone when no session is known, and says so", async () => {
		const { asked, port } = terminals();
		const said = await openCliTerminal(place("claude"), undefined, port);
		expect(asked.at(-1)).toEqual([
			"type",
			"p7",
			"--",
			"/opt/bin/claude --model large",
		]);
		expect(said.detail).toMatch(/セッションがまだ分からない/u);
	});

	it("names the secrets the terminal does not have, and never their references", async () => {
		const { asked, port } = terminals();
		const said = await openCliTerminal(
			place("codex", {
				secrets: new Map([["OPENAI_API_KEY", "devhub://local/openai-key"]]),
			}),
			sessionId("S1"),
			port,
		);
		expect(said.detail).toContain("OPENAI_API_KEY");
		expect(JSON.stringify([asked, said])).not.toContain("openai-key");
	});

	it("says the terminal is on the subscription when the Agent is on the API key", async () => {
		const { port } = terminals();
		const said = await openCliTerminal(
			place("claude", { onApiKey: true }),
			sessionId("S1"),
			port,
		);
		expect(said.detail).toMatch(/サブスクリプション/u);
	});

	it("opens nothing for a CLI whose command DevHub does not know", async () => {
		const { asked, port } = terminals();
		await expect(
			openCliTerminal(place("cursor"), sessionId("S1"), port),
		).rejects.toThrow(/ターミナルを開きませんでした/u);
		expect(asked).toEqual([]);
	});
});
