/**
 * What DevHub says to an Agent, and how it says it to each of them.
 *
 * Two transformations, and both are here because both used to be candidates
 * for being done twice: filling in the variables, and translating the skill
 * notation for whichever agent is being spoken to.
 */

import { shippedAs } from "./configTables/agentActions.js";
import type { KnownItem, PullState } from "./github.js";
import { knownItem, aChecks } from "./github.testKit.js";
import { describe, expect, it } from "vitest";
import { errorWire } from "./failure.js";
import {
  ACTION_TRIGGERS,
  ACTION_VARIABLES,
  applySkillNotation,
  BUILT_IN_ACTIONS,
  fillVariables,
  isSmartButtonTrigger,
  renderAgentAction,
  smartButtonTriggers,
  smartButtonValues,
  unfilledIn,
  type SmartButtonRepository,
} from "./agentActions.js";

describe("the actions DevHub ships", () => {
  it("names in each wording only what its own trigger fills", () => {
    for (const action of BUILT_IN_ACTIONS)
      expect(unfilledIn(action.template, action.trigger)).toEqual([]);
  });

  /**
   * A built-in's id is what a file written years ago says, and what a person's
   * edited wording is merged onto. New actions are given a generated id now,
   * and that changed nothing here: these four are fixed for good.
   */
  it("keeps the ids it has always shipped", () => {
    expect(BUILT_IN_ACTIONS.map((action) => action.id)).toEqual([
      "issue_assignment",
      "commit_changes",
      "push_commits",
      "open_pull_request",
      "ready_draft_pull_request",
      "address_review_comments",
      "fix_ci",
      "send_ok",
    ]);
  });

  it("ships exactly one action per trigger", () => {
    // Two built-ins under one trigger would be two buttons for one condition
    // before anybody asked for a second.
    for (const trigger of ACTION_TRIGGERS) {
      expect(
        BUILT_IN_ACTIONS.filter((action) => action.trigger === trigger),
      ).toHaveLength(1);
    }
  });

  it("sends every Smart Button without a review sheet, and reviews the Issue flow's", () => {
    // A Smart Button's text is what its label says; the Issue flow's is a
    // filled-in template about something DevHub read.
    for (const action of BUILT_IN_ACTIONS) {
      expect(action.confirmBeforeSend).toBe(
        !isSmartButtonTrigger(action.trigger),
      );
    }
  });
});

/** A repository on a feature branch with nothing to do, varied per case. */
function repository(
  over: Partial<SmartButtonRepository> = {},
): SmartButtonRepository {
  return {
    branch: "feature/128-tidy",
    defaultBranch: "main",
    dirty: false,
    ahead: 0,
    pullRequest: knownItem("https://github.com/example/widget/pull/42", {
      title: "Tidy",
      pull: {
        conversations: { unresolved: 0, uncounted: 0 },
        checks: aChecks({ state: "passing", total: 3 }),
      },
    }),
    ...over,
  };
}

function withPullRequest(
  over: Partial<KnownItem>,
  pull: Partial<PullState> = {},
): SmartButtonRepository {
  const base = repository().pullRequest!;
  return repository({
    pullRequest: { ...base, ...over, pull: { ...base.pull!, ...pull } },
  });
}

/** The triggers that depend on the repository: everything but `always`. */
function conditional(
  ...args: Parameters<typeof smartButtonTriggers>
): readonly string[] {
  return smartButtonTriggers(...args).filter((trigger) => trigger !== "always");
}

