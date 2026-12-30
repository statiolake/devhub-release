/**
 * The state this run starts from: `state.json` read, its keys moved into the
 * secret store, and the model made of it; or the refusal that ends the start.
 * What was met on the way is said once there is anywhere to say it
 * (`sayStartingState`).
 */

import { STATE_FILE } from "../../model/stateFile.js";
import type { PreviousExit } from "../../ipc/settings.js";
import { ownDirectory } from "../../model/profile.js";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import {
	startState,
	type SnapshotKeyReport,
	type StateStarted,
} from "../../model/snapshotKeys.js";
import { hydrateModel } from "../../model/stateProjection.js";
import { StateError, type Mend } from "../../model/stateReading.js";
import {
	STATE_REFUSED_TITLE,
	StartupRefusal,
} from "../diagnostics/mainErrors.js";
import { ptyName } from "../pty/tmux/names.js";
import { platformSecretStore } from "../secrets/secretStore.js";
import { isLeftAsItIs } from "../../model/atomicFile.js";
import {
	SessionMetaFile,
	type SessionMetaLoad,
} from "../agent/conversation/sessionMetaFile.js";
import { keepAside } from "../storage/jsonFile.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import { JsonStateStore, type StateLoad } from "../storage/stateStore.js";
import { noticeAbout, type Notices } from "./notices.js";
import { scratchDay } from "./scratchDay.js";
import { toDomainProfile } from "./domainProfile.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { announceSnapshotKeys } from "./snapshotKeys.js";
import { stateMended, stateUnread } from "./stateUnread.js";

export interface StartingState extends StateLoad {
	readonly store: JsonStateStore;
	readonly sessionMeta: SessionMetaLoad;
	readonly model: AppModel;
	/**
	 * Read before this run marks itself started: the flag describes this one from
	 * then on.
	 */
	readonly previousExit: PreviousExit;
	readonly snapshotKeys: SnapshotKeyReport;
	/** Why today's Scratch folder could not be made. */
	readonly scratchFailure: string | undefined;
}

export async function startingState(
	userDataPath: string,
	config: Pick<Config, "agent_profiles" | "scratch">,
	ranBefore = false,
): Promise<StartingState> {
	const stateStore = new JsonStateStore(
		join(ownDirectory(userDataPath), STATE_FILE),
		config.agent_profiles.map((profile) => toDomainProfile(profile)),
	);
	// Worked out now, not read from the file: a file from yesterday names
	// yesterday's folder.
	const today = await scratchDay(config.scratch.daily, new Date(), homedir());
	let load: StateLoad;
	let sessionMeta: SessionMetaLoad;
	let previousExit: PreviousExit;
	let started: StateStarted<AppModel>;
	try {
		load = await stateStore.loadState();
		if (ranBefore && load.metadata.origin === "fresh")
			load = { ...load, metadata: { ...load.metadata, gone: true } };
		// Before the first write of the state, which is without the names.
		const metaPath = join(dirname(stateStore.path), STATE_FILES.sessionMeta);
		sessionMeta = SessionMetaFile.load(metaPath, Date.now, load.sessionNames);
		if (load.sessionNames.length > 0 && isLeftAsItIs(metaPath)) {
			const kept = keepAside(stateStore.path, "session-names");
			load = {
				...load,
				metadata: {
					...load.metadata,
					migrationNotes: [
						...load.metadata.migrationNotes,
						`会話に付けた名前は、${metaPath} に書き込めないため引き継げませんでした。名前の入った前回の状態は ${kept} に残しています。`,
					],
				},
			};
		}
		const state = load.state;
		previousExit =
			state.shutdown.launch_generation === 0
				? "unknown"
				: state.shutdown.clean
					? "clean"
					: "unclean";
		// Written so that neither the file nor its `.bak` keeps a key an Agent's
		// snapshot gave. The model is the file accepted, and it is accepted before
		// that first write, so a file DevHub refuses is never written over.
		started = await startState(
			stateStore,
			state,
			platformSecretStore(dirname(stateStore.path)),
			async (moved) => {
				const mends: Mend[] = [];
				const model = hydrateModel(moved, today.workspace, mends);
				load = {
					...load,
					metadata: await stateStore.mended(load.metadata, mends),
				};
				return model;
			},
		);
	} catch (error) {
		// A state file DevHub will not use ends this start and stays as it was
		// (`docs/state-files.md`, "`state.json`").
		//
		// Anything else is a fault of the projection, and goes up as one.
		if (!(error instanceof StateError)) throw error;
		throw new StartupRefusal(
			STATE_REFUSED_TITLE,
			`${error.describe(stateStore.path)}\n\nDevHub はこのファイルに手を加えずに終了します。${
				error.code === "STATE_NEWER_VERSION"
					? "DevHub を新しいものに更新してから起動してください。この DevHub に戻すなら、更新する前に控えておいたファイルに置き換えます。"
					: "ファイルを直すか別の場所へ移してから、もう一度起動してください。"
			}`,
			{ cause: error },
		);
	}
	const model = started.projected;
	if (today.failure !== undefined) {
		model.markWorkspaceUnavailable(
			model.scratchWorkspaceId,
			"root_inaccessible",
		);
	}
	return {
		...load,
		store: stateStore,
		sessionMeta,
		model,
		previousExit,
		snapshotKeys: started.report,
		scratchFailure: today.failure,
	};
}

export function sayStartingState(
	start: StartingState,
	notices: Pick<Notices, "report">,
	secrets: Pick<SecretsWiring, "snapshotKeySink" | "store">,
): void {
	for (const notice of [
		stateUnread(start.metadata, start.store.path),
		stateMended(
			start.metadata,
			start.store.path,
			start.snapshotKeys.moved.length > 0,
		),
	])
		if (notice !== undefined) notices.report(notice);
	if (start.scratchFailure !== undefined) {
		notices.report(noticeAbout("workspace_unavailable", start.scratchFailure));
	}
	// Said once: a second start finds no key in the file to move.
	announceSnapshotKeys(
		secrets.snapshotKeySink,
		start.snapshotKeys,
		start.metadata.migrationNotes,
		{
			label: secrets.store.label,
			session: ptyName,
		},
	);
}
