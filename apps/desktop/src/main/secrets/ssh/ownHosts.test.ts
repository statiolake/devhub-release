import { describe, expect, it } from "vitest";
import {
	knownLine,
	listing,
	loginData,
	personAgent,
	session,
	setup,
	tidyAfterEach,
	socketOf,
} from "./sshSecrets.testKit.js";
import { AGENT_FAILURE, SIGN_RESPONSE } from "./sshAgent.js";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { sha256Hex } from "../../../model/sha256.js";
import { hostKey } from "./sshKeys.testKit.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

tidyAfterEach();

describe("DevHub's own socket", () => {
	it("shows and signs with DevHub's keys only on a connection bound to its host, for its login, asking nobody", async () => {
		const host = hostKey();
		const fake = setup({
			knownHosts: knownLine("build.example.com", host),
		});
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const path = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;

		// Unbound: any program of the person's that found the socket.
		const unbound = await session(path);
		expect(await unbound.list()).toEqual([]);
		expect(fake.resolved).toEqual([]);
		unbound.close();

		// Bound to another host: not DevHub's ssh to this one.
		const sessionId = Buffer.from("session-id-for-tests");
		const elsewhere = await session(path);
		expect((await elsewhere.bind(hostKey(), sessionId))[0]).toBe(6);
		expect(await elsewhere.list()).toEqual([]);
		expect(fake.resolved).toEqual([]);
		elsewhere.close();

		// Bound to the host, under its HostName: listed and signed for.
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		const listed = await bound.list();
		expect(listed.map((one) => one.comment)).toEqual([
			"devhub://ssh/deploy (DevHub)",
		]);
		const blob = listed[0]!.blob;
		expect(await bound.sign(blob, loginData(sessionId, blob))).toBe(
			SIGN_RESPONSE,
		);
		// Nothing but that session's login.
		expect(await bound.sign(blob, Buffer.from("other data"))).toBe(
			AGENT_FAILURE,
		);
		expect(fake.questions).toEqual([]);
		bound.close();
	});

	it("tries a key that does not read once per connection, and leaves the opening to the person", async () => {
		const host = hostKey();
		const fake = setup({
			knownHosts: knownLine("build.example.com", host),
		});
		// `op` is not installed here: every read of it fails.
		fake.keys = [
			{ key: "op://Private/deploy/private key" },
			{ key: "devhub://ssh/deploy" },
		];
		const path = fake.ssh.connection("build", ["build", "build.example.com"])
			.environment["SSH_AUTH_SOCK"]!;
		const failed = () =>
			fake.audit
				.history()
				.entries.filter(
					(line) =>
						line.action === "ssh-identities" && line.outcome === "failed",
				);
		const sessionId = Buffer.from("session-id-for-tests");
		for (const tried of [1, 2]) {
			const opening = fake.ssh.opening("build", () => tried === 2);
			expect(opening.unasked()).toBe(false);
			const bound = await session(path);
			expect((await bound.bind(host, sessionId))[0]).toBe(6);
			const listed = await bound.list();
			expect(listed).toHaveLength(1);
			// The signature looks through the same keys: not read again for it.
			expect(
				await bound.sign(
					listed[0]!.blob,
					loginData(sessionId, listed[0]!.blob),
				),
			).toBe(SIGN_RESPONSE);
			expect(failed()).toHaveLength(tried);
			expect(opening.unasked()).toBe(true);
			expect(opening.standing()).toBe(false);
			bound.close();
			opening.end();
		}
		expect(failed()[0]!.target).toBe("op://Private/deploy/private key");
	});

	it("matches a key's hosts by the same files as the host's own names: the ones ssh reads for it", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: "" });
		const theirs = join(fake.directory, "known_hosts.work");
		writeFileSync(theirs, knownLine("build.example.com", host));
		fake.keys = [{ key: "devhub://ssh/deploy", hosts: ["build.example.com"] }];
		const path = fake.ssh.connection("build", ["build", "build.example.com"], {
			names: ["build", "build.example.com"],
			files: [theirs],
		}).environment["SSH_AUTH_SOCK"]!;
		const id = Buffer.from("session");
		const bound = await session(path);
		expect((await bound.bind(host, id))[0]).toBe(6);
		const [listed] = await bound.list();
		expect(listed).toBeDefined();
		expect(await bound.sign(listed!.blob, loginData(id, listed!.blob))).toBe(
			SIGN_RESPONSE,
		);
		bound.close();
	});

	it("takes a ProxyJump hop's key among the host's, from the files ssh reads, and no other host's", async () => {
		const jump = hostKey();
		const other = hostKey();
		const fake = setup({
			knownHosts: knownLine("other.example.com", other),
		});
		// The hop's key is in a file of the host's UserKnownHostsFile only.
		const theirs = join(fake.directory, "known_hosts.work");
		writeFileSync(theirs, knownLine("bastion.example.com", jump));
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const build = fake.ssh.connection("build", ["build"], {
			names: ["build", "bastion.example.com"],
			files: [theirs],
		}).environment["SSH_AUTH_SOCK"]!;
		fake.ssh.connection("other", ["other.example.com"]);
		const sessionId = Buffer.from("hop-session");
		const hop = await session(build);
		expect((await hop.bind(jump, sessionId))[0]).toBe(6);
		expect(await hop.list()).toHaveLength(1);
		hop.close();
		// Another Workspace's host is not this socket's.
		const wrong = await session(build);
		expect((await wrong.bind(other, sessionId))[0]).toBe(6);
		expect(await wrong.list()).toEqual([]);
		wrong.close();
	});
});

