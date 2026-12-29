#!/usr/bin/env node
// A stand-in `codex app-server` that streams for as long as it runs, for the
// main-process load harness (`load.mjs`). The handshake's answers are the
// captured ones (codex-greeting.capture.ndjson, matched by method); each
// `turn/start` begins work that never ends: an agent message grown by a delta
// every STEP ms, a command run, token usage, and every few rounds the turn
// completed and the next one started, as the person would.
import { spoken, STEP } from "./streamPace.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const capture = fileURLToPath(
  new URL(
    "../../src/main/agent/conversation/codex/fixtures/codex-greeting.capture.ndjson",
    import.meta.url,
  ),
);
const methods = new Map();
const results = new Map();
const notices = new Map();
let lastMethod;
for (const line of readFileSync(capture, "utf8").split("\n")) {
  if (line.startsWith("> ")) {
    const v = JSON.parse(line.slice(2));
    if (v.id !== undefined) methods.set(v.id, v.method);
    lastMethod = v.method;
  } else if (line.startsWith("< ")) {
    const v = JSON.parse(line.slice(2));
    if (v.id !== undefined && v.result !== undefined)
      results.set(methods.get(v.id), v.result);
    else if (v.method === "thread/started") notices.set("thread/start", v);
  }
}
void lastMethod;
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const thread = results.get("thread/start").thread.id;
let n = 0;
const id = () => `00000000-0000-7000-9000-${String(++n).padStart(12, "0")}`;
const note = (method, params) =>
  out({ method, params, emittedAtMs: Date.now() });

let turn;
/** The turn under way, as Codex says it. */
const turnNow = (status) => ({ id: turn, items: [], status, error: null });
const saysStarted = () => {
  note("turn/started", { threadId: thread, turn: turnNow("inProgress") });
};

async function work() {
  for (let round = 1; ; round++) {
    const msg = `msg_${process.pid}_${round}`;
    note("item/started", {
      item: { type: "agentMessage", id: msg, text: "", phase: "commentary" },
      threadId: thread,
      turnId: turn,
    });
    let text = "";
    for await (const delta of spoken((i) => `word${i}`)) {
      text += delta;
      note("item/agentMessage/delta", {
        threadId: thread,
        turnId: turn,
        itemId: msg,
        delta,
      });
    }
    note("item/completed", {
      item: { type: "agentMessage", id: msg, text, phase: "commentary" },
      threadId: thread,
      turnId: turn,
    });
    const cmd = `cmd_${process.pid}_${round}`;
    const command = {
      type: "commandExecution",
      id: cmd,
      command: "ls -la",
      cwd: process.cwd(),
      processId: null,
      status: "inProgress",
      commandActions: [],
      aggregatedOutput: null,
      exitCode: null,
      durationMs: null,
    };
    note("item/started", { item: command, threadId: thread, turnId: turn });
    for (let i = 0; i < 10; i++) {
      await sleep(STEP);
      note("item/commandExecution/outputDelta", {
        threadId: thread,
        turnId: turn,
        itemId: cmd,
        delta: `file${i}.ts\n`,
      });
    }
    note("item/completed", {
      item: {
        ...command,
        status: "completed",
        aggregatedOutput: "file0.ts\n",
        exitCode: 0,
        durationMs: 10,
      },
      threadId: thread,
      turnId: turn,
    });
    note("thread/tokenUsage/updated", {
      threadId: thread,
      turnId: turn,
      tokenUsage: {
        total: {
          totalTokens: 20000 + round * 100,
          inputTokens: 19000,
          cachedInputTokens: 18000,
          outputTokens: 1000 + round * 100,
          reasoningOutputTokens: 0,
        },
        last: {
          totalTokens: 1000,
          inputTokens: 900,
          cachedInputTokens: 800,
          outputTokens: 100,
          reasoningOutputTokens: 0,
        },
        modelContextWindow: 200000,
      },
    });
    if (round % 5 === 0) {
      note("turn/completed", {
        threadId: thread,
        turn: turnNow("completed"),
      });
      turn = id();
      saysStarted();
    }
  }
}

let working = false;
createInterface({ input: process.stdin }).on("line", (line) => {
  let v;
  try {
    v = JSON.parse(line);
  } catch {
    return;
  }
  if (v.id === undefined || v.method === undefined) return;
  if (v.method === "turn/start") {
    turn = id();
    out({
      id: v.id,
      result: {
        turn: turnNow("inProgress"),
      },
    });
    note("thread/status/changed", {
      threadId: thread,
      status: { type: "active", activeFlags: [] },
    });
    saysStarted();
    if (!working) {
      working = true;
      void work();
    }
    return;
  }
  out({
    id: v.id,
    result:
      results.get(v.method) ?? (v.method.endsWith("/list") ? { data: [] } : {}),
  });
  if (notices.has(v.method)) out(notices.get(v.method));
});
