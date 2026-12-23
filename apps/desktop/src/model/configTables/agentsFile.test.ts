import { describe, expect, it } from "vitest";
import { defaultConfig, parseConfig } from "../config.js";
import { codeOf, pathOf, MINIMAL } from "../config.testKit.js";
import { configOntoDocument } from "../configWriting.js";
import { CONFIG_SCHEMA_VERSION } from "./index.js";

describe("[agents] ask_before_commands and [agents.antigravity]", () => {
  const source = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n${lines}\n`;

  it("ask before the remote shells, and start Antigravity in Auto, unless told otherwise", () => {
    const { agents } = parseConfig(source(""));
    expect(agents.ask_before_commands).toEqual([
      "ssh",
      "scp",
      "sftp",
      "rsync",
      "mosh",
    ]);
    expect(agents.antigravity).toEqual({ mode: "auto" });
  });

  it("are read and written back, an empty list included", () => {
    const config = parseConfig(
      source(
        '[agents]\nask_before_commands = []\n[agents.antigravity]\nmode = "plan"',
      ),
    );
    const again = parseConfig(configOntoDocument(MINIMAL, config)).agents;
    expect(again.ask_before_commands).toEqual([]);
    expect(again.antigravity).toEqual({ mode: "plan" });
  });

  it("refuse a command that is rule syntax, and a mode Antigravity does not have", () => {
    const command = source('[agents]\nask_before_commands = ["ssh", "ssh *"]');
    expect(codeOf(() => parseConfig(command))).toBe("invalid_ask_command");
    expect(pathOf(() => parseConfig(command))).toBe(
      "agents.ask_before_commands[1]",
    );
    const mode = source('[agents.antigravity]\nmode = "yolo"');
    expect(codeOf(() => parseConfig(mode))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(mode))).toBe("agents.antigravity.mode");
  });
});

describe("the model, effort and mode new sessions start on, as [agents.claude] and [agents.codex] say", () => {
  const source = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n${lines}\n`;

  it("names a concrete model and effort for each CLI when the file does not say", () => {
    const { agents } = parseConfig(source(""));
    for (const cli of ["claude", "codex"] as const) {
      expect(agents[cli].model).not.toBe("");
      expect(agents[cli].effort).not.toBe("");
      // Both CLIs start in their Auto mode unless told otherwise.
      expect(agents[cli].mode).toBe("auto");
    }
  });

  it("reads each key, the other keeping its default, and writes them back as read", () => {
    const text = source(
      '[agents.claude]\neffort = "max"\n[agents.codex]\nmodel = "gpt-x"',
    );
    const config = parseConfig(text);
    expect(config.agents.claude).toEqual({
      model: defaultConfig().agents.claude.model,
      effort: "max",
      mode: "auto",
    });
    expect(config.agents.codex.model).toBe("gpt-x");
    const saved = configOntoDocument(text, {
      ...config,
      agents: {
        ...config.agents,
        claude: { model: "haiku", effort: "low", mode: "acceptEdits" },
        codex: { ...config.agents.codex, mode: "read-only" },
      },
    });
    expect(parseConfig(saved).agents.claude).toEqual({
      model: "haiku",
      effort: "low",
      mode: "acceptEdits",
    });
    expect(parseConfig(saved).agents.codex.mode).toBe("read-only");
    expect(parseConfig(saved).agents.codex.model).toBe("gpt-x");
  });

  it("refuses an effort Claude does not take and a model that is not one word, naming the key", () => {
    const effort = source('[agents.claude]\neffort = "ultra"');
    expect(codeOf(() => parseConfig(effort))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(effort))).toBe("agents.claude.effort");
    const model = source('[agents.codex]\nmodel = "two words"');
    expect(codeOf(() => parseConfig(model))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(model))).toBe("agents.codex.model");
  });

  it("refuses a mode the CLI does not have, naming the key", () => {
    // Codex's modes are its own: Claude's names are not among them.
    const codex = source('[agents.codex]\nmode = "acceptEdits"');
    expect(codeOf(() => parseConfig(codex))).toBe("invalid_cli_default");
    expect(pathOf(() => parseConfig(codex))).toBe("agents.codex.mode");
    const claude = source('[agents.claude]\nmode = "full-access"');
    expect(pathOf(() => parseConfig(claude))).toBe("agents.claude.mode");
  });

  it("refuses a key it does not know", () => {
    const text = source('[agents.claude]\nmodle = "opus"');
    expect(codeOf(() => parseConfig(text))).toBe("unknown_key");
    expect(pathOf(() => parseConfig(text))).toBe("agents.claude.modle");
  });
});

describe("going on after a usage limit, as [agents] says", () => {
  const withAgents = (lines: string) =>
    `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n${lines}\n`;

  it("is on, with 続けて, when the file does not say", () => {
    const { agents } = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n`,
    );
    expect(agents.resume_after_limit).toBe(true);
    expect(agents.resume_after_limit_message).toBe("続けて");
    expect(defaultConfig().agents.resume_after_limit_message).toBe("続けて");
  });

  it("auto-compacts by default, also for a file without the keys, and keeps an explicit false", () => {
    const bare = parseConfig(
      `version = ${String(CONFIG_SCHEMA_VERSION)}\n[agents]\n`,
    ).agents;
    expect(bare.auto_compact_before_cache_expiry).toBe(true);
    expect(bare.auto_compact_min_tokens).toBe(100_000);
    expect(bare.auto_compact_lead_seconds).toBe(60);
    const off = parseConfig(
      withAgents(
        "auto_compact_before_cache_expiry = false\nauto_compact_min_tokens = 5000",
      ),
    ).agents;
    expect(off.auto_compact_before_cache_expiry).toBe(false);
    expect(off.auto_compact_min_tokens).toBe(5000);
  });

  it("reads both keys, and writes them back as read", () => {
    const source = withAgents(
      'resume_after_limit = false\nresume_after_limit_message = "Please go on"',
    );
    const config = parseConfig(source);
    expect(config.agents.resume_after_limit).toBe(false);
    expect(config.agents.resume_after_limit_message).toBe("Please go on");
    const saved = configOntoDocument(source, {
      ...config,
      agents: {
        ...config.agents,
        resume_after_limit_message: "続けてください",
      },
    });
    expect(parseConfig(saved).agents).toEqual({
      ...config.agents,
      resume_after_limit_message: "続けてください",
    });
  });

  it("refuses an empty message, naming the key", () => {
    for (const message of ['""', '"   "', '"a\\u0000b"']) {
      const source = withAgents(`resume_after_limit_message = ${message}`);
      expect(codeOf(() => parseConfig(source))).toBe("invalid_resume_message");
      expect(pathOf(() => parseConfig(source))).toBe(
        "agents.resume_after_limit_message",
      );
    }
  });

  it("refuses a switch that is not true or false", () => {
    const source = withAgents('resume_after_limit = "yes"');
    expect(codeOf(() => parseConfig(source))).toBe("invalid_type");
    expect(pathOf(() => parseConfig(source))).toBe("agents.resume_after_limit");
  });
});
