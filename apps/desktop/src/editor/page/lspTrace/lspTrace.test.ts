/** The LSP trace's page side: the copy and its level, the rows, the pairs, the transcript. */

import { nextMoment } from "../../../model/waiting.testKit";
import { describe, expect, it } from "vitest";

import type {
  LspTraceEntry,
  LspTraceLevel,
  LspTraceStream,
} from "../../../ipc/extensionHost";
import {
  ALL_KINDS,
  TRACE_ANSWER_MS,
  requestState,
  rowKey,
  traceRows,
  tracePairs,
  type TraceRow,
} from "./model";
import { LspTraceStore, type TraceHosts, type TraceStream } from "./store";
import { jsonLines, transcript, versionsOf } from "./transcript";

const T0 = 1_700_000_000_000;

function entry(
  seq: number,
  at: number,
  fields: Partial<LspTraceEntry>,
): LspTraceEntry {
  return { seq, at: T0 + at, kind: "system", summary: "", ...fields };
}

/** gopls's start, its initialize, a completion answered, a hover cancelled, a definition pending. */
function goplsStream(): TraceStream {
  return {
    key: "machine/gopls/w#1",
    host: "machine+toolchain",
    server: "gopls",
    root: "/w",
    init: {
      at: T0 + 4,
      client: "DevHub",
      root: "file:///w",
      initOptions: [],
      server: "gopls v0.20.0",
      capabilities: ["completion", "hover"],
    },
    entries: [
      entry(1, 0, {
        source: "devhub",
        text: "started: /usr/bin/gopls (pid 42) in /w",
        started: true,
      }),
      entry(2, 4, {
        kind: "request",
        dir: "out",
        method: "initialize",
        id: 0,
        summary: "file:///w, DevHub",
      }),
      entry(3, 161, {
        kind: "response",
        dir: "in",
        method: "initialize",
        id: 0,
        answers: 2,
        elapsedMs: 157,
        summary: "gopls v0.20.0, 2 capabilities",
        payload: {
          serverInfo: { name: "gopls", version: "v0.20.0" },
          capabilities: {
            hoverProvider: true,
            completionProvider: {},
            renameProvider: false,
          },
        },
      }),
      entry(4, 1204, {
        kind: "request",
        dir: "out",
        method: "textDocument/completion",
        id: 7,
        doc: "file:///w/main.go",
        summary: "main.go:5:3",
        payload: { position: { line: 4, character: 2 } },
      }),
      entry(5, 1246, {
        kind: "response",
        dir: "in",
        method: "textDocument/completion",
        id: 7,
        answers: 4,
        elapsedMs: 42,
        doc: "file:///w/main.go",
        summary: "42 items, incomplete",
      }),
      entry(6, 1300, {
        kind: "request",
        dir: "out",
        method: "textDocument/hover",
        id: 8,
        doc: "file:///w/util.go",
        summary: "util.go:1:1",
      }),
      entry(7, 1310, {
        kind: "notification",
        dir: "out",
        method: "$/cancelRequest",
        cancels: 6,
        summary: "id 8",
        payload: { id: 8 },
      }),
      entry(8, 2010, { source: "stderr", text: "panic: runtime error" }),
      entry(9, 2020, {
        kind: "request",
        dir: "out",
        method: "textDocument/definition",
        id: 9,
        doc: "file:///w/main.go",
        summary: "main.go:9:1",
      }),
    ],
  };
}

function byKey(streams: readonly TraceStream[]): Map<string, TraceRow> {
  const map = new Map<string, TraceRow>();
  for (const stream of streams)
    for (const one of stream.entries) {
      const key = rowKey(stream, one.seq);
      map.set(key, { key, stream, entry: one });
    }
  return map;
}

