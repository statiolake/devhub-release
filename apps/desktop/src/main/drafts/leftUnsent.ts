/**
 * What the person had written to a task that has ended, said to them
 * (`docs/drafts.md`). Its words are in the notice, and its pictures, which are
 * nowhere else when they were pasted, in files for `UNSENT_KEPT_DAYS`.
 */

import { imageBytes } from "./draftPictures.js";
import type { AppError } from "../../model/appError.js";
import type { PictureUpload } from "../../ipc/orchestrator.js";
import { draftKey, type BoardDraft, saysNothing } from "../../model/draft.js";
import {
	errorWireAt,
	failureText,
	withDetail,
	withSummary,
} from "../../model/failure.js";
import type { TaskId } from "../../model/ids.js";
import { type TaskNumber, taskMark } from "../../model/orchestrationNumbers.js";
import type { Task } from "../../model/tasks.js";
import { UNSENT_KEPT_DAYS } from "../orchestrator/personPictures.js";
import type { Drafts } from "./drafts.js";

export interface LeftUnsentPorts {
	readonly drafts: Pick<Drafts, "endOf">;
	/** Undefined: the board has not been told yet, and says nothing of what ended. */
	readonly tasks: () => readonly Pick<Task, "id">[] | undefined;
	/** Of a task that ended; undefined: no record of it was kept. */
	readonly numberOf: (taskId: TaskId) => TaskNumber | undefined;
	/** Answers where each is. */
	readonly keepPictures: (
		task: TaskNumber | undefined,
		pictures: readonly PictureUpload[],
	) => readonly string[];
	/** On every page there is; `key`: in place of what was said of the same draft. */
	readonly say: (said: AppError, key: string) => void;
}

/** The board's tasks, or a draft of one, may have moved. */
export function sayLeftUnsent(ports: LeftUnsentPorts): void {
	const tasks = ports.tasks();
	if (tasks === undefined) return;
	const open = new Set(tasks.map((one) => one.id));
	for (const left of ports.drafts.endOf(
		(of) =>
			(of.kind === "escalation" || of.kind === "instruction") &&
			!open.has(of.taskId),
	))
		if (!saysNothing(left.words, left.pictures)) say(ports, left);
}

function say(ports: LeftUnsentPorts, { of, words, pictures }: BoardDraft) {
	if (of.kind !== "escalation" && of.kind !== "instruction") return;
	const answers = of.kind === "escalation";
	const number = ports.numberOf(of.taskId);
	ports.say(
		{
			...withDetail(
				withSummary(
					errorWireAt("operation_failed"),
					`書きかけの${answers ? "回答" : "指示"}は送られていません。`,
				),
				[
					`${number === undefined ? "タスク" : `${taskMark(number)} `}が終わったため、${answers ? "この質問には回答できません" : "送る相手がいません"}。`,
					...(words === "" ? [] : [`書いてあった内容: ${words}`]),
					...(pictures.length === 0
						? []
						: [picturesLeft(ports, number, pictures)]),
				].join("\n"),
			),
			actions: [],
		},
		`left-unsent:${draftKey(of)}`,
	);
}

function picturesLeft(
	{ keepPictures }: Pick<LeftUnsentPorts, "keepPictures">,
	task: TaskNumber | undefined,
	pictures: BoardDraft["pictures"],
): string {
	const many = `添付していた画像 ${String(pictures.length)} 枚`;
	try {
		const paths = keepPictures(
			task,
			pictures.map(({ image }) => {
				return {
					name: image.label,
					bytes: new Uint8Array(imageBytes(image)),
				};
			}),
		);
		return `${many}は、次の場所に ${String(UNSENT_KEPT_DAYS)} 日間残します: ${paths.join("、")}`;
	} catch (error: unknown) {
		return `${many}は残せませんでした: ${failureText(error)}`;
	}
}