describe("when a Smart Button is offered", () => {
  it("offers nothing for a repository with nothing to do", () => {
    expect(conditional("idle", repository())).toEqual([]);
  });

  it("offers commit for uncommitted changes", () => {
    expect(conditional("idle", repository({ dirty: true }))).toEqual([
      "commit",
    ]);
    // Not knowing is not dirty.
    expect(conditional("idle", repository({ dirty: undefined }))).toEqual([]);
  });

  it("offers push for commits ahead of the upstream, and not with no upstream", () => {
    expect(conditional("idle", repository({ ahead: 2 }))).toEqual(["push"]);
    expect(conditional("idle", repository({ ahead: undefined }))).toEqual([]);
  });

  it("offers a pull request on a branch with none, pushed or not", () => {
    expect(
      conditional(
        "idle",
        repository({ pullRequest: undefined, ahead: undefined }),
      ),
    ).toEqual(["pull_request"]);
  });

  it("does not offer one while GitHub has not said whether one is out", () => {
    expect(
      conditional(
        "idle",
        repository({ pullRequest: undefined, pullRequestUnknown: true }),
      ),
    ).toEqual([]);
  });

  it("does not offer a pull request from the trunk, or when the trunk is not known", () => {
    expect(
      conditional(
        "idle",
        repository({ pullRequest: undefined, branch: "main" }),
      ),
    ).toEqual([]);
    expect(
      conditional(
        "idle",
        repository({ pullRequest: undefined, defaultBranch: undefined }),
      ),
    ).toEqual([]);
  });

  it("does not offer a second pull request for a branch whose one was merged", () => {
    expect(conditional("idle", withPullRequest({ state: "merged" }))).toEqual(
      [],
    );
  });

  it("offers getting a draft ready for a draft pull request", () => {
    expect(conditional("idle", withPullRequest({ state: "draft" }))).toEqual([
      "draft_pull_request",
    ]);
  });

  it("offers review comments while some are unresolved, or went uncounted", () => {
    expect(
      conditional(
        "idle",
        withPullRequest({}, { conversations: { unresolved: 2, uncounted: 0 } }),
      ),
    ).toEqual(["unresolved_review_comments"]);
    expect(
      conditional(
        "idle",
        withPullRequest(
          {},
          { conversations: { unresolved: 0, uncounted: 30 } },
        ),
      ),
    ).toEqual(["unresolved_review_comments"]);
    // On a draft too, beside getting it ready.
    expect(
      conditional(
        "idle",
        withPullRequest(
          { state: "draft" },
          { conversations: { unresolved: 1, uncounted: 0 } },
        ),
      ),
    ).toEqual(["draft_pull_request", "unresolved_review_comments"]);
  });

  it("offers fixing CI while it fails on an open or draft pull request", () => {
    const failing = {
      state: "failing" as const,
      total: 3,
      failing: 1,
      pending: 0,
    };
    expect(
      conditional("idle", withPullRequest({}, { checks: failing })),
    ).toEqual(["ci_failing"]);
    expect(
      conditional(
        "idle",
        withPullRequest({}, { checks: { ...failing, state: "pending" } }),
      ),
    ).toEqual([]);
  });

  it("offers nothing about a pull request that is closed or merged", () => {
    for (const state of ["closed", "merged"] as const) {
      expect(
        conditional(
          "idle",
          withPullRequest(
            { state },
            {
              conversations: { unresolved: 3, uncounted: 0 },
              checks: aChecks({ state: "failing", total: 1, failing: 1 }),
            },
          ),
        ),
      ).toEqual([]);
    }
  });

  it("offers them in the order the work goes in", () => {
    expect(
      conditional(
        "idle",
        repository({
          dirty: true,
          ahead: 1,
          pullRequest: withPullRequest(
            { state: "draft" },
            {
              conversations: { unresolved: 1, uncounted: 0 },
              checks: aChecks({ state: "failing", total: 2, failing: 2 }),
            },
          ).pullRequest,
        }),
      ),
    ).toEqual([
      "commit",
      "push",
      "draft_pull_request",
      "unresolved_review_comments",
      "ci_failing",
    ]);
  });

  it("offers nothing unless the Agent is at its prompt: idle, or done but for something in the background", () => {
    const busy = repository({ dirty: true, ahead: 1 });
    for (const status of ["working", "waiting", "error", "unknown"] as const) {
      expect(conditional(status, busy)).toEqual([]);
    }
    expect(conditional("idle", busy)).toEqual(["commit", "push"]);
    // A dev server left running is no reason to hide what comes next.
    expect(conditional("background", busy)).toEqual(["commit", "push"]);
  });

  it("offers nothing for a Workspace whose repository is not known", () => {
    expect(conditional("idle", undefined)).toEqual([]);
  });

  it("always offers the always trigger while idle, repository or not, and never while busy", () => {
    expect(smartButtonTriggers("idle", repository())).toEqual(["always"]);
    expect(smartButtonTriggers("idle", undefined)).toEqual(["always"]);
    expect(smartButtonTriggers("idle", repository({ dirty: true }))).toEqual([
      "commit",
      "always",
    ]);
    for (const status of ["working", "waiting", "error"] as const) {
      expect(smartButtonTriggers(status, undefined)).toEqual([]);
    }
  });

  it("ships an OK button on the always trigger, saying OK", () => {
    const ok = shippedAs("send_ok");
    expect(ok).toMatchObject({
      displayName: "OK",
      template: "OK",
      trigger: "always",
      confirmBeforeSend: false,
    });
    expect(isSmartButtonTrigger("always")).toBe(true);
  });
});