describe("the rows", () => {
  it("filter by kind, text and document, and pair a request with its answer and its cancellation", () => {
    const stream = goplsStream();
    const all = traceRows([stream], { kinds: ALL_KINDS, text: "", doc: "" });
    expect(all).toHaveLength(9);
    expect(
      traceRows([stream], {
        kinds: new Set(["request"]),
        text: "",
        doc: "main.go",
      }).map((row) => row.entry.method),
    ).toEqual(["textDocument/completion", "textDocument/definition"]);
    expect(
      traceRows([stream], { kinds: ALL_KINDS, text: "PANIC", doc: "" }).map(
        (row) => row.entry.seq,
      ),
    ).toEqual([8]);
    const pairs = tracePairs([stream]);
    const key = (seq: number) => `${stream.key}#${String(seq)}`;
    expect(pairs.partner.get(key(4))).toBe(key(5));
    expect(pairs.partner.get(key(5))).toBe(key(4));
    expect(pairs.cancelledBy.get(key(6))).toBe(key(7));
    const rows = byKey([stream]);
    const state = (seq: number, now: number) =>
      requestState(rows.get(key(seq))!, rows, pairs, T0 + now);
    expect(state(4, 3000)).toEqual({
      kind: "answered",
      elapsedMs: 42,
      failed: false,
    });
    expect(state(6, 3000)).toEqual({ kind: "cancelled" });
    expect(state(9, 3020)).toEqual({ kind: "pending", waitedMs: 1000 });
    expect(state(9, 2020 + TRACE_ANSWER_MS + 1)).toEqual({
      kind: "unanswered",
      why: "silent",
    });
  });

  it("says a request is never answered once its server started again", () => {
    const stream = goplsStream();
    const restarted: TraceStream = {
      ...stream,
      entries: [
        ...stream.entries,
        entry(10, 2100, {
          source: "devhub",
          text: "started: /usr/bin/gopls (pid 43) in /w",
          started: true,
        }),
      ],
    };
    const pairs = tracePairs([restarted]);
    const rows = byKey([restarted]);
    expect(
      requestState(rows.get(`${stream.key}#9`)!, rows, pairs, T0 + 2200),
    ).toEqual({
      kind: "unanswered",
      why: "restarted",
    });
  });
});

