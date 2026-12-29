import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ExtensionStorage, workspaceKey } from "./storage.js";
import { machinePlace, THIS_MACHINE } from "../../model/machineId.js";

const at = (folder: string) => workspaceKey(machinePlace(THIS_MACHINE), folder);
const WAS = at("/home/user/was");
const IS = at("/home/user/is");

describe("a Workspace whose folder went elsewhere", () => {
	it("takes what each extension kept of it along, and loses nothing the new place had", async () => {
		const root = mkdtempSync(join(tmpdir(), "devhub-storage-"));
		const before = new ExtensionStorage(root);
		await before.set("alice/notes", WAS, "draft", "mine");
		await before.set("alice/notes", WAS, "only", 1);
		await before.set("alice/notes", IS, "draft", "older");
		await before.set("bob/other", WAS, "x", true);
		// A run in which neither extension was asked for yet.
		const storage = new ExtensionStorage(root);
		const moved = storage.move(WAS, IS);
		// Asked for meanwhile: it waits, and never finds the place empty.
		expect(await storage.get("alice/notes", IS, "draft")).toBe("mine");
		await moved;
		expect(await storage.get("alice/notes", IS, "only")).toBe(1);
		expect(await storage.get("bob/other", IS, "x")).toBe(true);
		expect(await storage.get("alice/notes", WAS, "draft")).toBe("older");
		expect(await storage.get("alice/notes", WAS, "only")).toBeUndefined();
	});

	it("costs only its own extension's where a file cannot be read", async () => {
		const root = mkdtempSync(join(tmpdir(), "devhub-storage-"));
		await new ExtensionStorage(root).set("bob/other", WAS, "x", true);
		writeFileSync(join(root, "alice__notes.json"), "{");
		const storage = new ExtensionStorage(root);
		await expect(storage.move(WAS, IS)).rejects.toThrow(/alice__notes\.json/u);
		expect(await storage.get("bob/other", IS, "x")).toBe(true);
	});
});
