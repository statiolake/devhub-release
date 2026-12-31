import { rowPicked } from "../../ipc/quickPick.js";
import { aPaneId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { agent, LEFT, pane, person, setup } from "./paneService.testKit.js";
import { parsedKeys } from "./terminalCommands.js";

describe("a pane that is no running terminal, a key that is none", () => {
	it("typing into a pane whose program has ended", async () => {
		const { service, panes } = setup();
		panes.panes = [
			pane(
				aPaneId("rdead0001"),
				"%1",
				{ left: 0, top: 0, width: 80, height: 40 },
				{},
				{
					ended: { code: 2, signal: null },
				},
			),
		];
		await expect(
			service.runWords("term", ["type", "whole", "x"], person),
		).rejects.toThrow(/のプログラムは終わっていて \(終了 2\)/);
	});

	it("term on a pane that is no program in a terminal", async () => {
		const { service, panes } = setup();
		panes.makes = ["terminal", "browser"];
		const opened = await service.runWords(
			"pane",
			["split", "right", "--kind", "browser"],
			person,
		);
		const id = (opened.data as { pane: string }).pane;
		await expect(
			service.runWords("term", ["type", id, "x"], person),
		).rejects.toThrow(/は ブラウザ で、ターミナルのプログラムではありません/);
	});

	it("a Cmd key, which a terminal has not", () => {
		expect(() => parsedKeys(["<D-c>"])).toThrow(/Cmd キーはありません/);
		for (const bare of ["Return", "C-c", "Esc", "F5"])
			expect(() => parsedKeys([bare])).toThrow(/< > で囲んで/);
		expect(parsedKeys(["x", "^", "wq"])).toEqual(["x", "^", "w", "q"]);
	});
});

describe("term wait and term run", () => {
	it("wait for text, and fail after the timeout saying so", async () => {
		const { service, panes } = setup();
		panes.screen = "listening on 3000";
		const found = await service.runWords(
			"term",
			["wait", "left", "--text", "listening on [0-9]+"],
			agent,
		);
		expect(found.data).toMatchObject({ match: "listening on 3000" });
		panes.screen = "starting";
		await expect(
			service.runWords(
				"term",
				["wait", "left", "--text", "ready", "--timeout", "2"],
				agent,
			),
		).rejects.toThrow(
			`2 秒待ちましたが、${LEFT} はまだ /ready/ を表示していません`,
		);
	});

	it("wait ends with the command that asked", async () => {
		const { service } = setup();
		await expect(
			service.runWords("term", ["wait", "left", "--text", "never"], {
				...agent,
				asker: { gone: AbortSignal.abort(), held: () => undefined },
			}),
		).rejects.toThrow("頼んだコマンドがなくなりました。");
	});

	it("run answers the exit status once the pane's program ends, and closes it", async () => {
		const { service, panes } = setup(() => Promise.resolve(rowPicked(0)));
		const original = panes.list.bind(panes);
		let reads = 0;
		panes.list = () => {
			reads += 1;
			if (reads > 3 && panes.panes !== undefined)
				panes.panes = panes.panes.map((one) =>
					one.program?.command === "make"
						? {
								...one,
								program: { ...one.program, ended: { code: 4, signal: null } },
							}
						: one,
				);
			return original();
		};
		panes.screen = "error: x\n";
		const ran = await service.runWords(
			"term",
			["run", "--", "make", "check"],
			agent,
		);
		expect(ran.data).toMatchObject({
			exitStatus: 4,
			output: "error: x",
			pane: null,
		});
		expect(ran.message).toBe("error: x\n[終了 4]");
		expect(panes.acts[0]).toBe(
			'tab {"command":["make","check"],"cwd":"/w/sub","keep":true}',
		);
		expect(panes.acts.at(-1)).toMatch(/^close %/);
	});
});
