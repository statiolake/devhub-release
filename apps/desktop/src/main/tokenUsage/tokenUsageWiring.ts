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
 * - **The requests**: `token-usage.db` in DevHub's user data folder
 *   (`usageStore.ts`), with what an earlier DevHub kept taken in once
 *   (`importEarlier.ts`).
 */

import { processProfileOf } from "../secrets/secretLaunch.js";
import type { TokenQuery, TokenReport } from "../../model/tokenUsage.js";
import { isThisMachine, type MachineId } from "../../model/machineId.js";
import { failureText } from "../../model/failure.js";
import { type SessionId, type AgentId } from "../../model/ids.js";
import { join } from "node:path";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import { isTokenCli, type TokenCli } from "../../model/tokenTranscripts.js";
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
	type RemoteRead,
} from "./tokenUsageService.js";
import type { FileSaid } from "../storage/fileSaid.js";
import {
	type LeaveOut,
	saidWithoutSome,
	goneOnWithout,
	readJsonFileAsync,
	setAside,
	type RecordLeftOut,
} from "../storage/jsonFile.js";
import { USER_DATA_FILES } from "../storage/recordFiles.js";
import { importAsides, importIndex, type Billed } from "./importEarlier.js";
import { UsageStore } from "./usageStore.js";
import { orLate } from "../orLate.js";

/** What an earlier DevHub kept of the transcripts, and of the side questions answered on the API. */
const EARLIER_INDEX = "token-usage.json";
const EARLIER_ASIDES = "api-asides.json";
const EARLIER_LOST =
	"前の DevHub が記録したトークンのうち、トランスクリプトが残っていない分は数えません";

/** A running Agent's session is asked of its CLI again after this long. */
export const SESSION_EVERY_MS = 30_000;

export interface TokenUsagePorts {
	readonly userDataPath: string;
	/** The folder of the state file, where an earlier DevHub kept the side questions'. */
	readonly stateFolder: string;
	/** Which requests of a transcript the API key paid for. */
	readonly billed: Billed;
	profiles(): readonly ConfiguredAgentProfile[];
	/** This Mac, and every SSH host a Workspace is open on. */
	machines(): readonly { readonly id: MachineId; readonly runtime: Runtime }[];
	/** Every Claude and Codex Agent open now, and who it is. */
	agents(): readonly {
		readonly id: AgentId;
		readonly cli: TokenCli;
		readonly owner: SessionOwner;
	}[];
	/** The CLI session an Agent runs, as its CLI says; undefined: not yet. */
	sessionOf(agentId: AgentId): Promise<SessionId | undefined>;
	context(): TokenReportContext;
	/** A file of it did not read, for the person to be told. */
	fileSaid(said: FileSaid): void;
}

/** Whether the hosts' transcripts are read first, and for how long. */
export interface ReportOptions {
	readonly remote?: RemoteRead;
	readonly deadlineMs?: number;
}

export interface TokenUsage {
	/** A report, after a reading (bounded by `deadlineMs`). */
	report(query: TokenQuery, options?: ReportOptions): Promise<TokenReport>;
	/** An Agent's CLI was answered: kept at once (`TokenUsageService.heard`). */
	heard: TokenUsageService["heard"];
	/** DevHub's own API-billed cost from `from` to `to`, from what is kept so far (`TokenUsageService.apiBilledCost`). */
	apiBilledCost: TokenUsageService["apiBilledCost"];
	/** Read the transcripts on, the hosts' when they are due: over once they are. */
	refresh(): Promise<void>;
	/** Once that is whole, or cannot be (`TokenUsageService.spendRead`). */
	spendRead(): Promise<void>;
}

const sessionProfile = (profile: ConfiguredAgentProfile): SessionProfile => ({
	...processProfileOf(profile),
	kind: profile.kind,
	command: profile.command,
});

export function startTokenUsage(ports: TokenUsagePorts): TokenUsage {
	const machines = new Map<MachineId, TranscriptMachine>();
	const sessions = new Map<AgentId, { session?: SessionId; at: number }>();
	const path = join(ports.userDataPath, USER_DATA_FILES.tokenUsage);
	const { store, refused } = UsageStore.open(path);
	if (refused !== undefined) ports.fileSaid(refused);
	const service = new TokenUsageService({
		now: Date.now,
		store,
		path,
		billed: ports.billed,
		earlier: async (into) => {
			for (const [file, take] of [
				[
					join(ports.userDataPath, EARLIER_INDEX),
					(value: unknown, leaveOut: LeaveOut) =>
						importIndex(into, value, ports.billed, leaveOut),
				],
				[
					join(ports.stateFolder, EARLIER_ASIDES),
					(value: unknown, leaveOut: LeaveOut) =>
						importAsides(into, value, leaveOut),
				],
			] as const) {
				const read = await readJsonFileAsync(
					file,
					(value) => value,
					EARLIER_LOST,
				).catch((error: unknown) => ({
					value: undefined,
					refused: goneOnWithout(file, error, EARLIER_LOST),
				}));
				if (read.refused !== undefined) ports.fileSaid(read.refused);
				if (read.value === undefined) continue;
				const left: RecordLeftOut[] = [];
				await take(read.value, (record, why) => {
					left.push({ record, why });
				});
				const copy = setAside(file, "imported");
				if (left.length > 0) ports.fileSaid(saidWithoutSome(file, left, copy));
			}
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
								return {
									kind: "read",
									root: { machine: id, cli, root },
									machine,
								};
							} catch (error: unknown) {
								// A host that cannot say its home now is read at a later reading.
								return isThisMachine(id)
									? { kind: "lost", cli, lost: failureText(error) }
									: undefined;
							}
						},
					),
				),
			);
			const seen = new Set<string>();
			return found.filter((one): one is TokenSource | LostSource => {
				if (one === undefined) return false;
				if (one.kind === "lost") return true;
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
				let sessionId = known?.session;
				if (known === undefined || now - known.at >= SESSION_EVERY_MS) {
					sessionId = await ports
						.sessionOf(agent.id)
						.catch(() => known?.session);
					sessions.set(agent.id, {
						...(sessionId === undefined ? {} : { session: sessionId }),
						at: now,
					});
				}
				return sessionId === undefined
					? undefined
					: { cli: agent.cli, session: sessionId, owner: agent.owner };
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
			await orLate(
				reading.catch(() => undefined),
				options.deadlineMs ?? 10_000,
				undefined,
			);
			return service.report(query, ports.context());
		},
		heard: (uses) => service.heard(uses),
		apiBilledCost: (from, to) => service.apiBilledCost(from, to),
		refresh: () => service.refresh(),
		spendRead: () => service.spendRead(),
	};
}