describe("the transcript", () => {
  it("is a header and a line per message, the expanded ones' payloads under them", () => {
    const stream = goplsStream();
    const rows = traceRows([stream], { kinds: ALL_KINDS, text: "", doc: "" });
    const text = transcript(
      rows,
      [stream],
      new Set([`${stream.key}#4`]),
      { devhub: "0.1.0", electron: "44.12.2" },
      T0 + 3000,
    );
    expect(text).toBe(
      [
        "# DevHub LSP trace",
        "# server: gopls (gopls v0.20.0)",
        "# root: /w",
        "# host: machine+toolchain",
        "# client: DevHub; initializationOptions: (none)",
        "# capabilities: completion, hover",
        "# DevHub 0.1.0, Electron 44.12.2",
        "# → DevHub to the server, ← the server to DevHub, · DevHub, ! stderr or an anomaly (× N: said N times); time in seconds since the first line; | the line's words whole; secrets are [redacted]",
        "+0.000 · devhub: started: /usr/bin/gopls (pid 42) in /w",
        "+0.004 → initialize #0 file:///w, DevHub",
        "+0.161 ← initialize #0 157ms gopls v0.20.0, 2 capabilities",
        "+1.204 → textDocument/completion #7 main.go:5:3",
        "    {",
        '      "position": {',
        '        "line": 4,',
        '        "character": 2',
        "      }",
        "    }",
        "+1.246 ← textDocument/completion #7 42ms 42 items, incomplete",
        "+1.300 → textDocument/hover #8 util.go:1:1 (cancelled)",
        "+1.310 → $/cancelRequest id 8 (cancels it)",
        "+2.010 ! stderr: panic: runtime error",
        "+2.020 → textDocument/definition #9 main.go:9:1 (pending)",
        "",
      ].join("\n"),
    );
  });

  it("names each line's server when there are several, and the raw lines are JSON with their server", () => {
    const one = goplsStream();
    const other: TraceStream = {
      key: "ui/copilot/w#1",
      host: "ui",
      server: "copilot",
      root: "/w",
      entries: [
        entry(1, 1250, {
          kind: "notification",
          dir: "in",
          method: "window/logMessage",
          summary: "info: ready",
        }),
      ],
    };
    const rows = traceRows([one, other], {
      kinds: new Set(["notification"]),
      text: "",
      doc: "",
    });
    const text = transcript(rows, [one, other], new Set(), {}, T0);
    expect(text).toContain("# server: copilot");
    expect(text).toContain("# DevHub ?, Electron ?");
    expect(text).toContain("+0.000 [copilot] ← window/logMessage info: ready");
    expect(text).toContain(
      "+0.060 [gopls] → $/cancelRequest id 8 (cancels it)",
    );
    const lines = jsonLines(rows).trimEnd().split("\n");
    expect(
      lines.map(
        (line) => JSON.parse(line) as { server: string; method: string },
      ),
    ).toMatchObject([
      { server: "copilot", method: "window/logMessage" },
      { server: "gopls", method: "$/cancelRequest" },
    ]);
  });

  it("of a record kept while off: the header from the kept initialize, words whole, an anomaly said again counted, each line at its time", () => {
    const long = `[fetchCompletions] Request 39ee at <https://proxy.example.test/v1/engines/some-model/completions> finished with 200 status after ${"9".repeat(160)} ms`;
    const stream: TraceStream = {
      key: "ui/copilot/w#1",
      host: "ui",
      server: "copilot",
      root: "/w",
      init: {
        at: T0 - 60_000,
        client: "DevHub 0.1.0",
        root: "file:///w",
        initOptions: ["editorInfo", "editorPluginInfo"],
        server: "GitHub Copilot Language Server 1.576.0",
        capabilities: [
          "executeCommand",
          "inlineCompletion",
          "textDocumentSync",
        ],
      },
      entries: [
        entry(1, 0, {
          kind: "notification",
          dir: "in",
          method: "window/logMessage",
          summary: "warning: [relatedFiles] unknown language go",
          payload: { type: 2, message: "[relatedFiles] unknown language go" },
        }),
        entry(2, 0, {
          source: "anomaly",
          text: "the notification statusNotification, which nothing here hears",
          repeats: 6,
          lastAt: T0 + 1_364,
        }),
        entry(3, 277, {
          kind: "notification",
          dir: "in",
          method: "window/logMessage",
          summary: `info: ${long.slice(0, 159)}…`,
          payload: { type: 3, message: long },
        }),
        entry(4, 300, {
          kind: "error",
          dir: "in",
          method: "checkQuota",
          id: 3,
          summary: "-32603 internal error: Not signed in",
          payload: { code: -32603, message: "Not signed in\nsign in first" },
        }),
        entry(5, 22_446, {
          source: "devhub",
          text: "recording the conversation (a page wants the LSP trace)",
        }),
      ],
    };
    const rows = traceRows([stream], { kinds: ALL_KINDS, text: "", doc: "" });
    expect(transcript(rows, [stream], new Set(), {}, T0 + 30_000)).toBe(
      [
        "# DevHub LSP trace",
        "# server: copilot (GitHub Copilot Language Server 1.576.0)",
        "# root: /w",
        "# host: ui",
        "# client: DevHub 0.1.0; initializationOptions: editorInfo, editorPluginInfo",
        "# capabilities: executeCommand, inlineCompletion, textDocumentSync",
        "# DevHub ?, Electron ?",
        "# → DevHub to the server, ← the server to DevHub, · DevHub, ! stderr or an anomaly (× N: said N times); time in seconds since the first line; | the line's words whole; secrets are [redacted]",
        "+0.000 ← window/logMessage warning: [relatedFiles] unknown language go",
        "+0.000 ! anomaly: the notification statusNotification, which nothing here hears × 6, last +1.364",
        `+0.277 ← window/logMessage info: ${long.slice(0, 159)}…`,
        `    | ${long}`,
        "+0.300 ← error checkQuota #3 -32603 internal error: Not signed in",
        "    | Not signed in",
        "    | sign in first",
        "+22.446 · devhub: recording the conversation (a page wants the LSP trace)",
        "",
      ].join("\n"),
    );
    // A server never started, or not answered yet, says so.
    const bare: TraceStream = { ...stream, init: undefined };
    expect(
      transcript(
        traceRows([bare], { kinds: ALL_KINDS, text: "", doc: "" }),
        [bare],
        new Set(),
        {},
        T0,
      ),
    ).toContain("# capabilities: (not started)");
    const asking = {
      ...stream,
      init: { ...stream.init!, capabilities: undefined },
    };
    expect(
      transcript(
        traceRows([asking], { kinds: ALL_KINDS, text: "", doc: "" }),
        [asking],
        new Set(),
        {},
        T0,
      ),
    ).toContain("# capabilities: (no initialize answer yet)");
  });

  it("reads DevHub's and Electron's versions from the user agent", () => {
    expect(
      versionsOf(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) @devhub/desktop/0.1.0 Chrome/140.0 Electron/44.12.2 Safari/537.36",
      ),
    ).toEqual({ devhub: "0.1.0", electron: "44.12.2" });
    expect(
      versionsOf(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) DevHubHarness/0.2.0 Chrome/152.0 Electron/44.12.2 Safari/537.36",
      ),
    ).toEqual({ devhub: "0.2.0", electron: "44.12.2" });
  });
});

