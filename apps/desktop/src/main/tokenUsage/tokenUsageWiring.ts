/**
 * The token usage service as the app runs it: which folders it reads, who ran
 * each session, and where its index is kept.
 *
 * - **Folders**: for every machine DevHub has a Workspace on (this Mac
 *   always), each Claude and Codex profile's folder there — its
 *   `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, the profile's own before the
 *   machine's, else `~/.claude`, `~/.codex` — each once.
 * - **Who**: each reading first writes down the session every Agent runs now
 *   (asked of its CLI no more often than `SESSION_EVERY_MS` per Agent), so
 *   the tokens are its after it is gone.
 * - **The index**: `token-usage.json` in DevHub's user data folder, written
 *   off main's thread (`storage/coalescedFile.ts`).
 */

import { isThisMachine, type MachineId } from "../../model/machineId.js";
import { failureText } from "../../model/failure.js";
import { type SessionId, agentProfileId } from "../../model/ids.js";
import { join } from "node:path";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import { isTokenCli, type TokenCli } from "../../model/tokenTranscripts.js";
import type { TokenQueryWire, TokenReportWire } from "../../ipc/tokenUsage.js";
import { claudeConfigDirectory } from "../agent/conversation/claude/sessions.js";
import { codexHome } from "../agent/conversation/codex/sessions.js";
import type { SessionProfile } from "../agent/conversation/sessionReading.js";
import type { Runtime } from "../runtime/runtime.js";
import {
	runtimeTranscriptMachine,
	type TranscriptMachine,
} from "./transcriptMachine.js";
import {
	sourceKey,
	TokenUsageService,
	type TokenReportContext,
	type LostSource,
	type TokenSource,
} from "./tokenUsageService.js";
import type { FileSaid } from "../storage/fileSaid.js";
import { CoalescedFile } from "../storage/coalescedFile.js";
import { readJsonFileAsync, refuseNewer } from "../storage/jsonFile.js";
import { TOKEN_INDEX_VERSION } from "../../model/tokenIndex.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";

/** A running Agent's session is asked of its CLI again after this long. */
export const SESSION_EVERY_MS = 30_000;

export interface TokenUsagePorts {
	readonly userDataPath: string;
	profiles(): readonly ConfiguredAgentProfile[];
	/** This Mac, and every SSH host a Workspace is open on. */
	machines(): readonly { readonly id: MachineId; readonly runtime: Runtime }[];
	/** Every Claude and Codex Agent open now, and who it is. */
	agents(): readonly {
		readonly id: string;
		readonly cli: TokenCli;
		readonly owner: SessionOwner;
	}[];
	/** The CLI session an Agent runs, as its CLI says; undefined: not yet. */
	sessionOf(agentId: string): Promise<SessionId | undefined>;
	context(): TokenReportContext;
	/** The index did not read, for the person to be told. */
	fileSaid(said: FileSaid): void;
}

export interface TokenUsage {
	/** A report, after a reading (bounded by `deadlineMs`). */
	report(
		query: TokenQueryWire,
		options?: { readonly remote?: "due" | "now"; readonly deadlineMs?: number },
	): Promise<TokenReportWire>;
	save(): Promise<void>;
	/** DevHub's own API-billed cost from `from` to `to`, from what is read so far, starting the next reading (`TokenUsageService.apiBilledCost`). */
	apiBilledCost: TokenUsageService["apiBilledCost"];
	/** Once that is whole, or cannot be (`TokenUsageService.spendRead`). */
	spendRead(): Promise<void>;
}

const sessionProfile = (profile: ConfiguredAgentProfile): SessionProfile => ({
	id: agentProfileId(profile.id),
	kind: profile.kind,
	command: profile.command,
	args: profile.args,
	env: new Map(Object.entries(profile.env)),
	displayName: profile.display_name,
	secretEnv: new Map(Object.entries(profile.secret_env ?? {})),
});

