// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { AppSnapshot } from "../ipc/appShell";
import { CHANNELS } from "../ipc/contract";
import { wireParse, wireStringify } from "../ipc/webWire";
import {
  createWebBridge,
  type PhoneUi,
  type PushStream,
  type Transport,
} from "./bridge";
import { createRouter } from "./router";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

const desktopSnapshot = {
  revision: 4,
  selection: {
    context: { kind: "workspace", workspaceId: "W" },
    presentation: "full",
  },
  layout: { kind: "editor", editorKey: "W" },
  workspaces: [],
} as unknown as AppSnapshot;

function fixture(options: { readonly openOnDesktop?: boolean } = {}) {
  window.history.replaceState(null, "", "/agents");
  const router = createRouter(window);
  const calls: { name: string; args: readonly unknown[]; extra?: unknown }[] =
    [];
  const transport: Transport = {
    call: (name, args, extra) => {
      calls.push({ name, args, ...(extra === undefined ? {} : { extra }) });
      if (name === "getSnapshot") return Promise.resolve(desktopSnapshot);
      if (name === "dispatch")
        return Promise.resolve({ kind: "updated", snapshot: desktopSnapshot });
      if (name === "conversation.attach")
        return Promise.resolve({ transcript: {}, revision: 1 });
      return Promise.resolve(undefined);
    },
  };
  const listeners = new Map<string, (payload: unknown) => void>();
  let reopened = () => undefined as void;
  const stream: PushStream = {
    id: () => Promise.resolve("S1"),
    on: (channel, listener) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
    onReopened: (listener) => {
      reopened = listener;
      return () => undefined;
    },
  };
  const desktop: string[] = [];
  const asked: { title: string; detail: string }[] = [];
  const menus: unknown[] = [];
  const ui: PhoneUi = {
    menu: (request) => {
      menus.push(request);
      return Promise.resolve("copy");
    },
    confirmOnDesktop: (what) => {
      asked.push(what);
      return Promise.resolve(options.openOnDesktop ?? true);
    },
    onDesktop: (message) => desktop.push(message),
  };
  const bridge = createWebBridge({
    transport,
    stream,
    router,
    raiseFailure: () => undefined,
    ui,
  });
  return {
    router,
    calls,
    bridge,
    desktop,
    asked,
    menus,
    push: (channel: string, payload: unknown) =>
      listeners.get(channel)?.(payload),
    reopen: () => reopened(),
  };
}

