import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { anExecResult } from "../runtime/runtime.testKit.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { person } from "./person.testKit.js";
import { handedOut } from "./handedOut.js";
import type { DevhubRef } from "../../model/secretRef.js";
import { AuditLog } from "../browser/audit.js";
import type { ExecRequest, ExecResult } from "../runtime/runtime.js";
import {
	CredentialRefused,
	Credentials,
	type CredentialQuestion,
} from "./credentials.js";
import { questionsFor } from "../questions/questions.testKit.js";
import {
	EXEC_STDOUT_BYTES,
	argvReference,
	execAnswer,
	execWithSecrets,
	type ExecAsk,
} from "./exec.js";
import { LoginBook } from "./logins.js";
import { SecretResolver } from "./resolver.js";
import { OpSource } from "./sources/op.js";
import type { AgentGrant } from "../../model/grants.js";

/** Test values: no secret. */
const VALUE = "value-for-tests-only";
const HEADER = "X-Example: header-for-tests";

interface Fake {
	readonly credentials: Credentials;
	readonly questions: CredentialQuestion[];
	readonly execs: ExecRequest[];
	readonly audit: AuditLog;
	grants: AgentGrant[];
	output: (request: ExecRequest) => Partial<ExecResult>;
}

function setup(
	options: {
		answer?: () => Promise<string | undefined>;
		forAgents?: readonly string[];
		rememberUntilQuit?: readonly string[];
	} = {},
): Fake {
	const values: Record<string, string> = {
		"devhub://local/github-token": VALUE,
		"devhub://local/api-header": HEADER,
	};
	const resolver = new SecretResolver({
		store: {
			label: "file",
			get: (ref: DevhubRef) => Promise.resolve(values[ref.uri]),
			whyAbsent: () => Promise.resolve(undefined),
			has: (ref: DevhubRef) => Promise.resolve(ref.uri in values),
		},
		rememberUntilQuit: () => options.rememberUntilQuit ?? [],
		// No `op` here: 1Password is refused as missing, never run.
		op: new OpSource({
			program: () =>
				Promise.resolve({
					kind: "unavailable",
					configured: "op",
					lookup: { kind: "path", directories: [] },
				}),
		}),
	});
	const questions: CredentialQuestion[] = [];
	const audit = new AuditLog(undefined);
	const register = questionsFor().questions;
	const credentials = new Credentials({
		questions: register,
		// Never read: a program run looks up no login.
		book: new LoginBook(join(tmpdir(), "devhub-exec-test-logins.json")),
		resolver,
		sources: () => [],
		forAgents: () =>
			options.forAgents ?? [
				"devhub://local/github-token",
				"devhub://local/api-header",
			],
		approver: {
			touchId: () => false,
			promptTouchId: () => Promise.resolve(true),
		},
		audit,
	});
	person(register, credentials, questions, () => options.answer?.() ?? "1");
	return {
		credentials,
		questions,
		execs: [],
		audit,
		grants: ["secrets_for_programs"],
		output: () => ({ stdout: Buffer.from("ok\n") }),
	};
}

/** Run `ask` against a fake machine that delivers and runs as a real one would say it did. */
function run(fake: Fake, over: Partial<ExecAsk> = {}) {
	return execWithSecrets(
		{
			credentials: fake.credentials,
			grants: () => fake.grants,
			toggle: (grant) => `toggle ${grant}`,
			runtime: {
				names: {},
				exec: (request) => {
					fake.execs.push(request);
					const base: ExecResult = anExecResult({
						stdout: "",
						stderr: "",
					});
					// `placeSecret`: answers where it put the file.
					if (request.argv[3] === "devhub-secret")
						return Promise.resolve({
							...base,
							stdout: Buffer.from(
								`/home/user/.devhub/secrets/${request.argv[4]!}\n`,
							),
						});
					if (request.argv[0] === "rm") return Promise.resolve(base);
					return Promise.resolve({ ...base, ...fake.output(request) });
				},
			},
		},
		{
			agentId: anAgentId("agent-1"),
			agentName: "Alice's Agent",
			workspaceId: aWorkspaceId("w1"),
			env: [{ name: "GITHUB_TOKEN", ref: "devhub://local/github-token" }],
			argv: ["gh", "api", "user"],
			cwd: "/home/user/app",
			...over,
		},
	);
}

/** The program's own exec: not a delivery, not the clean-up. */
function programOf(fake: Fake): ExecRequest {
	const found = fake.execs.find(
		(one) => one.argv[3] !== "devhub-secret" && one.argv[0] !== "rm",
	);
	if (found === undefined) throw new Error("the program did not run");
	return found;
}

