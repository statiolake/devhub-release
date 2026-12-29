/**
 * What an Agent is given of a secret, on every road that gives one: nothing
 * without the grant (and nobody is asked), nothing when the person says no,
 * nothing when the grant went while they were asked, and one question for
 * one use.
 */

import { anExecResult } from "../runtime/runtime.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import type { AgentGrant } from "../../model/grants.js";
import { DocumentGuard } from "../browser/documentGuard.js";
import {
	type FillContext,
	fillLogin,
	fillSecret,
} from "../browser/loginFill.js";
import type { BrowserTab } from "../browser/types.js";
import { execWithSecrets } from "./exec.js";
import {
	AGENT,
	type Fake,
	knownLine,
	loginData,
	personAgent,
	session,
	setup,
	tidyAfterEach,
	VALUE,
	socketOf,
} from "./ssh/sshSecrets.testKit.js";
import { SIGN_RESPONSE } from "./ssh/sshAgent.js";
import { join } from "node:path";
import { hostKey } from "./ssh/sshKeys.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";

// The clipboard of an app that does not run here (`clipboardKept.test.ts`).
vi.mock("../browser/clipboardKept.js", () => ({
	keepClipboard: () => Promise.resolve(),
}));

tidyAfterEach();

const REF = "devhub://web/build";
const PAGE = "https://example.com/login";

/** A page with one login form, and what was typed into it. */
function page(typed: string[]): BrowserTab {
	const devhub = (method: string, params?: { text?: string }) => {
		switch (method) {
			case "Page.getFrameTree":
				return { frameTree: { frame: { id: "f" } } };
			case "Page.createIsolatedWorld":
				return { executionContextId: 1 };
			case "Runtime.callFunctionOn":
				return { result: { objectId: "o", value: { ok: true } } };
			case "DOM.describeNode":
				return { node: { backendNodeId: 7 } };
			case "DOM.resolveNode":
				return { object: { objectId: "o" } };
			case "Input.insertText":
				typed.push(params!.text!);
				return {};
			default:
				return {};
		}
	};
	return fakeOf<BrowserTab>("BrowserTab", {
		id: 1,
		contents: { getURL: () => PAGE, isDestroyed: () => false },
		mux: {
			guard: new DocumentGuard(),
			watchDocuments: () => Promise.resolve(),
			devhub: (method: string, params?: { text?: string }) =>
				Promise.resolve(devhub(method, params)),
		},
	});
}

function fill(fake: Fake, typed: string[]): FillContext {
	return {
		tab: page(typed),
		workspaceId: aWorkspaceId("w1"),
		agentId: anAgentId("agent-1"),
		agentName: "agent-1",
		road: "cli",
		credentials: fake.credentials,
		grants: () => fake.grants,
		clearSite: () => Promise.reject(new Error("not in this test")),
	};
}

interface Road {
	readonly name: string;
	readonly grant: AgentGrant;
	/** What the store is read for when it is given. */
	readonly reads: readonly string[];
	/** The log's action. */
	readonly action: string;
	/** Whether what is refused for want of the grant is in this log too. */
	readonly logsNoGrant: boolean;
	/** One use, by the Agent: what it was given. */
	use(fake: Fake): Promise<unknown>;
	readonly given: unknown;
}

/** One signature on a connection bound to its host, with the last key listed. */
async function signature(fake: Fake, host: ReturnType<typeof hostKey>) {
	const path = socketOf(fake);
	const id = Buffer.from("s");
	const bound = await session(path);
	await bound.bind(host, id);
	const blob = (await bound.list())[0]!.blob;
	// Listing a key reads it: that is not the use.
	fake.resolved.length = 0;
	const answer = await bound.sign(blob, loginData(id, blob));
	bound.close();
	if (answer !== SIGN_RESPONSE) throw new Error("no signature");
	return answer;
}

const host = hostKey();

