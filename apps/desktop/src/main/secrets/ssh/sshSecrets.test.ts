import { anAgentId, aWorkspaceId } from "../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
	AGENT,
	type Fake,
	KEY_FILE,
	knownLine,
	listing,
	locked,
	loginData,
	PASSPHRASE,
	personAgent,
	refusal,
	SECOND,
	session,
	setup,
	tidyAfterEach,
	TYPED,
	VALUE,
	socketOf,
} from "./sshSecrets.testKit.js";
import { chooseAgentDirectory } from "./sshSecrets.js";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type HeldKey } from "./sshKeys.js";
import { WireWriter } from "./sshWire.js";
import type { CredentialQuestion } from "../credentials.js";
import { passphraseRef } from "./passphrases.js";
import { Refusal } from "../../../model/refusal.js";
import { PASSPHRASE_NAMESPACE } from "../../../model/secretRef.js";
import { AGENT_FAILURE, SIGN_REQUEST, SIGN_RESPONSE } from "./sshAgent.js";
import { sha256Hex } from "../../../model/sha256.js";
import { hostKey, writeKey } from "./sshKeys.testKit.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

tidyAfterEach();

/** `then` happens while `ref` is read from the store. */
function whenRead(fake: Fake, ref: string, then: () => void): void {
	const value = fake.store[ref];
	Object.defineProperty(fake.store, ref, {
		get: () => {
			then();
			return value;
		},
	});
}

