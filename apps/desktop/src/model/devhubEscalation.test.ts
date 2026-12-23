import { describe, expect, it } from "vitest";
import type { EntryId, TranscriptEntry } from "./conversation.js";
import {
  activityExcerpt,
  transcriptExcerpt,
  transcriptSection,
} from "./devhubEscalation.js";

const id = (text: string) => text as EntryId;

const user = (text: string): TranscriptEntry => ({
  kind: "user",
  id: id(`u-${text}`),
  parent: null,
  text,
  images: [],
  origin: "injection",
  rewindable: true,
});

const assistant = (
  blocks: Extract<TranscriptEntry, { kind: "assistant" }>["blocks"],
  parent: string | null = null,
): TranscriptEntry => ({
  kind: "assistant",
  id: id(`a-${String(Math.random())}`),
  parent: parent === null ? null : id(parent),
  blocks,
  streaming: false,
});

const tool = (
  title: string,
  status: "succeeded" | "failed" | "denied",
  stderr?: string,
): TranscriptEntry =>
  ({
    kind: "tool",
    id: id(`t-${title}`),
    parent: null,
    tool: "Bash",
    title,
    input: {},
    status,
    output:
      stderr === undefined
        ? undefined
        : [
            {
              kind: "command",
              exitCode: 1,
              output: "",
              stderr,
              interrupted: false,
            },
          ],
    spawns: undefined,
    background: undefined,
    outsideSandbox: false,
    plan: undefined,
    change: undefined,
  }) as unknown as TranscriptEntry;

describe("transcriptExcerpt", () => {
  // The master: 「直前のtranscript」 showed no [assistant] message — an
  // assistant entry keeps its words in text blocks, never in `text`.
  it("carries the agent's words from its text blocks, and not its thinking", () => {
    const text = transcriptExcerpt([
      user("テストを直して"),
      assistant([
        { kind: "thinking", text: "考え中" },
        { kind: "text", markdown: "テストを直しました。" },
      ]),
    ]);
    expect(text).toBe(
      "[user] テストを直して\n[assistant] テストを直しました。",
    );
  });

  // 「[tool] の行はノイズ」: tool calls are left out, line by line.
  it("leaves the tool calls out", () => {
    const text = transcriptExcerpt([
      user("ビルドして"),
      tool("Bash: pnpm build", "succeeded"),
      tool("Bash: ls", "failed", "ls: cannot access"),
      assistant([{ kind: "text", markdown: "ビルドしました。" }]),
    ]);
    expect(text).toBe("[user] ビルドして\n[assistant] ビルドしました。");
    expect(text).not.toContain("[tool");
  });

  it("keeps a failure as one line only where it is the cause: nothing the agent said after it", () => {
    const text = transcriptExcerpt([
      assistant([{ kind: "text", markdown: "push します。" }]),
      tool("Bash: git push", "failed", "rejected: non-fast-forward\nhint: …"),
      {
        kind: "turn-end",
        id: id("end"),
        outcome: "failed",
        detail: "API error",
        usage: undefined,
        durationMs: undefined,
        stopped: undefined,
        answers: [],
      },
    ]);
    expect(text).toBe(
      [
        "[assistant] push します。",
        "[tool error] Bash: git push: rejected: non-fast-forward",
        "[turn failed] API error",
      ].join("\n"),
    );
  });

  it("leaves a subagent's own entries out", () => {
    expect(
      transcriptExcerpt([
        assistant([{ kind: "text", markdown: "subagent words" }], "t-Task"),
      ]),
    ).toBeUndefined();
  });

  it("is undefined with no words at all", () => {
    expect(transcriptExcerpt([tool("Bash: ls", "succeeded")])).toBeUndefined();
  });

  it("the section keeps the tail, past the tools that no longer take its room", () => {
    const entries = [
      assistant([{ kind: "text", markdown: "最初の言葉" }]),
      ...Array.from({ length: 200 }, (_, at) =>
        tool(`Bash: step ${String(at)}`, "succeeded"),
      ),
      assistant([{ kind: "text", markdown: "最後の言葉" }]),
    ];
    const section = transcriptSection("agent=a", transcriptExcerpt(entries)!);
    expect(section).toContain("[assistant] 最初の言葉");
    expect(section).toContain("[assistant] 最後の言葉");
  });
});

describe("activityExcerpt", () => {
  it("shows tool lines with foreground/background, status and age, and the background task list", () => {
    const tool = {
      kind: "tool",
      id: "t1" as EntryId,
      parent: null,
      tool: "Bash",
      title: "Bash: sleep 600",
      input: { command: "sleep 600" },
      target: { text: "sleep 600", as: "command" },
      status: "running",
      output: undefined,
      spawns: undefined,
      background: undefined,
      outsideSandbox: false,
      plan: undefined,
      change: undefined,
    } as unknown as TranscriptEntry;
    const text = activityExcerpt(
      [tool],
      [
        {
          id: "b1",
          kind: "shell",
          title: "dev server",
          call: undefined,
          startedAt: 0,
          stoppable: true,
        },
      ],
      15 * 60_000,
      () => 9 * 60_000,
    );
    expect(text).toContain("[tool Bash] sleep 600 (foreground, running, 9m)");
    expect(text).toContain("- shell: dev server (15m)");
  });
});
