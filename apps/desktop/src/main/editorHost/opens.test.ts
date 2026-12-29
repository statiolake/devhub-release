import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { EditorOpens } from "./opens.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const open = (path: string, wait = false) => ({ path, wait });

const m1 = { marker: "/tmp/m1", machine: THIS_MACHINE };
const m2 = { marker: "/tmp/m2", machine: machineOfHost("box") };

describe("EditorOpens", () => {
	it("holds opens until the page takes them, then sends them at once", () => {
		const opens = new EditorOpens();
		expect(opens.open(aWorkspaceId("ws-1"), open("/a"), undefined)).toBe(false);
		expect(opens.open(aWorkspaceId("ws-1"), open("/b"), undefined)).toBe(false);
		expect(opens.take(aWorkspaceId("ws-1"))).toEqual({
			opens: [open("/a"), open("/b")],
			waited: [],
		});
		expect(opens.open(aWorkspaceId("ws-1"), open("/c"), undefined)).toBe(true);
		expect(opens.take(aWorkspaceId("ws-1")).opens).toEqual([]);
	});

	it("keeps each Workspace's opens apart", () => {
		const opens = new EditorOpens();
		opens.take(aWorkspaceId("ws-1"));
		expect(opens.open(aWorkspaceId("ws-2"), open("/x"), undefined)).toBe(false);
		expect(opens.take(aWorkspaceId("ws-2")).opens).toEqual([open("/x")]);
	});

	it("answers a waited file's markers when the page says it is closed, once", () => {
		const opens = new EditorOpens();
		opens.open(aWorkspaceId("ws-1"), open("/m", true), m1);
		opens.open(aWorkspaceId("ws-1"), open("/m", true), m2);
		expect(opens.take(aWorkspaceId("ws-1")).waited).toEqual(["/m"]);
		expect(opens.closed(aWorkspaceId("ws-1"), "/m")).toEqual([m1, m2]);
		expect(opens.closed(aWorkspaceId("ws-1"), "/m")).toEqual([]);
	});

	it("ends every wait of a page that goes, and holds its next opens again", () => {
		const opens = new EditorOpens();
		opens.take(aWorkspaceId("ws-1"));
		opens.open(aWorkspaceId("ws-1"), open("/m", true), m1);
		expect(opens.pageGone(aWorkspaceId("ws-1"))).toEqual([m1]);
		expect(opens.open(aWorkspaceId("ws-1"), open("/n"), undefined)).toBe(false);
	});

	it("keeps the waits of a page discarded to be made again, and holds its opens for it", () => {
		const opens = new EditorOpens();
		opens.take(aWorkspaceId("ws-1"));
		opens.open(aWorkspaceId("ws-1"), open("/m", true), m1);
		opens.pageRetired(aWorkspaceId("ws-1"));
		expect(opens.open(aWorkspaceId("ws-1"), open("/n"), undefined)).toBe(false);
		expect(opens.take(aWorkspaceId("ws-1"))).toEqual({
			opens: [open("/n")],
			waited: ["/m"],
		});
		expect(opens.closed(aWorkspaceId("ws-1"), "/m")).toEqual([m1]);
	});
});
