/**
 * `settings check`: the settings' files, read as DevHub reads them.
 */

import { failureText } from "../../../../model/failure.js";
import { isMissing } from "../../../../model/atomicFile.js";
import { readFile } from "node:fs/promises";
import {
	checkSettingsText,
	settingsCheckMessage,
} from "../../../../model/configReading.js";
import {
	settingsProblemText,
	type SettingsProblem,
} from "../../../../model/settingsProblems.js";
import {
	fileLayer,
	USER_SETTINGS,
} from "../../../../model/workspaceSettings.js";
import {
	layerFileProblems,
	RULES_UNREAD,
	settingsFileKind,
} from "../../../extensionHosts/workspaceSettings.js";
import type { TellCommand } from "../command.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { Refusal } from "../../../../model/refusal.js";
import { baseName } from "../../../../model/pathNames.js";

type Ports = Pick<
	TellPorts,
	| "settingsFile"
	| "editorSettingsFile"
	| "settingsRules"
	| "workspaceSettingsProblems"
>;

export function settingsVerbs(ports: Ports): VerbTable<"settings-check"> {
	return {
		"settings-check": (command, call) => settingsCheck(ports, call, command),
	};
}

/**
 * `settings check`: `settings.toml` through DevHub's parser, and the
 * settings tree's files as its readers take them — `editor-settings.toml`
 * beside it, and a Workspace's own with `workspace`; or `file` alone, by
 * its name or as `as` says, in the text the asking `devhub` read of it
 * (`source`): an answer says what stands in the file, and DevHub's own
 * machine is not the asker's to read. Anything refused or not taken is an error, so the command
 * exits non-zero; a language override in VS Code's file is listed, not
 * an error.
 */
async function settingsCheck(
	ports: Ports,
	call: TellCall,
	{
		file: only,
		source,
		as,
		workspace: workspaceName,
	}: Extract<TellCommand, { verb: "settings-check" }>,
): Promise<TellAnswer> {
	const read = async (file: string): Promise<string | undefined> => {
		try {
			return await readFile(file, "utf8");
		} catch (error: unknown) {
			if (isMissing(error)) return undefined;
			throw new Refusal(`${file} を読めません: ${failureText(error)}`);
		}
	};
	if (only !== undefined && source === undefined)
		throw new Refusal(
			`${only} の中身が届いていないので確かめられません。devhub --tell settings check --file ${only} をターミナルから実行してください。`,
		);
	const lines: string[] = [];
	let failed = false;
	/** `problems` said, each as the file `where` names for it. */
	const tree = (
		where: (file: string) => string,
		ok: string,
		problems: readonly SettingsProblem[],
	): readonly string[] => {
		if (problems.some((one) => one.kind !== "unhonoured")) failed = true;
		const said = problems.map(
			(one) =>
				`${where(one.file)}: ${one.message}${one.kind === "unhonoured" ? " (そこではエラーではありません)" : ""}`,
		);
		lines.push(
			...(said.length === 0
				? [`${ok}: OK (DevHub はすべて受け付けます)。`]
				: said),
		);
		return problems.map(settingsProblemText);
	};
	const kind =
		only === undefined
			? undefined
			: settingsFileKind(only, as, baseName(ports.settingsFile()));
	if (only !== undefined && kind?.kind === "layer") {
		const problems = tree(
			() => only,
			only,
			layerFileProblems(kind.layer, source!, ports.settingsRules()),
		);
		// Whose folder the file is in is not known here.
		if (kind.layer.owner === "repository")
			lines.push(
				`${only}: DevHub がこのファイルを読むのは、マスターがそのフォルダを信頼しているときだけです。読んでいるかどうかは settings check --workspace W で確かめてください。`,
			);
		const message = lines.join("\n");
		if (failed) throw new Refusal(message);
		return { message, data: { file: only, ok: true, problems } };
	}
	const file = only ?? ports.settingsFile();
	const text = source ?? (await read(file));
	if (text === undefined) throw new Refusal(`${file} がないので読めません`);
	const check = checkSettingsText(text);
	lines.push(settingsCheckMessage(file, check));
	if (!check.ok) failed = true;
	let data: Record<string, unknown> = { file, ...check };
	if (only === undefined) {
		const editorSettings = ports.editorSettingsFile();
		const userText = await read(editorSettings);
		if (userText === undefined)
			lines.push(
				`${editorSettings}: ありません。全ワークスペース共通の設定はありません。`,
			);
		const user =
			userText === undefined
				? []
				: tree(
						() => editorSettings,
						editorSettings,
						layerFileProblems(
							fileLayer(USER_SETTINGS),
							userText,
							ports.settingsRules(),
						),
					);
		data = {
			...data,
			editorSettings: { file: editorSettings, problems: user },
		};
		if (workspaceName !== undefined) {
			const workspace = call.workspace(workspaceName);
			const problems = (
				await ports.workspaceSettingsProblems(workspace.id)
			).filter(
				// A program left out is the Workspace's, whichever file set it.
				(one) => one.file !== USER_SETTINGS || one.kind === "program",
			);
			const said = tree(
				// The person's file and the extensions' rules are no
				// file of the Workspace's: each by its own name.
				(file) =>
					file === USER_SETTINGS
						? editorSettings
						: file === RULES_UNREAD
							? file
							: `${workspace.root}/${file}`,
				`${workspace.root} 自身の設定 (${workspace.id})`,
				problems,
			);
			data = { ...data, workspace: { id: workspace.id, problems: said } };
		}
	}
	const message = lines.join("\n");
	// Refused or not taken: an error, so the command exits non-zero.
	if (failed) throw new Refusal(message);
	return { message, data };
}