describe("the phone's bridge", () => {
  it("keeps the selection on the phone: a tap moves its address, never the window", async () => {
    const { bridge, router, calls } = fixture();
    await bridge.getSnapshot();
    const outcome = await bridge.dispatch({
      type: "select_context",
      context: { kind: "agent", agentId: "A1" },
      reason: "explicit",
    });
    expect(router.current()).toEqual({ kind: "agent", agentId: "A1" });
    expect(calls.map((each) => each.name)).toEqual(["getSnapshot"]);
    expect(outcome.snapshot.selection.context).toEqual({
      kind: "agent",
      agentId: "A1",
    });
    expect(outcome.snapshot.layout).toEqual({
      kind: "agent",
      agentKey: "agent:A1",
    });
    await bridge.dispatch({ type: "navigate_history", direction: "back" });
    expect(calls.map((each) => each.name)).toEqual(["getSnapshot"]);
  });

  it("draws the window's pushes with the phone's own selection", async () => {
    const { bridge, router, push } = fixture();
    router.navigate({ kind: "agent", agentId: "A2" });
    const seen: AppSnapshot[] = [];
    bridge.onSnapshot((snapshot) => seen.push(snapshot));
    push(CHANNELS.snapshotChanged, { ...desktopSnapshot, revision: 5 });
    expect(seen.at(-1)?.revision).toBe(5);
    expect(seen.at(-1)?.selection.context).toEqual({
      kind: "agent",
      agentId: "A2",
    });
  });

  it("sends every other intent to DevHub, as the window does", async () => {
    const { bridge, calls } = fixture();
    for (const intent of [
      { type: "mark_agent_unread", agentId: "A1" },
      { type: "stop_agent", agentId: "A1" },
      { type: "rename_agent", agentId: "A1", displayName: "x" },
    ])
      await bridge.dispatch(intent as never);
    expect(
      calls.map((each) => (each.args[0] as { type: string }).type),
    ).toEqual(["mark_agent_unread", "stop_agent", "rename_agent"]);
  });

  it("runs on the desktop what the desktop shows, and says so on the phone", async () => {
    const { bridge, calls, desktop } = fixture();
    await bridge.openModal({ kind: "agent-rename", agentId: "A1" });
    await bridge.closeWorkspace("W");
    await bridge.conversation.continueInTerminal("A1");
    await bridge.attachContainer("W");
    await bridge.dispatch({ type: "open_workspace_picker" });
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      ["openModal", { kind: "agent-rename", agentId: "A1" }],
      ["closeWorkspace", "W"],
      ["conversation.continueInTerminal", "A1"],
      ["attachContainer", "W"],
      ["dispatch", { type: "open_workspace_picker" }],
    ]);
    expect(desktop).toEqual([
      "That is open in DevHub on the desktop.",
      "Closing the Workspace in DevHub on the desktop: if it has work to lose, DevHub asks there.",
      "The Agent goes on in a terminal in DevHub on the desktop.",
      "The container is chosen in DevHub on the desktop.",
      "The Workspace picker is open in DevHub on the desktop.",
    ]);
  });

  it("shows the file a link opens, and opens it on the desktop only when asked to", async () => {
    const yes = fixture();
    await yes.bridge.conversation.openFile("A1", "/w/a.ts", {
      kind: "lines",
      from: 3,
      to: 9,
    });
    await yes.bridge.openLinkedFile("W", "/w/b.ts", undefined);
    expect(yes.asked.map((each) => each.detail)).toEqual([
      "/w/a.ts:3-9",
      "/w/b.ts",
    ]);
    expect(yes.calls.map((each) => each.name)).toEqual([
      "conversation.openFile",
      "openLinkedFile",
    ]);
    expect(yes.desktop).toEqual([
      "/w/a.ts:3-9 is open in the Editor on the desktop.",
      "/w/b.ts is open in the Editor on the desktop.",
    ]);
    const no = fixture({ openOnDesktop: false });
    await no.bridge.openOrchestratorFile("/w/c.ts");
    expect(no.asked).toHaveLength(1);
    expect(no.calls).toEqual([]);
  });

  it("reads an answer's pictures and files as the window does", async () => {
    const { bridge, calls } = fixture();
    await bridge.conversation.resolvePaths("A1", "/w", ["a.png"]);
    await bridge.conversation.readEmbedFile("A1", "/w/a.png");
    await bridge.conversation.embedSignature("A1", "/w/a.png");
    await bridge.conversation.send("A1", "look", [
      {
        mediaType: "image/png",
        source: { kind: "data", base64: "AAAA" },
        label: "shot.png",
      },
    ]);
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      ["conversation.resolvePaths", "A1", "/w", ["a.png"]],
      ["conversation.readEmbedFile", "A1", "/w/a.png"],
      ["conversation.embedSignature", "A1", "/w/a.png"],
      [
        "conversation.command",
        "A1",
        {
          kind: "send",
          text: "look",
          images: [
            {
              mediaType: "image/png",
              source: { kind: "data", base64: "AAAA" },
              label: "shot.png",
            },
          ],
        },
      ],
    ]);
  });

  it("draws a row's menu on the page, and stops the browser by switching it off", async () => {
    const { bridge, calls, menus } = fixture();
    const request = {
      items: [{ id: "copy", label: "Copy" }],
      at: { x: 1, y: 2 },
    };
    expect(await bridge.showContextMenu(request)).toBe("copy");
    expect(menus).toEqual([request]);
    await bridge.web.setBrowserMode("W", "secret");
    await bridge.web.stopBrowser("W");
    expect(calls.map((each) => [each.name, ...each.args])).toEqual([
      ["browser.setMode", "W", "secret"],
      ["browser.setMode", "W", "off"],
    ]);
  });

  it("refuses only what has no way to the phone yet", async () => {
    const { bridge } = fixture();
    await expect(
      bridge.terminal.attach("A1", {} as never, () => undefined),
    ).rejects.toThrow(/not available on the phone/);
    await expect(bridge.voice.begin({} as never)).rejects.toThrow(
      /not available on the phone/,
    );
  });

  it("attaches over its stream, hands each Agent its events, and attaches again when the stream is new", async () => {
    const { bridge, calls, push, reopen } = fixture();
    const events: unknown[] = [];
    let restarted = 0;
    await bridge.conversation.attach(
      "A1",
      (revision, event) => events.push([revision, event]),
      () => {
        restarted += 1;
      },
    );
    expect(calls.at(-1)).toEqual({
      name: "conversation.attach",
      args: ["A1"],
      extra: { stream: "S1" },
    });
    push("conversation.events", [
      ["A1", 2, { kind: "a" }],
      ["A9", 3, { kind: "b" }],
    ]);
    expect(events).toEqual([[2, { kind: "a" }]]);
    reopen();
    expect(restarted).toBe(1);
    await bridge.conversation.interrupt("A1");
    expect(calls.at(-1)).toEqual({
      name: "conversation.command",
      args: ["A1", { kind: "interrupt" }],
    });
  });
});

describe("bytes on the phone's wire", () => {
  it("travel as base64 and arrive as bytes again", () => {
    const bytes = new Uint8Array([0, 1, 254, 255]);
    const text = wireStringify({ value: { mediaType: "image/png", bytes } });
    expect(text).toContain('"$bytes":"AAH+/w=="');
    const back = wireParse(text) as { value: { bytes: Uint8Array } };
    expect(back.value.bytes).toBeInstanceOf(Uint8Array);
    expect([...back.value.bytes]).toEqual([0, 1, 254, 255]);
  });
});

describe("the person's pictures from the phone", () => {
  it("go with an answer and an instruction as their bytes, in the call's arguments", async () => {
    const { bridge, calls } = fixture();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await bridge.answerEscalation(3, "B 案", "B 案", [
      { name: "photo.jpg", bytes },
    ]);
    await bridge.sendOrchestratorInstruction(7, "見て", [
      { name: "shot.png", bytes },
    ]);
    const [answer, instruction] = calls.slice(-2);
    expect(answer).toEqual({
      name: "answerEscalation",
      args: [3, "B 案", "B 案", [{ name: "photo.jpg", bytes }]],
    });
    expect(instruction).toEqual({
      name: "sendOrchestratorInstruction",
      args: [7, "見て", [{ name: "shot.png", bytes }]],
    });
    // On the wire as the phone posts it, and bytes again on the desktop.
    const back = wireParse(
      wireStringify({ call: instruction!.name, args: instruction!.args }),
    ) as { args: [number, string, { name: string; bytes: Uint8Array }[]] };
    expect(back.args[2][0]!.bytes).toBeInstanceOf(Uint8Array);
    expect([...back.args[2][0]!.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("the questions answered on the phone", () => {
  it("are held for the person by the page's stream, as the window's are", async () => {
    const { bridge, calls } = fixture();
    await bridge.setEscalationDrafts([3]);
    expect(calls.at(-1)).toEqual({
      name: "setEscalationDrafts",
      args: [[3]],
      extra: { stream: "S1" },
    });
  });
});
