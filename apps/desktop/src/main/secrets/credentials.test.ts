import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Redactions } from "../../model/redactions.js";
import type { DevhubRef } from "../../model/secretRef.js";
import { AuditLog } from "../browser/audit.js";
import {
	CredentialRefused,
	Credentials,
	type ApprovalQuestion,
	type FillRequest,
	type ProgramRequest,
} from "./credentials.js";
import { LoginBook } from "./logins.js";
import { SecretResolver } from "./resolver.js";
import { OpSource, type OpRunResult } from "./sources/op.js";

/** A test password: no secret. */
const VALUE = "hunter2hunter2";
const ORIGIN = "https://console.example.com";

/** A Login item list as `op item list --format json` gives it (no password in it). */
const OP_ITEMS = JSON.stringify([
	{
		id: "itm1",
		title: "Console admin",
		category: "LOGIN",
		additional_information: "carol@example.com",
		urls: [{ primary: true, href: "https://console.example.com/login" }],
		tags: ["admin"],
		vault: { id: "v1", name: "Private" },
	},
	{
		id: "itm2",
		title: "Elsewhere",
		category: "LOGIN",
		additional_information: "dave@example.com",
		urls: [{ href: "other.example.org" }],
	},
]);

/** `op`, faked: what each run answers; `missing`: there is no `op`. */
function fakeOp(
	options: {
		missing?: boolean;
		answer?: (args: readonly string[]) => OpRunResult;
		calls?: string[][];
	} = {},
): OpSource {
	return new OpSource({
		program: () =>
			Promise.resolve(
				options.missing === true
					? {
							kind: "unavailable",
							configured: "op",
							lookup: { kind: "path", directories: ["/usr/bin"] },
						}
					: { kind: "absolute_path", value: "/opt/op/bin/op" },
			),
		run: (_program, args) => {
			options.calls?.push([...args]);
			return Promise.resolve(
				options.answer?.(args) ?? {
					kind: "failed",
					stderr: "[ERROR] 2026/01/01 00:00:00 unexpected",
					code: 1,
				},
			);
		},
	});
}

const directories: string[] = [];
afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

interface Setup {
	readonly credentials: Credentials;
	readonly questions: ApprovalQuestion[];
	readonly touchPrompts: string[];
	readonly redactions: Redactions;
}

function setup(
	options: {
		answer?: (
			question: ApprovalQuestion,
			gone: AbortSignal,
		) => Promise<string | undefined>;
		touchId?: boolean;
		touchApproves?: boolean;
		forAgents?: readonly string[];
		rememberUntilQuit?: readonly string[];
		sources?: readonly string[];
		op?: OpSource;
	} = {},
): Setup {
	const directory = mkdtempSync(join(tmpdir(), "devhub-credentials-"));
	directories.push(directory);
	const book = new LoginBook(join(directory, "logins.json"));
	book.add({
		ref: "devhub://web/admin",
		origins: [ORIGIN],
		user: "alice@example.com",
		hints: ["管理者"],
	});
	book.add({
		ref: "devhub://web/viewer",
		origins: ["https://www.example.com"],
		user: "bob@example.com",
		hints: ["閲覧だけ"],
	});
	const values: Record<string, string> = {
		"devhub://web/admin": VALUE,
		"devhub://web/viewer": VALUE,
		"devhub://local/staging-pin": "pin-for-tests",
	};
	const redactions = new Redactions();
	const resolver = new SecretResolver({
		store: {
			label: "file",
			get: (ref: DevhubRef) => Promise.resolve(values[ref.uri]),
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
		},
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		redactions,
		op: options.op ?? fakeOp({ missing: true }),
	});
	const questions: ApprovalQuestion[] = [];
	const touchPrompts: string[] = [];
	const credentials = new Credentials({
		book,
		resolver,
		sources: () => options.sources ?? ["devhub://web"],
		forAgents: () => options.forAgents ?? [],
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		approver: {
			ask: (question, gone) => {
				questions.push(question);
				return options.answer?.(question, gone) ?? Promise.resolve("1");
			},
			touchId: () => options.touchId ?? false,
			promptTouchId: (reason) => {
				touchPrompts.push(reason);
				return Promise.resolve(options.touchApproves ?? true);
			},
		},
		audit: new AuditLog(undefined),
	});
	return { credentials, questions, touchPrompts, redactions };
}