describe("a host's IdentityAgent", () => {
	/** A fake with the person's launch agent and the host's `IdentityAgent`, each a socket of its own. */
	function withAgents() {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		const launch = join(fake.directory, "launch.sock");
		const chosen = join(fake.directory, "1password agent.sock");
		fake.upstream = launch;
		fake.agentSocket = chosen;
		return {
			fake,
			host,
			launch: personAgent(launch, "launch key"),
			chosen: personAgent(chosen, "1password key"),
		};
	}

	it("runs DevHub's own ssh on its socket for the host", () => {
		const { fake } = withAgents();
		const name = sha256Hex("other");
		const socket = join(fake.directory, "agent", `d-${name.slice(0, 16)}.sock`);
		expect(
			fake.ssh.connection("other", ["other"], undefined, fake.agentSocket),
		).toMatchObject({
			// Named on ssh's command line (`ssh.ts` says why).
			identityAgent: socket,
			environment: { SSH_AUTH_SOCK: socket },
		});
		// No `IdentityAgent`, the word `SSH_AUTH_SOCK`, `none`, or a variable
		// DevHub does not have: no socket of DevHub's without a key to hold.
		for (const written of [undefined, "SSH_AUTH_SOCK", "none", "$NOT_SET"]) {
			const connection = fake.ssh.connection(
				"other",
				["other"],
				undefined,
				written,
			);
			expect(connection.identityAgent).toBeUndefined();
			expect(connection.environment["SSH_AUTH_SOCK"]).toBeUndefined();
		}
	});

	it("is passed through to on a connection bound to the host, for its login only, asking nobody", async () => {
		const { fake, host, launch, chosen } = withAgents();
		const path = fake.ssh.connection(
			"build",
			["build", "build.example.com"],
			undefined,
			fake.agentSocket,
		).environment["SSH_AUTH_SOCK"]!;
		const sessionId = Buffer.from("session-for-the-agent");
		const bound = await session(path);
		expect((await bound.bind(host, sessionId))[0]).toBe(6);
		const listed = await bound.list();
		expect(listed.map((one) => one.comment)).toEqual(["1password key"]);
		expect(
			await bound.sign(chosen.blob, loginData(sessionId, chosen.blob)),
		).toBe(SIGN_RESPONSE);
		// Nothing but that session's login reaches it.
		const before = chosen.requests.length;
		expect(await bound.sign(chosen.blob, Buffer.from("other data"))).toBe(
			AGENT_FAILURE,
		);
		expect(chosen.requests).toHaveLength(before);
		expect(launch.requests).toEqual([]);
		expect(fake.questions).toEqual([]);
		bound.close();
		expect(
			fake.audit
				.history()
				.entries.some(
					(line) =>
						line.outcome === "refused" &&
						line.target === "マスター自身の ssh-agent" &&
						line.detail?.includes("ログイン以外"),
				),
		).toBe(true);
	});

	it("is not reached by a connection DevHub cannot attribute to its own ssh: that one gets SSH_AUTH_SOCK's agent, as before", async () => {
		const { fake, host, launch, chosen } = withAgents();
		const path = fake.ssh.connection(
			"build",
			["build", "build.example.com"],
			undefined,
			fake.agentSocket,
		).environment["SSH_AUTH_SOCK"]!;
		// Unbound: any program of the person's that found the socket.
		const unbound = await session(path);
		expect((await unbound.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		unbound.close();
		// Bound to another host.
		const elsewhere = await session(path);
		expect((await elsewhere.bind(hostKey(), Buffer.from("s")))[0]).toBe(6);
		expect((await elsewhere.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		elsewhere.close();
		// Forwarded: a request from the far host of `ssh -A`, even one bound
		// to this host's key.
		const forwarded = await session(path);
		expect((await forwarded.bind(host, Buffer.from("f"), true))[0]).toBe(6);
		expect((await forwarded.list()).map((one) => one.comment)).toEqual([
			"launch key",
		]);
		forwarded.close();
		expect(chosen.requests).toEqual([]);
		expect(launch.requests.length).toBeGreaterThan(0);
		const said = fake.audit
			.history()
			.entries.filter((line) => line.action === "ssh-identities");
		expect(said.length).toBeGreaterThan(0);
		expect(said[0]!.detail).toContain(
			"IdentityAgent のエージェントにもつながず",
		);
	});

	it("never reaches an Agent's socket, with the grant or without: its ssh reads ssh_config itself", async () => {
		const { fake, chosen } = withAgents();
		const path = socketOf(fake);
		expect(await listing(path)).toEqual(["launch key"]);
		fake.grants = [];
		expect(await listing(path)).toHaveLength(1);
		expect(chosen.requests).toEqual([]);
	});

	it("is the variable DevHub started with when written $NAME, and no agent when written none", async () => {
		const { fake, host, launch, chosen } = withAgents();
		fake.variables = { OP_AGENT: fake.agentSocket! };
		for (const written of ["$OP_AGENT", "${OP_AGENT}"]) {
			const path = fake.ssh.connection(
				"build",
				["build.example.com"],
				undefined,
				written,
			).environment["SSH_AUTH_SOCK"]!;
			const bound = await session(path);
			expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
			expect((await bound.list()).map((one) => one.comment)).toEqual([
				"1password key",
			]);
			bound.close();
		}
		expect(chosen.requests.length).toBeGreaterThan(0);
		// `none` with a key held: DevHub's key alone, no agent of the person's.
		fake.keys = [{ key: "devhub://ssh/deploy" }];
		const before = launch.requests.length;
		const path = fake.ssh.connection(
			"build",
			["build.example.com"],
			undefined,
			"none",
		).environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toHaveLength(1);
		bound.close();
		expect(launch.requests).toHaveLength(before);
	});

	it("says, in the log, when its socket does not answer, and the connection goes on without it", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		fake.agentSocket = join(fake.directory, "nobody.sock");
		const path = fake.ssh.connection(
			"build",
			["build.example.com"],
			undefined,
			fake.agentSocket,
		).environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		const failed = fake.audit
			.history()
			.entries.filter((line) => line.outcome === "failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]!.target).toBe("マスター自身の ssh-agent");
		expect(failed[0]!.url).toBe("build");
		expect(failed[0]!.detail).toContain(
			`IdentityAgent の ${join(fake.directory, "nobody.sock")} につながりませんでした`,
		);
		expect(failed[0]!.detail).toContain("1Password");
	});

	it("refuses one of DevHub's own sockets, which would ask itself", async () => {
		const host = hostKey();
		const fake = setup({ knownHosts: knownLine("build.example.com", host) });
		const own = socketOf(fake);
		fake.agentSocket = own;
		const path = fake.ssh.connection(
			"build",
			["build.example.com"],
			undefined,
			fake.agentSocket,
		).environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect(await bound.list()).toEqual([]);
		bound.close();
		expect(
			fake.audit
				.history()
				.entries.some(
					(line) =>
						line.outcome === "refused" &&
						line.detail?.includes("DevHub 自身のエージェントのソケット"),
				),
		).toBe(true);
	});

	it("passes nothing through when SSH_AUTH_SOCK itself is one of DevHub's own sockets", async () => {
		const fake = setup();
		const path = socketOf(fake);
		fake.upstream = path;
		const one = await session(path);
		expect(await one.list()).toEqual([]);
		one.close();
		expect(fake.peerRoots).toHaveLength(1);
	});

	it("takes a ~/ path against the home directory", async () => {
		const home = makeTempDir("devhub-ssh-home-");
		const host = hostKey();
		const fake = setup({
			home,
			knownHosts: knownLine("build.example.com", host),
		});
		const chosen = personAgent(join(home, "agent.sock"), "home key");
		fake.agentSocket = "~/agent.sock";
		const path = fake.ssh.connection(
			"build",
			["build.example.com"],
			undefined,
			fake.agentSocket,
		).environment["SSH_AUTH_SOCK"]!;
		const bound = await session(path);
		expect((await bound.bind(host, Buffer.from("s")))[0]).toBe(6);
		expect((await bound.list()).map((one) => one.comment)).toEqual([
			"home key",
		]);
		bound.close();
		expect(chosen.requests.length).toBeGreaterThan(0);
	});
});
