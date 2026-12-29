import { sshHost } from "./location.js";
import { describe, expect, it } from "vitest";
import type { WorkspaceWire, AppSnapshotWire } from "../ipc/appShell.js";
import {
  silenceLine,
  silenceRefusal,
  silenceWords,
  silenceWaitsOnPerson,
  type MachineSilence,
  type SilentWorkspace,
} from "./machineSilence.js";
import { asKnownNow } from "../main/shell/snapshotWire.js";
import { aWorkspaceId } from "./ids.testKit.js";
import { workspaceRow, agentRow } from "../ipc/appShell.testKit.js";
import type { AgentStatus } from "./agentStatus.js";
import { fakeOf } from "./fake.testKit.js";

const NOW = new Date(2030, 0, 2, 12, 40).getTime();
const SINCE = new Date(2030, 0, 2, 12, 34).getTime();
const silence = (doing: MachineSilence["doing"]): MachineSilence => ({
  since: SINCE,
  doing,
});

const on = (silent: MachineSilence): SilentWorkspace => ({
  location: { kind: "ssh", host: sshHost("build.example.com") },
  silence: silent,
});

describe("what is said of a machine that does not answer", () => {
  it("is what DevHub does about it, and of when what is shown is", () => {
    const line = silenceLine(on(silence("connecting")), NOW);
    expect(line).toContain("build.example.com に接続中…");
    // One piece: the time is not left at a line's end without its words.
    expect(line).toMatch(/12:34\u00a0時点の表示$/u);
  });

  it("names no time when it never answered", () => {
    expect(silenceLine(on({ since: undefined, doing: "asking" }), NOW)).toBe(
      "build.example.com への接続を確認中…",
    );
  });

  it("is a wait only while DevHub is doing something", () => {
    for (const doing of ["asking", "connecting", "network"] as const) {
      expect(silenceWaitsOnPerson(silence(doing))).toBe(false);
      expect(silenceLine(on(silence(doing)), NOW)).toContain("…");
    }
    for (const doing of ["sign_in", "person"] as const) {
      expect(silenceWaitsOnPerson(silence(doing))).toBe(true);
      expect(silenceWords(silence(doing))).not.toMatch(/…$/u);
    }
  });

  it("is the same to whoever is refused for it, with what comes after", () => {
    expect(
      silenceRefusal("build.example.com", "connecting", "つながれば進みます。"),
    ).toBe("build.example.com に接続中です。つながれば進みます。");
    expect(
      silenceRefusal("build.example.com", "sign_in", "終われば進みます。"),
    ).toBe(
      "build.example.com は Tailscale のサインイン待ちです（お知らせからサインインします）。終われば進みます。",
    );
  });

  it("says of a machine that waits for the network what it is, in a row", () => {
    expect(silenceWords(silence("network"))).toBe("オフライン");
  });
});

describe("a snapshot as the pages are sent it", () => {
  const agent = (id: string, status: AgentStatus, unread?: AgentStatus) =>
    agentRow(id, aWorkspaceId("w"), { drawn: { status, unread } });
  const workspace = (id: string, silent: boolean) =>
    workspaceRow(id, id, {
      agents: [
        agent("working", "working"),
        agent("idle", "idle"),
        agent("unread", "idle", "idle"),
      ],
      terminals: { status: "working" },
      ...(silent ? { silence: silence("asking") } : {}),
    });
  const snapshot = (...workspaces: WorkspaceWire[]) =>
    fakeOf<AppSnapshotWire>("AppSnapshotWire", { revision: 1, workspaces });

  it("is main's own while every machine answers", () => {
    const heard = snapshot(workspace("one", false));
    expect(asKnownNow(heard)).toBe(heard);
  });

  it("says that what a silent machine's Agents and terminals do is not known, of that machine alone", () => {
    const heard = snapshot(workspace("one", true), workspace("two", false));
    const [one, two] = asKnownNow(heard).workspaces;
    expect(two).toBe(heard.workspaces[1]);
    expect(one).not.toHaveProperty("terminals");
    expect(one!.silence).toEqual(silence("asking"));
    expect(one!.agents.map((each) => each.drawn.status)).toEqual([
      "unknown",
      "unknown",
      // It ended, and nobody has seen it: as true as before.
      "idle",
    ]);
  });

  it("keeps what its terminals ended unseen, as it keeps an Agent's", () => {
    const ended = { status: "idle", unread: "idle" } as const;
    const [one] = asKnownNow(
      snapshot({ ...workspace("one", true), terminals: ended }),
    ).workspaces;
    expect(one!.terminals).toEqual(ended);
  });
});
