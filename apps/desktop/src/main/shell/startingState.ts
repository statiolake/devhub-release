/**
 * The state this run starts from: `state.json` read, its keys moved into the
 * secret store, and the model made of it; or the refusal that ends the start.
 * What was met on the way is said once there is anywhere to say it
 * (`sayStartingState`).
 */

import type { PreviousExit } from "../../ipc/settings.js";
import { ownDirectory } from "../../model/profile.js";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import { errorWireAt, withDetail } from "../../model/failure.js";
import {
	startState,
	type SnapshotKeyReport,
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
import { noticeOf, type Notices } from "./notices.js";
import { scratchDay } from "./scratchDay.js";
import { toDomainProfile } from "./domainProfile.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { announceSnapshotKeys } from "./snapshotKeys.js";
import { stateMended, stateUnread } from "./stateUnread.js";

export interface StartingState extends StateLoad {
	readonly store: JsonStateStore;
	/** What is kept of the CLIs' sessions (`session-meta.json`). */
	readonly sessionMeta: SessionMetaLoad;
	readonly model: AppModel;
	/**
	 * How the *previous* run ended, captured before this one marks itself
	 * started: after that the flag describes this run, not the last one.
	 */
	readonly previousExit: PreviousExit;
	/** What became of the keys the Agents' snapshots gave. */
	readonly snapshotKeys: SnapshotKeyReport;
	/** Why today's Scratch folder could not be made. */
	readonly scratchFailure: string | undefined;
}

/** This run began from the last state saved (`LoadMetadata.setAside`). */
export const stateWhole = (start: StateLoad): boolean =>
	start.metadata.setAside.length === 0;

export async function startingState(
	userDataPath: string,
	config: Pick<Config, "agent_profiles" | "scratch">,
): Promise<StartingState> {
	const stateStore = new JsonStateStore(
		join(ownDirectory(userDataPath), "state.json"),
		config.agent_profiles.map((profile) => toDomainProfile(profile)),
	);
	// Scratch is today's folder, worked out now rather than read from the file:
	// a file from yesterday names yesterday's folder as an ordinary Workspace,
	// and today's becomes Scratch.
	const today = await scratchDay(config.scratch.daily, new Date(), homedir());
	let load: StateLoad;
	let sessionMeta: SessionMetaLoad;
	let previousExit: PreviousExit;
	let started: {
		readonly report: SnapshotKeyReport;
		readonly projected: AppModel;
	};
	try {
		load = await stateStore.loadState();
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
		// Before anything else is written, and written so that neither the file
		// nor its `.bak` keeps a key an Agent's snapshot gave once it is in the
		// secret store (`startState`): the store the controller uses too. The
		// model is the file accepted, and it is accepted before that first
		// write, so a file DevHub refuses is never written over.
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
		// A state file DevHub will not use — newer than this build, not a
		// private file, one whose Workspaces the domain refuses, one it cannot
		// write — is the end of this start, with the
		// file and the reason, and the file as it was. Starting on an empty
		// model instead is every Workspace gone at the first saves. Anything
		// else is a trouble in the projection, and goes up as one.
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

/** What the start met of the state, told to the person. */
export function sayStartingState(
	start: StartingState,
	notices: Pick<Notices, "report">,
	secrets: Pick<SecretsWiring, "snapshotKeySink" | "store">,
): void {
	// A file that did not read, or not whole, is kept aside (`JsonStateStore`), and there
	// is exactly one place to say so before there is a page to say it to.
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
		notices.report(
			noticeOf(
				withDetail(errorWireAt("workspace_unavailable"), start.scratchFailure),
			),
		);
	}
	// What moving the file forward changed without the person, and the keys
	// moved out of it, in one notice; each Agent held for a key it could not
	// move, standing on its own. Said once: a second start finds no key in
	// the file to move. Never the key itself.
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
