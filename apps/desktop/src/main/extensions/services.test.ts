import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorkspaceInfoWire } from "../../ipc/extensionBroker.js";
import type { ToolchainRuntime } from "../runtime/runtime.js";
import { ExtensionServices, type ExtensionServicesPorts } from "./services.js";

import { ExtensionSecrets } from "./secrets.js";
import { ExtensionStorage } from "./storage.js";

const info: WorkspaceInfoWire = {
	id: "w1",
	label: "app",
	folder: "/Users/me/app",
	machine: { kind: "local" },
};

const directory = mkdtempSync(join(tmpdir(), "devhub-storage-"));

function make(
	over: Partial<Omit<ExtensionServicesPorts, "secrets" | "storage">> = {},
) {
	const said: string[] = [];
	const opened: string[] = [];
	const terminals: unknown[] = [];
	const toolchain = {
		paths: {
			toToolchain: (p: string) =>
				p.startsWith("/Users/me/app")
					? p.replace("/Users/me/app", "/workspace")
					: undefined,
			toMachine: (p: string) => p.replace("/workspace", "/Users/me/app"),
		},
	} as unknown as ToolchainRuntime;
	const machine = {
		readTextFile: (p: string) => Promise.resolve(`on disk: ${p}`),
	} as unknown as ToolchainRuntime;
	const sent: string[] = [];
	const opens: unknown[] = [];
	const attached: unknown[] = [];
	const kept = new Map<string, string>();
	const ports: ExtensionServicesPorts = {
		secrets: new ExtensionSecrets({
			label: "test",
			get: (name) => Promise.resolve(kept.get(name)),
			set: (name, value) => {
				kept.set(name, value);
				return Promise.resolve();
			},
		}),
		storage: new ExtensionStorage(directory),
		agentBeside: (workspace) =>
			workspace === "w1" ? { id: "a1", name: "Claude" } : undefined,
		workspaceOfAgent: (agent) => (agent === "a1" ? "w1" : undefined),
		sendToAgent: (agent, text) => {
			sent.push(`${agent}:${text}`);
		},
		openInEditor: (workspace, path, at, reveal, split) => {
			opens.push([workspace, path, at, reveal, ...(split ? [split] : [])]);
			return Promise.resolve();
		},
		workspaces: () => [info, { ...info, id: "w2", folder: "/elsewhere" }],
		places: () => Promise.resolve({ info, machine, toolchain }),
		theme: () => undefined,
		nameOf: () => "Sample",
		notify: (_r, _n, kind, text) => said.push(`${kind}:${text}`),
		ask: () => Promise.resolve(1),
		writeClipboard: (t) => said.push(`clip:${t}`),
		readClipboard: () => "pasted",
		openExternal: (url) => {
			opened.push(url);
			return Promise.resolve();
		},
		runTerminal: (w, argv, o) => {
			terminals.push([w, argv, o]);
			return Promise.resolve();
		},
		attachContainer: (w, ref) => {
			attached.push([w, ref]);
			return Promise.resolve();
		},
		...over,
	};
	const call = (
		member: string,
		args: unknown[],
		role: "ui" | "machine" | "toolchain" = "machine",
		workspace: string | null = "w1",
	) =>
		new ExtensionServices(ports).call({
			repository: "me/sample",
			role,
			workspace,
			reach: workspace === null ? [] : [workspace],
			member,
			args: args as never,
		});
	return { ports, call, attached, kept, sent, opens, said, opened, terminals };
}

