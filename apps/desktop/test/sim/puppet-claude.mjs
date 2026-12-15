#!/usr/bin/env node
// A puppet Claude CLI for simulated use (docs/simulated-use.md). Never a
// model: it speaks the stream-json protocol DevHub drives, and what each
// turn does comes from $SIM_DIR/policy.mjs, re-imported every turn:
//
//   export async function decide({ text, role, ctx, agentId, session, cwd,
//     turn, SIM, argv }) { return [actions]; }   // the turn's actions
//   export async function quick(prompt) { return "text"; }  // claude -p
//
// Actions, run in order: { say }, { bash, background?, timeout? (ms, 120 s) }, { sleep: ms },
// { permission: { tool, input } } (asks DevHub through the control
// protocol and waits for the answer), { hold } (until ctl/<agent>/release
// exists), { manual } (until ctl/<agent>/script.json holds more actions),
// { final } (the turn's closing text). Without a policy.mjs a turn only
// says Done. It shows what DevHub does around an agent (delivery, nags,
// escalations, waits, interrupts, resume, background tasks); it cannot show
// how a model reads a prompt, so a wording problem needs a real `claude`.
// Writes puppet.log, agents/<id>/{env.json,inbox.log,io.log} under $SIM_DIR;
// a message's image blocks are listed in inbox.log under its text.
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { ownGroup, signalGroup } from "../../src/main/ownedProcess.testKit.ts";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const SIM = process.env.SIM_DIR;
const argv = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const origin = process.env.DEVHUB_ORIGIN ?? "";
const agentId = origin.split("\t").at(-1) || "none";
const ctx = process.env.DEVHUB_CONTEXT ?? "";
const plog = (line) => {
  try {
    appendFileSync(
      join(SIM, "puppet.log"),
      `${new Date().toISOString()} [${agentId.slice(0, 8)} ${ctx}] ${line}\n`,
    );
  } catch {
    // best effort
  }
};

// ---- one-shot (-p PROMPT, no stream-json): quick_text ----
if (!argv.includes("--input-format")) {
  const at = argv.indexOf("-p");
  const prompt = at >= 0 ? (argv[at + 1] ?? "") : "";
  const policy = join(SIM, "policy.mjs");
  const { quick } = existsSync(policy)
    ? await import(`${policy}?t=${Date.now()}`)
    : { quick: () => "OK" };
  const reply = await quick(prompt, { SIM });
  appendFileSync(
    join(SIM, "quick.log"),
    `${new Date().toISOString()} ----\nPROMPT: ${prompt}\nREPLY: ${reply}\n`,
  );
  process.stdout.write(`${reply}\n`);
  process.exit(0);
}

// ---- session id ----
const ri = argv.indexOf("--resume");
const resumed = ri >= 0 ? argv[ri + 1] : undefined;
const forked = argv.includes("--fork-session");
const SESSION = resumed && !forked ? resumed : randomUUID();
const role =
  /role=(\w[\w-]*)/.exec(ctx)?.[1] ?? process.env.SIM_ROLE ?? "person";
const configDir =
  process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME, ".claude");
const projDir = join(
  configDir,
  "projects",
  process.cwd().replace(/[^a-zA-Z0-9]/g, "-"),
);
mkdirSync(projDir, { recursive: true });
const sessionFile = join(projDir, `${SESSION}.jsonl`);
if (resumed && existsSync(join(projDir, `${resumed}.jsonl`)) && forked) {
  writeFileSync(
    sessionFile,
    readFileSync(join(projDir, `${resumed}.jsonl`), "utf8").replaceAll(
      resumed,
      SESSION,
    ),
  );
}
const agentDir = join(SIM, "agents", agentId);
mkdirSync(agentDir, { recursive: true });
mkdirSync(join(SIM, "ctl", agentId), { recursive: true });
// What the sim needs to act as this agent from outside (no secrets in this isolated env).
const keep = Object.fromEntries(
  Object.entries(process.env).filter(([k]) =>
    /^(DEVHUB_|PATH$|HOME$|XDG_|TMUX|SIM_)/.test(k),
  ),
);
writeFileSync(
  join(agentDir, "env.json"),
  JSON.stringify(
    { ...keep, cwd: process.cwd(), session: SESSION, argv },
    null,
    1,
  ),
);
plog(
  `start session=${SESSION} resumed=${resumed ?? "-"} forked=${forked} cwd=${process.cwd()}`,
);

