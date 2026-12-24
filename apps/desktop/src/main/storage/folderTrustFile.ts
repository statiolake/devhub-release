/**
 * `folder-trust.json`, beside `state.json`: what the person trusted
 * (`trust/folderTrust.ts`), read and written. The shapes in it are known here
 * alone; what is handed on is the grants themselves.
 *
 * What a server was trusted as is stored as far as it may be shown
 * (`masked`), and read so again: a value written when less counted as a secret
 * is masked as the file is read, and the file written back without it.
 *
 * It is version 4. Version 3 keyed a server by how much of its values was
 * shown; its servers are keyed anew by the same values, and nobody is asked
 * about one again. What the earlier versions remembered is not honored any
 * more: a version-1 folder grant (a folder `granted-before`, settled or not), a
 * version-2 approval of a folder's whole MCP and hook configuration, and one
 * still kept unexpanded in a version-3 file (`legacyConfigs`), are dropped as
 * the file is read, each with a line naming its folder (`dropped`), and the
 * file is written back without them: that folder is asked about again at its
 * next open, the safe direction.
 */

import { namesOfMachine } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { randomBytes } from "node:crypto";
import {
	canBeParent,
	type MachineGrantWire,
	mcpServer,
	type McpServerWire,
	trustUnit,
	type TrustUnitWire,
} from "../../ipc/trust.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { identityKey, masked } from "../trust/mcpIdentity.js";
import type { FileSaid } from "./fileSaid.js";
import { JsonShapeRefused, readJsonFile, refuseNewer } from "./jsonFile.js";
import { isMachineId } from "../../model/machineId.js";
import { machineWhere } from "../../model/machineName.js";

const VERSION = 4;

/** What the file holds. */
export interface TrustRemembered {
	readonly grants: readonly MachineGrantWire[];
	/** What hidden values are hashed with: this file's own, never leaving it. */
	readonly salt: string;
}

/**
 * What a unit is remembered by. Its path is the real one, as the machine told
 * it (`folderIdentity.ts`), and is compared as it is: settled as text
 * (`folderKey`), a path nobody was asked about could be found trusted.
 */
export function unitKey(unit: TrustUnitWire): string {
	switch (unit.kind) {
		case "repository":
			return `repository\0${unit.machine}\0${unit.commonDir}`;
		case "folder":
			return `folder\0${unit.machine}\0${unit.path}`;
		case "parent":
			return `parent\0${unit.machine}\0${unit.path}`;
	}
}

/** What a server is remembered by: `key` is its identity's (`mcpIdentity.ts`). */
export function serverId(machine: MachineId, key: string): string {
	return `server\0${machine}\0${key}`;
}

function nothingRemembered(): TrustRemembered {
	return { grants: [], salt: randomBytes(32).toString("hex") };
}

/**
 * What is remembered at `path`, nothing when there is no file yet. What an
 * earlier version remembered is dropped, one line each in `dropped` for the
 * caller to log, and the file is written back at once. A file that
 * does not read is moved aside to `<path>.corrupt`, a newer DevHub's left as it
 * is and nothing remembered over it, and everything is asked
 * again; `refused` says so, for the caller to tell the person.
 */
export function readFolderTrust(path: string): {
	readonly remembered: TrustRemembered;
	readonly refused: FileSaid | undefined;
	readonly dropped: readonly string[];
} {
	const { value, refused } = readJsonFile(
		path,
		decode,
		"どのフォルダももう一度確認します",
	);
	const remembered = value ?? nothingRemembered();
	if (value?.rewrite === true) writeFolderTrust(path, remembered);
	return {
		remembered,
		refused,
		dropped: (value?.dropped ?? []).map((line) => `${path}: ${line}`),
	};
}