class FakeHosts implements TraceHosts {
  readonly levels: LspTraceLevel[] = [];
  readonly reads: (string | undefined)[] = [];
  cleared = 0;
  records = new Map<string, LspTraceStream[]>();
  traceLevel(level: LspTraceLevel): void {
    this.levels.push(level);
  }
  traceRead(host?: string) {
    this.reads.push(host);
    return Promise.resolve(
      [...this.records]
        .filter(([name]) => host === undefined || name === host)
        .map(([name, streams]) => ({ host: name, streams })),
    );
  }
  traceClear(): void {
    this.cleared++;
  }
}

describe("the page's copy", () => {
  it("is on while a view is open or the setting says so, and reads the records when it turns on", async () => {
    const hosts = new FakeHosts();
    hosts.records.set("machine", [
      { server: "gopls", root: "/w", entries: [entry(1, 0, { text: "a" })] },
    ]);
    const store = new LspTraceStore(hosts, (failure) => {
      throw failure;
    });
    store.connected("machine");
    const close = store.open();
    expect(hosts.levels).toEqual([{ on: true, full: [] }]);
    await nextMoment();
    expect(store.streams().map((one) => one.entries.length)).toEqual([1]);
    // What a host adds: a line already had replaces it.
    store.entries("machine", [
      {
        server: "gopls",
        root: "/w",
        entries: [entry(1, 0, { text: "a" }), entry(2, 1, { text: "b" })],
      },
    ]);
    expect(store.streams()[0]!.entries.map((one) => one.text)).toEqual([
      "a",
      "b",
    ]);
    store.setSetting(true);
    close();
    expect(store.on).toBe(true);
    store.setSetting(false);
    expect(store.on).toBe(false);
    expect(hosts.levels.at(-1)).toEqual({ on: false, full: [] });
    // Off, the copy stays to be read again.
    expect(store.streams()[0]!.entries).toHaveLength(2);
    store.open();
    store.setFull(["textDocument/didOpen", "", "textDocument/didOpen"]);
    expect(hosts.levels.at(-1)).toEqual({
      on: true,
      full: ["textDocument/didOpen"],
    });
  });

  it("takes a line counted again in place, by its seq, and keeps the server's initialize", async () => {
    const hosts = new FakeHosts();
    const init = {
      at: T0,
      client: "DevHub",
      root: "file:///w",
      initOptions: [],
      server: "copilot 1",
      capabilities: ["inlineCompletion"],
    };
    hosts.records.set("ui", [
      {
        server: "copilot",
        root: "/w",
        init,
        entries: [
          entry(1, 0, { source: "anomaly", text: "unheard" }),
          entry(2, 1, { text: "b" }),
        ],
      },
    ]);
    const store = new LspTraceStore(hosts, (failure) => {
      throw failure;
    });
    store.connected("ui");
    store.open();
    await nextMoment();
    store.entries("ui", [
      {
        server: "copilot",
        root: "/w",
        entries: [
          entry(1, 0, {
            source: "anomaly",
            text: "unheard",
            repeats: 2,
            lastAt: T0 + 5,
          }),
          entry(3, 6, { text: "c" }),
        ],
      },
    ]);
    const [copy] = store.streams();
    expect(
      copy!.entries.map((one) => [one.seq, one.text, one.repeats]),
    ).toEqual([
      [1, "unheard", 2],
      [2, "b", undefined],
      [3, "c", undefined],
    ]);
    expect(copy!.init).toEqual(init);
  });

  it("keeps a host's earlier end's copy apart from its new one, and clears both ends", async () => {
    const hosts = new FakeHosts();
    const store = new LspTraceStore(hosts, (failure) => {
      throw failure;
    });
    store.connected("machine");
    store.open();
    await nextMoment();
    store.entries("machine", [
      {
        server: "gopls",
        root: "/w",
        entries: [entry(5, 0, { text: "before the crash" })],
      },
    ]);
    // The host started again counts from 1.
    hosts.records.set("machine", [
      {
        server: "gopls",
        root: "/w",
        entries: [entry(1, 10, { text: "after" })],
      },
    ]);
    store.connected("machine");
    await nextMoment();
    expect(hosts.reads).toEqual([undefined, "machine"]);
    expect(
      store.streams().map((one) => one.entries.map((e) => e.text)),
    ).toEqual([["before the crash"], ["after"]]);
    store.clear();
    expect(hosts.cleared).toBe(1);
    expect(store.streams().every((one) => one.entries.length === 0)).toBe(true);
  });

  it("shows one server when asked by name", () => {
    const store = new LspTraceStore(new FakeHosts(), () => undefined);
    const before = store.asked.at;
    store.ask("gopls");
    expect(store.asked).toEqual({ server: "gopls", at: before + 1 });
  });
});
