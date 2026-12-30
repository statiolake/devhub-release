import { anExtension } from "../../model/ids.testKit.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ExtensionStorage, MAX_VALUE_BYTES, workspaceKey } from "./storage.js";
import { machinePlace, THIS_MACHINE } from "../../model/machineId.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const at = (folder: string) => workspaceKey(machinePlace(THIS_MACHINE), folder);
const WAS = at("/home/user/was");
const IS = at("/home/user/is");

describe("a Workspace whose folder went elsewhere", () => {
	it("takes what each extension kept of it along, and loses nothing the new place had", async () => {
		const root = makeTempDir("devhub-storage-");
		const before = new ExtensionStorage(root);
		await before.set(anExtension("alice/notes"), WAS, "draft", "mine");
		await before.set(anExtension("alice/notes"), WAS, "only", 1);
		await before.set(anExtension("alice/notes"), IS, "draft", "older");
		await before.set(anExtension("bob/other"), WAS, "x", true);
		// A run in which neither extension was asked for yet.
		const storage = new ExtensionStorage(root);
		const moved = storage.move(WAS, IS);
		// Asked for meanwhile: it waits, and never finds the place empty.
		expect(await storage.get(anExtension("alice/notes"), IS, "draft")).toBe(
			"mine",
		);
		await moved;
		expect(await storage.get(anExtension("alice/notes"), IS, "only")).toBe(1);
		expect(await storage.get(anExtension("bob/other"), IS, "x")).toBe(true);
		expect(await storage.get(anExtension("alice/notes"), WAS, "draft")).toBe(
			"older",
		);
		expect(
			await storage.get(anExtension("alice/notes"), WAS, "only"),
		).toBeUndefined();
	});

	it("costs only its own extension's where a file cannot be read", async () => {
		const root = makeTempDir("devhub-storage-");
		await new ExtensionStorage(root).set(
			anExtension("bob/other"),
			WAS,
			"x",
			true,
		);
		writeFileSync(join(root, "alice__notes.json"), "{");
		const storage = new ExtensionStorage(root);
		await expect(storage.move(WAS, IS)).rejects.toThrow(/alice__notes\.json/u);
		expect(await storage.get(anExtension("bob/other"), IS, "x")).toBe(true);
	});
});

describe("what an extension may keep", () => {
	it("is a value of at most MAX_VALUE_BYTES bytes of JSON, whatever its characters", async () => {
		const storage = new ExtensionStorage(makeTempDir("devhub-storage-"));
		const most = "a".repeat(MAX_VALUE_BYTES - 2);
		await storage.set(anExtension("alice/notes"), undefined, "k", most);
		for (const larger of [`${most}a`, "あ".repeat(MAX_VALUE_BYTES / 2)])
			await expect(
				storage.set(anExtension("alice/notes"), undefined, "k", larger),
			).rejects.toThrow(/keeps at most/u);
		expect(await storage.get(anExtension("alice/notes"), undefined, "k")).toBe(
			most,
		);
	});
});