let n = 0;
const uuid = () => randomUUID();
/** Every line to and from DevHub, timed: `<agentDir>/io.log`. */
const io = (dir, line) => {
  try {
    appendFileSync(
      join(agentDir, "io.log"),
      `${new Date().toISOString()} ${dir} ${line}\n`,
    );
  } catch {
    // best effort
  }
};
const out = (value) => {
  const line = JSON.stringify(value);
  io(">", line);
  process.stdout.write(`${line}\n`);
};
// The branch of the folder it runs in, as the real CLI writes it on every
// line; empty outside a repository or on a detached HEAD.
const BRANCH = (() => {
  const asked = spawnSync("git", ["branch", "--show-current"], {
    encoding: "utf8",
  });
  return asked.status === 0 ? asked.stdout.trim() : "";
})();
let lastUuid = null;
function record(type, message, extra = {}, u = uuid()) {
  appendFileSync(
    sessionFile,
    JSON.stringify({
      isSidechain: false,
      userType: "external",
      cwd: process.cwd(),
      sessionId: SESSION,
      version: "2.1.0",
      gitBranch: BRANCH,
      parentUuid: lastUuid,
      type,
      uuid: u,
      timestamp: new Date().toISOString(),
      message,
      ...extra,
    }) + "\n",
  );
  lastUuid = u;
}
const assistant = (content) => {
  const message = {
    id: `msg_${++n}`,
    type: "message",
    role: "assistant",
    model: "puppet",
    content,
  };
  out({
    type: "assistant",
    message,
    parent_tool_use_id: null,
    session_id: SESSION,
    uuid: uuid(),
  });
  record("assistant", message);
};
const say = (text) => assistant([{ type: "text", text }]);
function result(text) {
  out({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 500,
    duration_api_ms: 400,
    num_turns: 1,
    result: text,
    session_id: SESSION,
    total_cost_usd: 0,
    usage: {
      input_tokens: 100,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 20,
    },
    permission_denials: [],
    uuid: uuid(),
  });
}

// ---- control requests from DevHub, and ours to DevHub ----
const pending = new Map();
let interrupted = false;
/** The foreground command running now, killed by an interrupt. */
let foreground;
/** A command's process group, named when it starts (`ownedProcess.testKit.ts`). */
const groups = new WeakMap();
function killGroup(proc) {
  const group = groups.get(proc);
  if (group !== undefined) signalGroup(group, "SIGKILL");
}
const background = new Map(); // task_id -> {proc, description}
function reportBackground() {
  out({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [...background].map(([task_id, b]) => ({
      task_id,
      task_type: "local_bash",
      description: b.description,
    })),
    session_id: SESSION,
    uuid: uuid(),
  });
}
function ask(request) {
  const id = `puppet-${++n}`;
  out({ type: "control_request", request_id: id, request });
  return new Promise((resolve) => pending.set(id, resolve));
}

