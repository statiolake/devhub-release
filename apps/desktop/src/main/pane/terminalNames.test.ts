import { aPageId } from "../../model/ids.testKit.js";
import { machineOfHost, THIS_MACHINE } from "../../model/machineId.js";
import { describe, expect, it } from "vitest";
import type { PtyInfo } from "../pty/ptyServer.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { TerminalNames } from "./terminalNames.js";

const SHELL = { command: [], keep: false };
const facts = (command: string) => ({ command, cwd: "/w/api", title: "" });

describe("what a terminal is called while it starts", () => {
	it("is its shell's name, not that of what launches it, until the shell is in front", () => {
		const names = new TerminalNames(() => "/bin/bash");
		// The first of a machine: the shell that is set.
		expect(names.called(THIS_MACHINE, SHELL, "/w/api")).toBe("bash · api");
		names.read(THIS_MACHINE, [fakeOf<PtyInfo>("PtyInfo", { shell: "zsh" })]);
		expect(names.called(THIS_MACHINE, SHELL, "/w/api")).toBe("zsh · api");
		names.started(THIS_MACHINE, aPageId("t1"));
		for (const launcher of ["tmux: server", "sh"])
			expect(names.label(aPageId("t1"), facts(launcher))).toBe("zsh · api");
		expect(names.label(aPageId("t1"), facts("zsh"))).toBe("zsh · api");
		// From here a `sh` is one that the person runs.
		expect(names.label(aPageId("t1"), facts("sh"))).toBe("sh · api");
	});

	it("is not known of a container's shell, nor on a machine whose shell nothing said", () => {
		const names = new TerminalNames(() => undefined);
		names.read(THIS_MACHINE, [fakeOf<PtyInfo>("PtyInfo", { shell: "zsh" })]);
		expect(
			names.called(THIS_MACHINE, { ...SHELL, container: true }, "/w"),
		).toBeUndefined();
		expect(names.called(machineOfHost("far"), SHELL, "/w")).toBeUndefined();
	});
});
