/** The pictures attached to what was not sent: kept with it, and gone with it. */

import { anAgentId } from "../../model/ids.testKit.js";
import { sessionId } from "../../model/ids.js";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pendingId, type SentImage } from "../../model/conversation.js";
import type { DraftFor } from "../../model/draft.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { DraftPictures, PICTURES_KEPT } from "./draftPictures.js";
import { CLOSED_DRAFTS_KEPT, Drafts } from "./drafts.js";

let folder: string;
let agents: Set<string>;
const session = { cli: "claude", session: sessionId("s-1") } as const;
let sessions: Map<string, typeof session>;
const one: DraftFor = { kind: "agent", agentId: anAgentId("agent-1") };
const two: DraftFor = { kind: "agent", agentId: anAgentId("agent-2") };

beforeEach(() => {
	folder = makeScratchDir("draft-pictures");
	agents = new Set(["agent-1", "agent-2"]);
	sessions = new Map([["agent-1", session]]);
});
afterEach(() => {
	vi.restoreAllMocks();
	removeScratchDir(folder);
});

const started = () =>
	Drafts.load(folder, {
		agents: () => agents,
		workspaces: () => new Set<string>(),
		sessionOf: (agentId) => sessions.get(agentId),
		startedOn: () => new Map(),
		holds: () => false,
		places: () => new Map(),
	}).drafts;
const picture = (shows: string): SentImage => ({
	mediaType: "image/png",
	source: { kind: "data", base64: Buffer.from(shows).toString("base64") },
	label: "image.png",
});
const given = (id: string, shows = id) => ({ id, image: picture(shows) });
const pictures = join("unsent-pictures");
const files = () =>
	existsSync(join(folder, pictures)) ? readdirSync(join(folder, pictures)) : [];
const close = (drafts: Drafts) => {
	agents.delete("agent-1");
	drafts.follow();
};