describe("what a Smart Button's wording is filled from", () => {
  it("names the branch and the pull request", () => {
    expect(
      smartButtonValues(
        withPullRequest(
          {},
          {
            conversations: { unresolved: 4, uncounted: 0 },
            checks: aChecks({ state: "failing", total: 5, failing: 2 }),
          },
        ),
      ),
    ).toEqual({
      BRANCH: "feature/128-tidy",
      PR_URL: "https://github.com/example/widget/pull/42",
      PR_NO: "42",
      UNRESOLVED: "4",
      FAILING: "2",
    });
  });

  it("says a count read from the first page only is a lower bound", () => {
    expect(
      smartButtonValues(
        withPullRequest(
          {},
          { conversations: { unresolved: 100, uncounted: 12 } },
        ),
      )["UNRESOLVED"],
    ).toBe("100+");
  });

  it("leaves out what is not known, so the template keeps its hole", () => {
    const values = smartButtonValues(
      repository({ pullRequest: undefined, branch: undefined }),
    );
    expect(values).toEqual({});
    expect(fillVariables("{{PR_URL}} on {{BRANCH}}", values)).toBe(
      "{{PR_URL}} on {{BRANCH}}",
    );
  });

  it("fills every shipped Smart Button's wording completely for a pull request that has it all", () => {
    const values = smartButtonValues(
      withPullRequest(
        {},
        {
          conversations: { unresolved: 1, uncounted: 0 },
          checks: aChecks({ state: "failing", total: 1, failing: 1 }),
        },
      ),
    );
    for (const action of BUILT_IN_ACTIONS) {
      if (!isSmartButtonTrigger(action.trigger)) continue;
      expect(fillVariables(action.template, values)).not.toMatch(/\{\{/u);
    }
  });
});

describe("filling in a message", () => {
  it("replaces every occurrence of a name", () => {
    expect(
      fillVariables("{{A}} and {{B}}, then {{A}}", { A: "one", B: "two" }),
    ).toBe("one and two, then one");
  });

  it("leaves a name it was given no value for exactly as written", () => {
    // A hole where the number should be is a mistake somebody can see. An
    // empty string is a mistake that reads as a sentence.
    expect(fillVariables("issue {{ISSUE_NO}}", {})).toBe("issue {{ISSUE_NO}}");
  });
});

describe("the skill notation", () => {
  it("is Claude Code's slash when the agent is Claude Code", () => {
    expect(applySkillNotation("$solve-task https://x/1", "claude")).toBe(
      "/solve-task https://x/1",
    );
  });

  it("is left as written for Codex, whose notation it already is", () => {
    expect(applySkillNotation("$solve-task https://x/1", "codex")).toBe(
      "$solve-task https://x/1",
    );
  });

  it("is left as written for a command DevHub knows nothing of", () => {
    // Guessing a syntax for a program nobody has described is how a prompt
    // turns into a command that means something else.
    expect(applySkillNotation("$solve-task", "custom")).toBe("$solve-task");
  });

  /**
   * Speaking a CLI's protocol is not knowing its dialect: nothing here has
   * seen how Cursor spells a skill, so the line goes as written rather than
   * as guessed.
   */
  it("is left as written for Cursor, whose notation nobody here has seen", () => {
    expect(applySkillNotation("$solve-task", "cursor")).toBe("$solve-task");
  });

  it("only translates at the start of a line", () => {
    // A variable being talked about, and a price, are not skills.
    expect(
      applySkillNotation("read $HOME first\n$go now\ncosts $5", "claude"),
    ).toBe("read $HOME first\n/go now\ncosts $5");
  });
});

describe("a variable with no value", () => {
  it("is one DevHub fills for another trigger, named once; any other braces are the person's own text", () => {
    const text = "{{ISSUE_URL}} {{BRANCH}} {{ISSUE_URL}} {{MINE}} {{ lower }}";
    expect(unfilledIn(text, "commit")).toEqual(["ISSUE_URL"]);
    expect(unfilledIn(text, "issue")).toEqual(["BRANCH"]);
    expect(unfilledIn(text)).toEqual(["ISSUE_URL", "BRANCH"]);
  });

  it("is left in what is sent, and only what the trigger fills is filled", () => {
    const values = { BRANCH: "fix", PR_URL: "https://example.com/pull/1" };
    const said = (trigger: "commit" | "pull_request") =>
      renderAgentAction(
        {
          id: "tidy",
          display_name: "Tidy",
          trigger,
          template: "{{BRANCH}} {{PR_URL}} {{ISSUE_NO}}",
        },
        values,
        "codex",
      );
    expect(said("commit")).toBe("fix https://example.com/pull/1 {{ISSUE_NO}}");
    expect(said("pull_request")).toBe("fix {{PR_URL}} {{ISSUE_NO}}");
  });

  it("is offered by the table for every value a Smart Button has", () => {
    const values = Object.keys(
      smartButtonValues(
        withPullRequest(
          {},
          {
            conversations: { unresolved: 1, uncounted: 0 },
            checks: aChecks({ state: "failing", total: 1, failing: 1 }),
          },
        ),
      ),
    );
    const listed = Object.entries(ACTION_VARIABLES)
      .filter(([trigger]) => trigger !== "issue")
      .flatMap(([, names]) => names);
    expect(new Set(listed)).toEqual(new Set(values));
  });
});

describe("what is actually sent", () => {
  // A template somebody wrote empty in settings.toml: there is nothing to
  // send, and saying so names the action, under its own title — it used to
  // reach the page as "DevHub could not finish what it was doing."
  it("is refused, naming the action, when its wording is empty", () => {
    let thrown: unknown;
    try {
      renderAgentAction(
        {
          id: "nudge",
          display_name: "Nudge",
          template: "  \n",
          trigger: "issue",
        },
        {},
        "claude",
      );
    } catch (failure: unknown) {
      thrown = failure;
    }
    expect(errorWire(thrown)).toMatchObject({
      code: "agent_action_empty",
      detail: expect.stringContaining("「Nudge」（nudge）") as string,
    });
  });

  it("is the wording, filled in, in that agent's dialect", () => {
    expect(
      renderAgentAction(
        {
          id: "solve",
          display_name: "Solve",
          trigger: "issue",
          template:
            "$solve-task {{ISSUE_URL}}\nbranch feature/{{ISSUE_NO}}-wip",
        },
        {
          ISSUE_URL: "https://github.com/example/widget/issues/128",
          ISSUE_NO: "128",
        },
        "claude",
      ),
    ).toBe(
      "/solve-task https://github.com/example/widget/issues/128\nbranch feature/128-wip",
    );
  });
});
