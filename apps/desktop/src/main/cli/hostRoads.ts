/**
 * The roads requests come to DevHub by: this machine's own control socket
 * (`controlSocketPath`), and one more socket here for each ssh host, to which
 * that host's `devhub` is forwarded and nothing else is.
 *
 * Which machine a request is from is the road it came by, and never a word of
 * the request (`docs/decisions/secrets.md`, record 23): a host says only what
 * is about itself. A container has no `devhub`, so no road.
 */

import { sha256Hex } from "../../model/sha256.js";
import type { MachineId } from "../../model/machineId.js";
import { join } from "node:path";
import { chooseSocketDirectory } from "../runtime/socketDirectory.js";
import {
	startControlServer,
	type ControlHandlers,
	type ControlServer,
} from "./controlServer.js";
import type { DevhubStart } from "./devhubStart.js";
import { isThisMachine } from "../../model/machineId.js";

/** How much of its machine's hash names a socket. */
const HASH_LENGTH = 12;
const socketNamed = (hash: string): string => `${hash}.sock`;

/** The name of `machine`'s socket: short, and the same in every run. */
function roadName(machine: MachineId): string {
	return socketNamed(sha256Hex(machine, HASH_LENGTH));
}

export interface HostRoadsPorts {
	/** This profile's user-data directory. */
	readonly userDataPath: string;
	readonly home: string;
	readonly start: DevhubStart<ControlHandlers>;
}

/** The sockets of the ssh hosts, each open from when its host is first asked for. */
export class HostRoads {
	readonly #ports: HostRoadsPorts;
	readonly #open = new Map<MachineId, Promise<ControlServer>>();
	#closed = false;

	constructor(ports: HostRoadsPorts) {
		this.#ports = ports;
	}

	/** The path here of the socket `machine`'s requests come to, listening. */
	async socketOf(machine: MachineId): Promise<string> {
		if (isThisMachine(machine))
			throw new Error("this machine's own requests come to the control socket");
		if (this.#closed) throw new Error("DevHub is quitting");
		const standing = this.#open.get(machine);
		if (standing !== undefined) return (await standing).socketPath;
		const opened = this.#listen(machine);
		this.#open.set(machine, opened);
		try {
			return (await opened).socketPath;
		} catch (error) {
			// Asked for again, it is tried again.
			this.#open.delete(machine);
			throw error;
		}
	}

	/** Nothing more is taken from any host. */
	async close(): Promise<void> {
		this.#closed = true;
		const servers = await Promise.allSettled(this.#open.values());
		for (const server of servers)
			if (server.status === "fulfilled") void server.value.close();
	}

	async #listen(machine: MachineId): Promise<ControlServer> {
		const { directory, refusal } = chooseSocketDirectory({
			userDataDirectory: this.#ports.userDataPath,
			home: this.#ports.home,
			folder: "hosts",
			longest: socketNamed("0".repeat(HASH_LENGTH)),
			use: { message: "host control", shown: "ホストの devhub が使う" },
		});
		if (refusal !== undefined) throw refusal;
		return startControlServer(
			join(directory, roadName(machine)),
			this.#ports.start,
			machine,
		);
	}
}
