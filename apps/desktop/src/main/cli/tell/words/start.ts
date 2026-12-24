/**
 * What a start is told it must name (`model/startRules.ts`).
 */

import type { StartName } from "../../../../model/startRules.js";

const FLAGS: Readonly<Record<StartName, string>> = {
	agent:
		"--name <name> を付けてください: エージェントの名前で、あなたが決めます (DevHub は決めません)",
	branch:
		"--branch <branch> を付けてください: 作業するブランチで、あなたが決めます (まだなければ origin の既定のブランチから作ります)",
	worktree:
		"--worktree-name <folder> を付けてください: クローンの隣に作る worktree のフォルダ名で、あなたが決めます (DevHub は Issue やブランチから決めません)",
};

/** That the leader's side must name `what`; `where`: what makes it needed, when the line typed does not show it. */
export function mustName(what: StartName, where = ""): string {
	return `${where}リーダーの側からは ${FLAGS[what]}`;
}
