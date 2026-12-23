import { describe, expect, it } from "vitest";
import {
  commandAskGap,
  DEFAULT_ASK_BEFORE_COMMANDS,
  isAskCommand,
  withCommandAsks,
} from "./commandAsk.js";
import { sdkOptionsFromArgv } from "../main/agent/conversation/claude/sdkOptions.js";

/** The settings a command line leaves Claude with: the last it is given. */
function settingsOf(args: readonly string[]): unknown {
  const at = args.lastIndexOf("--settings");
  return JSON.parse(args[at + 1] ?? "null");
}

describe("withCommandAsks", () => {
  it("gives Claude a rule that asks for each command, after the arguments", () => {
    expect(withCommandAsks(["--model", "opus"], ["ssh", "git push"])).toEqual([
      "--model",
      "opus",
      "--settings",
      '{"permissions":{"ask":["Bash(ssh *)","Bash(git push *)"]}}',
    ]);
  });

  it("adds nothing for an empty list", () => {
    expect(withCommandAsks(["--model", "opus"], [])).toEqual([
      "--model",
      "opus",
    ]);
  });

  it("carries the profile's own inline settings, in either spelling", () => {
    const own = JSON.stringify({
      language: "ja",
      permissions: { allow: ["Bash(ls *)"], ask: ["Bash(rm *)"] },
    });
    for (const args of [["--settings", own], [`--settings=${own}`]])
      expect(settingsOf(withCommandAsks(args, ["ssh"]))).toEqual({
        language: "ja",
        permissions: {
          allow: ["Bash(ls *)"],
          ask: ["Bash(rm *)", "Bash(ssh *)"],
        },
      });
  });

  it("leaves one --settings, and says each rule once", () => {
    const once = withCommandAsks(
      ["--settings", '{"language":"ja"}', "--effort", "high"],
      ["ssh"],
    );
    expect(once).toEqual([
      "--effort",
      "high",
      "--settings",
      '{"language":"ja","permissions":{"ask":["Bash(ssh *)"]}}',
    ]);
    expect(withCommandAsks(once, ["ssh"])).toEqual(once);
  });

  it("reaches a GUI Agent as the SDK's settings", () => {
    const args = withCommandAsks(["--settings={}"], ["ssh"]);
    expect(sdkOptionsFromArgv(args).settings).toBe(
      '{"permissions":{"ask":["Bash(ssh *)"]}}',
    );
  });

  it("leaves a profile's settings file as it is", () => {
    const args = ["--settings", "~/claude.json"];
    expect(withCommandAsks(args, ["ssh"])).toEqual(args);
  });
});

describe("commandAskGap", () => {
  it("says which profiles the list does not reach, and why", () => {
    expect(commandAskGap("claude", [])).toBeUndefined();
    expect(commandAskGap("claude", ["--settings", "{}"])).toBeUndefined();
    expect(commandAskGap("claude", ["--settings", "a.json"])).toBe(
      "settings_file",
    );
    expect(commandAskGap("codex", [])).toBe("cli");
    expect(commandAskGap("acp", ["acp"])).toBe("cli");
  });
});

describe("isAskCommand", () => {
  it("takes a command's first words, and nothing a rule would read as its own syntax", () => {
    for (const command of [...DEFAULT_ASK_BEFORE_COMMANDS, "git push"])
      expect(isAskCommand(command)).toBe(true);
    for (const command of ["", " ssh", "ssh *", "ssh)", "a  b", "a\nb", "a,b"])
      expect(isAskCommand(command)).toBe(false);
  });
});
