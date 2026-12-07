/**
 * The extension hosts for real, shared by the tests that run them
 * (`hosts.real.test.ts`, the `parts.real.test.ts`): the host program
 * bundled, a fake `ssh` that runs its command here with its own home, the
 * test's Node delivered as a host's, and mesh ports of Node's.
 */

import { execFileSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel, type MessagePort } from "node:worker_threads";
import { makeSocketDir } from "../../model/testScratch.js";
import { SshRuntime } from "../runtime/ssh.js";
import { electronShaped } from "../runtime/testPorts.js";
import type { ToolDelivery } from "../runtime/toolDelivery.js";
import { readHostScript, type HostScript } from "./delivery.js";
import type { MeshChannel } from "./hosts.js";
import {
	FAKE_SSH_VERSION,
	FAKE_SSH_VERSION_LINE,
} from "../runtime/fakeSsh.fixture.js";

/** `ssh [-o …] [-O check|exit] host -- <command>`, the command run here (as `ssh.test.ts`'s). */
const FAKE_SSH = `#!/bin/sh
${FAKE_SSH_VERSION_LINE}
control=''
operation=''
host=''
while [ $# -gt 0 ]; do
  case "$1" in
    -o) case "$2" in ControlPath=*) control="\${2#ControlPath=}"; control="\${control#\\"}"; control="\${control%\\"}";; esac; shift 2;;
    -O) operation="$2"; shift 2;;
    -tt|-T|-q) shift;;
    --) shift; break;;
    *) host="$1"; shift;;
  esac
done
marker="\${control%/*}/fake-master"
case "$operation" in
  check) [ -f "$marker" ] || { echo 'No ControlPath specified' >&2; exit 255; }
         echo "Master running (pid=4242)"; exit 0;;
  exit)  rm -f "$marker"; echo 'Exit request sent.'; exit 0;;
esac
[ -n "$host" ] || { echo 'fake ssh: no host' >&2; exit 255; }
mkdir -p "\${control%/*}" && : > "$marker"
exec /bin/sh -c "$1"
`;

const FAKE_TMUX: ToolDelivery = {
	tool: "tmux",
	version: "3.7c",
	directory: ".devhub-server/tmux",
	tarball: () => Promise.reject(new Error("no tmux is installed in this test")),
};

export interface RealHosts {
	readonly script: HostScript;
	/** The fake ssh's home: where a host's deliveries land. */
	readonly remoteHome: string;
	/** An SSH runtime on `build-box.example.com`, run here by the fake ssh. */
	sshRuntime(): SshRuntime;
	channel(): MeshChannel;
	/** Every port `channel` made, closed. */
	closePorts(): void;
	dispose(): Promise<void>;
}

export async function realHosts(): Promise<RealHosts> {
	const bin = await mkdtemp(join(tmpdir(), "devhub-hosts-fake-ssh-"));
	const sockets = makeSocketDir("xhost");
	const remoteHome = await mkdtemp(join(tmpdir(), "devhub-hosts-home-"));
	const workshop = await mkdtemp(join(tmpdir(), "devhub-hosts-build-"));
	await writeFile(join(bin, "ssh"), FAKE_SSH, { mode: 0o700 });
	await chmod(join(bin, "ssh"), 0o700);
	const { buildExtensionHost } = (await import(
		// @ts-expect-error: a script, with no types.
		"../../../scripts/build-extension-host.mjs"
	)) as { buildExtensionHost: (outDir: string) => Promise<string> };
	await buildExtensionHost(join(workshop, "extension-host"));
	const script = await readHostScript(join(workshop, "extension-host"));

	/**
	 * The delivered Node, as a host is given it: a tarball with `bin/node`,
	 * here the Node this test runs on (Electron's as Node, or a plain one).
	 */
	const node: ToolDelivery = {
		tool: "node",
		version: "test",
		directory: ".devhub-server/node",
		tarball: async () => {
			const top = join(workshop, "node-test");
			await mkdir(join(top, "bin"), { recursive: true });
			await writeFile(
				join(top, "bin", "node"),
				`#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' "$@"\n`,
				{ mode: 0o755 },
			);
			const archive = join(workshop, "node-test.tar.gz");
			execFileSync("tar", ["czf", archive, "-C", workshop, "node-test"]);
			return {
				bytes: new Uint8Array(await readFile(archive)),
				topLevelDirectory: "node-test",
				verifiedSha256: "0".repeat(64),
			};
		},
	};

	const opened: MessagePort[] = [];
	return {
		script,
		remoteHome,
		sshRuntime: () =>
			new SshRuntime({
				host: "build-box.example.com",
				controlDirectory: join(sockets, "c"),
				sshPath: join(bin, "ssh"),
				sshVersion: FAKE_SSH_VERSION,
				localEnvironment: {
					...process.env,
					SHELL: "/bin/sh",
					HOME: remoteHome,
				},
				tmux: FAKE_TMUX,
				node,
			}),
		channel: () => {
			const { port1, port2 } = new MessageChannel();
			opened.push(port1, port2);
			return { port1: electronShaped(port1), port2: electronShaped(port2) };
		},
		closePorts: () => {
			for (const port of opened.splice(0)) port.close();
		},
		dispose: async () => {
			await rm(bin, { recursive: true, force: true });
			await rm(sockets, { recursive: true, force: true });
			await rm(remoteHome, { recursive: true, force: true });
			await rm(workshop, { recursive: true, force: true });
		},
	};
}