// ---- actions ----
async function bash(
  command,
  { background: bg = false, description, timeout = 120_000 } = {},
) {
  const id = `toolu_${++n}`;
  assistant([
    {
      type: "tool_use",
      id,
      name: "Bash",
      input: {
        command,
        description: description ?? command.slice(0, 60),
        ...(bg ? { run_in_background: true } : {}),
      },
    },
  ]);
  let text;
  if (bg) {
    const proc = spawn("/bin/sh", ["-c", command], {
      stdio: "ignore",
      detached: true,
    });
    groups.set(proc, ownGroup(proc));
    const taskId = `bg${n}`;
    background.set(taskId, {
      proc,
      description: description ?? command.slice(0, 60),
    });
    out({
      type: "system",
      subtype: "task_started",
      task_id: taskId,
      tool_use_id: id,
      description: description ?? command,
      task_type: "local_bash",
      is_backgrounded: true,
      session_id: SESSION,
      uuid: uuid(),
    });
    reportBackground();
    proc.on("exit", () => {
      if (background.delete(taskId)) {
        out({
          type: "system",
          subtype: "task_notification",
          task_id: taskId,
          status: "completed",
          summary: "exited",
          session_id: SESSION,
          uuid: uuid(),
        });
        reportBackground();
      }
    });
    text = `Command running in background with ID: ${taskId}`;
  } else {
    // Asynchronously, so the puppet keeps reading stdin while the command
    // runs: an interrupt or stop_task during a long foreground call (a wait
    // the wait watch is to stop) is seen and kills it, as the CLI would.
    text = await new Promise((resolve) => {
      const proc = spawn("/bin/sh", ["-c", command], {
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      groups.set(proc, ownGroup(proc));
      foreground = proc;
      let output = "";
      proc.stdout.on("data", (d) => (output += d));
      proc.stderr.on("data", (d) => (output += d));
      const timer = setTimeout(() => killGroup(proc), timeout);
      proc.on("close", (code, signal) => {
        clearTimeout(timer);
        foreground = undefined;
        resolve(code === 0 ? output : `exit ${code ?? signal}\n${output}`);
      });
    });
  }
  plog(
    `bash${bg ? " (bg)" : ""}: ${command.slice(0, 200).replace(/\n/g, "⏎")} => ${String(text).slice(0, 300).replace(/\n/g, "⏎")}`,
  );
  const message = {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: id, content: text, is_error: false },
    ],
  };
  out({
    type: "user",
    message,
    parent_tool_use_id: null,
    session_id: SESSION,
    uuid: uuid(),
  });
  record("user", message);
  return text;
}
async function permission(tool, input) {
  const id = `toolu_${++n}`;
  assistant([{ type: "tool_use", id, name: tool, input }]);
  plog(`permission ask ${tool} ${JSON.stringify(input).slice(0, 120)}`);
  const answer = await ask({
    subtype: "can_use_tool",
    tool_name: tool,
    input,
    tool_use_id: id,
    permission_suggestions: [],
  });
  plog(`permission answer ${JSON.stringify(answer).slice(0, 300)}`);
  const message = {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content: JSON.stringify(answer),
        is_error: answer?.behavior !== "allow",
      },
    ],
  };
  out({
    type: "user",
    message,
    parent_tool_use_id: null,
    session_id: SESSION,
    uuid: uuid(),
  });
  return answer;
}

async function runActions(actions, state) {
  for (const a of actions) {
    if (interrupted) {
      plog("interrupted: dropping the rest");
      return;
    }
    if (a.final) state.final = a.final;
    if (a.say) say(a.say);
    if (a.bash) state.last = await bash(a.bash, a);
    if (a.sleep) {
      for (let t = 0; t < a.sleep && !interrupted; t += 500) await sleep(500);
    }
    if (a.permission)
      state.last = await permission(a.permission.tool, a.permission.input);
    if (a.hold) {
      // wait for ctl/<agent>/release
      const f = join(SIM, "ctl", agentId, "release");
      plog("holding the turn");
      while (!existsSync(f) && !interrupted) await sleep(500);
      if (existsSync(f)) rmSync(f);
    }
    if (a.manual) {
      // wait for a hand-written script
      const f = join(SIM, "ctl", agentId, "script.json");
      plog("waiting for ctl script");
      while (!existsSync(f) && !interrupted) await sleep(500);
      if (existsSync(f)) {
        const more = JSON.parse(readFileSync(f, "utf8"));
        rmSync(f);
        await runActions(more, state);
      }
    }
  }
}

