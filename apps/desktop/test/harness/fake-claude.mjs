#!/usr/bin/env node
// A stand-in Claude CLI in stream-json mode, never a model: it answers the handshake, and
// each message with one streamed paragraph, a delta every STEP ms. A `devhub:` Markdown
// link in the message is said back at the answer's end, so a scenario has a link to
// click.
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { claudeWire, FAKE_SESSION, usageOf } from "./claudeWire.mjs";

const wire = claudeWire({
  session: FAKE_SESSION,
  model: "fake",
});
const STEP = Number(process.env.FAKE_STEP_MS ?? "60");

const ANSWER = [
  "The ",
  "workspace ",
  "has ",
  "three ",
  "folders ",
  "under ",
  "`src`. ",
  "Each ",
  "one ",
  "holds ",
  "six ",
  "modules.\n\n",
  "- ",
  "`core` ",
  "doubles ",
  "and ",
  "shifts\n",
  "- ",
  "`ui` ",
  "does ",
  "the ",
  "same\n",
  "- ",
  "`util` ",
  "too\n\n",
  "Nothing ",
  "else ",
  "needs ",
  "doing.",
];

function answerTo(text) {
  const links = text.match(/\[[^\]]*\]\(devhub:[^)\s]+\)/g) ?? [];
  return links.length === 0
    ? ANSWER
    : [...ANSWER, "\n\nSee ", ...links.map((link) => `${link} `)];
}

async function turn(answer) {
  const id = `msg_${randomUUID()}`;
  await sleep(STEP);
  wire.opened(id);
  wire.blockOpened({ type: "text", text: "" });
  for (const piece of answer) {
    await sleep(STEP);
    wire.blockGrown({ type: "text_delta", text: piece });
  }
  wire.blockClosed();
  const text = answer.join("");
  wire.assistant(id, [{ type: "text", text }]);
  wire.closed("end_turn", 40);
  wire.result(text, usageOf(100, 0, 0, 40));
}

let queue = Promise.resolve();
wire.listen({
  message: (text) => {
    queue = queue.then(() => turn(answerTo(text)));
  },
});