const ROADS: readonly Road[] = [
	{
		name: "a program (secrets exec)",
		grant: "secrets_for_programs",
		reads: [REF],
		action: "secrets-exec",
		logsNoGrant: true,
		given: "ran",
		use: async (fake) => {
			await execWithSecrets(
				{
					credentials: fake.credentials,
					grants: () => fake.grants,
					toggle: (grant) => grant,
					runtime: {
						names: {},
						exec: () =>
							Promise.resolve(
								anExecResult({ stdout: "/home/user/.devhub/secrets/x\n" }),
							),
					},
				},
				{
					agentId: anAgentId("agent-1"),
					agentName: "agent-1",
					workspaceId: aWorkspaceId("w1"),
					env: [{ name: "TOKEN", ref: REF }],
					argv: ["true"],
					cwd: "/work",
				},
			);
			return "ran";
		},
	},
	{
		name: "a login into a page (fill-login)",
		grant: "fill_logins",
		reads: [REF],
		action: "fill-login",
		logsNoGrant: false,
		given: ["alice", VALUE],
		use: async (fake) => {
			const typed: string[] = [];
			await fillLogin(fill(fake, typed), { otp: false });
			return typed;
		},
	},
	{
		name: "a secret into a field (fill-secret)",
		grant: "fill_logins",
		reads: [REF],
		action: "fill-secret",
		logsNoGrant: false,
		given: [VALUE],
		use: async (fake) => {
			const typed: string[] = [];
			await fillSecret(fill(fake, typed), 7, undefined, REF);
			return typed;
		},
	},
	{
		name: "a password to ssh",
		grant: "ssh",
		reads: [REF],
		action: "ssh-password",
		logsNoGrant: true,
		given: VALUE,
		use: (fake) =>
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
	},
	{
		name: "a signature with DevHub's key",
		grant: "ssh",
		reads: ["devhub://ssh/deploy"],
		action: "ssh-signature",
		logsNoGrant: true,
		given: SIGN_RESPONSE,
		use: (fake) => {
			fake.keys = [{ key: "devhub://ssh/deploy" }];
			return signature(fake, host);
		},
	},
	{
		name: "a signature of the person's own agent",
		grant: "ssh",
		reads: [],
		action: "ssh-signature",
		logsNoGrant: true,
		given: SIGN_RESPONSE,
		use: (fake) => {
			if (fake.upstream === undefined) {
				fake.upstream = join(fake.directory, "launch.sock");
				personAgent(fake.upstream, "laptop key");
			}
			return signature(fake, host);
		},
	},
];

describe.each(ROADS)("$name", (road) => {
	function made(answer: (fake: Fake) => "1" | "deny") {
		const fake: Fake = setup({
			answer: () => answer(fake),
			forAgents: [REF],
			knownHosts: knownLine("build.example.com", host),
		});
		fake.grants = [road.grant];
		fake.book.edit(REF, {
			origins: ["https://example.com", "ssh://build.example.com"],
		});
		return fake;
	}
	const logged = (fake: Fake) =>
		fake.audit
			.history(20)
			.entries.filter((one) => one.action === road.action)
			.map((one) => one.outcome);

	it("is asked for once a use, read after the answer, and logged", async () => {
		const fake = made(() => {
			expect(fake.resolved).toEqual([]);
			return "1";
		});
		for (const uses of [1, 2]) {
			fake.resolved.length = 0;
			expect(await road.use(fake)).toEqual(road.given);
			expect(fake.questions).toHaveLength(uses);
			expect(fake.resolved).toEqual(road.reads);
		}
		expect(logged(fake)).toEqual(["ok", "ok"]);
		expect(JSON.stringify(fake.audit.history(20).entries)).not.toContain(VALUE);
	});

	it("is not given, nor asked for, without the grant", async () => {
		const fake = made(() => "1");
		fake.grants = [];
		await expect(road.use(fake)).rejects.toThrow();
		expect(fake.questions).toEqual([]);
		expect(fake.resolved).toEqual([]);
		expect(logged(fake)).toEqual(road.logsNoGrant ? ["refused"] : []);
	});

	it("is not given when the person says no, or takes the grant away while asked", async () => {
		for (const answer of ["deny", "1"] as const) {
			const fake = made(() => {
				if (answer === "1") fake.grants = [];
				return answer;
			});
			await expect(road.use(fake)).rejects.toThrow();
			expect(fake.questions).toHaveLength(1);
			expect(fake.resolved).toEqual([]);
			expect(logged(fake)).toEqual(["refused"]);
		}
	});

	if (road.reads.length > 0)
		it("is not given when the grant is taken away as it is read", async () => {
			const fake = made(() => "1");
			const { resolved } = fake;
			resolved.push = (...refs) => {
				if (fake.questions.length > 0) fake.grants = [];
				return Array.prototype.push.apply(resolved, refs);
			};
			await expect(road.use(fake)).rejects.toThrow();
			expect(resolved.slice()).toEqual(road.reads);
			expect(logged(fake)).not.toContain("ok");
		});
});
