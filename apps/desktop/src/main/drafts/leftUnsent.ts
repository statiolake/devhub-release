/**
 * What the person had written to a task that has ended, said to them: an
 * answer or an instruction nobody can be given any more (`docs/drafts.md`).
 * Its words are in the notice, and its pictures, which are nowhere else when
 * they were pasted, in files for `UNSENT_KEPT_DAYS`.
 */

import type { AppErrorWire } from "../../ipc/failure.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { draftKey, type BoardDraft } from "../../model/draft.js";
import {
	errorWireAt,
	failureText,
	withDetail,
	withSummary,
} from "../../model/failure.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import { escalationRef } from "../../model/raised.js";
import { UNSENT_KEPT_DAYS } from "../orchestrator/personPictures.js";
import type { Drafts } from "./drafts.js";

export interface LeftUnsentPorts {
	readonly drafts: Pick<Drafts, "endOf">;
	/** The tasks on the board; undefined: it has not been told yet, and says nothing of what ended. */
	readonly tasks: () => readonly { readonly id: TaskId }[] | undefined;
	/** Keep a task's pictures in files, and answer where each is. */
	readonly keepPictures: (
		task: TaskId,
		pictures: readonly PictureUpload[],
	) => readonly string[];
	/** Tell the person, on every page there is; `key`: in place of what was said of the same draft. */
	readonly say: (said: AppErrorWire, key: string) => void;
}

/** The board's tasks, or a draft of one, may have moved: what is left for a task that ended is said. */
export function sayLeftUnsent(ports: LeftUnsentPorts): void {
	const tasks = ports.tasks();
	if (tasks === undefined) return;
	const open = new Set(tasks.map((one) => one.id));
	for (const left of ports.drafts.endOf(
		(of) => "task" in of && !open.has(of.task),
	))
		if (left.words !== "" || left.pictures.length > 0) say(ports, left);
}

function say(ports: LeftUnsentPorts, { of, words, pictures }: BoardDraft) {
	if (!("task" in of)) return;
	const answers = of.kind === "escalation" ? of.escalation : undefined;
	ports.say(
		{
			...withDetail(
				withSummary(
					errorWireAt("operation_failed"),
					`書きかけの${answers === undefined ? "指示" : "回答"}は送られていません。`,
				),
				[
					`${taskMark(of.task)} が終わったため、${answers === undefined ? "送る相手がいません" : `${escalationRef(answers)} には回答できません`}。`,
					...(words === "" ? [] : [`書いてあった内容: ${words}`]),
					...(pictures.length === 0
						? []
						: [picturesLeft(ports, of.task, pictures)]),
				].join("\n"),
			),
			actions: [],
		},
		`left-unsent:${draftKey(of)}`,
	);
}

function picturesLeft(
	{ keepPictures }: Pick<LeftUnsentPorts, "keepPictures">,
	task: TaskId,
	pictures: BoardDraft["pictures"],
): string {
	const many = `添付していた画像 ${String(pictures.length)} 枚`;
	try {
		const paths = keepPictures(
			task,
			pictures.map(({ image }) => {
				if (image.source.kind !== "data")
					throw new Error(`${image.label} has no bytes of its own`);
				return {
					name: image.label,
					bytes: new Uint8Array(Buffer.from(image.source.base64, "base64")),
				};
			}),
		);
		return `${many}は、次の場所に ${String(UNSENT_KEPT_DAYS)} 日間残します: ${paths.join("、")}`;
	} catch (error: unknown) {
		return `${many}は残せませんでした: ${failureText(error)}`;
	}
}
