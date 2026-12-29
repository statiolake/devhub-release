/**
 * The stream half of the PTY server (`machineStream.ts`) over a control
 * client that answers from a list of windows: whose what is typed is, as a
 * PTY goes and another comes under its id.
 */

import { nextMoment } from "../../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { aPageId } from "../../../model/ids.testKit.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";
import type { PtyEvent } from "../ptyServer.js";
import { TmuxMachineStream } from "./machineStream.js";

/** A control client whose windows are `windows`: the window's number, and the id on it. */
function machine() {
	const windows = new Map<number, string>();
	const sent: string[] = [];
	let say: (bytes: Uint8Array) => void = () => undefined;
	let number = 0;
	const tell = (text: string) => say(new TextEncoder().encode(text));
	const stream = new TmuxMachineStream({
		process: {
			write: (line) => {
				sent.push(line.trimEnd());
				const answer = line.startsWith("list-panes")
					? [...windows].map(([window, id]) =>
							[`%${String(window)}`, `@${String(window)}`, id].join(
								FIELD_SEPARATOR,
							),
						)
					: [];
				number += 1;
				const mark = `0 ${String(number)} 1`;
				queueMicrotask(() =>
					tell([`%begin ${mark}`, ...answer, `%end ${mark}`, ""].join("\n")),
				);
			},
			onData: (listener) => {
				say = listener;
			},
			onExit: () => undefined,
			kill: () => undefined,
		},
		ended: () => undefined,
		anomaly: (text) => {
			throw new Error(text);
		},
	});
	return { windows, sent, tell, stream };
}

describe("a PTY that comes back under the id of one that went", () => {
	it("is typed to, and its end is said", async () => {
		const id = aPageId("page-1");
		const { windows, sent, tell, stream } = machine();
		const heard: PtyEvent[] = [];
		stream.subscribe((event) => heard.push(event));
		windows.set(1, id);
		await stream.started;
		windows.delete(1);
		tell(`%message devhub-pty-died ${id} 0 \n%window-close @1\n`);
		windows.set(2, id);
		tell("%window-add @2\n");
		await nextMoment();

		await stream.input(id, { kind: "text", text: "ls" });
		expect(sent.filter((line) => line.startsWith("send-keys"))).toEqual([
			expect.stringContaining("%2"),
		]);

		tell("%window-close @2\n");
		expect(heard.filter(({ kind }) => kind === "exited")).toHaveLength(2);
	});

	it("and what is typed to one that went reaches nobody, and is no failure", async () => {
		const id = aPageId("page-1");
		const { windows, sent, tell, stream } = machine();
		windows.set(1, id);
		await stream.started;
		windows.delete(1);
		tell("%window-close @1\n");
		await stream.input(id, { kind: "text", text: "ls" });
		expect(sent.some((line) => line.startsWith("send-keys"))).toBe(false);
	});
});

describe("a PTY tmux paused", () => {
	it("is continued and read again while it is watched, and stays paused while nobody watches", async () => {
		const id = aPageId("page-1");
		const { windows, sent, tell, stream } = machine();
		windows.set(1, id);
		await stream.started;
		const asked = () => sent.filter((line) => line.includes(" -A "));
		expect(asked()).toEqual(["refresh-client -A '%1:pause'"]);
		tell("%pause %1\n");
		expect(asked()).toHaveLength(1);

		const heard: PtyEvent[] = [];
		const { dispose } = await stream.watch(id, (event) => heard.push(event));
		sent.length = 0;
		tell("%pause %1\n");
		expect(asked()).toEqual(["refresh-client -A '%1:continue'"]);
		expect(heard).toEqual([{ kind: "resync", id }]);
		dispose();
		expect(asked().at(-1)).toBe("refresh-client -A '%1:pause'");
	});
});
