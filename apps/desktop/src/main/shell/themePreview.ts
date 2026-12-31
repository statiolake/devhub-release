/**
 * Theme: Preview…: wearing colour themes for this session only ("テーマ:
 * プレビュー…", `docs/window-and-pages.md`).
 */

import type { AvailableTheme } from "../../model/themes/theme.js";
import type { DetailedRow } from "../../model/pickRow.js";
import { failureText } from "../../model/failure.js";
import type { ShellTheme } from "./shellTheme.js";
import { LIGHT_DARK } from "../../model/configTables/appearance.js";

export interface ThemePreviewOptions {
	readonly theme: () => ShellTheme | undefined;
	readonly choose: (
		rows: readonly DetailedRow[],
		current: number,
	) => Promise<number | undefined>;
	readonly report: (problem: string) => void;
}

function originWords(theme: AvailableTheme): string {
	switch (theme.origin) {
		case "custom":
			return "自分のテーマ";
		case "devhub":
			return "DevHub";
		case "builtin":
			return "組み込み";
	}
}

export function themePreviewRows(
	available: readonly AvailableTheme[],
): DetailedRow[] {
	return available.map((theme) => ({
		label: theme.name,
		detail: `${LIGHT_DARK[theme.kind]} · ${originWords(theme)}`,
	}));
}

export class ThemePreview {
	#open = false;

	constructor(private readonly options: ThemePreviewOptions) {}

	get isOpen(): boolean {
		return this.#open;
	}

	async open(): Promise<void> {
		const theme = this.options.theme();
		if (!theme || this.#open) return;
		const rows = themePreviewRows(theme.available());
		if (rows.length === 0) return;
		const before = theme.temporaryTheme();
		const worn = theme.wornName();
		const current = Math.max(
			0,
			rows.findIndex((row) => row.label === worn),
		);
		this.#open = true;
		let chosen: number | undefined;
		try {
			chosen = await this.options.choose(rows, current);
		} finally {
			this.#open = false;
		}
		const row = chosen === undefined ? undefined : rows[chosen];
		try {
			theme.wearTemporarily(row?.label ?? before?.name, "session");
		} catch (error) {
			this.options.report(failureText(error));
		}
	}

	preview(name: string): void {
		if (!this.#open) return;
		try {
			this.options.theme()?.wearTemporarily(name, "preview");
		} catch (error) {
			this.options.report(failureText(error));
		}
	}
}
