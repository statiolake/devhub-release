/**
 * The one grammar of an Issue reference and the one resolution of which
 * repository it means (`issueReferences.ts`).
 */

import { describe, expect, it } from "vitest";
import {
  issueMentions,
  issueReferenceUrl,
  itemReferencesOf,
  knownRepositories,
  LOOK_BACK,
  readIssueMentions,
  type IssueContext,
  type IssueEvidence,
} from "./issueReferences.js";

const DEVHUB = { owner: "example", repository: "devhub" };
const HERE: IssueContext = {
  current: DEVHUB,
  known: [
    DEVHUB,
    { owner: "example", repository: "widget" },
    { owner: "acme", repository: "tracker" },
    { owner: "acme", repository: "shared" },
    { owner: "example", repository: "shared" },
    { owner: "acme", repository: "twice" },
    { owner: "other", repository: "twice" },
  ],
};

/** Each mention as written, and each as resolved with its rule. */
function read(text: string, context = HERE, earlier?: IssueEvidence) {
  const mentions = issueMentions(text);
  const { resolutions, evidence } = readIssueMentions(
    mentions,
    context,
    earlier,
  );
  return {
    evidence,
    found: mentions.map((mention, index) => {
      const { repository, by } = resolutions[index]!;
      const where =
        repository === undefined
          ? "-"
          : `${repository.owner}/${repository.repository}`;
      return `${text.slice(mention.start, mention.end)} → ${where}${by === undefined ? "" : ` (${by})`}`;
    }),
  };
}

const written = (text: string) =>
  issueMentions(text).map((one) => text.slice(one.start, one.end));

describe("the grammar", () => {
  it("is #12, repo#12 and owner/repo#12, inside a word, CJK either side", () => {
    expect(written("#12 widget#3 my-org/widget.js#7 (#128)を #9、")).toEqual([
      "#12",
      "widget#3",
      "my-org/widget.js#7",
      "#128",
      "#9",
    ]);
  });

  it("does not run on from a path, an entity, a hash or a hyphen, nor into a word", () => {
    expect(
      written("a/b/c#12 &#12; ##12 #12a #0 #012 x@#9 -x#3 #12345678901"),
    ).toEqual([]);
  });

  it("is no colour, heading, anchor or line", () => {
    expect(
      written("#fff #a1b2c3 # 12 ## 2. Steps #usage src/a.ts#L12 #L12"),
    ).toEqual([]);
  });

  it("reads a github.com Issue or pull request URL as evidence, and no other URL", () => {
    const text =
      "See https://github.com/acme/tracker/pull/5#issuecomment-1. and https://example.com/a#12 https://github.com/acme/tracker";
    expect(issueMentions(text)).toEqual([
      {
        repository: { owner: "acme", repository: "tracker" },
        number: 5,
        start: 4,
        end: 57,
        url: true,
      },
    ]);
  });
});

describe("a reference that names its repository", () => {
  it("is as written with an owner, known clone or not", () => {
    expect(read("nobody/nothing#4").found).toEqual([
      "nobody/nothing#4 → nobody/nothing (written)",
    ]);
  });

  it("takes a bare name's owner from the one clone of that name", () => {
    expect(read("tracker#4 Widget#5").found).toEqual([
      "tracker#4 → acme/tracker (clone)",
      "Widget#5 → example/widget (clone)",
    ]);
  });

  it("of several owners' clones takes the current repository's owner's, else none", () => {
    expect(read("shared#4 twice#5").found).toEqual([
      "shared#4 → example/shared (clone)",
      "twice#5 → -",
    ]);
  });

  it("names nothing by a name no clone has: C#7, PR#12, a.ts#12, page.html#3", () => {
    expect(read("C#7 PR#12 a.ts#12 page.html#3").found).toEqual([
      "C#7 → -",
      "PR#12 → -",
      "a.ts#12 → -",
      "page.html#3 → -",
    ]);
  });

  it("knows the current repository's name with no clone listed", () => {
    expect(read("devhub#4", { current: DEVHUB, known: [] }).found).toEqual([
      "devhub#4 → example/devhub (clone)",
    ]);
  });
});

