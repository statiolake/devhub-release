/**
 * `folder-trust.json`, beside `state.json`: what the person trusted
 * (`trust/folderTrust.ts`), read and written. The shapes in it are known here
 * alone; what is handed on is the grants themselves.
 *
 * What a server was trusted as is stored as far as it may be shown (`masked`),
 * and read so again: a value written when less counted as a secret is masked as
 * the file is read, and the file written back without it.
 *
 * Version 3 keyed a server by how much of its values was shown; its servers are
 * keyed anew by the same values, and nobody is asked about one again. What
 * becomes of the earlier versions' grants is `docs/agent-gui.md`'s ("Grants in
 * an older form of the file").
 */

import { momentIn } from "../../model/clockTime.js";
import { sameJson } from "../../model/jsonValue.js";
import { isRecord } from "../../model/record.js";
import { namesOfMachine, isMachineId } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import { randomBytes } from "node:crypto";
import type {
	HiddenValue,
	McpFile,
	McpIdentity,
	McpPackage,
	McpResolution,
	ProjectMcpServer,
} from "../../model/mcpIdentity.js";
import {
	type TrustGrant,
	type TrustUnit,
	canBeParent,
	serverId,
	unitKey,
} from "../../model/trust.js";
import { trustUnit } from "../../ipc/trust.js";
import {
	either,
	exactly,
	flag,
	kindsOf,
	listOf,
	oneOf,
	optional,
	record,
	recordOf,
	text,
} from "../../ipc/takes.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import { identityKey, masked } from "../trust/mcpIdentity.js";
import type { FileSaid } from "./fileSaid.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	readJsonFile,
	refuseNewer,
	readInPart,
} from "./jsonFile.js";
import { machineWhere } from "../../model/machineName.js";
import { isAbsolutePath } from "../../model/pathNames.js";
import { jsonFileText } from "../../model/jsonFileText.js";

const VERSION = 4;

export interface TrustRemembered {
	readonly grants: readonly TrustGrant[];
	/** What hidden values are hashed with: this file's own, never leaving it. */
	readonly salt: string;
}

function nothingRemembered(): TrustRemembered {
	return { grants: [], salt: randomBytes(32).toString("hex") };
}

export interface FolderTrustRead {
	readonly remembered: TrustRemembered;
	readonly refused: FileSaid | undefined;
	/** What an earlier version remembered and this one does not, a line each for the log. */
	readonly dropped: readonly string[];
}

export function readFolderTrust(path: string): FolderTrustRead {
	const read = readJsonFile(path, decode, "どのフォルダももう一度確認します");
	const { value, refused } = read;
	const remembered = value ?? nothingRemembered();
	if (value?.rewrite === true || readInPart(read))
		writeFolderTrust(path, remembered);
	return {
		remembered,
		refused,
		dropped: (value?.dropped ?? []).map((line) => `${path}: ${line}`),
	};
}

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
							key: grant.key,
							server: grant.server,
							grantedAt: grant.grantedAt,
						},
					]
				: [],
		),
	};
	writeFileAtomic(path, jsonFileText(body));
}

const hiddenValue = recordOf<HiddenValue>({
	hidden: oneOf(true),
	hash: text,
	shown: optional(text),
});

const maybeHidden = either("text or a hidden value", text, hiddenValue);

const mcpFile = kindsOf<McpFile, "kind">("kind", {
	hashed: { path: text, sha256: text },
	unresolved: { path: text, reason: text },
});

const namedValues = listOf(record({ name: text, value: maybeHidden }));

const further = {
	also: optional(namedValues),
	files: optional(listOf(mcpFile)),
};

/**
 * One server as the file holds it: every field its identity has is read, or it
 * does not compile. One with a field that is not its kind's, another kind's
 * among them, is not read at all: it could run or connect to other than what
 * the person is shown it was trusted as.
 */
const projectServer = recordOf<ProjectMcpServer>({
	name: text,
	file: text,
	identity: kindsOf<McpIdentity, "transport">(
		"transport",
		{
			stdio: {
				command: maybeHidden,
				args: listOf(maybeHidden),
				cwd: optional(maybeHidden),
				env: namedValues,
				package: optional(
					recordOf<McpPackage>({
						launcher: text,
						ecosystem: oneOf("npm", "pypi", "docker"),
						spec: text,
						name: text,
						pinned: flag,
						resolved: kindsOf<McpResolution, "kind">("kind", {
							resolved: { version: text, digest: text, from: text },
							unresolved: { reason: text },
						}),
					}),
				),
				binary: optional(mcpFile),
				...further,
			},
			http: {
				url: maybeHidden,
				headers: listOf(record({ name: text, value: hiddenValue })),
				...further,
			},
		},
		exactly,
	),
});

