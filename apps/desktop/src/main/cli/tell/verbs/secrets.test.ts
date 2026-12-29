/**
 * `devhub --tell secrets …`.
 */

import { aLoginEntry } from "../../../secrets/logins.testKit.js";
import { anAgentId } from "../../../../model/ids.testKit.js";
import { Refusal } from "../../../../model/refusal.js";
import { mkdtempSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { secretRef, type DevhubRef } from "../../../../model/secretRef.js";
import { tellFromWords } from "../request.js";
import { LoginBook } from "../../../secrets/logins.js";
import { FileSecretStore } from "../../../secrets/secretStore.js";
import { handedOut } from "../../../secrets/handedOut.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "../service.testKit.js";
import { THIS_MACHINE } from "../../../../model/machineId.js";

describe("devhub --tell secrets", () => {
	const SECRET = "sk-ant-api03-not-a-real-key";

	const KEY = "devhub://local/anthropic-api-key";

	function withStore() {
		const kept = new Map<string, string>();
		const h = setup();
		Object.assign(h.ports.secrets, {
			credentials: {
				book: new LoginBook(
					join(mkdtempSync(join(tmpdir(), "dh-logins-")), "logins.json"),
				),
			},
			store: {
				label: "file",
				set: (ref: DevhubRef, value: string) => {
					kept.set(ref.uri, value);
					return Promise.resolve();
				},
				list: (namespace?: string) =>
					Promise.resolve(
						[...kept.keys()]
							.sort()
							.map((uri) => secretRef(uri) as DevhubRef)
							.filter(
								(ref) => namespace === undefined || ref.namespace === namespace,
							),
					),
				has: (ref: DevhubRef) => Promise.resolve(kept.has(ref.uri)),
				delete: (ref: DevhubRef) => Promise.resolve(kept.delete(ref.uri)),
			},
		});
		return { ...h, kept };
	}

	it("sets from what is piped in, lists references and deletes, never saying a value", async () => {
		const { service, kept } = withStore();
		const words = tellFromWords(
			["secrets", "set", KEY],
			"/",
			"/h",
			`${SECRET}\n`,
		);
		expect(words.kind).toBe("tell");
		if (words.kind !== "tell") return;
		const set = await service.run(words.command, undefined);
		expect(kept.get(KEY)).toBe(SECRET);
		const listed = await service.run({ verb: "secrets-list" }, undefined);
		expect(listed.message).toBe(KEY);
		const other = await service.run(
			{ verb: "secrets-list", namespace: "work" },
			undefined,
		);
		expect(other.message).toMatch(/名前空間 work のシークレットはありません/u);
		const deleted = await service.run(
			{ verb: "secrets-delete", ref: KEY },
			undefined,
		);
		expect(deleted.message).toMatch(
			/^devhub:\/\/local\/anthropic-api-key を .* から消しました/u,
		);
		for (const answer of [set, listed, deleted])
			expect(JSON.stringify(answer)).not.toContain(SECRET);
		expect(kept.size).toBe(0);
	});

	it("neither fills nor empties what DevHub keeps SSH keys' passphrases in", async () => {
		const { service, kept } = withStore();
		const ref = `devhub://ssh-passphrases/${"0".repeat(64)}`;
		kept.set(ref, "value-for-tests-only");
		await expect(
			service.run({ verb: "secrets-delete", ref }, undefined),
		).rejects.toThrow("設定の「シークレット」");
		await expect(
			service.run({ verb: "secrets-set", ref, value: SECRET }, undefined),
		).rejects.toThrow("パスフレーズのもの");
		expect([...kept.values()]).toEqual(["value-for-tests-only"]);
	});

	it("tells the app after a set or a delete, so the key readers look again", async () => {
		const { service, ports } = withStore();
		const changed = vi.fn();
		Object.assign(ports.secrets, { changed });
		await service.run(
			{ verb: "secrets-set", ref: KEY, value: "value-for-tests-only" },
			undefined,
		);
		expect(changed).toHaveBeenCalledTimes(1);
		await service.run({ verb: "secrets-list" }, undefined);
		await service.run(
			{ verb: "secrets-delete", ref: "devhub://local/nothing-here" },
			undefined,
		);
		expect(changed).toHaveBeenCalledTimes(1);
		await service.run({ verb: "secrets-delete", ref: KEY }, undefined);
		expect(changed).toHaveBeenCalledTimes(2);
	});

	it("keeps no value too short to be masked, but for a login's password", async () => {
		const { service, ports, kept } = withStore();
		await expect(
			service.run({ verb: "secrets-set", ref: KEY, value: "abc\n" }, undefined),
		).rejects.toThrow("伏せ字にできません");
		expect(kept.size).toBe(0);
		const book = new LoginBook(
			join(mkdtempSync(join(tmpdir(), "dh-logins-")), "logins.json"),
		);
		Object.assign(ports.secrets, {
			credentials: { book, sources: () => ["devhub://web"] },
		});
		const ref = "devhub://web/console";
		book.add(
			aLoginEntry({
				ref,
				origins: ["https://console.example.com"],
				user: "alice",
			}),
		);
		await service.run({ verb: "secrets-set", ref, value: "abc" }, undefined);
		expect([...kept.values()]).toEqual(["abc"]);
	});

	it("adds, edits, lists and removes a login: the password goes to the store, and is never said", async () => {
		const { service, ports, kept } = withStore();
		const dir = mkdtempSync(join(tmpdir(), "dh-logins-"));
		const book = new LoginBook(join(dir, "logins.json"));
		Object.assign(ports.secrets, {
			credentials: {
				book,
				sources: () => ["devhub://web"],
				forget: () => undefined,
			},
		});
		const PASSWORD = "hunter2hunter2";
		const ADMIN = "devhub://web/example-admin";
		const words = tellFromWords(
			[
				"secrets",
				"logins",
				"add",
				ADMIN,
				"--origin",
				"https://console.example.com/login",
				"--user",
				"alice@example.com",
				"--hint",
				"管理者",
			],
			"/",
			"/h",
			`${PASSWORD}\n`,
		);
		expect(words.kind).toBe("tell");
		if (words.kind !== "tell") return;
		const added = await service.run(words.command, undefined);
		expect(kept.get(ADMIN)).toBe(PASSWORD);
		expect(added.message).toContain("alice@example.com");
		expect(added.message).toContain("https://console.example.com");
		// Not in [credentials] sources: said, and how to add it.
		const elsewhere = await service.run(
			{
				verb: "secrets-logins-add",
				ref: "devhub://staging/admin",
				origins: ["https://staging.example.com"],
				user: "alice",
				hints: [],
				value: PASSWORD,
			},
			undefined,
		);
		expect(elsewhere.message).toContain("[credentials] sources");
		const edited = await service.run(
			{
				verb: "secrets-logins-edit",
				ref: ADMIN,
				user: "bob@example.com",
				password: true,
				value: "another-test-pw",
			},
			undefined,
		);
		expect(edited.message).toContain("bob@example.com");
		expect(kept.get(ADMIN)).toBe("another-test-pw");
		const listed = await service.run(
			{ verb: "secrets-logins-list", origin: "https://www.example.com" },
			undefined,
		);
		expect(listed.message).toContain(ADMIN);
		expect(
			(
				await service.run(
					{ verb: "secrets-logins-list", origin: "https://example.org" },
					undefined,
				)
			).message,
		).toContain("合うログイン情報は DevHub にありません");
		const removed = await service.run(
			{ verb: "secrets-logins-remove", ref: ADMIN },
			undefined,
		);
		expect(removed.message).toContain("消しました");
		expect(kept.has(ADMIN)).toBe(false);
		expect(book.find(ADMIN)).toBeUndefined();
		for (const answer of [added, edited, listed, removed])
			expect(JSON.stringify(answer)).not.toMatch(/hunter2|another-test-pw/u);
		// No password piped: nothing is added.
		await expect(
			service.run(
				{
					verb: "secrets-logins-add",
					ref: ADMIN,
					origins: ["https://console.example.com"],
					user: "alice",
					hints: [],
				},
				undefined,
			),
		).rejects.toThrow(/パイプで渡されていません/u);
		expect(book.find(ADMIN)).toBeUndefined();
	});

	it("adds no login over a secret that is there: the value stays, and what to do is said", async () => {
		const { service, ports, kept } = withStore();
		const ref = "devhub://work/api-key";
		kept.set(ref, SECRET);
		await expect(
			service.run(
				{
					verb: "secrets-logins-add",
					ref,
					origins: ["https://console.example.com"],
					user: "alice",
					hints: [],
					value: "hunter2hunter2",
				},
				undefined,
			),
		).rejects.toThrow(`devhub --tell secrets delete ${ref}`);
		expect(kept.get(ref)).toBe(SECRET);
		expect(ports.secrets.credentials.book.find(ref)).toBeUndefined();
	});

	it("changes a login whole or not at all: a password the store does not take leaves its record too", async () => {
		const { service, ports } = withStore();
		const dir = mkdtempSync(join(tmpdir(), "dh-logins-"));
		const book = new LoginBook(join(dir, "logins.json"));
		const store = new FileSecretStore(join(dir, "secrets"));
		Object.assign(ports.secrets, {
			store,
			credentials: { book, forget: () => undefined },
		});
		const ref = "devhub://web/a";
		const origins = ["https://example.com"];
		book.add(aLoginEntry({ ref, origins, user: "alice" }));
		const edit = (value: string) =>
			service.run(
				{
					verb: "secrets-logins-edit",
					ref,
					user: "bob",
					password: true,
					value,
				},
				undefined,
			);
		await expect(edit("x".repeat(200_000))).rejects.toThrow(/上限/u);
		expect(book.find(ref)?.user).toBe("alice");
		await edit("pw");
		expect(book.find(ref)?.user).toBe("bob");
		expect(await store.get(secretRef(ref) as DevhubRef)).toBe("pw");
	});

	it("reads logins add's password from stdin only, and refuses an edit with nothing to change", () => {
		expect(
			tellFromWords(
				[
					"secrets",
					"logins",
					"add",
					"devhub://web/a",
					"--origin",
					"https://example.com",
					"--user",
					"alice",
				],
				"/",
				"/h",
				undefined,
			),
		).toEqual({ kind: "needs-stdin" });
		expect(
			tellFromWords(
				["secrets", "logins", "edit", "devhub://web/a"],
				"/",
				"/h",
				undefined,
			).kind,
		).toBe("invalid");
		expect(
			tellFromWords(
				["secrets", "logins", "edit", "devhub://web/a", "--user", "bob"],
				"/",
				"/h",
				undefined,
			),
		).toMatchObject({
			kind: "tell",
			command: { password: false, user: "bob" },
		});
		expect(
			tellFromWords(
				["secrets", "logins", "add", "devhub://web/a", "--user", "alice"],
				"/",
				"/h",
				"pw",
			).kind,
		).toBe("invalid");
	});

	it("approves a fill from a terminal through the credentials, and lists those waiting", async () => {
		const { service, ports } = withStore();
		const approved: string[] = [];
		Object.assign(ports.secrets, {
			credentials: {
				pending: () => [
					{
						id: "q1",
						agent: "fix-login",
						where: "https://example.com",
						what: "fill the login into https://example.com",
						choices: ["alice", "bob"],
					},
				],
				approveAtTerminal: (id: string, user: string | undefined) => {
					approved.push(`${id} ${String(user)}`);
					return `${id} を承認に回しました`;
				},
				log: () => [],
			},
		});
		expect(
			(await service.run({ verb: "secrets-approve-waiting" }, undefined))
				.message,
		).toContain(
			"q1  fix-login  https://example.com  fill the login into https://example.com  alice、bob",
		);
		expect(
			(
				await service.run(
					{ verb: "secrets-approve", request: "q1", user: "alice" },
					undefined,
				)
			).message,
		).toContain("承認に回しました");
		expect(approved).toEqual(["q1 alice"]);
		expect(
			(await service.run({ verb: "secrets-log" }, undefined)).message,
		).toContain("まだ 1 度もありません");
	});

	it("asks for stdin, never takes the value from the command line, and takes only DevHub's references", () => {
		expect(
			tellFromWords(["secrets", "set", KEY], "/", "/h", undefined),
		).toEqual({ kind: "needs-stdin" });
		expect(
			tellFromWords(["secrets", "set", KEY, SECRET], "/", "/h", undefined).kind,
		).toBe("invalid");
		for (const bad of [
			"anthropic-api-key",
			"devhub://../etc",
			"devhub://local/a/b",
			"op://Private/Anthropic/credential",
		])
			expect(tellFromWords(["secrets", "set", bad], "/", "/h", "x").kind).toBe(
				"invalid",
			);
	});

	it("names each reference the settings make, with where", async () => {
		const { service, ports } = withStore();
		Object.assign(ports.secrets, {
			references: () => [{ ref: KEY, paths: ["claude.api_keys[0]"] }],
		});
		const refs = await service.run({ verb: "secrets-refs" }, undefined);
		expect(refs.message).toBe(`${KEY}  claude.api_keys[0]`);
	});

	// A value that looks like a credential is hidden by its shape before DevHub's own list of values is asked.
	it.each([
		["looks like a credential", "sk-test-DEVHUB-placed-secret", "[redacted]"],
		["looks like nothing", "words-DEVHUB-placed", "●●●● (19 文字)"],
	])(
		"masks a value DevHub resolved in each answer and error: one that %s",
		async (_, value, hidden) => {
			const { service, ports } = withStore();
			handedOut.add(value);
			Object.assign(ports.secrets, {
				references: () => [{ ref: KEY, paths: [value] }],
				migrate: () =>
					Promise.reject(new Refusal(`failed on ${value}`, `${value} で失敗`)),
			});
			const refs = await service.run({ verb: "secrets-refs" }, undefined);
			expect(refs.message).toBe(`${KEY}  ●●●● (${String(value.length)} 文字)`);
			expect(JSON.stringify(refs.data)).not.toContain(value);
			const failure = await service
				.run({ verb: "secrets-migrate" }, undefined)
				.then(
					() => undefined,
					(error: unknown) => error as Refusal,
				);
			expect(failure).toBeInstanceOf(Refusal);
			expect(failure?.message).toBe(`failed on ${hidden}`);
			expect(failure?.shown).toBe(`${hidden} で失敗`);
		},
	);

	it("says what migrate moved, and that nothing is left on a second run", async () => {
		const { service, ports } = withStore();
		const reports = [
			{
				moved: ["devhub.anthropic-api-key → devhub://local/anthropic-api-key"],
				rewritten: [],
				left: [],
			},
			{ moved: [], rewritten: [], left: [] },
		];
		Object.assign(ports.secrets, {
			migrate: () => Promise.resolve(reports.shift()),
		});
		const first = await service.run({ verb: "secrets-migrate" }, undefined);
		expect(first.message).toContain(
			"devhub.anthropic-api-key → devhub://local/anthropic-api-key",
		);
		const second = await service.run({ verb: "secrets-migrate" }, undefined);
		expect(second.message).toMatch(/^移すものはありませんでした/u);
	});

	it("refuses an empty pipe, and an Agent", async () => {
		const { service } = withStore();
		await expect(
			service.run({ verb: "secrets-set", ref: KEY, value: "" }, undefined),
		).rejects.toThrow(/何もパイプで渡されていません/u);
		await expect(
			service.run(
				{ verb: "secrets-list" },
				{
					machine: THIS_MACHINE,
					agentId: anAgentId("aaaa1111-0000"),
					workspaceId: undefined,
				},
			),
		).rejects.toThrow(/を実行できるのはマスターだけです/u);
	});
});
