/**
 * `devhub --tell settings check`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseTellArguments } from "../command.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, viaSocket, outside } from "../service.testKit.js";

describe("settings check", () => {
	it("checks a settings file through DevHub's parser: a bad value, a retired key refused", async () => {
		const { ports, service } = setup();
		const dir = mkdtempSync(join(tmpdir(), "dh-settings-check-"));
		try {
			const good = join(dir, "settings.toml");
			writeFileSync(good, 'version = 4\n[appearance]\nmode = "dark"\n');
			ports.settingsPath = good;
			const ok = await viaSocket(service, ["settings", "check"], outside);
			expect(ok.message.split("\n")[0]).toBe(
				`${good}: OK。DevHub はこのまま読み込めます。`,
			);

			const bad = join(dir, "bad.toml");
			writeFileSync(bad, 'version = 4\n[general]\nnotify_on_idle = "yes"\n');
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", bad, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(
				/次の項目は読み込めないため使いません。ほかの設定はそのまま読み込みます:\n- general\.notify_on_idle: 書けるのは true か false です。（invalid_type）/u,
			);

			const unparsed = join(dir, "unparsed.toml");
			writeFileSync(unparsed, "version = 4\n[general\n");
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", unparsed, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(/読み込めません: \d+ 行目、\d+ 列目: .+。（parse）/u);

			const unknown = join(dir, "unknown.toml");
			writeFileSync(unknown, "version = 4\n[general]\nnotify_on_idel = true\n");
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", unknown, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(
				/- general\.notify_on_idel は、このバージョンの DevHub にない項目なので効果がなく、.+（unknown_key）/u,
			);

			const retired = join(dir, "retired.toml");
			writeFileSync(retired, 'version = 4\n[general]\neditor = "code"\n');
			// Refused by name, as an unknown key is, saying why it went.
			await expect(
				viaSocket(
					service,
					["settings", "check", "--file", retired, "--as", "settings.toml"],
					outside,
				),
			).rejects.toThrow(
				/- general\.editor は使われなくなりました.+（retired_key）/u,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(parseTellArguments(["settings", "lint"]).kind).toBe("invalid");
	});

	it("reads no file on DevHub's machine for who asks: the text is what they sent", async () => {
		const { service } = setup();
		const dir = mkdtempSync(join(tmpdir(), "dh-settings-check-"));
		try {
			const file = join(dir, "settings.toml");
			writeFileSync(file, "version = 4\nonly_here = 1\n");
			const check = { verb: "settings-check", file } as const;
			await expect(service.run(check, outside)).rejects.toThrow(
				/中身が届いていない/u,
			);
			const sent = await service.run(
				{ ...check, source: "version = 4\n" },
				outside,
			);
			expect(sent.message).toBe(`${file}: OK。DevHub はこのまま読み込めます。`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks the settings tree's files as their readers take them: editor-settings.toml beside, a Workspace's own, one file by its name", async () => {
		const { ports, service } = setup();
		const dir = mkdtempSync(join(tmpdir(), "dh-settings-tree-"));
		try {
			const settings = join(dir, "settings.toml");
			writeFileSync(settings, 'version = 4\n[appearance]\nmode = "dark"\n');
			ports.settingsPath = settings;
			const editor = join(dir, "editor-settings.toml");
			ports.editorSettingsPath = editor;
			// Not there: nothing for every Workspace, and that is fine.
			const none = await viaSocket(service, ["settings", "check"], outside);
			expect(none.message).toBe(
				`${settings}: OK。DevHub はこのまま読み込めます。\n${editor}: ありません。全ワークスペース共通の設定はありません。`,
			);
			writeFileSync(editor, "gopls.staticcheck = true\n");
			const ok = await viaSocket(service, ["settings", "check"], outside);
			expect(ok.message).toContain(
				`${editor}: OK (DevHub はすべて受け付けます)。`,
			);
			// A key it would not take fails the check, though settings.toml loads.
			writeFileSync(editor, '"gopls.staticcheck" = true\n');
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(
				`${editor}: "gopls.staticcheck" はドットを含む 1 つの TOML キーで`,
			);
			writeFileSync(editor, "[gopls\n");
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(`${editor}: 読み込みません: `);
			// What belongs in settings.toml is read by nobody here.
			writeFileSync(editor, "[editor]\ntab_width = 2\n");
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(
				`${editor}: editor.tab_width は settings.toml に書く項目です。ここでは使いません`,
			);
			// Held to what the extensions declare, as a read is.
			ports.rules = {
				declared: [
					{
						key: "docker.interval",
						schema: { type: "number", integer: true },
						scopes: ["global"],
					},
				],
			};
			writeFileSync(editor, '[docker]\ninterval = "x"\n');
			await expect(
				viaSocket(service, ["settings", "check"], outside),
			).rejects.toThrow(
				`${editor}: docker.interval: "x" は整数ではありません（使いません）`,
			);
			writeFileSync(editor, "");

			// A Workspace's own files, as its hosts read them.
			const root = ports.spaces[0]!.root;
			const id = ports.spaces[0]!.id;
			ports.treeProblems.set(id, [
				{
					file: ".vscode/settings.json",
					kind: "unhonoured",
					message: "[python] は言語ごとの上書きです。DevHub は読み込みません",
				},
			]);
			const listed = await viaSocket(
				service,
				["settings", "check", "--workspace", id],
				outside,
			);
			expect(listed.message).toContain(
				`${root}/.vscode/settings.json: [python] は言語ごとの上書きです。DevHub は読み込みません (そこではエラーではありません)`,
			);
			ports.treeProblems.set(id, [
				{
					file: ".devhub/editor-settings.toml",
					kind: "unread",
					message: "not read: x",
				},
			]);
			await expect(
				viaSocket(service, ["settings", "check", "--workspace", id], outside),
			).rejects.toThrow(`${root}/.devhub/editor-settings.toml: not read: x`);

			// One file, by its path in the folder, or as --as says.
			mkdirSync(join(dir, ".vscode"));
			const vscode = join(dir, ".vscode", "settings.json");
			writeFileSync(vscode, '{ "[go]": {}, "x": 1 }');
			const one = await viaSocket(
				service,
				["settings", "check", "--file", vscode],
				outside,
			);
			expect(one.message).toContain(
				`${vscode}: [go] は言語ごとの上書きです。DevHub は読み込みません (そこではエラーではありません)`,
			);
			const draft = join(dir, "draft.toml");
			writeFileSync(draft, '"[go]" = {}\n');
			await expect(
				viaSocket(
					service,
					[
						"settings",
						"check",
						"--file",
						draft,
						"--as",
						".devhub/editor-settings.toml",
					],
					outside,
				),
			).rejects.toThrow(`${draft}: [go] は言語ごとの上書きです`);
			await expect(
				viaSocket(service, ["settings", "check", "--file", draft], outside),
			).rejects.toThrow(/DevHub が名前で判別できる設定ファイル/u);
			// A repository's file: whether it is read is its folder's to say.
			const devhub = join(dir, ".devhub");
			mkdirSync(devhub);
			const own = join(devhub, "editor-settings.toml");
			writeFileSync(own, "[gopls]\nstaticcheck = true\n");
			const repositorys = await viaSocket(
				service,
				["settings", "check", "--file", own],
				outside,
			);
			expect(repositorys.message).toMatch(
				/OK[^]*信頼しているときだけです。.*settings check --workspace W/u,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		expect(
			parseTellArguments([
				"settings",
				"check",
				"--file",
				"a",
				"--workspace",
				"b",
			]).kind,
		).toBe("invalid");
	});
});
