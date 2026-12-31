import { anAgentId, aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { person } from "./person.testKit.js";
import { ASKED_FOR, type Questions } from "../questions/questions.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { handedOut } from "./handedOut.js";
import { LOGIN_CODE_MS } from "../../model/browserVerbCards.js";
import { PASSPHRASE_NAMESPACE, SECRETS_PAGE } from "../../model/secretRef.js";
import { AuditLog } from "../browser/audit.js";
import {
	CredentialRefused,
	Credentials,
	type CredentialAsking,
	type CredentialQuestion,
	type FillRequest,
	type ProgramRequest,
} from "./credentials.js";
import { LoginBook } from "./logins.js";
import { OpSource, type OpRunResult } from "./sources/op.js";
import {
	resolverWith,
	storeOf,
	NO_OP,
	opAnswering,
} from "./resolver.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";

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

interface Setup {
	readonly register: Questions;
	readonly credentials: Credentials;
	readonly questions: CredentialQuestion[];
	readonly touchPrompts: string[];
}

function setup(
	options: {
		answer?: (
			question: CredentialQuestion,
		) => Promise<string | undefined> | string | undefined;
		touchId?: boolean;
		touchApproves?: boolean;
		forAgents?: readonly string[];
		rememberUntilQuit?: readonly string[];
		sources?: readonly string[];
		op?: OpSource;
		now?: () => number;
	} = {},
): Setup {
	const directory = makeTempDir("devhub-credentials-");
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
	const resolver = resolverWith({
		store: storeOf(values),
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		op: options.op ?? NO_OP,
	});
	const questions: CredentialQuestion[] = [];
	const touchPrompts: string[] = [];
	const register = questionsFor().questions;
	const credentials = new Credentials({
		questions: register,
		book,
		resolver,
		sources: () => options.sources ?? ["devhub://web"],
		forAgents: () => options.forAgents ?? [],
		approver: {
			touchId: () => options.touchId ?? false,
			promptTouchId: (reason) => {
				touchPrompts.push(reason);
				return Promise.resolve(options.touchApproves ?? true);
			},
		},
		audit: new AuditLog(undefined),
		...(options.now === undefined ? {} : { now: options.now }),
	});
	person(register, credentials, questions, options.answer ?? (() => "1"));
	return { register, credentials, questions, touchPrompts };
}

async function request(
	credentials: Credentials,
	over: Partial<FillRequest> = {},
): Promise<FillRequest> {
	return {
		agentId: anAgentId("agent-1"),
		agentName: "Alice's Agent",
		workspaceId: aWorkspaceId("w1"),
		tabId: aPageId("tab1"),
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
			op: NO_OP,
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(list.candidates).toEqual([]);
		expect(list.unread.join()).toContain("op://Private");
		expect(list.unread.join()).toContain("brew install 1password-cli");
		expect(credentials.noLogin(ORIGIN, list)).toContain("読めなかった出どころ");
	});

	it("says DevHub's own logins cannot be read, and what to do, rather than that there are none", async () => {
		const { credentials } = setup();
		writeFileSync(credentials.book.path, "{ half");
		const list = await credentials.logins(`${ORIGIN}/login`);
		expect(list.candidates).toEqual([]);
		expect(list.unread).toHaveLength(1);
		expect(list.unread[0]).toMatch(/^devhub:\/\/web: .*logins\.json/u);
		expect(credentials.noLogin(ORIGIN, list)).toContain("読めなかった出どころ");
		expect(readFileSync(credentials.book.path, "utf8")).toBe("{ half");
	});

	it("tells the person to register the site in DevHub or 1Password when every source was read", async () => {
		const { credentials } = setup({ sources: ["devhub://other"] });
		const list = await credentials.logins(`${ORIGIN}/login`);
		const said = credentials.noLogin(ORIGIN, list);
		expect(said).toContain(SECRETS_PAGE);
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
			op: opAnswering(answer, calls),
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
		const { credentials } = setup({
			sources: ["op://Private"],
			op: opAnswering(answer, calls),
		});
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		const value = await credentials.value(candidate!, "fill-login");
		expect(value.reveal("fill")).toBe("op-password-for-tests");
		expect(handedOut.masked("op-password-for-tests")).not.toContain(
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
			op: opAnswering(answer, kept),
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
			op: opAnswering(answer, each),
		});
		await asking.credentials.logins(`${ORIGIN}/login`);
		await asking.credentials.logins(`${ORIGIN}/login`);
		expect(each).toHaveLength(2);
	});

	it("names the code in the approval of an item that may have one", async () => {
		const { credentials, questions } = setup({
			sources: ["op://Private"],
			op: opAnswering(answer),
		});
		const list = await credentials.logins(`${ORIGIN}/login`);
		await credentials.approve({
			agentId: anAgentId("agent-1"),
			agentName: "Alice's Agent",
			workspaceId: aWorkspaceId("w1"),
			tabId: aPageId("tab1"),
			origin: ORIGIN,
			kind: "login",
			candidates: list.candidates,
		});
		expect(questions[0]?.question).toContain("ワンタイムパスワード");
	});

	it("says why a vault could not be read: op signed out", async () => {
		const { credentials } = setup({
			sources: ["op://Private"],
			op: opAnswering(() => ({
				kind: "failed",
				stderr:
					"[ERROR] 2026/01/01 00:00:00 You are not currently signed in. Please run `op signin --help` for instructions\n",
				code: 1,
			})),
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
		expect(questions[0]!.card.agentId).toBe("agent-1");
		expect(questions[0]!.card.input).toBeUndefined();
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

	it("refuses when the person says no", async () => {
		const denied = setup({ answer: () => Promise.resolve("deny") });
		await expect(
			denied.credentials.approve(
				await request(denied.credentials, { user: "alice@example.com" }),
			),
		).rejects.toThrow(/承認しなかった/u);
	});

	it("stands until the person answers: no time limit, each question its own, and only a row's word settles it", async () => {
		vi.useFakeTimers();
		try {
			const { register, credentials, questions } = setup({
				answer: () => undefined,
			});
			let settled = 0;
			const asked = [1, 2].map(async () => {
				const approved = await credentials.approve(
					await request(credentials, { user: "alice@example.com" }),
				);
				settled += 1;
				return approved;
			});
			await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
			expect(settled).toBe(0);
			expect(credentials.questions().map((one) => one.id)).toEqual(
				questions.map((one) => one.id),
			);
			expect(questions).toHaveLength(2);
			expect(register.answer(questions[0]!.id, { word: "9" })).toBe(false);
			expect(register.answer("q999", { word: "1" })).toBe(false);
			expect(register.answer(questions[1]!.id, { word: "1" })).toBe(true);
			await expect(asked[1]).resolves.toMatchObject({ via: "dialog" });
			expect(credentials.questions().map((one) => one.id)).toEqual([
				questions[0]!.id,
			]);
			expect(register.answer(questions[1]!.id, { word: "1" })).toBe(false);
			expect(register.answer(questions[0]!.id, { word: "deny" })).toBe(true);
			await expect(asked[0]).rejects.toThrow(/承認しなかった/u);
		} finally {
			vi.useRealTimers();
		}
	});

	it("is refused by the escalation that points at it, and only that one: its Agent, its number and its time", async () => {
		const { credentials, questions } = setup({ answer: () => undefined });
		const asked = credentials.approve(
			await request(credentials, { user: "alice@example.com" }),
		);
		await vi.waitFor(() => expect(questions).toHaveLength(1));
		const [{ id: question, since }] = questions as [CredentialQuestion];
		const agentId = anAgentId("agent-1");
		expect(
			credentials.refuse({ agentId: anAgentId("agent-2"), question, since }),
		).toBe(false);
		expect(credentials.refuse({ agentId, question, since: since - 1 })).toBe(
			false,
		);
		expect(credentials.refuse({ agentId, question, since })).toBe(true);
		await expect(asked).rejects.toThrow(/承認しなかった/u);
		expect(credentials.refuse({ agentId, question, since })).toBe(false);
	});

	it("withdraws the question when the command that asked is gone", async () => {
		const gone = new AbortController();
		const { register, credentials, questions } = setup({
			answer: () => undefined,
		});
		const asked = credentials.approve(
			await request(credentials, {
				user: "alice@example.com",
				gone: gone.signal,
			}),
		);
		gone.abort();
		await expect(asked).rejects.toThrow(
			/取り下げました \(マスターは答えていません\)/u,
		);
		expect(credentials.pending()).toEqual([]);
		expect(credentials.questions()).toEqual([]);
		expect(register.answer(questions[0]!.id, { word: "1" })).toBe(false);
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
			without.credentials.approveAtTerminal(waiting!.id, "alice@example.com"),
		).toThrow(/Touch ID がない/u);
		release("deny");
		await expect(asked).rejects.toThrow(CredentialRefused);

		const touch = setup({
			touchId: true,
			answer: () => undefined,
		});
		const fromCli = touch.credentials.approve(await request(touch.credentials));
		const [pending] = touch.credentials.pending();
		expect(() =>
			touch.credentials.approveAtTerminal(pending!.id, undefined),
		).toThrow(/--user/u);
		expect(
			touch.credentials.approveAtTerminal(pending!.id, "bob@example.com"),
		).toContain("Touch ID");
		await expect(fromCli).resolves.toMatchObject({
			via: "touch-id",
			chosen: { user: "bob@example.com" },
		});
		expect(() =>
			touch.credentials.approveAtTerminal(pending!.id, undefined),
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
		credentials.forget(anAgentId("agent-1"));
		await fill();
		expect(questions).toHaveLength(2);
	});

	it("is asked with its warning whatever was remembered, typing it oneself first, in DevHub's window only", async () => {
		const answers = ["1", "1", "deny"];
		const { credentials, questions } = setup({
			rememberUntilQuit: ["devhub://web"],
			touchId: true,
			answer: () => answers.shift(),
		});
		const fill = async (warning?: string) =>
			credentials.approve({
				...(await request(credentials, { user: "alice@example.com" })),
				...(warning === undefined ? {} : { warning }),
			});
		await fill();
		const warning =
			"このサイトでは、エージェントがスクリプトを実行したことがある";
		await expect(fill(warning)).resolves.toMatchObject({ via: "touch-id" });
		const [, warned] = questions;
		expect(warned!.question).toContain(warning);
		expect(warned!.rows.map((row) => row.label)[0]).toBe("自分で入力する");
		expect(warned!.rows).toHaveLength(2);
		expect(warned!.card.touchId).toBe(false);
		await expect(fill(warning)).rejects.toThrow(
			/スクリプトを実行したことがある.*自分で入力することを選びました/u,
		);
		await expect(fill()).resolves.toMatchObject({ via: "remembered" });
	});

	it("is not remembered when it was given with a warning", async () => {
		const { credentials, questions } = setup({
			rememberUntilQuit: ["devhub://web"],
		});
		const asked = await request(credentials, { user: "alice@example.com" });
		await credentials.approve({
			...asked,
			warning: "このサイトでは、エージェントがスクリプトを実行したことがある",
		});
		await credentials.approve(asked);
		expect(questions).toHaveLength(2);
	});

	it("is forgotten for good when its source is taken off the list", async () => {
		const listed = ["devhub://web"];
		const { credentials, questions } = setup({ rememberUntilQuit: listed });
		const asked = await request(credentials, { user: "alice@example.com" });
		await credentials.approve(asked);
		listed.length = 0;
		await credentials.approve(asked);
		expect(questions).toHaveLength(2);
		listed.push("devhub://web");
		await credentials.approve(asked);
		expect(questions).toHaveLength(3);
	});

	it("may have the site's data cleared instead: no Touch ID, nothing filled, and the Agent is told how it went", async () => {
		const { credentials, questions } = setup({
			touchId: false,
			answer: () => "instead",
		});
		let run = () => Promise.resolve();
		const fill = async () =>
			credentials.approve({
				...(await request(credentials, { user: "alice@example.com" })),
				warning: "このサイトでは、エージェントがスクリプトを実行したことがある",
				clearing: { site: "example.com", run: () => run() },
			});
		await expect(fill()).rejects.toThrow(
			/サインインは切れています.*まだ入力していません.*もう一度頼んで/u,
		);
		expect(questions[0]!.rows.map((row) => row.label).at(-1)).toBe(
			"example.com のデータを消す",
		);
		expect(questions[0]!.question).toContain("サインインも切れます");
		run = () => Promise.reject(new Error("disk is full"));
		await expect(fill()).rejects.toThrow(/消し切れませんでした.*disk is full/u);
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

	it("is never the passphrase of an SSH key, listed or not", () => {
		const ref = `devhub://${PASSPHRASE_NAMESPACE}/${"0".repeat(64)}`;
		const { credentials } = setup({ forAgents: [ref] });
		expect(() => credentials.secretCandidate(ref, ORIGIN)).toThrow(
			CredentialRefused,
		);
	});

	it("is resolved through the resolver, so its value is masked from then on", async () => {
		const { credentials } = setup();
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		await credentials.value(candidate!, "fill-login");
		expect(handedOut.masked(`typed ${VALUE}`)).not.toContain(VALUE);
	});
});

describe("a one-time code", () => {
	it("is fillable only after an approved login of an item that has one, on the same tab and origin", async () => {
		const { credentials } = setup();
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		// DevHub's entries hold no code: nothing is opened.
		const at = {
			agentId: anAgentId("agent-1"),
			tabId: aPageId("tab1"),
			origin: ORIGIN,
		};
		credentials.openOtp({ ...at, chosen: candidate!, warned: false });
		expect(() => credentials.otpFor(at)).toThrow(
			/ワンタイムパスワードつきのログインがない/u,
		);
		// A source with codes (a 1Password item), faked.
		const withCode = {
			...candidate!,
			otp: () => Promise.reject(new Error("not read in this test")),
		};
		credentials.openOtp({ ...at, chosen: withCode, warned: true });
		expect(credentials.otpFor(at)).toMatchObject({
			chosen: withCode,
			warned: true,
		});
		expect(() => credentials.otpFor({ ...at, tabId: aPageId("tab2") })).toThrow(
			CredentialRefused,
		);
		expect(() =>
			credentials.otpFor({ ...at, agentId: anAgentId("agent-2") }),
		).toThrow(CredentialRefused);
		expect(() =>
			credentials.otpFor({ ...at, origin: "https://other.example.com" }),
		).toThrow(CredentialRefused);
		credentials.forget(anAgentId("agent-1"));
		expect(() => credentials.otpFor(at)).toThrow(CredentialRefused);
		credentials.openOtp({ ...at, chosen: withCode, warned: false });
		credentials.forget();
		expect(() => credentials.otpFor(at)).toThrow(CredentialRefused);
	});

	it("is fillable for a short time only", async () => {
		let now = 1000;
		const { credentials } = setup({ now: () => now });
		const [candidate] = (await credentials.logins(`${ORIGIN}/login`))
			.candidates;
		const at = {
			agentId: anAgentId("agent-1"),
			tabId: aPageId("tab1"),
			origin: ORIGIN,
		};
		const otp = () => Promise.reject(new Error("not read in this test"));
		credentials.openOtp({
			...at,
			chosen: { ...candidate!, otp },
			warned: false,
		});
		now += LOGIN_CODE_MS - 1;
		expect(credentials.otpFor(at)).toMatchObject({ warned: false });
		now += 1;
		expect(() => credentials.otpFor(at)).toThrow(CredentialRefused);
	});
});

describe("an answer the person types", () => {
	const asking = (over: Partial<CredentialAsking> = {}): CredentialAsking => ({
		agentId: anAgentId("agent-1"),
		agentName: "Alice's Agent",
		workspaceId: aWorkspaceId("w1"),
		about: ASKED_FOR.ssh,
		title: "SSH のパスワード",
		what: "answer ssh's password prompt",
		body: "パスワードを求めています。",
		rows: [{ label: "渡す", english: "Hand Over" }],
		deny: { label: "渡さない", english: "Don't Hand Over" },
		choices: ["typed"],
		place: "build.example.com",
		touchReason: () => "渡します",
		denied: "渡していません。",
		nothing: "渡していません",
		purpose: "何のためか",
		input: { row: 0, label: "パスワード" },
		...over,
	});

	it("is taken in DevHub's window only, Touch ID or not", async () => {
		const { credentials, register, questions } = setup({
			touchId: true,
			answer: () => undefined,
		});
		const asked = credentials.ask(asking());
		await vi.waitFor(() => expect(questions).toHaveLength(1));
		const { id, question } = questions[0]!;
		expect(question).not.toContain("secrets approve");
		expect(() => credentials.approveAtTerminal(id, undefined)).toThrow(
			/ターミナルからは答えられません/u,
		);
		register.answer(id, { word: "1", text: VALUE });
		const { typed, via } = await asked;
		expect(typed!.value.reveal("ssh")).toBe(VALUE);
		expect(via).toBe("dialog");
	});

	it("is refused when nothing was typed", async () => {
		const { credentials, register, questions } = setup({
			answer: () => undefined,
		});
		const asked = credentials.ask(asking());
		await vi.waitFor(() => expect(questions).toHaveLength(1));
		register.answer(questions[0]!.id, { word: "1", text: "" });
		await expect(asked).rejects.toThrow(/何も入力しなかった/u);
	});
});

describe("the person's approval of a signature", () => {
	it("is remembered for an Agent when they choose so, never for a terminal that is none", async () => {
		const { credentials, questions } = setup({
			answer: (question) => (question.rows.length === 3 ? "2" : "1"),
		});
		const signature = {
			agentName: "Alice's Agent",
			workspaceId: undefined,
			item: "id_ed25519",
			host: "build.example.com",
			remembers: { key: "SHA256:key", hostKey: "SHA256:host" },
		};
		const agentId = anAgentId("agent-1");
		await credentials.approveSsh({ ...signature, agentId });
		await expect(
			credentials.approveSsh({ ...signature, agentId }),
		).resolves.toBe("remembered");
		expect(questions).toHaveLength(1);
		await credentials.approveSsh({ ...signature, agentId: undefined });
		await credentials.approveSsh({ ...signature, agentId: undefined });
		expect(questions).toHaveLength(3);
	});
});

describe("the person's approval of a program run with secrets", () => {
	const program = (
		credentials: Credentials,
		over: Partial<ProgramRequest> = {},
	): ProgramRequest => ({
		agentId: anAgentId("agent-1"),
		agentName: "Alice's Agent",
		workspaceId: aWorkspaceId("w1"),
		env: [
			{
				name: "STAGING_PIN",
				ref: credentials.agentRef("devhub://local/staging-pin", "x"),
			},
		],
		argv: ["curl", "-sS", "https://api.example.com/a b"],
		cwd: "/home/user/app",
		machine: {},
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
		expect(question!.about).toEqual({ kind: "part", part: "コマンド" });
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
		expect(question!.workspaceId).toBe("w1");
	});

	it("names no Workspace for one that asks from none", async () => {
		const { credentials, questions } = setup({
			forAgents: ["devhub://local/staging-pin"],
		});
		await credentials.approveProgram(
			program(credentials, { agentId: undefined, workspaceId: undefined }),
		);
		expect(questions[0]).not.toHaveProperty("workspaceId");
	});

	it("refuses a reference that is not in [secrets] for_agents, naming where it is listed", () => {
		const { credentials } = setup();
		expect(() =>
			credentials.agentRef(
				"devhub://local/staging-pin",
				"渡しませんでした（何も実行していません）",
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
			answer: () => undefined,
		});
		const asked = credentials.approveProgram(program(credentials));
		const [pending] = credentials.pending();
		expect(pending).toMatchObject({
			agent: "Alice's Agent",
			where: "/home/user/app",
			choices: ["curl"],
		});
		expect(pending!.what).toContain("curl");
		expect(credentials.approveAtTerminal(pending!.id, undefined)).toContain(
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
		credentials.forget(anAgentId("agent-1"));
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
