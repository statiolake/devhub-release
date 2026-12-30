/**
 * Every key a terminal can be sent, as the machine's PTY stream sends it, to
 * DevHub's own tmux in control mode. A refused line is a key that cannot be
 * typed.
 */

import { needs } from "../../../model/needs.testKit.js";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundledTmux, bundledTmuxMissing } from "../../terminal/bundledTmux.js";
import {
	CHAR_NAMES,
	KEY_NAMES,
	canonicalKey,
	type Key,
} from "../../../model/vimKeys.js";
import { filledIn, sendsFor } from "./input.js";
import {
	ControlParser,
	tmuxCommandLine,
	quoteData,
	type ControlEvent,
} from "./tmuxControl.js";
import { makeSocketDir } from "../../../model/temp.testKit.js";

const TMUX = bundledTmux();

const ASCII = Array.from({ length: 0x7f - 0x20 }, (_, i) =>
	String.fromCharCode(0x20 + i),
);
/** One character keys beyond ASCII a layout or a dead key gives `key`. */
const WIDE = [
	"é",
	"ñ",
	"ü",
	"ß",
	"€",
	"£",
	"¥",
	"¨",
	"´",
	"ç",
	"å",
	"≈",
	"∫",
	"あ",
	"日",
	"ー",
	"😀",
	" ",
];
const KEYS: readonly Key[] = [
	...ASCII,
	...WIDE,
	...Object.values(KEY_NAMES).filter((name) => name !== "Help"),
].flatMap((key) => {
	const name = CHAR_NAMES[key] ?? key;
	const bare = [...key].length === 1 ? key : `<${key}>`;
	return [
		bare,
		...["C-", "M-", "C-M-", "S-", "M-S-", "C-S-", "C-M-S-"].map((mods) =>
			canonicalKey(`<${mods}${name}>`),
		),
	];
});

type Reply = Extract<ControlEvent, { readonly type: "reply" }>;

class Control {
	private readonly waiting: ((reply: Reply) => void)[] = [];
	constructor(private readonly child: ChildProcess) {
		const parser = new ControlParser();
		child.stdout!.on("data", (chunk: Buffer) =>
			parser.feed(chunk, (event) => {
				if (event.type === "reply") this.waiting.shift()?.(event);
			}),
		);
	}
	send(line: string): Promise<Reply> {
		return new Promise((resolve) => {
			this.waiting.push(resolve);
			this.child.stdin!.write(`${line}\n`);
		});
	}
	/** The reply to the attach itself, before any command. */
	ready(): Promise<Reply> {
		return new Promise((resolve) => this.waiting.push(resolve));
	}
}

describe(
	"keys sent to a real tmux",
	needs(TMUX === undefined ? bundledTmuxMissing().message : undefined),
	() => {
		let dir = "";
		let socket = "";
		let client: ChildProcess | undefined;
		let control: Control;
		let name = "";

		beforeAll(async () => {
			dir = makeSocketDir();
			socket = join(dir, "s");
			const made = spawnSync(TMUX as string, [
				"-S",
				socket,
				"-f",
				"/dev/null",
				"new-session",
				"-d",
				"-s",
				"t",
				"-x",
				"80",
				"-y",
				"24", // Raw, so no key is a signal (C-c, C-4's ^\\) that ends the pane.
				"stty raw -echo; exec cat > /dev/null",
			]);
			expect(made.status).toBe(0);
			client = spawn(
				TMUX as string,
				["-S", socket, "-C", "attach", "-t", "t"],
				{
					stdio: ["pipe", "pipe", "ignore"],
				},
			);
			control = new Control(client);
			await control.ready();
			const named = await control.send(
				tmuxCommandLine(["display-message", "-p", "#{client_name}"]),
			);
			name = named.lines[0] ?? "";
			expect(name).not.toBe("");
		});

		afterAll(() => {
			client?.kill("SIGKILL");
			spawnSync(TMUX as string, ["-S", socket, "kill-server"]);
		});

		it("takes every key, to the pane", async () => {
			const refused: string[] = [];
			for (const key of new Set(KEYS)) {
				for (const sent of sendsFor({ kind: "keys", keys: [key] }, "line")) {
					const words = filledIn(sent, "t");
					const reply = await control.send(tmuxCommandLine(words));
					if (!reply.ok)
						refused.push(
							`${tmuxCommandLine(words)} → ${reply.lines.join(" ")}`,
						);
				}
			}
			expect(refused).toEqual([]);
		}, 120_000);

		it("loads any text into a buffer as it is, through quoteData (a paste's set-buffer)", async () => {
			const text = [
				...Array.from({ length: 0x80 - 1 }, (_, i) =>
					String.fromCharCode(i + 1),
				),
				"\n$HOME ${X} \\e '\"' #{pane_id} ~ ; \\",
				...WIDE,
			].join("");
			const set = await control.send(
				`${tmuxCommandLine(["set-buffer", "-b", "devhub-paste-t", "--"])} ${quoteData(text)}`,
			);
			expect(set.ok).toBe(true);
			const more = await control.send(
				`${tmuxCommandLine(["set-buffer", "-a", "-b", "devhub-paste-t", "--"])} ${quoteData("~/\r\nend")}`,
			);
			expect(more.ok).toBe(true);
			const file = join(dir, "buffer");
			const saved = await control.send(
				tmuxCommandLine(["save-buffer", "-b", "devhub-paste-t", file]),
			);
			expect(saved.ok).toBe(true);
			expect(readFileSync(file, "utf8")).toBe(`${text}~/\r\nend`);
			await control.send(
				tmuxCommandLine(["delete-buffer", "-b", "devhub-paste-t"]),
			);
		});

		it("keeps answering each command in order after one is refused", async () => {
			const bad = await control.send("no-such-command");
			expect(bad.ok).toBe(false);
			const after = await control.send(
				tmuxCommandLine(["display-message", "-p", "after"]),
			);
			expect(after).toMatchObject({ ok: true, lines: ["after"] });
		});
	},
);
