#!/usr/bin/env node
// A stand-in Claude CLI in stream-json mode that streams at Claude's real
// rate for as long as it runs, for the main-process load harness
// (`load.mjs`). Each message it is sent starts work that never ends: a
// paragraph grown by a text delta every STEP ms (about 50 a second), a tool
// call with its input streamed, the whole assistant message, the tool's
// result, and every few rounds a turn's result — then again.
import { createInterface } from "node:readline";

const SESSION = `00000000-0000-4000-8000-${String(process.pid).padStart(12, "0")}`;
const STEP = Number(process.env.FAKE_STEP_MS ?? "20");
let n = 0;
const uuid = () => `00000000-0000-4000-8001-${String(++n).padStart(12, "0")}`;
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = { parent_tool_use_id: null, session_id: SESSION };
const event = (e) =>
  out({ type: "stream_event", event: e, ...base, uuid: uuid() });
const WORDS =
  "the workspace has three folders under src and each one holds six modules that double and shift a value before returning it to the caller".split(
    " ",
  );

let round = 0;
async function stream() {
  for (;;) {
    const id = `msg_${process.pid}_${++round}`;
    const tool = `toolu_${process.pid}_${round}`;
    event({
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        content: [],
        model: "fake",
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 20000,
          cache_creation_input_tokens: 100,
          output_tokens: 1,
        },
      },
    });
    event({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    let text = "";
    for (let i = 0; i < 60; i++) {
      await sleep(STEP);
      const piece = `${WORDS[(round + i) % WORDS.length]}${i % 12 === 11 ? ".\n\n" : " "}`;
      text += piece;
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: piece },
      });
    }
    event({ type: "content_block_stop", index: 0 });
    event({
      type: "content_block_start",
      index: 1,
      content_block: { type: "tool_use", id: tool, name: "Bash", input: {} },
    });
    const input = JSON.stringify({
      command: `ls -la src/module${round}`,
      description: "List the module",
    });
    for (let i = 0; i < input.length; i += 8) {
      await sleep(STEP);
      event({
        type: "content_block_delta",
        index: 1,
        delta: {
          type: "input_json_delta",
          partial_json: input.slice(i, i + 8),
        },
      });
    }
    event({ type: "content_block_stop", index: 1 });
    out({
      type: "assistant",
      message: {
        id,
        type: "message",
        role: "assistant",
        model: "fake",
        content: [
          { type: "text", text },
          {
            type: "tool_use",
            id: tool,
            name: "Bash",
            input: JSON.parse(input),
          },
        ],
        usage: {
          input_tokens: 10,
          cache_read_input_tokens: 20000,
          cache_creation_input_tokens: 100,
          output_tokens: 80,
        },
      },
      ...base,
      uuid: uuid(),
    });
    event({
      type: "message_delta",
      delta: { stop_reason: "tool_use" },
      usage: { output_tokens: 80 },
    });
    event({ type: "message_stop" });
    await sleep(STEP * 5);
    out({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: tool,
            content:
              "total 8\n-rw-r--r-- 1 a a 120 core.ts\n-rw-r--r-- 1 a a 98 ui.ts",
          },
        ],
      },
      ...base,
      uuid: uuid(),
    });
    if (round % 5 === 0) {
      out({
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1000,
        duration_api_ms: 900,
        num_turns: 5,
        result: text,
        ...base,
        total_cost_usd: 0,
        usage: {
          input_tokens: 50,
          cache_creation_input_tokens: 500,
          cache_read_input_tokens: 100000,
          output_tokens: 400,
        },
        permission_denials: [],
        uuid: uuid(),
      });
      // As a person would: the next message, said back, starts the next turn.
      out({
        type: "user",
        message: { role: "user", content: "go on" },
        ...base,
        uuid: uuid(),
        isReplay: true,
      });
    }
  }
}

let streaming = false;
createInterface({ input: process.stdin }).on("line", (line) => {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (value.type === "control_request") {
    const subtype = value.request?.subtype;
    let response = {};
    if (subtype === "initialize")
      response = {
        commands: [],
        models: [{ value: "default", displayName: "Default", description: "" }],
      };
    else if (subtype === "mcp_status") response = { mcpServers: [] };
    out({
      type: "control_response",
      response: { subtype: "success", request_id: value.request_id, response },
    });
    if (subtype === "initialize")
      out({
        type: "system",
        subtype: "init",
        ...base,
        cwd: process.cwd(),
        model: "fake",
        permissionMode: "default",
        slash_commands: [],
        claude_code_version: "2.1.0",
        tools: [],
        uuid: uuid(),
      });
    return;
  }
  if (value.type === "user") {
    const content = value.message?.content;
    const text =
      typeof content === "string"
        ? content
        : (content ?? []).map((p) => p.text ?? "").join("");
    out({
      type: "user",
      message: { role: "user", content: text },
      ...base,
      uuid: uuid(),
      isReplay: true,
    });
    if (!streaming) {
      streaming = true;
      void stream();
    }
  }
});
