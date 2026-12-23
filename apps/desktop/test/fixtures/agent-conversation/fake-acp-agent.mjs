#!/usr/bin/env node
/**
 * A stand-in ACP agent, written on the official TypeScript SDK
 * (`@agentclientprotocol/sdk`), for `acpAgent.test.ts`: it speaks the Agent
 * Client Protocol on stdio as any agent declared `kind = "acp"` would, so
 * what DevHub writes and reads is what the SDK itself writes and accepts.
 * Never a model: what it does is named by the prompt's words.
 *
 * - `hello`: two streamed text chunks, then `end_turn`.
 * - `edit`: a tool call, a `session/request_permission` for it, and the
 *   call completed or failed by the option the client chose.
 * - `read <path>`, `write <path>`, `terminal`: an `fs/read_text_file`,
 *   `fs/write_text_file` or `terminal/create` request, whose answer (or
 *   refusal) it says back as text.
 * - `odd`: a notification and a request of methods no client knows.
 * - `wait`: a turn that runs until `session/cancel`, then `cancelled`.
 * - `crash`: it says so on stderr and exits with code 3.
 * - `work`: a tool call run and completed, a line of text, and what the turn
 *   spent, as OpenCode reports it.
 * - `talk`: a line of text and nothing else.
 *
 * Given a goal by DevHub (`goalKeeper.ts`), it does what the objective's
 * words name, in that turn and in each it is sent back to work for.
 *
 * `FAKE_ACP_AUTH=required` makes `session/new` refuse for want of sign-in
 * (`auth_required`), as an agent not signed in does.
 */

import process from "node:process";
import { Readable, Writable } from "node:stream";
import { setTimeout } from "node:timers";
import {
  agent,
  methods,
  ndJsonStream,
  RequestError,
} from "@agentclientprotocol/sdk";

let sessions = 0;
let worked = 0;
/** The words of the goal DevHub gave each session. */
const goals = new Map();
/** The cancel of the turn running, by session. */
const running = new Map();

async function update(client, sessionId, update) {
  await client.notify(methods.client.session.update, { sessionId, update });
}

async function say(client, sessionId, text) {
  await update(client, sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
}

/** What a request to the client came to, in words. */
async function asked(promise) {
  try {
    return `answered: ${JSON.stringify(await promise)}`;
  } catch (error) {
    return `refused: ${error?.code ?? "?"} ${error?.message ?? String(error)}`;
  }
}

const app = agent({ name: "fake-acp-agent" })
  .onRequest(methods.agent.initialize, () => ({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      sessionCapabilities: { resume: {} },
    },
    authMethods: [
      {
        id: "fake-login",
        name: "Fake login",
        description: "Run `fake-acp-agent --login` in a terminal",
      },
    ],
    agentInfo: { name: "fake-acp", title: "Fake ACP Agent", version: "0.0.1" },
  }))
  .onRequest(methods.agent.session.new, () => {
    if (process.env.FAKE_ACP_AUTH === "required") {
      throw RequestError.authRequired();
    }
    sessions += 1;
    return { sessionId: `sess-${String(sessions)}` };
  })
  .onRequest(methods.agent.session.resume, ({ params }) => {
    if (!/^sess-\d+$/u.test(params.sessionId)) {
      throw RequestError.sessionNotFound(params.sessionId);
    }
    return {};
  })
  .onNotification(methods.agent.session.cancel, ({ params }) => {
    running.get(params.sessionId)?.();
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const { sessionId } = params;
    const words = params.prompt
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(" ")
      .trim();
    const objective = /^次の目標に[\s\S]*\n目標: ([\s\S]+)$/u.exec(words)?.[1];
    if (objective !== undefined) goals.set(sessionId, objective);
    const [command, argument] = (
      words.startsWith("目標はまだ")
        ? (goals.get(sessionId) ?? words)
        : (objective ?? words)
    ).split(/\s+/u);
    switch (command) {
      case "hello":
        await say(client, sessionId, "Hel");
        await say(client, sessionId, "lo");
        return { stopReason: "end_turn" };
      case "edit": {
        const toolCall = {
          toolCallId: "call-1",
          title: "Edit a.txt",
          kind: "edit",
          status: "pending",
          rawInput: { path: "a.txt" },
        };
        await update(client, sessionId, {
          sessionUpdate: "tool_call",
          ...toolCall,
        });
        const answer = await client.request(
          methods.client.session.requestPermission,
          {
            sessionId,
            toolCall,
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        );
        const allowed =
          answer.outcome.outcome === "selected" &&
          answer.outcome.optionId === "allow";
        await update(client, sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          status: allowed ? "completed" : "failed",
        });
        return { stopReason: "end_turn" };
      }
      case "read":
        await say(
          client,
          sessionId,
          await asked(
            client.request(methods.client.fs.readTextFile, {
              sessionId,
              path: argument,
            }),
          ),
        );
        return { stopReason: "end_turn" };
      case "write":
        await say(
          client,
          sessionId,
          await asked(
            client.request(methods.client.fs.writeTextFile, {
              sessionId,
              path: argument,
              content: "written by the fake agent\n",
            }),
          ),
        );
        return { stopReason: "end_turn" };
      case "terminal":
        await say(
          client,
          sessionId,
          await asked(
            client.request(methods.client.terminal.create, {
              sessionId,
              command: "echo",
              args: ["hi"],
            }),
          ),
        );
        return { stopReason: "end_turn" };
      case "odd":
        await client.notify("_fake/odd_notice", { sessionId });
        await say(
          client,
          sessionId,
          await asked(client.request("_fake/odd_request", { sessionId })),
        );
        return { stopReason: "end_turn" };
      case "wait":
        await say(client, sessionId, "waiting");
        await new Promise((resolve) => running.set(sessionId, resolve));
        running.delete(sessionId);
        return { stopReason: "cancelled" };
      case "work": {
        const toolCallId = `work-${String((worked += 1))}`;
        await update(client, sessionId, {
          sessionUpdate: "tool_call",
          toolCallId,
          title: "Run the tests",
          kind: "execute",
          status: "in_progress",
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        await update(client, sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: "completed",
        });
        await say(client, sessionId, `worked (${String(worked)})`);
        return {
          stopReason: "end_turn",
          usage: { inputTokens: 900, outputTokens: 100, totalTokens: 1000 },
        };
      }
      case "talk":
        await say(client, sessionId, "I would run the tests next.");
        return { stopReason: "end_turn" };
      case "crash":
        process.stderr.write("fake agent crashed on purpose\n");
        process.exit(3);
        return { stopReason: "end_turn" };
      default:
        throw RequestError.invalidParams(
          undefined,
          `no such command: ${words}`,
        );
    }
  });

const connection = app.connect(
  ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)),
);
await connection.closed;