describe("a bare number", () => {
  it("seen for the first time is the current repository's, and nothing without one", () => {
    expect(read("#12").found).toEqual(["#12 → example/devhub (current)"]);
    expect(read("#12", { current: undefined, known: [] }).found).toEqual([
      "#12 → -",
    ]);
  });

  it("written before with its repository is that repository's: a URL, repo#n, owner/repo#n", () => {
    expect(
      read(
        "https://github.com/acme/tracker/issues/7 widget#8 other/place#9 then #7 #8 #9",
      ).found.slice(3),
    ).toEqual([
      "#7 → acme/tracker (seen)",
      "#8 → example/widget (seen)",
      "#9 → other/place (seen)",
    ]);
  });

  it("seen under two repositories takes the latest mention", () => {
    expect(read("acme/tracker#7 example/widget#7 #7").found[2]).toBe(
      "#7 → example/widget (seen)",
    );
  });

  it("next in sequence to a known number takes its repository, and a run goes on", () => {
    expect(read("acme/tracker#210, #211, #212 and #209; #214").found).toEqual([
      "acme/tracker#210 → acme/tracker (written)",
      "#211 → acme/tracker (sequence)",
      "#212 → acme/tracker (sequence)",
      "#209 → acme/tracker (sequence)",
      "#214 → example/devhub (current)",
    ]);
  });

  it("between two repositories' numbers takes the one mentioned latest; its own number seen wins over both", () => {
    expect(read("acme/tracker#10 example/widget#12 #11").found[2]).toBe(
      "#11 → example/widget (sequence)",
    );
    expect(
      read("other/place#11 acme/tracker#10 example/widget#12 #11").found[3],
    ).toBe("#11 → other/place (seen)");
  });

  it("is not moved by a repository merely named nearby", () => {
    expect(read("acme/tracker#7 fixed, see #300").found[1]).toBe(
      "#300 → example/devhub (current)",
    );
  });

  it("nothing before says anything about is read by the rest of the text", () => {
    expect(read("#211, #210 (acme/tracker#209) #5").found).toEqual([
      "#211 → acme/tracker (sequence)",
      "#210 → acme/tracker (sequence)",
      "acme/tracker#209 → acme/tracker (written)",
      "#5 → example/devhub (current)",
    ]);
  });

  it("is read by the evidence handed in, and what came before in the text wins over it", () => {
    const { evidence } = read("acme/tracker#7");
    expect(read("#7 #8", HERE, evidence).found).toEqual([
      "#7 → acme/tracker (seen)",
      "#8 → acme/tracker (sequence)",
    ]);
    expect(read("example/widget#7 #7", HERE, evidence).found[1]).toBe(
      "#7 → example/widget (seen)",
    );
  });

  it(`looks back ${LOOK_BACK} mentions and no further`, () => {
    const filler = (count: number) =>
      Array.from({ length: count }, () => "example/widget#1000").join(" ");
    expect(
      read(`acme/tracker#7 ${filler(LOOK_BACK - 1)} #7`).found.at(-1),
    ).toBe("#7 → acme/tracker (seen)");
    expect(read(`acme/tracker#7 ${filler(LOOK_BACK)} #7`).found.at(-1)).toBe(
      "#7 → example/devhub (current)",
    );
  });
});

describe("the clones DevHub knows", () => {
  it("are each Workspace's origin and where it numbers its Issues, once each", () => {
    expect(
      knownRepositories([
        {
          repositoryUrl: "https://github.com/me/fork",
          issueRepository: { owner: "acme", repository: "tracker" },
        },
        { issueRepository: { owner: "Acme", repository: "Tracker" } },
        {},
      ]),
    ).toEqual([
      { owner: "acme", repository: "tracker" },
      { owner: "me", repository: "fork" },
    ]);
  });
});

describe("the URL", () => {
  it("is github.com's, and none for an owner or a name GitHub would not spell", () => {
    expect(issueReferenceUrl(DEVHUB, 12, undefined)).toBe(
      "https://github.com/example/devhub/issues/12",
    );
    for (const [owner, repository] of [
      ["a/b", "c"],
      ["a", "b/c"],
      ["a", ".."],
      ["a b", "c"],
      ["a", "c?x=1"],
      ["-a", "c"],
      ["a", "c#1"],
    ] as const)
      expect(
        issueReferenceUrl({ owner, repository }, 12, undefined),
      ).toBeUndefined();
    expect(issueReferenceUrl(DEVHUB, 0, undefined)).toBeUndefined();
    expect(issueReferenceUrl(DEVHUB, 1.5, undefined)).toBeUndefined();
  });

  it("is the pull request's page for a pull request, the Issue's for an Issue", () => {
    expect(issueReferenceUrl(DEVHUB, 12, "pull")).toBe(
      "https://github.com/example/devhub/pull/12",
    );
    expect(issueReferenceUrl(DEVHUB, 12, "issue")).toBe(
      "https://github.com/example/devhub/issues/12",
    );
  });
});

describe("the references a page asks about", () => {
  it("are taken as GitHub spells them, and refused otherwise", () => {
    expect(
      itemReferencesOf([{ owner: "acme", repository: "tracker", number: 7 }]),
    ).toEqual([{ owner: "acme", repository: "tracker", number: 7 }]);
    for (const bad of [
      "acme/tracker#7",
      [{ owner: "a/b", repository: "c", number: 1 }],
      [{ owner: "a", repository: "..", number: 1 }],
      [{ owner: "a", repository: "c", number: 0 }],
      [{ owner: "a", repository: "c", number: "1" }],
      [null],
    ])
      expect(() => itemReferencesOf(bad)).toThrow();
  });
});
