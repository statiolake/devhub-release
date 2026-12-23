/**
 * An `SshRuntime` against an ssh that is not one: `fakeSsh.fixture.ts`'s
 * script, which runs the command here. For the tests of the runtime and of the
 * parts it is made of.
 */

import { deliveredDirectory } from "./machineHome.js";
import {
	FAKE_SSH,
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
} from "./fakeSsh.fixture.js";
import type { ToolDelivery } from "./toolDelivery.js";
import { SshRuntime } from "./ssh.js";
import { join } from "node:path";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { afterAll, beforeAll } from "vitest";
import { tmpdir } from "node:os";
import { makeSocketDir } from "../../model/scratch.testKit.js";

/** The one directory a bundled tool's tarball holds: DevHub's builds name it
 * after the tool and the platform. */
export function topLevelOf(tool: "tmux" | "bash", platform: string): string {
	return `devhub-${tool}-${platform}`;
}

/** An `ssh` that only ever refuses, in the words OpenSSH refuses in. */
export const REFUSING_SSH = (stderr: string) => `#!/bin/sh
${FAKE_SSH_VERSION_LINE}
echo ${JSON.stringify(stderr)} >&2
exit 255
`;

export let bin: string;

/**
 * A socket directory: a test that put the control socket anywhere deep would
 * be testing the limit rather than the runtime. The limit is the same reason
 * `chooseControlDirectory` has a fallback at all.
 */
export let sockets: string;

export let control: string;

/**
 * The environment the fake ssh inherits, with the login shell pinned.
 *
 * The runtime reads `$SHELL` on the far machine and runs `$SHELL -lc env` in
 * it, and the far machine here is this one — so without this the suite would
 * source whoever is running it's own `.zshrc`, which is neither reproducible
 * nor theirs to spend. `/bin/sh` is on every machine a test runs on and its
 * `-lc` is the path the runtime actually has to work with.
 */
export const FAKE_ENVIRONMENT: Readonly<Record<string, string | undefined>> = {
	...process.env,
	SHELL: "/bin/sh",
};

/**
 * The tmux every runtime here is told about, and none of these ask for.
 *
 * `runtimeFor` always passes one, so a runtime in a test has one too — the
 * suite that leaves it out is the one below that is about leaving it out. The
 * tarball refuses because nothing in these cases installs a tmux, and a test
 * that started to should say so rather than quietly build one.
 */
export const FAKE_TMUX: ToolDelivery = {
	tool: "tmux",
	version: "3.7c",
	directory: deliveredDirectory("tmux"),
	tarball: () => Promise.reject(new Error("no tmux is installed in this test")),
};

export function fakeRuntime(): SshRuntime {
	return new SshRuntime({
		host: "build-box.example.com",
		controlDirectory: control,
		sshPath: join(bin, "ssh"),
		sshVersion: FAKE_SSH_VERSION,
		localEnvironment: FAKE_ENVIRONMENT,
		tmux: FAKE_TMUX,
	});
}

export async function refusing(stderr: string): Promise<SshRuntime> {
	const name = `ssh-refuse-${String(Math.random()).slice(2)}`;
	await writeFile(join(bin, name), REFUSING_SSH(stderr), { mode: 0o700 });
	await chmod(join(bin, name), 0o700);
	return new SshRuntime({
		host: "build-box.example.com",
		controlDirectory: control,
		sshPath: join(bin, name),
		sshVersion: FAKE_SSH_VERSION,
		localEnvironment: FAKE_ENVIRONMENT,
		tmux: FAKE_TMUX,
	});
}

export function run(runtime: SshRuntime, argv: readonly string[]) {
	return runtime.exec({
		argv,
		deadline: OperationDeadline.in(10_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 4096,
			stderrBytes: 4096,
			overflow: { kind: "truncate" },
		},
	});
}

/** The fake ssh and the directories it needs, for the file that calls this. */
export function withFakeSsh(): void {
	beforeAll(async () => {
		bin = await mkdtemp(join(tmpdir(), "devhub-fake-ssh-"));
		sockets = makeSocketDir("ssh");
		control = join(sockets, "c");
		await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
		await chmod(join(bin, "ssh"), 0o700);
	});
	afterAll(async () => {
		await rm(bin, { recursive: true, force: true });
		await rm(sockets, { recursive: true, force: true });
	});
}
