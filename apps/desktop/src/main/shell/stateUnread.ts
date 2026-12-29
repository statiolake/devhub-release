/**
 * What the person is told where `state.json` did not read: that DevHub began
 * without the last state saved, from the `.bak` or from nothing (`stateUnread`),
 * or without the values and entries that did not read (`stateMended`; of
 * another file of DevHub's, `mendedNotice`).
 *
 * What that run does not name is not known to be gone, so it ends no session
 * and drops no draft for being unnamed (`SweepAccounting.whole`, `keptIds`).
 * The next run begins from the file this one writes, and does: the notice says
 * so, while there is something to be done about it.
 */

import { fileManager } from "../../model/machineName.js";
import { AGENT_NAME_MAX } from "../../model/agentName.js";
import type { Mend, Mended } from "../../model/stateReading.js";
import { type LoadMetadata, stateWhole } from "../storage/stateStore.js";
import { electron } from "../electron.js";
import type { BoardNotice } from "./noticeBoard.js";

/** How a state file set aside comes back. */
const putBack = (what: string, path: string) =>
	`元に戻すには、DevHub を終了し、${what}を直して ${path} に置いてから起動してください。`;

export function stateUnread(
	metadata: LoadMetadata,
	path: string,
): BoardNotice | undefined {
	const { origin, corruptionDetail, setAside, recoveryReason } = metadata;
	if (stateWhole(metadata) || recoveryReason === undefined) return undefined;
	const [first] = setAside;
	return {
		// A fact for as long as this run lasts.
		key: "state-unread",
		summary: `ワークスペースとエージェントの記録${first === undefined ? "がなかった" : "を読み取れなかった"}ため、${origin === "backup" ? "ひとつ前の記録で" : "空の状態で"}起動しました。`,
		detail: [
			`${origin === "backup" ? "その記録にない" : "以前の"}エージェントのセッションは終了せず、下書きや送信待ちのメッセージも残しています。タスクのエージェントは、会話を再開すると、残っているセッションを先に終了します。タスクのないエージェントは動き続けるため、同じ会話を再開すると二重に動きます。`,
			...(first === undefined
				? []
				: [putBack(`${setAside.join(" または ")} `, path)]),
			"戻さずに次に起動すると、残っているセッションは終了し、下書きとメッセージも削除されます。",
		].join("\n"),
		...(corruptionDetail === undefined ? {} : { technical: corruptionDetail }),
		...(first === undefined ? {} : { actions: [shows(first)] }),
	};
}

/** `file`, shown where it is. */
function shows(file: string): NonNullable<BoardNotice["actions"]>[number] {
	return {
		label: fileManager("で表示"),
		keeps: true,
		run: () => {
			electron.shell.showItemInFolder(file);
		},
	};
}

/** Each thing once, said with how often where that is more than once. */
function named(mends: readonly Mend[]): string {
	const times = new Map<string, number>();
	for (const { what } of mends) times.set(what, (times.get(what) ?? 0) + 1);
	return [...times]
		.map(([what, count]) => (count === 1 ? what : `${what}（${count} か所）`))
		.join("、");
}

/** What of `path`'s file did not read; said once, for the file is written without it. */
export function mendedNotice(
	{ file, mends }: Mended,
	path: string,
	how: {
		readonly key: string;
		/** What the file holds. */
		readonly of: string;
		/** What else the person has to know, where an entry was left out or not. */
		readonly more?: (leftOut: boolean) => readonly string[];
	},
): BoardNotice {
	const done = (how: Mend["how"]) => mends.filter((one) => one.how === how);
	const [out, values, cut] = [done("out"), done("default"), done("cut")];
	return {
		key: how.key,
		summary:
			out.length > 0
				? `${how.of}の一部を読み取れなかったため、それを除いて起動しました。`
				: values.length > 0
					? `${how.of}の一部を読み取れなかったため、そこだけ既定の値で起動しました。`
					: `${how.of}にあった長すぎる名前を短くして起動しました。`,
		detail: [
			...(out.length > 0 ? [`除いたもの: ${named(out)}。`] : []),
			...(values.length > 0 ? [`既定の値にしたもの: ${named(values)}。`] : []),
			...(cut.length > 0
				? [`${String(AGENT_NAME_MAX)} 文字に短くしたもの: ${named(cut)}。`]
				: []),
			`元のファイルは ${file} に残しています。${putBack("そのファイル", path)}`,
			...(how.more?.(out.length > 0) ?? []),
		].join("\n"),
		technical: mends.map((one) => one.reason).join("\n"),
		actions: [shows(file)],
	};
}

/** `keysMoved`: the start took keys out of the file, which the kept one still has. */
export function stateMended(
	{ mended }: LoadMetadata,
	path: string,
	keysMoved = false,
): BoardNotice | undefined {
	if (mended === undefined) return undefined;
	return mendedNotice(mended, path, {
		key: "state-mended",
		of: "前回の状態",
		more: (leftOut) => [
			...(leftOut
				? [
						"除いたエージェント（除いたワークスペースのものを含む）がある場合、そのセッションは終了せず、下書きや送信待ちのメッセージも残しています。戻さずに次に起動すると、それらは終了し、削除されます。",
					]
				: []),
			...(keysMoved
				? [
						"残した元のファイルには、シークレットの保存先に移したキーが平文のまま入っています。不要になったら削除してください。",
					]
				: []),
		],
	});
}
