/**
 * `extensions …`: the extensions installed, their updates, and what the person
 * approved of one forgotten.
 */

import type { UpdateAsk } from "../../../../ipc/extensions.js";
import type { VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "extensions">;

export function extensionsVerbs(
	ports: Ports,
): VerbTable<"extensions-list" | "extensions-update" | "extensions-forget"> {
	return {
		"extensions-list": () => list(ports, "daily"),
		"extensions-update": () => list(ports, "now"),
		"extensions-forget": (command) => forget(ports, command.repository),
	};
}

/*
 * The person's trust decisions are not an Agent's: it is refused before these
 * (`VerbCard.by`).
 */

/** `extensions list`, and `update`, which looks for newer ones now. */
async function list(ports: Ports, updates: UpdateAsk): Promise<TellAnswer> {
	const rows = await ports.extensions.status(updates);
	return {
		message:
			rows.length === 0
				? "拡張機能はありません。"
				: rows
						.map((row) =>
							[
								row.repository,
								row.version,
								row.state,
								row.enabled ? "enabled" : "disabled",
								row.available === undefined
									? undefined
									: `${row.available} available`,
								row.updateError === undefined
									? undefined
									: `更新の確認に失敗: ${row.updateError}`,
								...row.problems,
							]
								.filter((part) => part !== undefined)
								.join("  "),
						)
						.join("\n"),
		data: { extensions: rows },
	};
}

/** `extensions forget`: the approval and the pinned contents let go. */
function forget(ports: Ports, repository: string): TellAnswer {
	const forgotten = ports.extensions.forget(repository);
	return {
		message: forgotten
			? `${repository} を忘れました。承認と固定した中身を消したので、次のインストールでまた確認します。`
			: `ロックに ${repository} はありません。`,
		data: { repository, forgotten },
	};
}