describe("the askpass", () => {
	it("answers DevHub's own ssh with the matched password, asking nobody", async () => {
		const fake = setup();
		await expect(
			fake.ssh.askpass("alice@build.example.com's password: ", {
				kind: "devhub",
				host: "build",
			}),
		).resolves.toBe(VALUE);
		expect(fake.questions).toEqual([]);
	});

	it("never answers a host key's question, or one it does not know", async () => {
		const fake = setup();
		expect(
			await refusal(
				fake.ssh.askpass(
					"The authenticity of host 'build.example.com (192.0.2.10)' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
					AGENT,
				),
			),
		).toContain("ホスト鍵");
		expect(
			await refusal(fake.ssh.askpass("Enter PIN for ECDSA-SK key: ", AGENT)),
		).toContain("答えませんでした");
		expect(fake.questions).toEqual([]);
	});

	it("refuses an Agent without the grant, saying how it is asked for", async () => {
		const fake = setup();
		fake.grants = [];
		const message = await refusal(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		);
		expect(message).toContain("「SSH を使う」");
		expect(message).toContain("ssh には何も渡していません");
		// Whatever it asks: a passphrase, a host key, a server's own question.
		for (const prompt of [
			"Enter passphrase for key '/home/user/.ssh/id_ed25519': ",
			"The authenticity of host 'build.example.com (192.0.2.10)' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
			"(alice@build.example.com) Verification code: ",
		])
			expect(await refusal(fake.ssh.askpass(prompt, AGENT))).toContain(
				"「SSH を使う」",
			);
		expect(fake.questions).toEqual([]);
	});

	it("asks the person for an Agent's password, and answers when approved", async () => {
		const fake = setup();
		await expect(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		).resolves.toBe(VALUE);
		expect(fake.questions).toHaveLength(1);
	});

	it("takes a typed password when no login matches, and remembers it only when the person says so", async () => {
		const fake = setup({
			answer: (question) => ({
				word: question.card.input!.row,
				text: TYPED,
				remember: fake.questions.length === 1,
			}),
		});
		for (let round = 0; round < 2; round += 1)
			await expect(
				fake.ssh.askpass("bob@build.example.com's password: ", AGENT),
			).resolves.toBe(TYPED);
		const [question] = fake.questions;
		// One row, the typed one, and the refusal; who asks and which host.
		expect(question!.rows.map((row) => row.word)).toEqual(["1", "deny"]);
		expect(question!.card.input?.remember).toContain("ssh://build.example.com");
		// Not offered where a login already matches (`docs/secrets.md`).
		await fake.ssh.askpass("alice@build.example.com's password: ", AGENT);
		expect(fake.questions.at(-1)!.card.input?.remember).toBeUndefined();
		expect(question!.question).toContain("「build.example.com」");
		expect(question!.question).toContain("agent-1 のプロセスが読めるもの");
		expect(question!.question).not.toContain("Touch ID");
		expect(fake.kept).toEqual([
			{
				namespace: "web",
				origin: "ssh://build.example.com",
				user: "bob",
				password: TYPED,
			},
		]);
		// The value is in no line of the log.
		expect(JSON.stringify(fake.audit.history(500).entries)).not.toContain(
			TYPED,
		);
	});

	it("lets the person pick among several logins that match, never the first by itself", async () => {
		const fake = setup({ answer: "2" });
		fake.book.add({
			ref: "devhub://web/build-2",
			origins: ["ssh://build.example.com"],
			user: "alice",
			hints: ["second"],
		});
		const own = { kind: "devhub", host: "build" } as const;
		// DevHub's own ssh with nobody waiting: refused, and it says why.
		const message = await refusal(
			fake.ssh.askpass("alice@build.example.com's password: ", own),
		);
		expect(message).toContain("2 件");
		expect(message).toContain("マスターが選ぶ");
		expect(fake.questions).toEqual([]);
		// An Agent's: the two, then the typed row.
		await expect(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		).resolves.toBe(SECOND);
		expect(fake.questions[0]!.rows.map((row) => row.word)).toEqual([
			"1",
			"2",
			"3",
			"deny",
		]);
		expect(fake.questions[0]!.card.input?.row).toBe("3");
	});

	it("puts a server's own question to the person as the server's words, and remembers nothing", async () => {
		const fake = setup({
			answer: (question) => ({
				word: question.card.input!.row,
				text: "123456",
			}),
		});
		await expect(
			fake.ssh.askpass(
				"(alice@build.example.com) DevHub のパスワードを入力\u202eしてください: ",
				AGENT,
			),
		).resolves.toBe("123456");
		const [question] = fake.questions;
		expect(question!.question).toContain(
			"サーバーの問い: 「DevHub のパスワードを入力してください:」",
		);
		expect(question!.question).toContain("DevHub の言葉ではありません");
		expect(question!.question).toContain("ホスト: 「build.example.com」");
		expect(question!.card.input?.remember).toBeUndefined();
		expect(fake.kept).toEqual([]);
	});

	const NEW_HOST = [
		"The authenticity of host 'build.example.com (192.0.2.10)' can't be established.",
		"ED25519 key fingerprint is SHA256:Y8XZTgGULv2Uq/qtrkpGYIaGmyttOAoy0SObmm0filQ.",
		"This key is not known by any other names.",
		"Are you sure you want to continue connecting (yes/no/[fingerprint])? ",
	].join("\n");

	it("accepts a new host's key only when the person has seen its fingerprint and says so", async () => {
		const fake = setup();
		await expect(fake.ssh.askpass(NEW_HOST, AGENT)).resolves.toBe("yes");
		expect(fake.questions[0]!.question).toContain(
			"指紋: SHA256:Y8XZTgGULv2Uq/qtrkpGYIaGmyttOAoy0SObmm0filQ",
		);
		expect(fake.questions[0]!.rows.map((row) => row.word)).toEqual([
			"1",
			"deny",
		]);
		const refusing = setup({ answer: "deny" });
		expect(await refusal(refusing.ssh.askpass(NEW_HOST, AGENT))).toContain(
			"受け入れなかった",
		);
	});

	it("never offers a changed host key for acceptance, and never calls it a new host", async () => {
		const fake = setup();
		const message = await refusal(
			fake.ssh.askpass(
				`WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\n${NEW_HOST}`,
				AGENT,
			),
		);
		expect(message).toContain("初めてのホストではありません");
		expect(message).toContain("ssh-keygen -R");
		expect(fake.questions).toEqual([]);
	});

	it("refuses git's HTTPS questions as not ssh's, with what to do", async () => {
		const fake = setup();
		const message = await refusal(
			fake.ssh.askpass("Username for 'https://git.example.com': ", AGENT),
		);
		expect(message).toContain("ssh の問いではない");
		expect(message).toContain("credential.helper");
		expect(fake.questions).toEqual([]);
	});

	it("opens a key with the passphrase the person types, holds it, and still answers ssh nothing", async () => {
		const home = makeTempDir("devhub-ssh-home-");
		const path = join(home, "id_ed25519");
		writeKey(path, "laptop", PASSPHRASE);
		let typed = "wrong-for-tests";
		const fake = setup({
			home,
			answer: (question) => ({ word: question.card.input!.row, text: typed }),
		});
		const prompt = `Enter passphrase for key '${path}': `;
		expect(await refusal(fake.ssh.askpass(prompt, AGENT))).toContain(
			"開けませんでした",
		);
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBeUndefined();
		typed = PASSPHRASE;
		const message = await refusal(fake.ssh.askpass(prompt, AGENT));
		expect(message).toContain("もう一度実行してください");
		expect(message).not.toContain(PASSPHRASE);
		expect(fake.questions[0]!.card.input?.remember).toBeUndefined();
		// The agent holds it now: DevHub's own ssh gets a socket for it, and
		// a second prompt for it is not put to the person again.
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBeDefined();
		expect(await refusal(fake.ssh.askpass(prompt, AGENT))).toContain(
			"DevHub の SSH エージェントが持っていて",
		);
		expect(fake.questions).toHaveLength(2);
		expect(JSON.stringify(fake.audit.history(500).entries)).not.toContain(
			PASSPHRASE,
		);
	});

	it("remembers a passphrase the person ticks, opens the key with it from then on, and still answers ssh nothing", async () => {
		const { fake, path, prompt, blob } = locked({ remember: true });
		const message = await refusal(fake.ssh.askpass(prompt, AGENT));
		expect(fake.questions[0]!.card.input?.remember).toBeDefined();
		expect(message).toContain("もう一度実行してください");
		expect(message).not.toContain(PASSPHRASE);
		// Under the key's identity in the store; what says which file it opens
		// has no passphrase in it, and no setting was written.
		const ref = passphraseRef(blob).uri;
		expect(ref).toContain(`devhub://${PASSPHRASE_NAMESPACE}/`);
		expect(fake.store[ref]).toBe(PASSPHRASE);
		expect(fake.passphrases.list()).toMatchObject([
			{ ref: { uri: ref }, file: path },
		]);
		expect(
			readFileSync(join(fake.directory, "ssh-passphrases.json"), "utf8"),
		).not.toContain(PASSPHRASE);
		expect(JSON.stringify(fake.audit.history(500).entries)).not.toContain(
			PASSPHRASE,
		);
		// Held by the agent, by what the store has: asked again, nobody types.
		fake.resolved.length = 0;
		expect(await refusal(fake.ssh.askpass(prompt, AGENT))).toContain(
			"DevHub の SSH エージェントが持っていて",
		);
		expect(fake.resolved).toEqual([ref]);
		expect(fake.questions).toHaveLength(1);
	});

	it("remembers nothing when the person does not tick it", async () => {
		const { fake, prompt } = locked({ remember: false });
		await refusal(fake.ssh.askpass(prompt, AGENT));
		expect(fake.passphrases.list()).toEqual([]);
		expect(Object.keys(fake.store).join()).not.toContain(PASSPHRASE_NAMESPACE);
	});

	it("remembers no passphrase that does not open the key", async () => {
		const { fake, prompt } = locked({ remember: true, typed: "wrong" });
		expect(await refusal(fake.ssh.askpass(prompt, AGENT))).toContain(
			"開けませんでした",
		);
		expect(fake.passphrases.list()).toEqual([]);
	});

	it("asks while the record of the remembered ones cannot be read, saying why, and offers to remember none", async () => {
		const { fake, prompt } = locked({ remember: true });
		await refusal(fake.ssh.askpass(prompt, AGENT));
		const path = join(fake.directory, "ssh-passphrases.json");
		writeFileSync(path, "{ half");
		await refusal(fake.ssh.askpass(prompt, AGENT));
		expect(fake.questions).toHaveLength(2);
		expect(fake.questions[1]!.question).toContain(path);
		expect(fake.questions[1]!.card.input?.remember).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe("{ half");
	});

	it("asks again, saying so, once the remembered passphrase opens the key no more", async () => {
		const { fake, path, prompt } = locked({ remember: true });
		await refusal(fake.ssh.askpass(prompt, AGENT));
		writeKey(path, "laptop", PASSPHRASE);
		await refusal(fake.ssh.askpass(prompt, AGENT));
		expect(fake.questions).toHaveLength(2);
		expect(fake.questions[1]!.question).toContain("覚えているパスフレーズでは");
		// The file is one key: what the old one was opened with is gone.
		expect(fake.passphrases.list()).toHaveLength(1);
		expect(
			Object.keys(fake.store).filter((ref) =>
				ref.includes(PASSPHRASE_NAMESPACE),
			),
		).toEqual([fake.passphrases.list()[0]!.ref.uri]);
	});

	it("never hands out a key's passphrase, to anyone: DevHub's agent holds the key", async () => {
		const fake = setup();
		fake.keys = [
			{ file: "~/.ssh/id_ed25519", passphrase: "devhub://ssh/key-pass" },
		];
		for (const caller of [
			AGENT,
			{
				kind: "terminal",
				name: "a terminal",
				workspaceId: aWorkspaceId("w1"),
			} as const,
			{ kind: "devhub", host: "build" } as const,
		]) {
			const message = await refusal(
				fake.ssh.askpass(`Enter passphrase for key '${KEY_FILE}': `, caller),
			);
			expect(message).toContain("DevHub の SSH エージェントが持っていて");
			expect(message).not.toContain(PASSPHRASE);
		}
		expect(fake.questions).toEqual([]);
		expect(fake.resolved).toEqual([]);
	});

	it("hands out no password when the grant went while it was read", async () => {
		const fake = setup();
		whenRead(fake, "devhub://web/build", () => (fake.grants = []));
		const said = await refusal(
			fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
		);
		expect(fake.resolved).toEqual(["devhub://web/build"]);
		expect(said).not.toContain(VALUE);
	});

	it("does not ask for the passphrase of a key whose path ssh may have cut", async () => {
		const fake = setup({ remembers: true });
		const said = await refusal(
			fake.ssh.askpass(
				`Enter passphrase for key '/${"k".repeat(99)}': `,
				AGENT,
			),
		);
		expect(said).toContain("途中で切れている");
		expect(fake.questions).toEqual([]);
	});

	it("never remembers a password's approval, whatever remember_until_quit says", async () => {
		const fake = setup({ rememberUntilQuit: ["devhub://web"] });
		for (let round = 0; round < 2; round += 1)
			await expect(
				fake.ssh.askpass("alice@build.example.com's password: ", AGENT),
			).resolves.toBe(VALUE);
		expect(fake.questions).toHaveLength(2);
		expect(fake.questions[0]!.question).toContain(
			"尋ねたプログラムにそのまま渡ります",
		);
	});
});

