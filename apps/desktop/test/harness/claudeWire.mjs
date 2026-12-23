// What DevHub hears from Claude's CLI in stream-json mode, for the stand-ins
// that are never a model (`fake-claude.mjs`, `../perf/fake-claude-stream.mjs`,
// `../sim/puppet-claude.mjs`): the handshake, each line's envelope, and the
// reading of what DevHub sends. What a turn does is the stand-in's own. The
// shapes are those of
// `src/main/agent/conversation/fixtures/claude-permission-turn.ndjson`.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

/** What is answered to a control request, unless the stand-in answers it itself. */
const ANSWERS = {
  initialize: {
    commands: [],
    models: [{ value: "default", displayName: "Default", description: "" }],
  },
  mcp_status: { mcpServers: [] },
  get_usage: { rate_limits_available: false },
};

/** A turn's usage, of which only the numbers differ. */
export const usageOf = (input, created, read, output) => ({
  input_tokens: input,
  cache_creation_input_tokens: created,
  cache_read_input_tokens: read,
  output_tokens: output,
});

/**
 * One CLI's output: `session` is its session's id, `model` and `tools` what
 * it says it has; `wrote` hears each line written.
 */
export function claudeWire({ session, model, tools = [], wrote }) {
  const out = (value) => {
    const line = JSON.stringify(value);
    wrote?.(line);
    process.stdout.write(`${line}\n`);
  };
  const said = (value) =>
    out({
      parent_tool_use_id: null,
      session_id: session,
      uuid: randomUUID(),
      ...value,
    });
  const event = (one) => said({ type: "stream_event", event: one });
  const message = (id, content, usage) => ({
    id,
    type: "message",
    role: "assistant",
    model,
    content,
    ...(usage === undefined ? {} : { usage }),
  });
  const system = (subtype, more) =>
    out({
      type: "system",
      subtype,
      ...more,
      session_id: session,
      uuid: randomUUID(),
    });
  const user = (content, more = {}) => {
    const one = { role: "user", content };
    said({ type: "user", message: one, ...more });
    return one;
  };
  return {
    out,
    system,
    user,
    /** The message `id` is being written. */
    opened: (id, usage) =>
      event({ type: "message_start", message: message(id, [], usage) }),
    blockOpened: (content_block, index = 0) =>
      event({ type: "content_block_start", index, content_block }),
    blockGrown: (delta, index = 0) =>
      event({ type: "content_block_delta", index, delta }),
    blockClosed: (index = 0) => event({ type: "content_block_stop", index }),
    /** The message being written is, `output_tokens` long. */
    closed: (stop_reason, output_tokens) => {
      event({
        type: "message_delta",
        delta: { stop_reason },
        usage: { output_tokens },
      });
      event({ type: "message_stop" });
    },
    /** The message `id` whole. */
    assistant: (id, content, usage) => {
      const one = message(id, content, usage);
      said({ type: "assistant", message: one });
      return one;
    },
    /** The turn is over. */
    result: (
      text,
      usage,
      { failed = false, turns = 1, ms = 1000, apiMs = 900 } = {},
    ) =>
      out({
        type: "result",
        subtype: "success",
        is_error: failed,
        duration_ms: ms,
        duration_api_ms: apiMs,
        num_turns: turns,
        result: text,
        session_id: session,
        total_cost_usd: 0,
        usage,
        permission_denials: [],
        uuid: randomUUID(),
      }),
    /**
     * Read what DevHub sends. A message is said back, as the CLI does, and
     * given to `message` as its text, its id and its content. `control` may
     * answer a control request itself; `answered` hears the answer to one of
     * the stand-in's own, `read` every line.
     */
    listen: ({ message: heard, control, answered, read }) => {
      createInterface({ input: process.stdin }).on("line", (line) => {
        read?.(line);
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          return;
        }
        if (value.type === "control_response") answered?.(value.response);
        if (value.type === "control_request") {
          const subtype = value.request?.subtype;
          out({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: value.request_id,
              response:
                control?.(subtype, value.request) ?? ANSWERS[subtype] ?? {},
            },
          });
          if (subtype === "initialize")
            system("init", {
              cwd: process.cwd(),
              model,
              permissionMode: "default",
              slash_commands: [],
              claude_code_version: "2.1.0",
              tools,
            });
        }
        if (value.type === "user") {
          const content = value.message?.content ?? [];
          const text =
            typeof content === "string"
              ? content
              : content.map((part) => part.text ?? "").join("");
          const uuid = value.uuid ?? randomUUID();
          user(text, { uuid, isReplay: true });
          heard(text, uuid, typeof content === "string" ? [] : content);
        }
      });
    },
  };
}
