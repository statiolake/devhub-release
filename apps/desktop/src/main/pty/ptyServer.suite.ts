/**
 * What the parts above the port count on of any PTY server (`ptyServer.ts`),
 * asked of every one there is: tmux's on a real tmux
 * (`test/pty/tmux/tmuxPtyServer.real.test.ts`), and the one the tests above
 * the port run on (`fakePtyServer.test.ts`). What only a real program shows
 * (its keys, its screen, how it ends) is the real one's alone.
 */

import type { PtyId } from "../../model/ptyId.js";
import { anAgentId, aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { aPtySpec } from "./ptyServer.testKit.js";
import { describe, expect, it } from "vitest";
import type { PtyServer, PtySpec } from "./ptyServer.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaf1");

export function describePtyServer(
	name: string,
	/** A server with nothing on it, and a folder on its machine. */
	make: () => { readonly server: PtyServer; readonly root: string },
): void {
	describe(name, () => {
		const made = () => {
			const { server, root } = make();
			const agent: PtySpec = aPtySpec({
				id: AGENT,
				owner: { kind: "agent", agentId: AGENT },
				workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000f1"),
				root,
				command: { file: "/bin/cat", args: [], env: {} },
			});
			const terminal = (id: PtyId, command?: PtySpec["command"]): PtySpec => ({
				id,
				owner: { kind: "terminal" },
				workspaceId: agent.workspaceId,
				root,
				...(command === undefined ? {} : { command }),
				keepAfterExit: false,
			});
			const of = async (id: string) =>
				(await server.list()).find((one) => one.id === id);
			return { server, agent, terminal, of };
		};

		it("lists what was started, in its folder, by its kind, at the size nobody has set yet", async () => {
			const { server, agent, of } = made();
			await server.spawn(agent);
			expect(await of(AGENT)).toMatchObject({
				id: AGENT,
				kind: "agent",
				workspaceId: agent.workspaceId,
				cwd: agent.root,
				cols: 80,
				rows: 24,
				title: "",
			});
			await server.resize(AGENT, { cols: 100, rows: 30 });
			expect(await of(AGENT)).toMatchObject({ cols: 100, rows: 30 });
			expect((await server.processes()).ptys.map((one) => one.id)).toEqual([
				AGENT,
			]);
		});

		it("refuses a start under an id that runs, and leaves the one that runs alone", async () => {
			const { server, agent, of } = made();
			await server.spawn(agent);
			const pid = (await of(AGENT))?.pid;
			await expect(server.spawn(agent)).rejects.toMatchObject({
				code: "conflict",
			});
			expect((await server.list()).map((one) => one.pid)).toEqual([pid]);
		});

		it("runs a command again in the same PTY, and only a command, in its own Workspace", async () => {
			const { server, agent, of } = made();
			await server.spawn(agent);
			const pid = (await of(AGENT))?.pid;
			await server.respawn(agent);
			const again = await server.list();
			expect(again.map((one) => one.id)).toEqual([AGENT]);
			expect(again[0]?.pid).not.toBe(pid);
			const { command: _, ...shell } = agent;
			await expect(server.respawn(shell)).rejects.toMatchObject({
				code: "failed",
			});
			await expect(
				server.respawn({
					...agent,
					workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000f2"),
				}),
			).rejects.toMatchObject({ code: "conflict" });
			expect((await of(AGENT))?.pid).toBe(again[0]?.pid);
		});

		it("ends one that runs, and takes one that is gone for ended", async () => {
			const { server, agent } = made();
			await server.spawn(agent);
			await server.kill(AGENT);
			expect(await server.list()).toEqual([]);
			await expect(server.kill(AGENT)).resolves.toBeUndefined();
		});

		it("refuses everything else asked of one that is not there", async () => {
			const { server, agent } = made();
			// Another runs, so the server itself is there to ask.
			await server.spawn({
				...agent,
				id: anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaf2"),
			});
			for (const ask of [
				() => server.respawn(agent),
				() => server.resize(AGENT, { cols: 100, rows: 30 }),
				() => server.input(AGENT, { kind: "text", text: "x" }),
				() => server.signal(AGENT, "INT"),
				() => server.text(AGENT, "screen"),
				() => server.snapshot(AGENT),
			])
				await expect(ask()).rejects.toMatchObject({ code: "conflict" });
		});

		it("says the shell of a terminal started as the login shell, and of no other", async () => {
			const { server, agent, terminal, of } = made();
			await server.spawn(terminal(aPageId("rshell001")));
			await server.spawn(terminal(aPageId("rcmd00001"), agent.command));
			await server.spawn(agent);
			expect((await of("rshell001"))?.shell).toMatch(/^[a-z]+$/u);
			expect((await of("rcmd00001"))?.shell).toBeUndefined();
			expect((await of(AGENT))?.shell).toBeUndefined();
			// By the program's name, not the path it was started by.
			await expect
				.poll(async () => (await of("rcmd00001"))?.command)
				.toBe("cat");
		});
	});
}