async function request(
	credentials: Credentials,
	over: Partial<FillRequest> = {},
): Promise<FillRequest> {
	return {
		agentId: "agent-1",
		agentName: "Alice's Agent",
		workspaceId: "w1",
		tab: 1,
		origin: ORIGIN,
		kind: "login",
		candidates: (await credentials.logins(`${ORIGIN}/login`)).candidates,
		...over,
	};
}

describe("the logins of a page", () => {
	it("are the entries of the sources listed, exact origins first, with nothing secret", async () => {
		const { credentials } = setup();
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(
			list.candidates.map((one) => [one.user, one.exact, one.hints]),
		).toEqual([
			["alice@example.com", true, ["管理者"]],
			["bob@example.com", false, ["閲覧だけ"]],
		]);
		expect(JSON.stringify(list)).not.toContain(VALUE);
	});

	it("reads no source that is not listed, and says which listed source could not be read and why", async () => {
		const { credentials } = setup({
			sources: ["devhub://other", "op://Private"],
			op: fakeOp({ missing: true }),
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(list.candidates).toEqual([]);
		expect(list.unread.join()).toContain("op://Private");
		expect(list.unread.join()).toContain("brew install 1password-cli");
		expect(credentials.noLogin(ORIGIN, list)).toContain("読めなかった出どころ");
	});

	it("tells the person to register the site in DevHub or 1Password when every source was read", async () => {
		const { credentials } = setup({ sources: ["devhub://other"] });
		const list = await credentials.logins(`${ORIGIN}/login`);
		const said = credentials.noLogin(ORIGIN, list);
		expect(said).toContain("devhub --tell secrets logins add");
		expect(said).toContain("1Password");
	});

	it("refuses an http page of an https login, saying to open it over https", async () => {
		const { credentials } = setup();
		const list = await credentials.logins("http://console.example.com/login");
		expect(list.candidates).toEqual([]);
		expect(credentials.noLogin("http://console.example.com", list)).toContain(
			"https の URL を開き直して",
		);
	});
});

describe("the logins of a 1Password vault", () => {
	const answer = (args: readonly string[]): OpRunResult =>
		args[0] === "item" && args[1] === "list"
			? { kind: "output", stdout: OP_ITEMS }
			: args[0] === "read"
				? { kind: "output", stdout: "op-password-for-tests" }
				: { kind: "output", stdout: "123456\n" };

	it("are its Login items whose website matches, by username and tags, never a value", async () => {
		const calls: string[][] = [];
		const { credentials } = setup({
			sources: ["op://Private"],
			op: fakeOp({ answer, calls }),
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(
			list.candidates.map((one) => ({
				source: one.source,
				item: one.item,
				title: one.title,
				user: one.user,
				hints: one.hints,
				exact: one.exact,
				password: one.password.uri,
			})),
		).toEqual([
			{
				source: "op://Private",
				item: "itm1",
				title: "Console admin",
				user: "carol@example.com",
				hints: ["admin"],
				exact: true,
				password: "op://Private/itm1/password",
			},
		]);
		expect(list.candidates[0]?.otp).toBeDefined();
		expect(calls).toEqual([
			[
				"item",
				"list",
				"--categories",
				"Login",
				"--vault=Private",
				"--format",
				"json",
			],
		]);
	});

	it("resolves the password and the code through op, a reference or an id in its argv, never a value", async () => {
		const calls: string[][] = [];
		const { credentials, redactions } = setup({
			sources: ["op://Private"],
			op: fakeOp({ answer, calls }),
		});
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		const value = await credentials.value(candidate!, "fill-login");
		expect(value.reveal("fill")).toBe("op-password-for-tests");
		expect(redactions.apply("op-password-for-tests")).not.toContain(
			"op-password-for-tests",
		);
		const code = await candidate!.otp!("fill-login --otp");
		expect(code.reveal("fill")).toBe("123456");
		expect(calls.slice(1)).toEqual([
			["read", "--no-newline", "op://Private/itm1/password"],
			["item", "get", "itm1", "--vault=Private", "--otp"],
		]);
		expect(JSON.stringify(calls)).not.toContain("op-password-for-tests");
	});

	it("is listed once until DevHub quits when the vault is in remember_until_quit, else at each search", async () => {
		const kept: string[][] = [];
		const remembering = setup({
			sources: ["op://Private"],
			rememberUntilQuit: ["op://Private"],
			op: fakeOp({ answer, calls: kept }),
		});
		await remembering.credentials.logins(`${ORIGIN}/login`);
		await remembering.credentials.logins(`${ORIGIN}/login`);
		expect(kept).toHaveLength(1);
		remembering.credentials.forget();
		await remembering.credentials.logins(`${ORIGIN}/login`);
		expect(kept).toHaveLength(2);

		const each: string[][] = [];
		const asking = setup({
			sources: ["op://Private"],
			op: fakeOp({ answer, calls: each }),
		});
		await asking.credentials.logins(`${ORIGIN}/login`);
		await asking.credentials.logins(`${ORIGIN}/login`);
		expect(each).toHaveLength(2);
	});

	it("names the code in the approval of an item that may have one", async () => {
		const { credentials, questions } = setup({
			sources: ["op://Private"],
			op: fakeOp({ answer }),
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		await credentials.approve({
			agentId: "agent-1",
			agentName: "Alice's Agent",
			workspaceId: "w1",
			tab: 1,
			origin: ORIGIN,
			kind: "login",
			candidates: list.candidates,
		});
		expect(questions[0]?.question).toContain("ワンタイムパスワード");
	});

	it("says why a vault could not be read: op signed out", async () => {
		const { credentials } = setup({
			sources: ["op://Private"],
			op: fakeOp({
				answer: () => ({
					kind: "failed",
					stderr:
						"[ERROR] 2026/01/01 00:00:00 You are not currently signed in. Please run `op signin --help` for instructions\n",
					code: 1,
				}),
			}),
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(list.candidates).toEqual([]);
		expect(list.unread.join()).toContain("サインインしていない");
		expect(list.unread.join()).toContain("1Password CLI と連携");
	});
});

describe("the person's approval of a fill", () => {
	it("is the window's button where there is no Touch ID, said as the weaker one", async () => {
		const { credentials, questions } = setup();
		const approved = await credentials.approve(
			await request(credentials, { user: "alice@example.com" }),
		);
		expect(approved).toMatchObject({
			via: "dialog",
			chosen: { user: "alice@example.com" },
		});
		expect(questions).toHaveLength(1);
		expect(questions[0]!.question).toContain("Touch ID より弱い承認");
		expect(questions[0]!.cliRefusal).toContain(
			"pane answer では答えられません",
		);
		expect(questions[0]!.rows.map((row) => row.word)).toEqual(["1", "deny"]);
	});

	it("offers every candidate when the Agent names none", async () => {
		const { credentials, questions } = setup({
			answer: () => Promise.resolve("2"),
		});
		const approved = await credentials.approve(await request(credentials));
		expect(approved.chosen.user).toBe("bob@example.com");
		expect(questions[0]!.rows.map((row) => row.word)).toEqual([
			"1",
			"2",
			"deny",
		]);
	});

	it("refuses a user id the page has no login for, naming those it has", async () => {
		const { credentials, questions } = setup();
		await expect(
			credentials.approve(await request(credentials, { user: "carol" })),
		).rejects.toThrow(/"alice@example.com"/u);
		expect(questions).toEqual([]);
	});

	it("refuses when the person says no, and when they close it", async () => {
		const denied = setup({ answer: () => Promise.resolve("deny") });
		await expect(
			denied.credentials.approve(
				await request(denied.credentials, { user: "alice@example.com" }),
			),
		).rejects.toThrow(/承認しなかった/u);
		const closed = setup({ answer: () => Promise.resolve(undefined) });
		await expect(
			closed.credentials.approve(
				await request(closed.credentials, { user: "alice@example.com" }),
			),
		).rejects.toThrow(CredentialRefused);
	});

	it("withdraws the question when the command that asked is gone", async () => {
		const gone = new AbortController();
		const { credentials } = setup({
			answer: (_question, signal) =>
				new Promise((resolve) => {
					signal.addEventListener("abort", () => resolve(undefined));
				}),
		});
		const asked = credentials.approve(
			await request(credentials, {
				user: "alice@example.com",
				gone: gone.signal,
			}),
		);
		gone.abort();
		await expect(asked).rejects.toThrow(/取り下げました/u);
		expect(credentials.pending()).toEqual([]);
	});

	it("asks Touch ID after the choice where there is one, and refuses without it", async () => {
		const yes = setup({ touchId: true });
		await expect(
			yes.credentials.approve(
				await request(yes.credentials, { user: "alice@example.com" }),
			),
		).resolves.toMatchObject({ via: "touch-id" });
		expect(yes.touchPrompts[0]).toContain("alice@example.com");
		const no = setup({ touchId: true, touchApproves: false });
		await expect(
			no.credentials.approve(
				await request(no.credentials, { user: "alice@example.com" }),
			),
		).rejects.toThrow(/Touch ID で承認しなかった/u);
	});

	it("is answered from a terminal only with Touch ID", async () => {
		let release: (word: string | undefined) => void = () => undefined;
		const without = setup({
			answer: () =>
				new Promise((resolve) => {
					release = resolve;
				}),
		});
		const asked = without.credentials.approve(
			await request(without.credentials),
		);
		const [waiting] = without.credentials.pending();
		expect(waiting).toMatchObject({ agent: "Alice's Agent", where: ORIGIN });
		expect(() =>
			without.credentials.approveFromCli(waiting!.id, "alice@example.com"),
		).toThrow(/Touch ID がない/u);
		release("deny");
		await expect(asked).rejects.toThrow(CredentialRefused);

		const touch = setup({
			touchId: true,
			answer: (_question, gone) =>
				new Promise((resolve) => {
					gone.addEventListener("abort", () => resolve(undefined));
				}),
		});
		const fromCli = touch.credentials.approve(await request(touch.credentials));
		const [pending] = touch.credentials.pending();
		expect(() =>
			touch.credentials.approveFromCli(pending!.id, undefined),
		).toThrow(/--user/u);
		expect(
			touch.credentials.approveFromCli(pending!.id, "bob@example.com"),
		).toContain("Touch ID");
		await expect(fromCli).resolves.toMatchObject({
			via: "touch-id",
			chosen: { user: "bob@example.com" },
		});
		expect(() =>
			touch.credentials.approveFromCli(pending!.id, undefined),
		).toThrow(/待っている承認/u);
	});

	it("is remembered until quit for a source listed there, and forgotten when asked", async () => {
		const { credentials, questions } = setup({
			rememberUntilQuit: ["devhub://web"],
		});
		const fill = async () =>
			credentials.approve(
				await request(credentials, { user: "alice@example.com" }),
			);
		await fill();
		await expect(fill()).resolves.toMatchObject({ via: "remembered" });
		expect(questions).toHaveLength(1);
		credentials.forget("agent-1");
		await fill();
		expect(questions).toHaveLength(2);
	});

	it("is asked every time for a source not listed to be remembered", async () => {
		const { credentials, questions } = setup();
		const fill = async () =>
			credentials.approve(
				await request(credentials, { user: "alice@example.com" }),
			);
		await fill();
		await fill();
		expect(questions).toHaveLength(2);
	});
});

describe("a secret an Agent may fill", () => {
	it("is only one the person listed in [secrets] for_agents", () => {
		const { credentials } = setup({
			forAgents: ["devhub://local/staging-pin"],
		});
		expect(
			credentials.secretCandidate("devhub://local/staging-pin", ORIGIN),
		).toMatchObject({ item: "devhub://local/staging-pin", exact: true });
		expect(() =>
			credentials.secretCandidate("devhub://web/admin", ORIGIN),
		).toThrow(/for_agents/u);
	});

	it("is resolved through the resolver, so its value is masked from then on", async () => {
		const { credentials, redactions } = setup();
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		await credentials.value(candidate!, "fill-login");
		expect(redactions.apply(`typed ${VALUE}`)).not.toContain(VALUE);
	});
});

describe("a one-time code", () => {
	it("is fillable only after an approved login of an item that has one, on the same tab and origin", async () => {
		const { credentials } = setup();
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		// DevHub's entries hold no code: nothing is opened.
		credentials.openOtp("agent-1", 1, ORIGIN, candidate!);
		expect(() => credentials.otpFor("agent-1", 1, ORIGIN)).toThrow(
			/ワンタイムパスワードつきのログインがない/u,
		);
		// A source with codes (a 1Password item), faked.
		const withCode = {
			...candidate!,
			otp: () => Promise.reject(new Error("not read in this test")),
		};
		credentials.openOtp("agent-1", 1, ORIGIN, withCode);
		expect(credentials.otpFor("agent-1", 1, ORIGIN)).toBe(withCode);
		expect(() => credentials.otpFor("agent-1", 2, ORIGIN)).toThrow(
			CredentialRefused,
		);
		expect(() => credentials.otpFor("agent-2", 1, ORIGIN)).toThrow(
			CredentialRefused,
		);
		credentials.forget("agent-1");
		expect(() => credentials.otpFor("agent-1", 1, ORIGIN)).toThrow(
			CredentialRefused,
		);
	});
});

describe("the person's approval of a program run with secrets", () => {
	const program = (
		credentials: Credentials,
		over: Partial<ProgramRequest> = {},
	): ProgramRequest => ({
		agentId: "agent-1",
		agentName: "Alice's Agent",
		workspaceId: "w1",
		env: [
			{
				name: "STAGING_PIN",
				ref: credentials.agentRef("devhub://local/staging-pin", "x"),
			},
		],
		argv: ["curl", "-sS", "https://api.example.com/a b"],
		cwd: "/home/user/app",
		where: "",
		...over,
	});

	it("names the Agent, every reference, the whole argv and the directory, and is asked the same way as a fill", async () => {
		const { credentials, questions } = setup({
			forAgents: ["devhub://local/staging-pin"],
		});
		await expect(
			credentials.approveProgram(program(credentials)),
		).resolves.toBe("dialog");
		const [question] = questions;
		expect(question!.about).toBe("コマンド");
		expect(question!.question).toContain("Alice's Agent");
		expect(question!.question).toContain(
			"STAGING_PIN=devhub://local/staging-pin",
		);
		expect(question!.question).toContain(
			"curl -sS 'https://api.example.com/a b'",
		);
		expect(question!.question).toContain("/home/user/app");
		expect(question!.question).toContain("Touch ID より弱い承認");
		expect(question!.rows.map((row) => row.word)).toEqual(["1", "deny"]);
		expect(question!.cliRefusal).toContain("pane answer では答えられません");
	});

	it("refuses a reference that is not in [secrets] for_agents, naming where it is listed", () => {
		const { credentials } = setup();
		expect(() =>
			credentials.agentRef(
				"devhub://local/staging-pin",
				"渡しませんでした (何も実行していません)",
			),
		).toThrow(/\[secrets\] for_agents にないため、渡しませんでした/u);
	});

	it("refuses when the person says no, or Touch ID does not approve, saying nothing ran", async () => {
		const denied = setup({
			forAgents: ["devhub://local/staging-pin"],
			answer: () => Promise.resolve("deny"),
		});
		await expect(
			denied.credentials.approveProgram(program(denied.credentials)),
		).rejects.toThrow(/コマンドを実行していません/u);
		const touch = setup({
			forAgents: ["devhub://local/staging-pin"],
			touchId: true,
			touchApproves: false,
		});
		await expect(
			touch.credentials.approveProgram(program(touch.credentials)),
		).rejects.toThrow(/Touch ID で承認しなかったため実行していません/u);
		expect(touch.touchPrompts[0]).toContain("STAGING_PIN");
	});

	it("is answered from a terminal with Touch ID, listed with what it would run", async () => {
		const { credentials } = setup({
			forAgents: ["devhub://local/staging-pin"],
			touchId: true,
			answer: (_question, gone) =>
				new Promise((resolve) => {
					gone.addEventListener("abort", () => resolve(undefined));
				}),
		});
		const asked = credentials.approveProgram(program(credentials));
		const [pending] = credentials.pending();
		expect(pending).toMatchObject({
			agent: "Alice's Agent",
			where: "/home/user/app",
			choices: ["curl"],
		});
		expect(pending!.what).toContain("curl");
		expect(credentials.approveFromCli(pending!.id, undefined)).toContain(
			"Touch ID",
		);
		await expect(asked).resolves.toBe("touch-id");
	});

	it("is remembered until quit only when every reference's source is listed, for the same argv and directory", async () => {
		const { credentials, questions } = setup({
			forAgents: ["devhub://local/staging-pin"],
			rememberUntilQuit: ["devhub://local"],
		});
		await credentials.approveProgram(program(credentials));
		await expect(
			credentials.approveProgram(program(credentials)),
		).resolves.toBe("remembered");
		expect(questions).toHaveLength(1);
		await credentials.approveProgram(
			program(credentials, { argv: ["curl", "https://other.example.com/"] }),
		);
		await credentials.approveProgram(program(credentials, { cwd: "/tmp" }));
		expect(questions).toHaveLength(3);
		credentials.forget("agent-1");
		await credentials.approveProgram(program(credentials));
		expect(questions).toHaveLength(4);

		const asked = setup({ forAgents: ["devhub://local/staging-pin"] });
		await asked.credentials.approveProgram(program(asked.credentials));
		await asked.credentials.approveProgram(program(asked.credentials));
		expect(asked.questions).toHaveLength(2);

		// A terminal that is no Agent is asked every time.
		const terminal = setup({
			forAgents: ["devhub://local/staging-pin"],
			rememberUntilQuit: ["devhub://local"],
		});
		const unnamed = program(terminal.credentials, { agentId: undefined });
		await terminal.credentials.approveProgram(unnamed);
		await terminal.credentials.approveProgram(unnamed);
		expect(terminal.questions).toHaveLength(2);
	});
});