describe("a draft's pictures", () => {
	it("are there after a restart, in files of the person's alone, and not in the words' file", async () => {
		const drafts = started();
		drafts.set(one, "look");
		expect(drafts.addPicture(one, given("a"))).toBeUndefined();
		expect(drafts.addPicture(one, given("b"))).toBeUndefined();
		// Its answer was lost: said again, it is the same one.
		expect(drafts.addPicture(one, given("a"))).toBeUndefined();
		expect(await started().picturesForPage(one)).toEqual([
			given("a"),
			given("b"),
		]);
		expect(files()).toHaveLength(2);
		expect(statSync(join(folder, pictures)).mode & 0o777).toBe(0o700);
		for (const file of files())
			expect(statSync(join(folder, pictures, file)).mode & 0o777).toBe(0o600);
		expect(readFileSync(join(folder, "unsent.json"), "utf8")).not.toContain(
			Buffer.from("a").toString("base64"),
		);
	});

	it("are a draft with no words, and outlive words that are cleared", () => {
		const drafts = started();
		expect(drafts.isEmpty(one)).toBe(true);
		drafts.addPicture(one, given("a"));
		drafts.set(one, "look");
		drafts.set(one, "");
		expect(started().isEmpty(one)).toBe(false);
		drafts.dropPicture(one, "a");
		expect(started().isEmpty(one)).toBe(true);
		expect(files()).toEqual([]);
	});

	it("stay with the words there were as a field begins that was not told of them, ahead of its own", async () => {
		const drafts = started();
		drafts.set(one, "look");
		drafts.addPicture(one, given("a"));
		const had = drafts.begin(one, "f1", "and this");
		drafts.addPicture(one, given("b"));
		// On disk before it is answered: both, in that order.
		const again = started();
		expect(again.get(one)).toBe("look\n\nand this");
		expect(again.pictureIds(one)).toEqual(["a", "b"]);
		expect(await had).toBe("look");
		// Taken away again, what was typed takes nothing of the old with it.
		await drafts.begin(one, "f1", "");
		expect(started().get(one)).toBe("look");
		expect(started().pictureIds(one)).toEqual(["a", "b"]);
	});

	it("go with the message that takes them along, and stay where it is not held", async () => {
		const went = vi.fn();
		const drafts = started();
		drafts.onPicturesWent(went);
		drafts.addPicture(one, given("a"));
		drafts.addPicture(one, given("b"));
		drafts.sending(one, pendingId("m-1"), "look", [picture("a")], {
			words: "",
		});
		expect(drafts.pictureIds(one)).toEqual(["b"]);
		// DevHub ended here: both are in the draft again.
		expect(started().pictureIds(one)).toEqual(["a", "b"]);
		drafts.notKept(one, pendingId("m-1"));
		expect(drafts.pictureIds(one)).toEqual(["a", "b"]);
		expect(went).not.toHaveBeenCalled();
		drafts.sending(one, pendingId("m-2"), "look", [picture("a")], {
			words: "",
		});
		drafts.kept(one, pendingId("m-2"));
		expect(went).toHaveBeenCalledExactlyOnceWith(one);
		expect((await drafts.picturesForPage(one)).map(({ id }) => id)).toEqual([
			"b",
		]);
		expect(files()).toHaveLength(1);
	});

	it("go on with the conversation of an Agent that was closed, ahead of what is attached there", () => {
		const drafts = started();
		drafts.follow();
		drafts.addPicture(one, given("a"));
		close(drafts);
		expect(drafts.pictureIds(one)).toEqual([]);
		// Read by its page as it was closed.
		expect(drafts.addPicture(one, given("late"))).toBeUndefined();
		drafts.addPicture(two, given("b"));
		expect(drafts.reopened(anAgentId("agent-2"), session)).toEqual({
			words: "",
			pictures: [given("a"), given("late")],
		});
		expect(drafts.pictureIds(two)).toEqual(["a", "late", "b"]);
		expect(files()).toHaveLength(3);
	});

	it("are kept, moved aside, when the file that names them does not read", () => {
		const drafts = started();
		drafts.addPicture(one, given("a"));
		const [file] = files();
		writeFileSync(join(folder, "unsent.json"), "{ not json");
		// That start, and the ones after it.
		for (let n = 0; n < 2; n += 1) {
			started();
			expect(files()).toEqual([]);
			expect(readdirSync(join(folder, `${pictures}.corrupt`))).toEqual([file]);
		}
	});

	it("go when no draft names them, and a file DevHub did not put there stays", () => {
		const drafts = started();
		drafts.addPicture(one, given("a"));
		writeFileSync(join(folder, pictures, "notes.txt"), "x");
		drafts.set(one, "");
		started();
		drafts.kept(one, pendingId("m-0"));
		expect(files()).toContain("notes.txt");
	});

	it("are removed with a conversation that is gone, and with a draft past the closed ones kept", () => {
		const drafts = started();
		drafts.follow();
		drafts.addPicture(one, given("a"));
		close(drafts);
		expect(files()).toHaveLength(1);
		drafts.conversationGone(session);
		expect(files()).toEqual([]);
		for (let at = 0; at <= CLOSED_DRAFTS_KEPT; at += 1) {
			agents = new Set(["agent-1"]);
			sessions.set("agent-1", {
				cli: "claude",
				session: sessionId(`n-${String(at)}`),
			});
			drafts.addPicture(one, given(`p-${String(at)}`));
			close(drafts);
		}
		expect(files()).toHaveLength(CLOSED_DRAFTS_KEPT);
	});

	it("leave no file no draft names, one left by an earlier run neither", () => {
		started().addPicture(one, given("a"));
		writeFileSync(join(folder, pictures, "a".repeat(64)), "");
		started();
		expect(files()).toHaveLength(1);
	});

	it("one whose file is gone is taken off, and said", async () => {
		const lost = vi.fn();
		started().addPicture(one, given("a"));
		for (const file of files()) rmSync(join(folder, pictures, file));
		const drafts = started();
		drafts.onPictureLost(lost);
		expect(await drafts.picturesForPage(one)).toEqual([]);
		expect(lost).toHaveBeenCalledExactlyOnceWith(
			"image.png",
			expect.anything(),
		);
		expect(drafts.isEmpty(one)).toBe(true);
	});

	it("past what they may take together one is refused with why, and none is let go for it", () => {
		const store = new DraftPictures(join(folder, pictures));
		const kept = store.keep("a", picture("a"), []);
		if (typeof kept === "string") throw new Error(kept);
		const full = [{ ...kept, file: "0".repeat(64), bytes: PICTURES_KEPT }];
		expect(store.keep("b", picture("b"), full)).toContain("200 MB");
		expect(files()).toEqual([kept.file]);
		// The same picture again takes no more.
		expect(store.keep("c", picture("a"), [kept])).toMatchObject({
			file: kept.file,
		});
	});
});
