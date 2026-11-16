/**
 * Every key the terminal surface can name (`controlKeys.ts`), sent as the
 * control client sends it (`commandLine`, `send-keys -K -c <client> --` and
 * `send-keys --`), to a real tmux in control mode: none may be refused. A
 * refused line is a key that cannot be typed — the `$` bug (ec98e960) was
 * one: the line was a parse error, `%error`, and the key never reached the
 * pane. DevHub's own tmux (`bundledTmux.ts`).
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSocketDir } from "../../../model/testScratch.js";
import { bundledTmux } from "../../terminal/bundledTmux.js";
import { commandLine, quoteData } from "./tmuxControl.js";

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
const NAMED = [
	"Enter",
	"BSpace",
	"Tab",
	"BTab",
	"Escape",
	"Up",
	"Down",
	"Left",
	"Right",
	"Home",
	"End",
	"PPage",
	"NPage",
	"IC",
	"DC",
	"Space",
	...Array.from({ length: 12 }, (_, i) => `F${String(i + 1)}`),
];

/** Every name `tmuxKey` and `physicalKey` can make, with each modifier set they add. */
function keyNames(): string[] {
	const out = new Set<string>();
	for (const c of [...ASCII, ...WIDE]) {
		if (c === " ") continue; // named Space
		const base = /^[A-Z]$/.test(c) ? c : c;
		out.add(base);
		for (const prefix of ["C-", "M-", "C-M-", "S-", "M-S-", "C-S-"]) {
			out.add(
				`${prefix}${/^[A-Za-z]$/.test(base) && prefix.startsWith("C-") ? base.toLowerCase() : base}`,
			);
		}
	}
	for (const name of NAMED) {
		for (const prefix of [
			"",
			"S-",
			"C-",
			"M-",
			"C-S-",
			"M-S-",
			"C-M-",
			"C-M-S-",
		])
			out.add(`${prefix}${name}`);
	}
	return [...out];
}

interface Reply {
	readonly ok: boolean;
	readonly lines: string[];
}

class Control {
	private buffer = "";
	private readonly waiting: ((reply: Reply) => void)[] = [];
	private block: { ok?: boolean; lines: string[] } | undefined;
	constructor(private readonly child: ChildProcess) {
		child.stdout!.setEncoding("utf8");
		child.stdout!.on("data", (chunk: string) => {
			this.buffer += chunk;
			let at: number;
			while ((at = this.buffer.indexOf("\n")) >= 0) {
				const line = this.buffer.slice(0, at).replace(/\r$/, "");
				this.buffer = this.buffer.slice(at + 1);
				this.line(line);
			}
		});
	}
	private line(line: string): void {
		if (line.startsWith("%begin ")) {
			this.block = { lines: [] };
			return;
		}
		if (
			this.block &&
			(line.startsWith("%end ") || line.startsWith("%error "))
		) {
			const reply = { ok: line.startsWith("%end "), lines: this.block.lines };
			this.block = undefined;
			// The first block is the attach's own, answered to no command.
			this.waiting.shift()?.(reply);
			return;
		}
		if (this.block) this.block.lines.push(line);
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

describe.skipIf(TMUX === undefined)("keys sent to a real tmux", () => {
	let dir = "";
	let socket = "";
	let client: ChildProcess | undefined;
	let control: Control;
	let name = "";

	beforeAll(async () => {
		dir = makeSocketDir("tmux-keys");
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
		client = spawn(TMUX as string, ["-S", socket, "-C", "attach", "-t", "t"], {
			stdio: ["pipe", "pipe", "ignore"],
		});
		control = new Control(client);
		await control.ready();
		const named = await control.send(
			commandLine(["display-message", "-p", "#{client_name}"]),
		);
		name = named.lines[0] ?? "";
		expect(name).not.toBe("");
	});

	afterAll(() => {
		client?.kill("SIGKILL");
		spawnSync(TMUX as string, ["-S", socket, "kill-server"]);
		rmSync(dir, { recursive: true, force: true });
	});

	it("takes every key name, through the key tables and to the pane", async () => {
		const refused: string[] = [];
		for (const key of keyNames()) {
			for (const words of [
				["send-keys", "-K", "-c", name, "--", key],
				["send-keys", "--", key],
			]) {
				const reply = await control.send(commandLine(words));
				if (!reply.ok)
					refused.push(`${commandLine(words)} → ${reply.lines.join(" ")}`);
			}
		}
		expect(refused).toEqual([]);
	}, 120_000);

	it("loads any text into a buffer as it is, through quoteData (a paste's set-buffer)", async () => {
		const text = [
			...Array.from({ length: 0x80 - 1 }, (_, i) => String.fromCharCode(i + 1)),
			"\n$HOME ${X} \\e '\"' #{pane_id} ~ ; \\",
			...WIDE,
		].join("");
		const set = await control.send(
			`${commandLine(["set-buffer", "-b", "devhub-paste-t", "--"])} ${quoteData(text)}`,
		);
		expect(set.ok).toBe(true);
		const more = await control.send(
			`${commandLine(["set-buffer", "-a", "-b", "devhub-paste-t", "--"])} ${quoteData("\r\nend")}`,
		);
		expect(more.ok).toBe(true);
		const file = join(dir, "buffer");
		const saved = await control.send(
			commandLine(["save-buffer", "-b", "devhub-paste-t", file]),
		);
		expect(saved.ok).toBe(true);
		expect(readFileSync(file, "utf8")).toBe(`${text}\r\nend`);
		await control.send(commandLine(["delete-buffer", "-b", "devhub-paste-t"]));
	});

	it("keeps answering each command in order after one is refused", async () => {
		const bad = await control.send("no-such-command");
		expect(bad.ok).toBe(false);
		const after = await control.send(
			commandLine(["display-message", "-p", "after"]),
		);
		expect(after).toEqual({ ok: true, lines: ["after"] });
	});
});