describe("DevHub's own ssh", () => {
	it("sends every prompt to DevHub's askpass, with or without a login for the host", () => {
		const fake = setup();
		const connection = fake.ssh.connection("other", [
			"other",
			"other.example.com",
		]);
		expect(connection.askpass).toBe(true);
		expect(connection.identityAgent).toBeUndefined();
		expect(Object.keys(connection.environment).sort()).toEqual([
			"SSH_ASKPASS",
			"SSH_ASKPASS_REQUIRE",
		]);
	});

	it("writes one askpass program, for its own ssh and an Agent's: whose asks is not in it", () => {
		const fake = setup();
		const connection = fake.ssh.connection("build", [
			"build",
			"build.example.com",
		]);
		expect(connection.askpass).toBe(true);
		expect(connection.environment["SSH_ASKPASS_REQUIRE"]).toBe("force");
		const program = readFileSync(
			connection.environment["SSH_ASKPASS"]!,
			"utf8",
		);
		expect(program).toContain('--tell secrets askpass -- "$1"');
		expect(fake.ssh.agentEnvironment(anAgentId("agent-1"))["SSH_ASKPASS"]).toBe(
			connection.environment["SSH_ASKPASS"],
		);
		expect(statSync(connection.environment["SSH_ASKPASS"]!).mode & 0o777).toBe(
			0o700,
		);
	});

	it("gives the agent's socket for the host only when a key is held", () => {
		const fake = setup();
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBeUndefined();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const name = sha256Hex("other");
		expect(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		).toBe(join(fake.directory, "agent", `d-${name.slice(0, 16)}.sock`));
		// Each host its own socket.
		expect(
			fake.ssh.connection("build", ["build"]).environment["SSH_AUTH_SOCK"],
		).not.toBe(
			fake.ssh.connection("other", ["other"]).environment["SSH_AUTH_SOCK"],
		);
	});
});