interface Decoded extends TrustRemembered {
	readonly dropped: readonly string[];
	/** Whether the file is to be written back as it now reads: an earlier version, or anything dropped. */
	readonly rewrite: boolean;
}

const droppedApprovals = (
	configs: readonly unknown[],
	leaveOut: LeaveOut,
): string[] =>
	eachRead(
		configs.entries(),
		leaveOut,
		([index]) => `${String(index + 1)} 番目の設定の承認`,
		([, entry]) => droppedApproval(entry),
	);

const unitGrants = (
	units: readonly unknown[],
	leaveOut: LeaveOut,
): TrustGrant[] =>
	eachRead(
		units.entries(),
		leaveOut,
		([index]) => `${String(index + 1)} 番目のフォルダかリポジトリの信頼`,
		([, entry]) => unitGrant(entry),
	);

function decode(value: unknown, leaveOut: LeaveOut): Decoded {
	if (!isRecord(value)) throw new JsonShapeRefused("it is not an object");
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
		const dropped = [...kept.dropped, ...droppedApprovals(configs, leaveOut)];
		return {
			...nothingRemembered(),
			grants: unitGrants(kept.units, leaveOut),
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
		...droppedApprovals((legacyConfigs ?? []) as unknown[], leaveOut),
	];
	const read = eachRead(
		(servers as unknown[]).entries(),
		leaveOut,
		([index]) => `${String(index + 1)} 番目の MCP サーバーの信頼`,
		([index, entry]) => serverGrant(entry, index, salt, version === 3),
	);
	return {
		grants: [
			...unitGrants(kept.units, leaveOut),
			...read.map(({ grant }) => grant),
		],
		salt,
		dropped,
		rewrite:
			version !== VERSION ||
			dropped.length > 0 ||
			legacyConfigs !== undefined ||
			read.some(({ rewrite }) => rewrite),
	};
}

function version1Grants(body: Record<string, unknown>): string[] {
	const folders = body["folders"];
	if (!isRecord(folders)) {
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
			!isAbsolutePath(path) ||
			!isRecord(value) ||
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
			isRecord(unit) &&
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

function droppedApproval(entry: unknown): string {
	const grant = entry as Record<string, unknown> | null;
	if (
		!isRecord(grant) ||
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
	if (isString(value) && momentIn(value) !== undefined) return value;
	throw new JsonShapeRefused(`${JSON.stringify(value)} is not a time`);
}

const noGrant = (entry: unknown) =>
	new JsonShapeRefused(`${JSON.stringify(entry)} is not a trust grant`);

function unitGrant(entry: unknown): TrustGrant {
	const grant = entry as Record<string, unknown> | null;
	let unit: TrustUnit;
	try {
		unit = trustUnit(grant?.["unit"], "the unit");
	} catch {
		throw noGrant(entry);
	}
	// A parent holds what is under a folder, never a whole machine.
	if (unit.kind === "parent" && !canBeParent(unit.path)) throw noGrant(entry);
	const told = grant?.["told"];
	if (told !== undefined && !(Array.isArray(told) && told.every(isString)))
		throw noGrant(entry);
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
): { readonly grant: TrustGrant; readonly rewrite: boolean } {
	const grant = entry as Record<string, unknown> | null;
	// Which it is, never what it says: it may hold a value nobody masked.
	const refused = () =>
		new JsonShapeRefused(
			`the entry ${String(index + 1)} of its servers is not an MCP server grant`,
		);
	if (
		!isRecord(grant) ||
		!isMachineId(grant["machine"]) ||
		!isString(grant["key"])
	)
		throw refused();
	let server: ProjectMcpServer;
	try {
		server = projectServer(grant["server"], "the server");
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
			key,
			server: { ...server, identity },
			grantedAt: grantedAtOf(grant["grantedAt"]),
		},
		rewrite: !sameJson(identity, server.identity),
	};
}
