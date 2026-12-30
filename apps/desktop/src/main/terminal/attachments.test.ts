import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { aPageId, aPtyId, aWorkspaceId } from "../../model/ids.testKit.js";
import { AttachmentManager } from "./attachments.js";
import { CancellationToken, pageTarget } from "./ports.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { thrownBy } from "../../model/failure.testKit.js";
import { TerminalFailure } from "../../ipc/terminal.js";

it("a client is let go of only by the page and surface it was handed to", async () => {
	const stopped: string[] = [];
	const manager = new AttachmentManager({
		randomBytes,
		hosted: {
			available: true,
			open: async () => 1,
			stop: (id) => stopped.push(id),
		},
	});
	const target = pageTarget(
		THIS_MACHINE,
		aWorkspaceId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
		{
			id: aPageId("p1"),
			content: { kind: "terminal", ptyId: aPtyId("r0000000a") },
		},
		"/work",
	);
	const own = { surfaceKey: "pane", viewLabel: "page-1" };
	const size = { cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 };
	const client = { file: "tmux", args: ["attach-session"], cwd: "/", env: {} };
	const cancel = new CancellationToken();
	const receipt = await manager.attach(
		manager.beginAttach(target, own.surfaceKey, own.viewLabel, cancel),
		{
			...own,
			target,
			size,
			client,
			route: { page: {}, channelId: "c1" },
			plan: (launch) => ({ launch, ended: () => undefined }),
			pool: "pool",
			pty: { id: aPtyId("r0000000a"), stream: "here" },
		},
	);
	const held = { ...receipt, ...own };
	for (const other of [
		{ viewLabel: "page-2" },
		{ surfaceKey: "another" },
		{ targetGeneration: receipt.targetGeneration + 1 },
	]) {
		const refused = thrownBy(() => {
			manager.detach({ ...held, ...other });
		}, TerminalFailure);
		expect(refused?.code).toBe("wrong_attachment");
	}
	expect(stopped).toEqual([]);
	manager.detach(held);
	expect(stopped).toEqual([receipt.attachmentId]);
});