/** On disk before it returns: a trust taken back must not come back. */
export function writeFolderTrust(
	path: string,
	{ grants, salt }: TrustRemembered,
): void {
	const body = {
		version: VERSION,
		salt,
		units: grants.flatMap((grant) =>
			grant.kind === "unit"
				? [
						{
							unit: grant.unit,
							...(grant.told === undefined ? {} : { told: grant.told }),
							grantedAt: grant.grantedAt,
						},
					]
				: [],
		),
		servers: grants.flatMap((grant) =>
			grant.kind === "mcp-server"
				? [
						{
							machine: grant.machine,
							key: grant.id.slice(serverId(grant.machine, "").length),
							server: grant.server,
							grantedAt: grant.grantedAt,
						},
					]
				: [],
		),
	};
	writeFileAtomic(path, `${JSON.stringify(body, null, 2)}\n`);
}

interface Decoded extends TrustRemembered {
	/** A line for each grant of an earlier version that is dropped. */
	readonly dropped: readonly string[];
	/** Whether the file is to be written back as it now reads: an earlier version, or anything dropped. */
	readonly rewrite: boolean;
}

function decode(value: unknown): Decoded {
	if (typeof value !== "object" || value === null)
		throw new JsonShapeRefused("it is not an object");
	refuseNewer(value, VERSION);
	const body = value as Record<string, unknown>;
	if (body["version"] === 1) {
		const dropped = version1Grants(body);
		return { ...nothingRemembered(), dropped, rewrite: true };
	}
	if (body["version"] === 2) {
		const { units, configs } = body;
		if (!Array.isArray(units) || !Array.isArray(configs)) {
			throw new JsonShapeRefused("it has no units and configs lists");
		}
		const kept = withoutGrantedBefore(units);
		const dropped = [...kept.dropped, ...configs.map(droppedApproval)];
		return {
			...nothingRemembered(),
			grants: kept.units.map(unitGrant),
			dropped,
			rewrite: true,
		};
	}
	const { version } = body;
	if (version !== 3 && version !== VERSION) {
		throw new JsonShapeRefused(
			`it is not a version 1, 2, 3 or ${String(VERSION)} folder-trust file`,
		);
	}
	const { units, servers, legacyConfigs, salt } = body;
	if (
		!Array.isArray(units) ||
		!Array.isArray(servers) ||
		!(legacyConfigs === undefined || Array.isArray(legacyConfigs)) ||
		typeof salt !== "string" ||
		salt.length < 32
	) {
		throw new JsonShapeRefused("it has no salt, or no units and servers lists");
	}
	const kept = withoutGrantedBefore(units);
	const dropped = [
		...kept.dropped,
		...((legacyConfigs ?? []) as unknown[]).map(droppedApproval),
	];
	const read = (servers as unknown[]).map((entry, index) =>
		serverGrant(entry, index, salt, version === 3),
	);
	return {
		grants: [...kept.units.map(unitGrant), ...read.map(({ grant }) => grant)],
		salt,
		dropped,
		rewrite:
			version !== VERSION ||
			dropped.length > 0 ||
			legacyConfigs !== undefined ||
			read.some(({ rewrite }) => rewrite),
	};
}

/** A version-1 file's grants, each one a line: none of them is kept. */
function version1Grants(body: Record<string, unknown>): string[] {
	const folders = body["folders"];
	if (typeof folders !== "object" || folders === null) {
		throw new JsonShapeRefused("it is a version 1 file with no folders");
	}
	const dropped: string[] = [];
	for (const [key, value] of Object.entries(folders)) {
		const split = key.indexOf("\0");
		const machine = key.slice(0, split);
		const path = key.slice(split + 1);
		const config = (value as { config?: unknown } | null)?.config;
		if (
			split <= 0 ||
			!isMachineId(machine) ||
			!path.startsWith("/") ||
			typeof value !== "object" ||
			value === null ||
			!(config === undefined || typeof config === "string")
		) {
			throw new JsonShapeRefused(
				`the version 1 entry ${JSON.stringify(key)} is not a record`,
			);
		}
		dropped.push(droppedFolderLine(machine, path));
		if (config !== undefined) dropped.push(droppedApprovalLine(machine, path));
	}
	return dropped;
}

function droppedFolderLine(machine: MachineId, path: string): string {
	return `dropped the trust of the folder ${path}${machineWhere(namesOfMachine(machine))}, granted before trust followed repositories (version 1); it is asked about again at its next open.`;
}