export function startTokenUsage(ports: TokenUsagePorts): TokenUsage {
	const path = join(ports.userDataPath, USER_DATA_FILES.tokenUsage);
	const machines = new Map<MachineId, TranscriptMachine>();
	const sessions = new Map<string, { session?: SessionId; at: number }>();
	let index: () => unknown = () => undefined;
	const file = new CoalescedFile(path, () => JSON.stringify(index()));
	const service = new TokenUsageService({
		now: Date.now,
		// An index that does not read is set aside and said, never
		// written over unseen (`storage/jsonFile.ts`): what it held is read
		// again from the transcripts.
		load: async () => {
			const read = await readJsonFileAsync(
				path,
				(value) => {
					refuseNewer(
						(value as { index?: unknown } | null)?.index,
						TOKEN_INDEX_VERSION,
					);
					return value;
				},
				"トークン使用量はトランスクリプトから読み直します",
			);
			if (read.refused !== undefined) ports.fileSaid(read.refused);
			return read.value;
		},
		save: (value) => {
			index = value;
			file.changed();
			return file.written();
		},
		sources: async () => {
			const counted = ports
				.profiles()
				.flatMap((profile) =>
					isTokenCli(profile.kind) ? [{ profile, cli: profile.kind }] : [],
				);
			const found = await Promise.all(
				ports.machines().flatMap(({ id, runtime }) =>
					counted.map(
						async ({
							profile,
							cli,
						}): Promise<TokenSource | LostSource | undefined> => {
							try {
								const root =
									cli === "claude"
										? await claudeConfigDirectory(
												runtime,
												sessionProfile(profile),
											)
										: await codexHome(runtime, sessionProfile(profile));
								let machine = machines.get(id);
								if (machine === undefined) {
									machine = runtimeTranscriptMachine(runtime);
									machines.set(id, machine);
								}
								return { root: { machine: id, cli, root }, machine };
							} catch (error: unknown) {
								// A host that cannot say its home now is read at a later reading.
								return isThisMachine(id)
									? { cli, lost: failureText(error) }
									: undefined;
							}
						},
					),
				),
			);
			const seen = new Set<string>();
			return found.filter((one): one is TokenSource | LostSource => {
				if (one === undefined) return false;
				if ("lost" in one) return true;
				const key = sourceKey(one.root);
				if (seen.has(key)) return false;
				seen.add(key);
				return true;
			});
		},
	});

	/** Who runs what now, asked of each Agent's CLI at most every 30 s. */
	const observe = async () => {
		const now = Date.now();
		const agents = ports.agents();
		const running = await Promise.all(
			agents.map(async (agent) => {
				const known = sessions.get(agent.id);
				let session = known?.session;
				if (known === undefined || now - known.at >= SESSION_EVERY_MS) {
					session = await ports.sessionOf(agent.id).catch(() => known?.session);
					sessions.set(agent.id, {
						...(session === undefined ? {} : { session }),
						at: now,
					});
				}
				return session === undefined
					? undefined
					: { cli: agent.cli, session, owner: agent.owner };
			}),
		);
		for (const id of sessions.keys())
			if (!agents.some((agent) => agent.id === id)) sessions.delete(id);
		service.observe(running.filter((one) => one !== undefined));
	};

	return {
		async report(query, options = {}) {
			const reading = (async () => {
				await observe();
				await service.refresh({ remote: options.remote ?? "due" });
			})();
			// A slow host never holds the answer up: it is given with what is
			// read so far, and the reading goes on.
			await Promise.race([
				reading.catch(() => undefined),
				new Promise((resolve) => {
					const timer = setTimeout(resolve, options.deadlineMs ?? 10_000);
					(timer as unknown as { unref?: () => void }).unref?.();
				}),
			]);
			return service.report(query, ports.context());
		},
		save: () => service.save(),
		apiBilledCost: (from, to, use) => service.apiBilledCost(from, to, use),
		spendRead: () => service.spendRead(),
	};
}
