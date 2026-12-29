/**
 * A state that a function answers is asked of that function: the raw field
 * it is read from is tested in its owner alone. The places that ask another
 * question of the same field are named, each with what it asks.
 */
import { describe, expect, it } from "vitest";
import { shippedSources } from "./sourceImports.testKit.js";

interface Asked {
  /** The function that answers, and the file it is in. */
  readonly by: string;
  readonly owner: string;
  /** The raw test, as it is written. */
  readonly raw: RegExp;
  /** The files that ask something else of the field, by what they ask. */
  readonly others: Readonly<Record<string, string>>;
}

const ASKED: readonly Asked[] = [
  {
    by: "turnReadable, hasConversation",
    owner: "model/turns.ts",
    raw: /presentation [!=]== "(?:gui|tui)"/u,
    others: {
      "main/shell/agentHosts.ts": "how its CLI is started",
      "main/shell/agentStarts.ts": "how its CLI is started",
      "main/shell/taskManagerFeed.ts": "what it is called in a list",
      "model/tasksStorage/old/beforeTasks.ts": "whether a value read is one",
      "shell/agents/AgentPane.tsx": "which surface is drawn",
      "web/WebApp.tsx": "which surface is drawn",
    },
  },
  {
    by: "answeredByLeader",
    owner: "model/escalations.ts",
    raw: /answer\??\.by [!=]== undefined/u,
    others: {},
  },
  {
    by: "earlierIds, agentNow",
    owner: "model/taskAgents.ts",
    raw: /\.ranAs\b(?!`)/u,
    others: {},
  },
  {
    by: "isMember, memberAgentOf",
    owner: "model/taskAgents.ts",
    raw: /\btask\.member\b/u,
    others: {},
  },
  {
    by: "Plan.taskState",
    owner: "model/plan.ts",
    raw: /pending\((?:taskRef\([^()]*(?:\([^()]*\))?\)|[^()]*)\)\.length/u,
    others: {},
  },
  {
    by: "isClosing",
    owner: "model/close.ts",
    raw: /close\??\.kind [!=]== "running"/u,
    others: {},
  },
  {
    by: "rateSpent",
    owner: "model/githubBudget.ts",
    raw: /\bremaining [!=]== 0 &&/u,
    others: {},
  },
  {
    by: "standsSame",
    owner: "model/github.ts",
    raw: /isItemOpen\([^()]*\) && isItemOpen\(/u,
    others: {},
  },
  {
    by: "tabOnScreen",
    owner: "model/layoutShape.ts",
    raw: /\btabs\[(?:\w+\.)*active\]/u,
    others: {},
  },
  {
    by: "isPane",
    owner: "model/layoutShape.ts",
    raw: /kind === "pane" && [\w.]+\.id === /u,
    others: {},
  },
  {
    by: "isOperated",
    owner: "model/browserCommands.ts",
    raw: /\.actor [!=]== undefined/u,
    others: {},
  },
];

describe("a state a function answers", () => {
  const sources = shippedSources();

  it.each(ASKED)("is asked of $by", ({ owner, raw, others }) => {
    const read = sources
      .filter(({ text }) => raw.test(text))
      .map(({ path }) => path)
      .sort();
    expect(read).toEqual([owner, ...Object.keys(others)].sort());
  });
});
