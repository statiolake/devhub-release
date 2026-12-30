/**
 * An `SshRuntime` against an ssh that is not one: `fakeSsh.fixture.ts`'s
 * script, which runs the command here.
 */

import { type SshProgram, SshRuntime, type SshRuntimeOptions } from "./ssh.js";
import {
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
	fakeSshFolder,
} from "./fakeSsh.fixture.js";
import { noDelivery } from "./toolDelivery.testKit.js";
import { join } from "node:path";
import { chmod, writeFile } from "node:fs/promises";
import { beforeAll } from "vitest";
import { anExec } from "./runtime.testKit.js";
import { makeSocketDir } from "../../model/temp.testKit.js";

/** What DevHub's builds name the one directory in a tool's tarball. */
export function topLevelOf(tool: "tmux" | "bash", platform: string): string {
	return `devhub-${tool}-${platform}`;
}

/** In the words OpenSSH refuses in. */
export const REFUSING_SSH = (stderr: string) => `#!/bin/sh
${FAKE_SSH_VERSION_LINE}
echo ${JSON.stringify(stderr)} >&2
exit 255
`;

export let bin: string;

/**
 * Short: a control socket put deep would test the limit rather than the
 * runtime.
 */
export let sockets: string;

export let control: string;

/**
 * What the fake ssh inherits. The login shell is pinned: the far machine is
 * this one, and the runtime reads the login environment there, so the suite
 * would otherwise source the `.zshrc` of whoever runs it. `/bin/sh` is on every
 * machine a test runs on, and its `-lc` is what the runtime has to work with.
 */
export const FAKE_ENVIRONMENT: Readonly<Record<string, string | undefined>> = {
	...process.env,
	SHELL: "/bin/sh",
};

export const fakeSsh = (path: string): SshProgram => ({
	path,
	version: FAKE_SSH_VERSION,
});

export function fakeRuntime(
	given: Partial<SshRuntimeOptions> = {},
): SshRuntime {
	return new SshRuntime({
		host: "build-box.example.com",
		controlDirectory: given.controlDirectory ?? control,
		// `bin` is there where `withFakeSsh` made it: not for one with its own.
		ssh: given.ssh ?? fakeSsh(join(bin, "ssh")),
		localEnvironment: FAKE_ENVIRONMENT,
		tmux: noDelivery("tmux"),
		...given,
	});
}

export async function refusing(stderr: string): Promise<SshRuntime> {
	const name = `ssh-refuse-${String(Math.random()).slice(2)}`;
	await writeFile(join(bin, name), REFUSING_SSH(stderr), { mode: 0o700 });
	await chmod(join(bin, name), 0o700);
	return fakeRuntime({ ssh: fakeSsh(join(bin, name)) });
}

export function run(runtime: SshRuntime, argv: readonly string[]) {
	return runtime.exec(anExec(argv));
}

export function withFakeSsh(): void {
	beforeAll(async () => {
		bin = fakeSshFolder();
		sockets = makeSocketDir();
		control = join(sockets, "c");
	});
}