describe("a program run with secrets", () => {
	it("gets each --env value from a delivery file its start reads and deletes, and the --stdin value on its stdin, never in an argv", async () => {
		const fake = setup();
		const outcome = await run(fake, {
			stdin: "devhub://local/api-header",
			argv: ["curl", "-sS", "-H", "@-", "https://api.example.com/"],
		});
		expect(outcome).toMatchObject({ code: 0, via: "dialog", stdout: "ok\n" });
		const program = programOf(fake);
		// The reader in front of the program, then the program itself.
		expect(program.argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
		expect(program.argv[2]).toContain("export GITHUB_TOKEN");
		expect(program.argv.slice(-5)).toEqual([
			"curl",
			"-sS",
			"-H",
			"@-",
			"https://api.example.com/",
		]);
		expect(program.cwd).toBe("/home/user/app");
		expect(Buffer.from(program.stdin!).toString("utf8")).toBe(HEADER);
		// No value in any argv: the delivery's is on its own stdin.
		for (const one of fake.execs)
			for (const word of one.argv) {
				expect(word).not.toContain(VALUE);
				expect(word).not.toContain(HEADER);
			}
		const delivery = fake.execs.find((one) => one.argv[3] === "devhub-secret");
		expect(Buffer.from(delivery!.stdin!).toString("utf8")).toContain(VALUE);
		// What a start left is removed after it.
		expect(fake.execs.at(-1)!.argv.slice(0, 3)).toEqual(["rm", "-f", "--"]);
	});

	it("runs with no terminal, through exec's pipes, its stdin empty when given no --stdin", async () => {
		const fake = setup();
		await run(fake);
		expect(programOf(fake).stdin?.length).toBe(0);
	});

	it("comes back masked by main's redaction set, in each encoded form", async () => {
		const fake = setup();
		fake.output = () => ({
			stdout: Buffer.from(
				`raw ${VALUE} url ${encodeURIComponent(VALUE)} b64 ${Buffer.from(VALUE).toString("base64")} hex ${Buffer.from(VALUE).toString("hex")}\n`,
			),
			stderr: Buffer.from(`json ${JSON.stringify(VALUE)}\n`),
		});
		const outcome = await run(fake);
		// `TellService.run` masks every answer with this set.
		const said = handedOut.masked(execAnswer(outcome).message);
		expect(said).not.toContain(VALUE);
		expect(said).not.toContain(Buffer.from(VALUE).toString("base64"));
		expect(said).not.toContain(Buffer.from(VALUE).toString("hex"));
		expect(said).toContain(`●●●● (${String(VALUE.length)} 文字)`);
	});

	it("drops the tail of an output cut at its cap, where a value's head could stand unmatched", async () => {
		const fake = setup();
		fake.output = () => ({
			stdout: Buffer.from(
				`${"x".repeat(EXEC_STDOUT_BYTES - 6)}${VALUE.slice(0, 6)}`,
			),
		});
		const outcome = await run(fake);
		expect(outcome.cut).toEqual(["stdout"]);
		expect(outcome.stdout).not.toContain(VALUE.slice(0, 6));
		expect(outcome.stdout).toContain("切り詰めました");
	});

	it("refuses an argv that holds a reference, running nothing", async () => {
		expect(argvReference(["curl", "-H", "x: devhub://local/a"])).toBe(
			"x: devhub://local/a",
		);
		expect(argvReference(["curl", "op://Private/x/y"])).toBe(
			"op://Private/x/y",
		);
		expect(argvReference(["curl", "https://shop://example"])).toBeUndefined();
		const fake = setup();
		await expect(
			run(fake, { argv: ["curl", "-H", "devhub://local/github-token"] }),
		).rejects.toThrow(/引数.*参照を値に置き換えません/su);
		expect(fake.execs).toEqual([]);
		expect(fake.questions).toEqual([]);
		expect(fake.audit.history(1).entries[0]).toMatchObject({
			action: "secrets-exec",
			outcome: "refused",
		});
	});

	it("refuses an Agent without the grant, with how it is turned on, asking nobody and running nothing", async () => {
		const fake = setup();
		fake.grants = ["private"];
		const refused = run(fake);
		await expect(refused).rejects.toThrow(CredentialRefused);
		await expect(refused).rejects.toThrow(
			/「コマンドにシークレットを渡す」の許可がない.*ステータスバー右の許可の項目.*toggle secrets_for_programs/su,
		);
		expect(fake.questions).toEqual([]);
		expect(fake.execs).toEqual([]);
	});

	it("asks a terminal that is not an Agent's no grant, but still the person's approval", async () => {
		const fake = setup();
		fake.grants = [];
		await run(fake, {
			agentId: undefined,
			agentName: "エージェントでないターミナル",
		});
		expect(fake.questions).toHaveLength(1);
	});

	it("refuses a reference not in [secrets] for_agents", async () => {
		const fake = setup({ forAgents: [] });
		await expect(run(fake)).rejects.toThrow(
			/devhub:\/\/local\/github-token は \[secrets\] for_agents にないため/u,
		);
		expect(fake.questions).toEqual([]);
		expect(fake.execs).toEqual([]);
	});

	it("runs nothing when the person says no, and logs it", async () => {
		const fake = setup({ answer: () => Promise.resolve("deny") });
		await expect(run(fake)).rejects.toThrow(/実行していません/u);
		expect(fake.execs).toEqual([]);
		expect(fake.audit.history(1).entries[0]).toMatchObject({
			outcome: "refused",
		});
	});

	it("looks at the grant again after the person answered", async () => {
		const fake = setup({
			answer: () => {
				fake.grants = [];
				return Promise.resolve("1");
			},
		});
		await expect(run(fake)).rejects.toThrow(/許可がない/u);
		expect(fake.execs).toEqual([]);
	});

	it("asks again for each run, unless the sources are remembered until quit", async () => {
		const asked = setup();
		await run(asked);
		await run(asked);
		expect(asked.questions).toHaveLength(2);
		const kept = setup({ rememberUntilQuit: ["devhub://local"] });
		await run(kept);
		await expect(run(kept)).resolves.toMatchObject({ via: "remembered" });
		expect(kept.questions).toHaveLength(1);
	});

	it("logs every run with the argv, the directory and the references, never a value", async () => {
		const fake = setup();
		await run(fake);
		const [line] = fake.audit.history(1).entries;
		expect(line).toMatchObject({
			by: { kind: "agent", agentId: "agent-1" },
			action: "secrets-exec",
			url: "/home/user/app",
			outcome: "ok",
		});
		expect(line!.target).toContain("gh api user");
		expect(line!.target).toContain("GITHUB_TOKEN=devhub://local/github-token");
		expect(JSON.stringify(line)).not.toContain(VALUE);
	});

	it("answers with the exit code and both outputs", async () => {
		const fake = setup();
		fake.output = () =>
			anExecResult({ code: 3, stdout: "out\n", stderr: "err\n" });
		const outcome = await run(fake);
		const answer = execAnswer(outcome);
		expect(answer.message).toContain("終了コード 3");
		expect(answer.message).toContain("### stdout\nout");
		expect(answer.message).toContain("### stderr\nerr");
		expect(answer.data).toMatchObject({ exitCode: 3 });
	});
});

/**
 * Who a value is read for, case by case: what each asker comes to with each
 * reference, by what the person does. A change of who may read one is a line
 * of this table.
 */
describe("who gets a secret to a program", () => {
	const ASKERS = {
		"an Agent with the grant": { grants: ["secrets_for_programs"], over: {} },
		"an Agent with every other grant": {
			grants: ["full_session", "private", "fill_logins", "send_files"],
			over: {},
		},
		"a terminal that is no Agent's": {
			grants: [],
			over: { agentId: undefined, agentName: "ターミナル" },
		},
	} as const satisfies Record<
		string,
		{ readonly grants: readonly AgentGrant[]; readonly over: Partial<ExecAsk> }
	>;
	const REFS = {
		listed: "devhub://local/github-token",
		"not listed": "devhub://local/other",
		"an ssh key's passphrase": "devhub://ssh/id",
		"no reference": "github-token",
	} as const;
	const PERSON = ["approves", "refuses", "takes the grant away, and approves"];

	const cases = Object.keys(ASKERS).flatMap((asker) =>
		Object.keys(REFS).flatMap((ref) =>
			PERSON.map((person) => ({ asker, ref, person })),
		),
	);
	const RUNS = new Set([
		"an Agent with the grant | listed | approves",
		"a terminal that is no Agent's | listed | approves",
		// It had none to take.
		"a terminal that is no Agent's | listed | takes the grant away, and approves",
	]);
	const ASKED = new Set([
		"an Agent with the grant | listed",
		"a terminal that is no Agent's | listed",
	]);

	it.each(cases)("$asker | $ref | the person $person", async (one) => {
		const { grants, over } = ASKERS[one.asker as keyof typeof ASKERS];
		const fake = setup({
			answer: () => {
				if (one.person.startsWith("takes")) fake.grants = [];
				return Promise.resolve(one.person === "refuses" ? "deny" : "1");
			},
		});
		fake.grants = [...grants];
		const given = [
			{ name: "TOKEN", ref: REFS[one.ref as keyof typeof REFS] },
		] as const;
		for (const asked of [
			{ env: given },
			{ env: [], stdin: given[0].ref },
		] as const) {
			fake.execs.length = 0;
			fake.questions.length = 0;
			fake.grants = [...grants];
			const came = await run(fake, { ...over, ...asked }).then(
				() => "ran",
				(failure: unknown) =>
					failure instanceof CredentialRefused ? "refused" : String(failure),
			);
			const runs = RUNS.has(`${one.asker} | ${one.ref} | ${one.person}`);
			expect(came).toBe(runs ? "ran" : "refused");
			// Refused: no value was delivered, and nothing ran.
			expect(fake.execs.length > 0).toBe(runs);
			expect(fake.questions.length).toBe(
				ASKED.has(`${one.asker} | ${one.ref}`) ? 1 : 0,
			);
			expect(fake.audit.history(1).entries[0]).toMatchObject({
				action: "secrets-exec",
				url: "/home/user/app",
				target: `gh api user [${asked.env.length === 0 ? "標準入力" : "TOKEN"}=${given[0].ref}]`,
				outcome: runs ? "ok" : "refused",
			});
		}
	});
});
