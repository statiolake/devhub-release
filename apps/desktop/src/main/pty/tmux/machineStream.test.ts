import { nextMoment } from "../../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { aNumberedPtyId } from "../../../model/ids.testKit.js";
import { FIELD_SEPARATOR } from "../../terminal/command.js";
import type { PtyEvent } from "../ptyServer.js";
import { TmuxMachineStream } from "./machineStream.js";
import { PASTE_BUFFER_PREFIX } from "./names.js";

/**
 * The stream over a control client that answers from `windows`: a window's
 * number, and the id on it.
 */
function machine() {
	const windows = new Map<number, string>();
	/** Panes beside the first of a window: another client split it. */
	const beside = new Map<number, number>();
	/**
	 * What else tmux says to a command that begins with the key: its answer, and
	 * the output of panes around it in the same reading of the client.
	 */
	const replies = new Map<
		string,
		{
			readonly lines?: readonly string[];
			readonly before?: string;
			readonly after?: string;
		}
	>();
	const paneLine = (pane: number, window: number, id: string) =>
		[`%${String(pane)}`, `@${String(window)}`, id].join(FIELD_SEPARATOR);
	const sent: string[] = [];
	const refused: string[] = [];
	let say: (bytes: Uint8Array) => void = () => undefined;
	let number = 0;
	const tell = (text: string) => say(new TextEncoder().encode(text));
	const stream = new TmuxMachineStream({
		process: {
			write: (line) => {
				sent.push(line.trimEnd());
				const said = replies.get(line.trimEnd().split(" ")[0] ?? "");
				const answer = line.startsWith("list-panes")
					? [...windows].flatMap(([window, id]) => [
							paneLine(window, window, id),
							...[...beside]
								.filter(([, of]) => of === window)
								.map(([pane]) => paneLine(pane, window, id)),
						])
					: (said?.lines ?? []);
				number += 1;
				const mark = `0 ${String(number)} 1`;
				queueMicrotask(() =>
					tell(
						[
							...(said?.before === undefined ? [] : [said.before]),
							`%begin ${mark}`,
							...answer,
							`%end ${mark}`,
							...(said?.after === undefined ? [] : [said.after]),
							"",
						].join("\n"),
					),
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
		configRefused: (line) => refused.push(line),
	});
	return { windows, beside, replies, sent, refused, tell, stream };
}

describe("a PTY that comes back under the id of one that went", () => {
	it("is typed to, and its end is said", async () => {
		const id = aNumberedPtyId(1);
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
		const id = aNumberedPtyId(1);
		const { windows, sent, tell, stream } = machine();
		windows.set(1, id);
		await stream.started;
		windows.delete(1);
		tell("%window-close @1\n");
		await stream.input(id, { kind: "text", text: "ls" });
		expect(sent.some((line) => line.startsWith("send-keys"))).toBe(false);
	});
});

it("hands on what tmux refused of a configuration, in tmux's words", async () => {
	const { refused, tell, stream } = machine();
	await stream.started;
	tell("%config-error /home/user/a b.conf:3: invalid option: nosuch\n");
	expect(refused).toEqual(["/home/user/a b.conf:3: invalid option: nosuch"]);
});

describe("a PTY whose window another tmux client works in", () => {
	it("is the pane left once its own has ended, read anew by who watches it", async () => {
		const id = aNumberedPtyId(1);
		const { windows, beside, sent, tell, stream } = machine();
		const heard: PtyEvent[] = [];
		windows.set(1, id);
		await stream.started;
		stream.subscribe((event) => heard.push(event));
		const lists = () =>
			sent.filter((line) => line.startsWith("list-panes")).length;
		const before = lists();
		tell(
			"%layout-change @1 c195,80x24,0,0[80x12,0,0,1,80x11,0,13,3] c195,80x24,0,0[80x12,0,0,1,80x11,0,13,3] *\n",
		);
		await nextMoment();
		expect(lists()).toBe(before);

		windows.delete(1);
		windows.set(3, id);
		beside.clear();
		tell("%layout-change @1 b25e,80x24,0,0,3 b25e,80x24,0,0,3 *\n");
		await nextMoment();
		expect(heard).toContainEqual({ kind: "resync", id });
		await stream.input(id, { kind: "text", text: "ls" });
		expect(sent.at(-1)).toContain("%3");
	});

	it("is typed to in the pane DevHub made, not in one split beside it", async () => {
		const id = aNumberedPtyId(1);
		const { windows, beside, sent, stream } = machine();
		windows.set(1, id);
		beside.set(3, 1);
		await stream.started;
		await stream.input(id, { kind: "text", text: "ls" });
		expect(sent.at(-1)).toContain("%1");
	});

	it("is taken out of copy mode before what is typed, once", async () => {
		const id = aNumberedPtyId(1);
		const { windows, sent, tell, stream } = machine();
		windows.set(1, id);
		await stream.started;
		tell("%pane-mode-changed %1\n");
		sent.length = 0;
		await stream.input(id, { kind: "text", text: "a" });
		await stream.input(id, { kind: "text", text: "b" });
		expect(sent).toEqual([
			"copy-mode -q -t %1",
			"send-keys -t %1 -l -- a",
			"send-keys -t %1 -l -- b",
		]);
	});
});

describe("a PTY tmux paused", () => {
	it("is continued and read again while it is watched, and stays paused while nobody watches", async () => {
		const id = aNumberedPtyId(1);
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

describe("the snapshot a watch starts with", () => {
	it("has the output after the capture's answer once, and what came before it only as captured", async () => {
		const id = aNumberedPtyId(1);
		const { windows, replies, stream } = machine();
		windows.set(1, id);
		await stream.started;
		replies.set("capture-pane", {
			lines: ["- captured"],
			before: "%output %1 before",
			after: "%output %1 after",
		});
		const heard: PtyEvent[] = [];
		const { snapshot } = await stream.watch(id, (event) => heard.push(event));
		const text = new TextDecoder().decode(snapshot.vt);
		expect(text).toContain("captured");
		expect(text).not.toContain("before");
		expect(text.split("after")).toHaveLength(2);
		expect(heard).toEqual([]);
	});
});

describe("a tmux buffer that changed", () => {
	const copied = async (setting: string, name: string) => {
		const { windows, replies, tell, stream } = machine();
		windows.set(1, aNumberedPtyId(1));
		await stream.started;
		replies.set("display-message", { lines: [setting] });
		replies.set("show-buffer", { lines: ["copied"] });
		const heard: PtyEvent[] = [];
		stream.subscribe((event) => heard.push(event));
		tell(`%paste-buffer-changed ${name}\n`);
		await nextMoment();
		return heard;
	};

	it("is a program's copy", async () => {
		expect(await copied("external", "buffer0")).toEqual([
			{ kind: "clipboard", text: "copied" },
		]);
	});

	it("is none where tmux's set-clipboard is off, nor when it is DevHub's own paste", async () => {
		expect(await copied("off", "buffer0")).toEqual([]);
		expect(await copied("external", `${PASTE_BUFFER_PREFIX}1`)).toEqual([]);
	});
});