let turnNo = 0;
async function turn(text, images = []) {
  turnNo += 1;
  interrupted = false;
  appendFileSync(
    join(agentDir, "inbox.log"),
    `\n===== turn ${turnNo} session=${SESSION} ${new Date().toISOString()} ctx=${ctx}\n${text}\n${images.map((one) => `${one}\n`).join("")}`,
  );
  plog(`turn ${turnNo} <= ${text.slice(0, 160).replace(/\n/g, "⏎")}`);
  // The CLI starts streaming at once (DevHub runs it with
  // --include-partial-messages): a turn held for a script still shows output.
  out({
    type: "stream_event",
    event: {
      type: "message_start",
      message: {
        id: `msg_${++n}`,
        type: "message",
        role: "assistant",
        model: "puppet",
        content: [],
      },
    },
    parent_tool_use_id: null,
    session_id: SESSION,
    uuid: uuid(),
  });
  let actions = [];
  try {
    const policy = join(SIM, "policy.mjs");
    const { decide } = existsSync(policy)
      ? await import(`${policy}?t=${Date.now()}`)
      : { decide: () => [] };
    actions =
      (await decide({
        text,
        role,
        ctx,
        agentId,
        session: SESSION,
        cwd: process.cwd(),
        turn: turnNo,
        SIM,
        argv,
      })) ?? [];
  } catch (e) {
    plog(`policy error ${e.stack}`);
    actions = [{ say: `policy error ${e.message}` }];
  }
  const state = {};
  await runActions(actions, state);
  const final = interrupted ? "(interrupted)" : (state.final ?? "Done.");
  if (!interrupted) say(final);
  result(final);
  plog(`turn ${turnNo} end${interrupted ? " (interrupted)" : ""}`);
}

let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  io("<", line);
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return;
  }
  if (value.type === "control_response") {
    const r = value.response;
    const resolve = pending.get(r?.request_id);
    if (resolve) {
      pending.delete(r.request_id);
      resolve(r.response ?? r);
    }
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
    else if (subtype === "interrupt") {
      interrupted = true;
      plog(
        `interrupt received${foreground ? ": killing the running command" : ""}`,
      );
      if (foreground) killGroup(foreground);
    } else if (subtype === "stop_task") {
      const b = background.get(value.request.task_id);
      plog(`stop_task ${value.request.task_id} ${b ? "killing" : "unknown"}`);
      if (b) {
        killGroup(b.proc);
        background.delete(value.request.task_id);
        reportBackground();
      }
    } else if (subtype === "get_usage") {
      try {
        response = JSON.parse(readFileSync(join(SIM, "usage.json"), "utf8"));
      } catch {
        response = { rate_limits_available: false };
      }
    } else if (subtype === "background_tasks")
      response = {
        tasks: [...background].map(([task_id, b]) => ({
          task_id,
          task_type: "local_bash",
          description: b.description,
        })),
      };
    else plog(`control_request ${subtype}`);
    out({
      type: "control_response",
      response: { subtype: "success", request_id: value.request_id, response },
    });
    if (subtype === "initialize") {
      out({
        type: "system",
        subtype: "init",
        session_id: SESSION,
        cwd: process.cwd(),
        model: "puppet",
        permissionMode: "default",
        slash_commands: [],
        claude_code_version: "2.1.0",
        tools: ["Bash"],
        uuid: uuid(),
      });
    }
    return;
  }
  if (value.type === "user") {
    const content = value.message?.content;
    const text =
      typeof content === "string"
        ? content
        : (content ?? []).map((p) => p.text ?? "").join("");
    // Image blocks are logged, not read: inbox.log shows what came with the
    // words (kind and size), so a delivery's pictures can be checked.
    const images = (typeof content === "string" ? [] : (content ?? []))
      .filter((p) => p.type === "image")
      .map(
        (p) =>
          `[image ${p.source?.media_type ?? "?"} ${String(Math.floor(((p.source?.data ?? "").length * 3) / 4))} bytes]`,
      );
    const userUuid = value.uuid ?? uuid();
    out({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      session_id: SESSION,
      uuid: userUuid,
      isReplay: true,
    });
    record("user", { role: "user", content: text }, {}, userUuid);
    queue = queue
      .then(() => turn(text, images))
      .catch((e) => plog(`turn error ${e.stack}`));
  }
});
process.on("SIGTERM", () => {
  for (const b of background.values()) killGroup(b.proc);
  process.exit(0);
});
