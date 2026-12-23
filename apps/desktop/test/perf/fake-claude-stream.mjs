#!/usr/bin/env node
// A stand-in Claude CLI in stream-json mode that streams at Claude's real
// rate for as long as it runs, for the main-process load harness
// (`load.mjs`). Each message it is sent starts work that never ends: a
// paragraph grown by a text delta every STEP ms (about 50 a second), a tool
// call with its input streamed, the whole assistant message, the tool's
// result, and every few rounds a turn's result — then again.
import { claudeWire, usageOf } from "../harness/claudeWire.mjs";

const wire = claudeWire({
  session: `00000000-0000-4000-8000-${String(process.pid).padStart(12, "0")}`,
  model: "fake",
});
const STEP = Number(process.env.FAKE_STEP_MS ?? "20");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const WORDS =
  "the workspace has three folders under src and each one holds six modules that double and shift a value before returning it to the caller".split(
    " ",
  );

let round = 0;
async function stream() {
  for (;;) {
    const id = `msg_${process.pid}_${++round}`;
    const tool = `toolu_${process.pid}_${round}`;
    wire.opened(id, usageOf(10, 100, 20000, 1));
    wire.blockOpened({ type: "text", text: "" });
    let text = "";
    for (let i = 0; i < 60; i++) {
      await sleep(STEP);
      const piece = `${WORDS[(round + i) % WORDS.length]}${i % 12 === 11 ? ".\n\n" : " "}`;
      text += piece;
      wire.blockGrown({ type: "text_delta", text: piece });
    }
    wire.blockClosed();
    wire.blockOpened(
      { type: "tool_use", id: tool, name: "Bash", input: {} },
      1,
    );
    const input = JSON.stringify({
      command: `ls -la src/module${round}`,
      description: "List the module",
    });
    for (let i = 0; i < input.length; i += 8) {
      await sleep(STEP);
      wire.blockGrown(
        { type: "input_json_delta", partial_json: input.slice(i, i + 8) },
        1,
      );
    }
    wire.blockClosed(1);
    wire.assistant(
      id,
      [
        { type: "text", text },
        { type: "tool_use", id: tool, name: "Bash", input: JSON.parse(input) },
      ],
      usageOf(10, 100, 20000, 80),
    );
    wire.closed("tool_use", 80);
    await sleep(STEP * 5);
    wire.user([
      {
        type: "tool_result",
        tool_use_id: tool,
        content:
          "total 8\n-rw-r--r-- 1 a a 120 core.ts\n-rw-r--r-- 1 a a 98 ui.ts",
      },
    ]);
    if (round % 5 === 0) {
      wire.result(text, usageOf(50, 500, 100000, 400), { turns: 5 });
      // As a person would: the next message, said back, starts the next turn.
      wire.user("go on");
    }
  }
}

let streaming = false;
wire.listen({
  message: () => {
    if (streaming) return;
    streaming = true;
    void stream();
  },
});
