/**
 * The question of a user-data directory that was another machine's
 * (`terminal/owner.ts`): asked natively, before there is a page to draw it on,
 * and before anything goes by the id it decides. Left unanswered, DevHub ends,
 * and asks again as it next starts.
 */

import { STATE_FILE } from "../../model/stateFile.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { failureText } from "../../model/failure.js";
import { ownDirectory } from "../../model/profile.js";
import { electron } from "../electron.js";
import type { OwnerMoved } from "../terminal/owner.js";
import { isQuitting, quitSignal } from "./lifecycle.js";

/**
 * Whether the state of the data folder `userData` names a host at all: a
 * place on one (`"ssh"`) or its machine (`"ssh:…"`), in the file as it is,
 * which is read as the state only later. One that cannot be read may.
 */
export function wasOnHosts(userData: string): boolean {
	const path = join(ownDirectory(userData), STATE_FILE);
	try {
		return /"ssh[":]/u.test(readFileSync(path, "utf8"));
	} catch (failure: unknown) {
		console.warn(
			`[devhub] ${path} does not say whether DevHub was on a host: ${failureText(failure)}`,
		);
		return true;
	}
}

const ANSWERS = ["took-over", "beside", undefined] as const;

export async function askOwnerMoved(): Promise<OwnerMoved> {
	const { response } = await electron.dialog.showMessageBox({
		type: "question",
		message:
			"この DevHub のデータは、別のマシンの DevHub のものです。このマシンに引き継ぎますか？",
		detail: [
			"前のマシンの DevHub をもう使わないときは、引き継いでください。SSH 先で動いているエージェントとターミナルは、このマシンから続けられます。",
			"前のマシンの DevHub も使い続けるときは、別の DevHub として始めてください。設定と記録はそのままですが、SSH 先で前のマシンの DevHub が動かしているエージェントとターミナルは、このマシンからは操作できません。",
			"両方のマシンで引き継ぐと、SSH 先のエージェントとターミナルを互いに終了させてしまいます。",
		].join("\n\n"),
		buttons: ["引き継ぐ", "別の DevHub として始める", "DevHub を終了"],
		defaultId: 0,
		cancelId: 2,
		noLink: true,
		signal: quitSignal(),
	});
	const answer = ANSWERS[response];
	if (answer === undefined && !isQuitting()) electron.app.quit();
	return answer;
}
