/** What DevHub says of itself from its start on, as notices that stand while they are so. */

import { GENERAL } from "../../model/configTables/general.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import { limitLength } from "../../model/amounts.js";
import { dirname } from "node:path";
import { plainReason, writeAdvice } from "../../model/failure.js";
import { onUnwrittenFiles, REWRITE_MS } from "../storage/unwrittenFiles.js";
import {
	loginEnvironmentSaid,
	type LoginEnvironment,
} from "./loginEnvironment.js";
import { openSettingsAction, type Notices } from "./notices.js";
import { settingsPath } from "../../model/menuPath.js";

/**
 * An import that did not happen is a PATH without the person's tools for
 * everything DevHub runs (`gh`, `git`, an Agent's commands, a language
 * server), so it is said where the person looks, with what DevHub fell back to
 * — not only in a Settings window nobody had a reason to open. A later run
 * that imports clears it.
 */
export function sayLoginEnvironment(
	notices: Pick<Notices, "stands">,
	login: LoginEnvironment,
): void {
	const { message, shown } = loginEnvironmentSaid(login);
	notices.stands(
		"login-environment",
		login.kind === "failed" ? message : undefined,
		{
			summary: shown,
			detail: `シェルの設定ファイルを直してから DevHub を再起動してください。取り込むかどうかは ${settingsPath("General", SETTINGS_HEADINGS.environment)} の「${GENERAL.keys.import_login_environment.row.label}」で切り替えられます。`,
			actions: [openSettingsAction],
		},
	);
}

/**
 * A file of DevHub's own that could not be written has no caller to fail: one
 * notice stands for as long as memory alone has what is missing.
 */
export function sayUnwrittenFiles(
	notices: Pick<Notices, "report" | "resolve">,
): void {
	onUnwrittenFiles((files) => {
		const key = "files-unwritten";
		if (files.size === 0) {
			notices.resolve(key);
			return;
		}
		// Each file's own cause, and what to do about it, each once.
		const reasons = new Set<string>();
		const advice = new Set<string>();
		for (const [path, { reason: why }] of files) {
			const plain = plainReason(why);
			if (plain !== why) reasons.add(plain);
			advice.add(writeAdvice(why, `${dirname(path)} とその中のファイル`));
		}
		notices.report({
			key,
			summary: `DevHub の記録をディスクに書き込めませんでした${reasons.size === 0 ? "" : `（${[...reasons].join("、")}）`}。`,
			detail: [
				...[...files.values()].flatMap(({ missing }) =>
					missing === undefined ? [] : [`ファイルにまだないもの: ${missing}。`],
				),
				`${[...advice].join("")}今の内容は、DevHub が動いているあいだは使えます。${limitLength(REWRITE_MS)}ごとと、DevHub を終了するときに、もう一度書き込みます。終了するときにも書き込めなければ、書き込めていない分は失われます。`,
			].join("\n"),
			technical: [...files]
				.map(([path, { reason: why }]) => `${path}: ${why}`)
				.join("\n"),
		});
	});
}
