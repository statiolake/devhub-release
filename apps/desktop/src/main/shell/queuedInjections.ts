/**
 * What a DevHub before the one list of held messages had queued to say to its
 * Agents (`injections.json`), taken into that list once, as DevHub starts, and
 * the file with it. Nothing writes that file any more: this module goes when no
 * DevHub is left to be updated from one that did.
 */

import { eachRead } from "../storage/jsonFile.js";
import { isStringList } from "../../model/record.js";
import { removeFile } from "../../model/atomicFile.js";
import {
	INJECTED_ORIGINS,
	pendingId,
	WAITING,
	type SentImage,
	type PendingMessage,
} from "../../model/conversation.js";
import { agentIdWritten, type AgentId } from "../../model/ids.js";
import type { AppModel } from "../../model/appModel.js";
import { failureText } from "../../model/failure.js";
import { turnReadable, unfollowedRefusal } from "../../model/turns.js";
import {
	AgentRecords,
	RecordRefused,
	type AgentRecordsKind,
	type KeptIds,
	WORDS_KEPT,
} from "../agent/conversation/agentRecords.js";
import { MAYBE_SENT } from "../agent/conversation/heldMessages.js";
import { electron } from "../electron.js";
import { readPersonPicture } from "../orchestrator/personPictures.js";
import type { Notices } from "./notices.js";
import type { WordsToSay } from "../agent/conversation/heldRecord.js";

interface QueuedInjection extends Pick<WordsToSay, "text" | "origin"> {
	readonly id: string;
	/** Paths of the person's pictures with it. */
	readonly pictures: readonly string[];
	/** It was being sent as that DevHub ended. */
	readonly sending: boolean;
}

/** The texts an Agent is to be told. */
const TO_TELL = "伝えるために並べていた";

const QUEUED: AgentRecordsKind<readonly QueuedInjection[]> = {
	id: agentIdWritten,
	written: (id) => id,
	key: "injections",
	called: `エージェントに${TO_TELL}内容`,
	lost: `DevHub がエージェントに${TO_TELL}内容は伝えません${WORDS_KEPT}`,
	decode: (value, agentId, leaveOut) => {
		if (!Array.isArray(value))
			throw new RecordRefused(`the queue of ${agentId} is not a list`);
		const named = ([index]: [number, unknown]) =>
			`エージェント ${agentId} に${TO_TELL} ${String(index + 1)} 件目の内容`;
		return eachRead(value.entries(), leaveOut, named, ([index, each]) => {
			const {
				id,
				text,
				origin,
				pictures = [],
				sending,
			} = (each ?? {}) as Partial<Record<keyof QueuedInjection, unknown>>;
			const whose = INJECTED_ORIGINS.find((one) => one === origin);
			if (
				typeof id !== "string" ||
				typeof text !== "string" ||
				whose === undefined ||
				!isStringList(pictures)
			)
				throw new RecordRefused(
					`queued text ${String(index)} of ${agentId} is not an id, words and an origin`,
				);
			return { id, text, origin: whose, pictures, sending: sending === true };
		});
	},
};

export interface QueuedInjectionsParts {
	/** `injections.json`. */
	readonly path: string;
	readonly held: AgentRecords<readonly PendingMessage[]>;
	readonly accounted: () => KeptIds;
	readonly model: () => AppModel;
	readonly notices: Notices;
	/** An Agent as the person knows it. */
	readonly agentCalled: AppModel["agentCalled"];
}

/** Before any conversation is opened. */
export function takeQueuedInjections(parts: QueuedInjectionsParts): void {
	const { path, held, model, notices, agentCalled } = parts;
	const { records, refused } = AgentRecords.load(path, QUEUED, parts.accounted);
	notices.fileSaid(refused);
	const unsendable: { readonly agentId: AgentId; readonly text: string }[] = [];
	for (const agentId of records.ids()) {
		const queued = records.get(agentId) ?? [];
		const agent = model().agent(agentId);
		if (agent !== undefined && !turnReadable(agent)) {
			unsendable.push(...queued.map(({ text }) => ({ agentId, text })));
			continue;
		}
		const before = held.get(agentId) ?? [];
		// A DevHub that ended in the middle of this had taken some already.
		const taken = new Set<string>(before.map(({ id }) => id));
		held.set(agentId, [
			...before,
			...queued.filter(({ id }) => !taken.has(id)).map(asHeld),
		]);
	}
	removeFile(path);
	if (unsendable.length === 0) return;
	// Nothing is ever sent to an Agent whose conversation DevHub does not
	// read: its words are the person's to say.
	const names = new Set(
		unsendable.map(({ agentId }) => `「${agentCalled(agentId)}」`),
	);
	const words = unsendable.map(({ text }) => text).join("\n\n");
	notices.report({
		summary: `${[...names].join("、")}に送る予定だった内容を取り除きました。`,
		detail: `${unfollowedRefusal("DevHub からは送れません")}必要なら、コピーしてそのターミナルに貼り付けてください。\n${words}`,
		level: "info",
		actions: [
			{
				label: "内容をコピー",
				keeps: true,
				run: () => electron.clipboard.writeText(words),
			},
		],
	});
}

/** One whose picture is gone waits for the person, who may send it without. */
function asHeld(queued: QueuedInjection): PendingMessage {
	const images: SentImage[] = [];
	const missing: string[] = [];
	for (const path of queued.pictures) {
		try {
			images.push(readPersonPicture(path));
		} catch (error: unknown) {
			missing.push(failureText(error));
		}
	}
	return {
		id: pendingId(queued.id),
		text: queued.text,
		images,
		devhub: { origin: queued.origin },
		state: queued.sending
			? { kind: "stands", failure: MAYBE_SENT }
			: missing.length === 0
				? WAITING
				: {
						kind: "stands",
						failure: `一緒に送るはずだった画像がありません。画像なしで送るか、取り除いてください。${missing.join("、")}`,
					},
	};
}