function droppedApprovalLine(machine: MachineId, folder: string): string {
	return `dropped the approval of the whole MCP and hook configuration of ${folder}${machineWhere(namesOfMachine(machine))}, made before servers were trusted one by one (version 2); its servers are asked about again at the next Agent start there.`;
}

/** The units of an earlier file but its version-1 folder grants, each of which is a line. */
function withoutGrantedBefore(entries: readonly unknown[]): {
	readonly units: readonly unknown[];
	readonly dropped: readonly string[];
} {
	const units: unknown[] = [];
	const dropped: string[] = [];
	for (const entry of entries) {
		const unit = (entry as { unit?: Record<string, unknown> } | null)?.unit;
		if (
			typeof unit === "object" &&
			unit !== null &&
			unit["kind"] === "folder" &&
			unit["reason"] === "granted-before" &&
			isMachineId(unit["machine"]) &&
			isString(unit["path"])
		) {
			dropped.push(droppedFolderLine(unit["machine"], unit["path"]));
		} else {
			units.push(entry);
		}
	}
	return { units, dropped };
}

/** A version-2 configuration approval, as the line saying it is dropped. */
function droppedApproval(entry: unknown): string {
	const grant = entry as Record<string, unknown> | null;
	if (
		typeof grant !== "object" ||
		grant === null ||
		!isMachineId(grant["machine"]) ||
		!isString(grant["folder"])
	) {
		throw new JsonShapeRefused(
			`${JSON.stringify(entry)} is not a configuration approval`,
		);
	}
	return droppedApprovalLine(grant["machine"], grant["folder"]);
}

function isString(value: unknown): value is string {
	return typeof value === "string";
}

function grantedAtOf(value: unknown): string | null {
	if (value === null) return null;
	if (isString(value) && !Number.isNaN(Date.parse(value))) return value;
	throw new JsonShapeRefused(`${JSON.stringify(value)} is not a time`);
}

function unitGrant(entry: unknown): MachineGrantWire {
	const grant = entry as Record<string, unknown> | null;
	let unit: TrustUnitWire;
	try {
		unit = trustUnit(grant?.["unit"], "the unit");
	} catch {
		throw new JsonShapeRefused(`${JSON.stringify(entry)} is not a trust grant`);
	}
	// A parent holds what is under a folder, never a whole machine.
	if (unit.kind === "parent" && !canBeParent(unit.path))
		throw new JsonShapeRefused(`${JSON.stringify(entry)} is not a trust grant`);
	const told = grant?.["told"];
	if (told !== undefined && !(Array.isArray(told) && told.every(isString)))
		throw new JsonShapeRefused(`${JSON.stringify(entry)} is not a trust grant`);
	return {
		kind: "unit",
		id: unitKey(unit),
		unit,
		...(told === undefined ? {} : { told }),
		grantedAt: grantedAtOf(grant?.["grantedAt"]),
	};
}

/** One server's grant, its values masked; `rewrite`: they were not. `keyedAnew`: the key it has is version 3's. */
function serverGrant(
	entry: unknown,
	index: number,
	salt: string,
	keyedAnew: boolean,
): { readonly grant: MachineGrantWire; readonly rewrite: boolean } {
	const grant = entry as Record<string, unknown> | null;
	// Which it is, never what it says: it may hold a value nobody masked.
	const refused = () =>
		new JsonShapeRefused(
			`the entry ${String(index + 1)} of its servers is not an MCP server grant`,
		);
	if (
		typeof grant !== "object" ||
		grant === null ||
		!isMachineId(grant["machine"]) ||
		!isString(grant["key"])
	)
		throw refused();
	let server: McpServerWire;
	try {
		server = mcpServer(grant["server"], "the server");
	} catch {
		throw refused();
	}
	const machine = grant["machine"];
	const key = keyedAnew
		? identityKey(machine, server.identity, salt)
		: grant["key"];
	const identity = masked(server.identity, salt);
	return {
		grant: {
			kind: "mcp-server",
			id: serverId(machine, key),
			machine,
			server: { ...server, identity },
			grantedAt: grantedAtOf(grant["grantedAt"]),
		},
		rewrite: JSON.stringify(identity) !== JSON.stringify(server.identity),
	};
}