describe("main's services (XT10)", () => {
	it("opens only http and https URLs", async () => {
		const { call, opened } = make();
		await call("browser.open", ["https://example.com/a"]);
		expect(opened).toEqual(["https://example.com/a"]);
		await expect(call("browser.open", ["file:///etc/passwd"])).rejects.toThrow(
			/http and https/u,
		);
		await expect(call("browser.open", ["nope"])).rejects.toThrow(/not a URL/u);
		expect(opened).toHaveLength(1);
	});

	it("answers ask, pick and input with the chosen id, value or text", async () => {
		const { call } = make();
		await expect(
			call("ui.ask", [
				"Stop?",
				[
					{ id: "no", label: "No" },
					{ id: "yes", label: "Yes" },
				],
			]),
		).resolves.toBe("yes");
		await expect(
			call("ui.pick", [
				[
					{ label: "a", value: 1 },
					{ label: "b", value: { x: 2 } },
				],
			]),
		).resolves.toEqual({ x: 2 });
		const dismissed = make({ ask: () => Promise.resolve(-1) });
		await expect(dismissed.call("ui.input", ["Name"])).resolves.toBeNull();
		const typed = make({ ask: () => Promise.resolve("bob") });
		await expect(typed.call("ui.input", ["Name", "x"])).resolves.toBe("bob");
	});

	it("names a toolchain part's files and folders in its place, and none outside its mounts", async () => {
		const { call } = make();
		const active = {
			file: "/Users/me/app/src/a.rs",
			languageId: "rust",
			version: 2,
			selections: [],
			mode: "normal",
		};
		await expect(
			call("ui.active", [active], "toolchain"),
		).resolves.toMatchObject({
			file: "/workspace/src/a.rs",
			workspace: { id: "w1", folder: "/workspace" },
		});
		await expect(call("ui.active", [active], "machine")).resolves.toMatchObject(
			{
				file: "/Users/me/app/src/a.rs",
			},
		);
		await expect(
			call("ui.active", [{ ...active, file: "/tmp/x" }], "toolchain"),
		).resolves.toBeNull();
	});

	it("lists Workspaces, leaving out ones a toolchain part cannot name", async () => {
		const { call } = make();
		const list = (await call("workspaces.list", [], "toolchain")) as {
			id: string;
		}[];
		expect(list.map((one) => one.id)).toEqual(["w1"]);
		await expect(call("workspaces.get", ["w9"])).rejects.toThrow(
			/not an open/u,
		);
	});

	it("runs a terminal in the machine or the toolchain, and refuses another place", async () => {
		const { call, terminals } = make();
		await call("workspace.terminal.run", [
			"w1",
			["make"],
			{ in: "toolchain", title: "build" },
		]);
		expect(terminals).toEqual([
			["w1", ["make"], { in: "toolchain", title: "build" }],
		]);
		await expect(
			call("workspace.terminal.run", ["w1", ["make"], { in: "moon" }]),
		).rejects.toThrow(/machine or toolchain/u);
		await expect(call("workspace.terminal.run", ["w1", []])).rejects.toThrow(
			/program/u,
		);
	});

	it("attaches a container by name, Compose service or dev container, and refuses the rest", async () => {
		const { call, attached } = make();
		await call("workspace.attachContainer", [
			"w1",
			{ by: "name", name: "web" },
		]);
		await call("workspace.attachContainer", [
			"w1",
			{ by: "compose", project: "app", service: "db" },
		]);
		expect(attached).toEqual([
			["w1", { by: "name", name: "web" }],
			["w1", { by: "compose", project: "app", service: "db" }],
		]);
		await expect(
			call("workspace.attachContainer", ["w1", { by: "image" }]),
		).rejects.toThrow(/named by/u);
		await expect(
			call("workspace.attachContainer", [
				"w1",
				{ by: "name", name: "web" },
				"/x",
			]),
		).rejects.toThrow(/not supported/u);
	});

	it("keeps storage per extension and, per Workspace, by folder on its machine", async () => {
		const { call } = make();
		await call("storage.set", ["k", { a: 1 }]);
		await call("workspace.storage.set", ["w1", "k", "here"]);
		await call("workspace.storage.set", ["w2", "k", "there"]);
		await expect(call("storage.get", ["k"])).resolves.toEqual({ a: 1 });
		await expect(call("workspace.storage.get", ["w1", "k"])).resolves.toBe(
			"here",
		);
		await expect(call("workspace.storage.get", ["w2", "k"])).resolves.toBe(
			"there",
		);
		// A new instance reads the file again; another extension has none of it.
		const again = make();
		await expect(
			again.call("workspace.storage.get", ["w1", "k"]),
		).resolves.toBe("here");
		await expect(
			new ExtensionServices({ ...make().ports }).call({
				repository: "me/other",
				role: "machine",
				workspace: "w1",
				reach: ["w1"],
				member: "storage.get",
				args: ["k"],
			}),
		).resolves.toBeNull();
		await call("storage.set", ["k", null]);
		expect(readFileSync(join(directory, "me__sample.json"), "utf8")).toContain(
			'"here"',
		);
		await expect(call("storage.set", [" ", "x"])).resolves.toBeNull();
		await expect(call("storage.get", [3])).rejects.toThrow(/non-empty string/u);
	});

	it("reads and writes the secret store by the name the broker gave", async () => {
		const { call, kept } = make();
		await call("secrets.set", ["docker-hub-token", "s3cret"]);
		expect(kept.get("docker-hub-token")).toBe("s3cret");
		await expect(call("secrets.get", ["docker-hub-token"])).resolves.toBe(
			"s3cret",
		);
		await expect(call("secrets.get", ["nothing"])).resolves.toBeNull();
		await expect(call("secrets.get", ["../etc"])).rejects.toThrow(
			/not a secret name/u,
		);
	});

	it("finds the Agent beside and queues text only for an Agent of a Workspace it serves", async () => {
		const { call, sent } = make();
		await expect(call("agents.beside", ["w1"])).resolves.toEqual({
			id: "a1",
			name: "Claude",
		});
		await expect(call("agents.beside", ["w2"])).rejects.toThrow(
			/not a Workspace this part serves/u,
		);
		await call("agents.send", ["a1", "please look"]);
		expect(sent).toEqual(["a1:please look"]);
		await expect(call("agents.send", ["a9", "x"])).rejects.toThrow(
			/not an Agent of a Workspace/u,
		);
		await expect(call("agents.send", ["a1", "x"], "ui", null)).rejects.toThrow(
			/not an Agent of a Workspace/u,
		);
		expect(sent).toHaveLength(1);
	});

	it("opens in the Editor at a position, a toolchain file by its machine path, and in a split", async () => {
		const { call, opens } = make();
		await call("workspace.editor.open", [
			"w1",
			"/Users/me/app/a.rs",
			{ at: { lineNumber: 4, column: 2 }, reveal: true },
		]);
		expect(opens).toEqual([
			["w1", "/Users/me/app/a.rs", { line: 4, column: 2 }, true],
		]);
		await call(
			"workspace.editor.open",
			["w1", "/Users/me/app/b.rs"],
			"toolchain",
		);
		expect(opens[1]).toEqual(["w1", "/Users/me/app/b.rs", undefined, false]);
		await call("workspace.editor.open", ["w1", "/a", { split: "vertical" }]);
		expect(opens[2]).toEqual(["w1", "/a", undefined, false, "vertical"]);
		await expect(
			call("workspace.editor.open", ["w1", "/a", { split: "diagonal" }]),
		).rejects.toThrow(/split must be/u);
	});

	it("reads a file with no buffer from the machine's disk, a toolchain's by its machine path (XT15)", async () => {
		const { call } = make();
		expect(
			await call(
				"workspace.editor.read",
				["w1", "/workspace/a.rs"],
				"toolchain",
			),
		).toEqual({ text: "on disk: /Users/me/app/a.rs" });
		expect(
			await call("workspace.editor.read", ["w1", "/Users/me/app/b.rs"]),
		).toEqual({ text: "on disk: /Users/me/app/b.rs" });
		await expect(
			call("workspace.editor.read", ["w1", "/etc/passwd"]),
		).rejects.toThrow("not in the Workspace's folder");
	});

	it("names a toolchain's paths in the other place, null for one not under a mount (XT15)", async () => {
		const { ports } = make();
		const services = new ExtensionServices(ports);
		expect(
			await services.paths("w1", ["/Users/me/app/a.rs", "/etc/x"], "place"),
		).toEqual(["/workspace/a.rs", null]);
		expect(await services.paths("w1", ["/workspace/b.rs"], "machine")).toEqual([
			"/Users/me/app/b.rs",
		]);
	});
});