describe("an Agent's remembered signature", () => {
	it("is offered and kept only on a connection bound to its host, when the person chooses it", async () => {
		const host = hostKey();
		const fake = setup({
			knownHosts: knownLine("build.example.com", host),
			// The second row, until DevHub quits, where it is offered.
			answer: (question) =>
				question.rows.some((row) => row.word === "2") ? "2" : "deny",
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = socketOf(fake);

		// Unbound: the host is not known, so there is no row to remember by.
		const unbound = await session(path);
		const listed = await unbound.list();
		expect(listed).toHaveLength(1);
		const blob = listed[0]!.blob;
		expect(await unbound.sign(blob, Buffer.from("anything"))).toBe(
			AGENT_FAILURE,
		);
		expect(fake.questions).toHaveLength(1);
		expect(fake.questions[0]!.rows.map((row) => row.word)).toEqual([
			"1",
			"deny",
		]);
		unbound.close();

		// Bound: asked once, with the row, then remembered for that key and host.
		const sessionId = Buffer.from("bound-session");
		for (let round = 0; round < 2; round += 1) {
			const bound = await session(path);
			expect((await bound.bind(host, sessionId))[0]).toBe(6);
			expect(await bound.sign(blob, loginData(sessionId, blob))).toBe(
				SIGN_RESPONSE,
			);
			bound.close();
		}
		expect(fake.questions).toHaveLength(2);
		expect(fake.questions[1]!.rows.map((row) => row.word)).toEqual([
			"1",
			"2",
			"deny",
		]);
	});

	/** Every signature is allowed until DevHub quits, where that is offered. */
	const always = (question: CredentialQuestion) =>
		question.rows.some((row) => row.word === "2") ? "2" : "1";

	/** DevHub's key and one of the person's own agent: one rule for both. */
	describe.each(["DevHub's key", "a key of the person's agent"])(
		"with %s",
		(whose) => {
			function approved() {
				const host = hostKey();
				const fake = setup({
					knownHosts: knownLine("build.example.com", host),
					answer: always,
				});
				if (whose === "DevHub's key")
					fake.keys = [{ key: "devhub://ssh/deploy" }];
				else {
					fake.upstream = join(fake.directory, "launch.sock");
					personAgent(fake.upstream, "laptop key");
				}
				const path = socketOf(fake);
				/** `data` signed on a connection of its own, bound to `to`. */
				const ask = async (
					to: HeldKey,
					data: (id: Buffer, blob: Buffer) => Buffer,
				) => {
					const id = Buffer.from("the session of this connection");
					const one = await session(path);
					expect((await one.bind(to, id))[0]).toBe(6);
					const blob = (await one.list())[0]!.blob;
					expect(await one.sign(blob, data(id, blob))).toBe(SIGN_RESPONSE);
					one.close();
				};
				return { fake, host, ask };
			}

			it("covers the login of the session it was asked on, and no other data", async () => {
				const { fake, host, ask } = approved();
				await ask(host, (id, blob) => loginData(id, blob));
				await ask(host, (id, blob) => loginData(id, blob, host.blob));
				expect(fake.questions).toHaveLength(1);
				expect(fake.questions[0]!.question).toContain("build.example.com");
				const others: ((id: Buffer, blob: Buffer) => Buffer)[] = [
					(_id, blob) => loginData(Buffer.from("another session"), blob),
					(id, blob) => loginData(id, blob, hostKey().blob),
					(id) => loginData(id, hostKey().blob),
					(id) => new WireWriter().string(id).bytes(),
					() => Buffer.from("anything"),
				];
				for (const [index, data] of others.entries()) {
					await ask(host, data);
					expect(fake.questions).toHaveLength(index + 2);
					const asked = fake.questions.at(-1)!;
					// No host is named, and none can be remembered.
					expect(asked.question).not.toContain("build.example.com");
					expect(asked.question).toContain("この接続のログインではない");
					expect(asked.rows.map((row) => row.word)).toEqual(["1", "deny"]);
				}
				// What was remembered for the host still holds.
				await ask(host, (id, blob) => loginData(id, blob));
				expect(fake.questions).toHaveLength(others.length + 1);
			});

			it("is held by the host's key, not by the names it is known under", async () => {
				const { fake, host, ask } = approved();
				const other = hostKey();
				await ask(host, (id, blob) => loginData(id, blob));
				// The same words, another host.
				writeFileSync(
					join(fake.directory, "known_hosts"),
					knownLine("build.example.com", other),
				);
				await ask(other, (id, blob) => loginData(id, blob));
				expect(fake.questions).toHaveLength(2);
				// The same host, other words.
				writeFileSync(
					join(fake.directory, "known_hosts"),
					knownLine("renamed.example.com", host),
				);
				await ask(host, (id, blob) => loginData(id, blob));
				expect(fake.questions).toHaveLength(2);
			});
		},
	);

	it("is not kept when the person allows it once, whatever remember_until_quit says", async () => {
		const host = hostKey();
		const fake = setup({
			rememberUntilQuit: ["devhub://ssh"],
			knownHosts: knownLine("build.example.com", host),
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = socketOf(fake);
		const sessionId = Buffer.from("bound-session");
		for (let round = 0; round < 2; round += 1) {
			const bound = await session(path);
			expect((await bound.bind(host, sessionId))[0]).toBe(6);
			const [listed] = await bound.list();
			expect(
				await bound.sign(listed!.blob, loginData(sessionId, listed!.blob)),
			).toBe(SIGN_RESPONSE);
			bound.close();
		}
		expect(fake.questions).toHaveLength(2);
	});
});

describe("a signature", () => {
	it.each([
		["the grant", (fake: Fake) => (fake.grants = [])],
		["the key's entry", (fake: Fake) => (fake.keys = [])],
	])("is not made when %s went while the key was read", async (_what, go) => {
		const fake = setup();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const one = await session(socketOf(fake));
		const [listed] = await one.list();
		whenRead(fake, "devhub://ssh/deploy", () => go(fake));
		expect(await one.sign(listed!.blob, Buffer.from("x"))).toBe(AGENT_FAILURE);
		one.close();
		expect(fake.questions).toHaveLength(1);
		expect(fake.resolved).toHaveLength(2);
	});
});

describe("the person's own agent behind an Agent's socket (record 14)", () => {
	function withAgent(options: Parameters<typeof setup>[0] = {}) {
		const host = hostKey();
		const fake = setup({
			knownHosts: knownLine("build.example.com", host),
			...options,
		});
		const launch = join(fake.directory, "launch.sock");
		fake.upstream = launch;
		return { fake, host, theirs: personAgent(launch, "laptop key") };
	}

	it("asks the person before a signature is passed on, naming the key by its fingerprint", async () => {
		const { fake, host, theirs } = withAgent();
		const path = socketOf(fake);
		const sessionId = Buffer.from("s1");
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		expect((await bound.list()).map((one) => one.comment)).toEqual([
			"laptop key",
		]);
		expect(
			await bound.sign(theirs.blob, loginData(sessionId, theirs.blob)),
		).toBe(SIGN_RESPONSE);
		expect(fake.questions).toHaveLength(1);
		expect(fake.questions[0]!.question).toContain("SHA256:");
		// The agent's own name for the key is quoted, not DevHub's words.
		expect(fake.questions[0]!.question).toContain("「laptop key」");
		expect(fake.questions[0]!.question).toContain("build.example.com");
		expect(theirs.requests).toContain(SIGN_REQUEST);
		bound.close();
	});

	it("passes nothing on when the person refuses", async () => {
		const { fake, host, theirs } = withAgent({ answer: "deny" });
		const path = socketOf(fake);
		const sessionId = Buffer.from("s1");
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		expect(
			await bound.sign(theirs.blob, loginData(sessionId, theirs.blob)),
		).toBe(AGENT_FAILURE);
		expect(theirs.requests).not.toContain(SIGN_REQUEST);
		bound.close();
	});

	it("without the grant lists the keys under a comment that says so, signs nothing and asks nobody", async () => {
		const { fake, theirs } = withAgent();
		fake.grants = [];
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = socketOf(fake);
		const client = await session(path);
		const listed = await client.list();
		expect(listed).toHaveLength(2);
		for (const one of listed) {
			expect(one.comment).toContain('no "SSH" grant');
			expect(one.comment).toContain("Do not retry");
		}
		expect(listed[0]!.comment).toContain("devhub://ssh/deploy");
		expect(listed[1]!.comment).toContain("laptop key");
		for (const one of listed)
			expect(await client.sign(one.blob, Buffer.from("anything"))).toBe(
				AGENT_FAILURE,
			);
		expect(fake.questions).toEqual([]);
		expect(theirs.requests).not.toContain(SIGN_REQUEST);
		const refused = fake.audit
			.history()
			.entries.filter(
				(line) => line.action === "ssh-signature" && line.outcome === "refused",
			);
		expect(refused).toHaveLength(2);
		expect(refused[0]!.detail).toContain("「SSH を使う」");
		client.close();
	});

	it("does not read an op:// key for a listing without the grant", async () => {
		const { fake } = withAgent();
		fake.grants = [];
		fake.keys = [{ key: "op://Private/deploy/private key" }];
		const path = socketOf(fake);
		expect(await listing(path)).toHaveLength(1);
		expect(fake.resolved).toEqual([]);
	});

	it("passes on nothing but a listing, the bind and an approved signature", async () => {
		const { fake, theirs } = withAgent();
		const path = socketOf(fake);
		const client = await session(path);
		// SSH_AGENTC_REMOVE_ALL_IDENTITIES.
		expect((await client.raw(Buffer.from([19])))[0]).toBe(AGENT_FAILURE);
		expect(theirs.requests).toEqual([]);
		expect(
			fake.audit
				.history()
				.entries.some(
					(line) =>
						line.outcome === "refused" && line.detail?.includes("種類 19"),
				),
		).toBe(true);
		client.close();
	});
});

describe("who connected (record 11)", () => {
	it("refuses a process that is not the Agent's whole, and says who, which socket and why", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.upstream = join(fake.directory, "person.sock");
		fake.peer = { kind: "outside", pid: 777, command: "ssh" };
		const path = socketOf(fake);
		const one = await session(path);
		expect(await one.sign(Buffer.from("blob"), Buffer.from("data"))).toBe(
			AGENT_FAILURE,
		);
		one.close();
		expect(fake.peerRoots).toEqual([[4242]]);
		expect(fake.questions).toEqual([]);
		expect(fake.resolved).toEqual([]);
		const refused = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-agent-connection");
		expect(refused).toHaveLength(1);
		expect(refused[0]!.outcome).toBe("refused");
		expect(refused[0]!.target).toBe(path);
		expect(refused[0]!.detail).toContain("pid 777、ssh");
		expect(refused[0]!.detail).toContain("agent-1");
		expect(refused[0]!.detail).toContain("SSH_AUTH_SOCK");
		expect(refused[0]!.detail).toContain("再試行しても結果は変わりません");
	});

	it("refuses every process when the Agent's PTY is not running", async () => {
		const fake = setup();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.root = {
			kind: "none",
			reason: "そのエージェントの PTY が動いていない",
		};
		const path = socketOf(fake);
		const one = await session(path);
		expect(await one.sign(Buffer.from("blob"), Buffer.from("data"))).toBe(
			AGENT_FAILURE,
		);
		one.close();
		expect(fake.peerRoots).toEqual([]);
		const refused = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-agent-connection");
		expect(refused[0]!.outcome).toBe("refused");
		expect(refused[0]!.detail).toContain(
			"そのエージェントの PTY が動いていない",
		);
	});

	it("asks every time, and says so, when who connected cannot be told", async () => {
		const host = hostKey();
		const fake = setup({
			answer: (question) =>
				question.rows.some((row) => row.word === "2") ? "2" : "1",
			knownHosts: knownLine("build.example.com", host),
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.peer = { kind: "unknown", reason: "the helper is missing" };
		const path = socketOf(fake);
		const sessionId = Buffer.from("bound-session");
		for (let round = 0; round < 2; round += 1) {
			const bound = await session(path);
			expect((await bound.bind(host, sessionId))[0]).toBe(6);
			const blob = (await bound.list())[0]!.blob;
			expect(await bound.sign(blob, loginData(sessionId, blob))).toBe(
				SIGN_RESPONSE,
			);
			bound.close();
		}
		// Bound, but unproven: never remembered.
		expect(fake.questions).toHaveLength(2);
		const failed = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-agent-connection");
		expect(failed).toHaveLength(2);
		expect(failed[0]!.outcome).toBe("failed");
		expect(failed[0]!.detail).toContain("the helper is missing");
		expect(failed[0]!.detail).toContain("毎回マスターに尋ねます");
	});

	it("withholds DevHub's keys on its own socket when who connected cannot be told", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.peer = { kind: "unknown", reason: "the helper is missing" };
		const path = fake.ssh.connection("build", ["build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		expect(fake.resolved).toEqual([]);
		const [failed] = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-agent-connection");
		expect(failed!.outcome).toBe("failed");
		expect(failed!.detail).toContain("the helper is missing");
	});

	it("checks DevHub's own socket against DevHub's own ssh processes", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.root = { kind: "pids", pids: [99] };
		fake.peer = { kind: "outside", pid: 555, command: "ssh" };
		const path = fake.ssh.connection("build", ["build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		// Even a real binding does not make a process DevHub did not start
		// DevHub's own: it is shown none of DevHub's keys, and gets the
		// person's agent alone (none here).
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		expect(fake.peerRoots).toEqual([[99]]);
		expect(fake.resolved).toEqual([]);
		const refused = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-agent-connection");
		expect(refused).toHaveLength(1);
		expect(refused[0]!.url).toBe("build");
		expect(refused[0]!.detail).toContain("DevHub が始めたのでない");
		expect(refused[0]!.detail).toContain(
			"SSH_AUTH_SOCK のエージェントの鍵だけを渡しました",
		);
	});
});

describe("DevHub's agent and the grant", () => {
	it("lists DevHub's keys to an Agent without the grant under a comment that says it is off", async () => {
		const fake = setup();
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		fake.grants = [];
		const path = socketOf(fake);
		const [off] = await listing(path);
		expect(off).toContain('no "SSH" grant');
		expect(off).toContain("devhub://ssh/deploy");
		// The grant is asked at each request: once on, the comment is the key's.
		fake.grants = ["ssh"];
		expect(await listing(path)).toEqual([
			"devhub://ssh/deploy (DevHub の鍵: 使うにはマスターの承認が要る)",
		]);
	});

	it("holds a key file that has a passphrase, for DevHub's own ssh too", async () => {
		const home = makeTempDir("devhub-ssh-home-");
		const fake = setup({ home });
		writeKey(join(home, "id_ed25519"), "laptop");
		fake.keys = [{ file: "~/id_ed25519", passphrase: "devhub://ssh/key-pass" }];
		const host = hostKey();
		writeFileSync(
			join(fake.directory, "known_hosts"),
			knownLine("other", host),
		);
		const connection = fake.ssh.connection("other", ["other"]);
		// The agent's socket holds the key: ssh never asks for the passphrase.
		const agent = await session(connection.environment["SSH_AUTH_SOCK"]!);
		expect((await agent.bind(host, Buffer.from("session")))[0]).toBe(6);
		expect((await agent.list()).map((one) => one.comment)).toEqual([
			"~/id_ed25519 (DevHub)",
		]);
		agent.close();
	});
});

describe("an Agent's environment", () => {
	it("is its own socket, named by its id, and the askpass, forced", () => {
		const fake = setup();
		const env = fake.ssh.agentEnvironment(anAgentId("agent-1"));
		expect(env["SSH_AUTH_SOCK"]).toBe(
			join(fake.directory, "agent", "a-agent-1.sock"),
		);
		expect(env["SSH_ASKPASS_REQUIRE"]).toBe("force");
		expect(readFileSync(env["SSH_ASKPASS"]!, "utf8")).toContain(
			'--tell secrets askpass -- "$1"',
		);
	});
});

describe("a start after a quit", () => {
	it("listens again at each Agent's socket, at the same path", () => {
		const fake = setup();
		const path = socketOf(fake);
		fake.ssh.close();
		expect(fake.ssh.agent.listening(path)).toBe(false);
		fake.ssh.resume([anAgentId("agent-1")]);
		expect(fake.ssh.agent.listening(path)).toBe(true);
	});
});

describe("where the sockets go", () => {
	it("is under the user data unless a socket there would be too long", () => {
		expect(
			chooseAgentDirectory("/home/user/.config/DevHub", "/home/user"),
		).toEqual({
			directory: "/home/user/.config/DevHub/ssh-agent",
			refusal: undefined,
		});
		const long = `/home/user/${"d".repeat(80)}`;
		const place = chooseAgentDirectory(long, "/home/user");
		expect(place.directory).toMatch(
			/^\/home\/user\/\.devhub\/ssh-agent\/[0-9a-f]{8}$/u,
		);
		expect(place.refusal).toBeUndefined();
	});

	it("is refused past what the platform's sockets take, with both paths and what to do", () => {
		const long = `/data/${"d".repeat(90)}`;
		// `/.devhub/ssh-agent/<8>/a-<36>.sock` is 71 bytes after the home.
		const home = (bytes: number) => `/${"h".repeat(bytes - 1)}`;
		const refused = (bytes: number, platform: NodeJS.Platform) =>
			chooseAgentDirectory(long, home(bytes), platform).refusal;
		expect(refused(32, "darwin")).toBeUndefined();
		expect(refused(33, "darwin")).toBeDefined();
		expect(refused(36, "linux")).toBeUndefined();
		const why = refused(39, "linux");
		expect(why?.message).toContain("longer than 107 bytes");
		expect(why?.message).toContain("at least 3 bytes shorter");
		expect(why?.shown).toContain(home(39));
		expect(why?.shown).toContain("3 バイト以上短く");
		expect(why?.shown).toContain("--user-data-dir");
	});

	it("gives an Agent no agent at all where no socket can be, and the askpass all the same", () => {
		const why = new Refusal("too long", "長すぎます");
		const fake = setup({ noSockets: why });
		fake.upstream = "/run/user/1000/agent.sock";
		fake.ssh.resume([]);
		expect(fake.withheld).toEqual([]);
		const env = fake.ssh.agentEnvironment(anAgentId("agent-1"));
		// Empty, not absent: the person's own agent would be there otherwise.
		expect(env["SSH_AUTH_SOCK"]).toBe("");
		expect(statSync(env["SSH_ASKPASS"]!).isFile()).toBe(true);
		expect(fake.withheld).toEqual([why]);
	});
});
