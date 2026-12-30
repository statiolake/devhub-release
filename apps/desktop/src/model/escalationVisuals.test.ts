import { describe, expect, it } from "vitest";
import {
  hasVisual,
  pictureReference,
  pointReferences,
  sharedNames,
  pictureNamesBeside,
  unplacedPicturesRefusal,
  unreferencedAttachments,
  visualRule,
  withoutPictureReference,
  withPictureReferences,
} from "./escalationVisuals.js";
import { figureFenceWords, figureOfFence, pictureFileKind } from "./figures.js";

const fence = (word: string, code: string) =>
  `前置き\n\n\`\`\`${word}\n${code}\n\`\`\`\n\n後書き`;

describe("an escalation shows, not only tells", () => {
  it("counts a picture file of this machine placed in the body", () => {
    expect(hasVisual("見て: ![修正後](shot.png)")).toBe(true);
    expect(hasVisual("![](</u/devhub/escalations/3/a1-shot.png>)")).toBe(true);
    expect(hasVisual("| a |\n|---|\n| ![](out/flow.svg) |")).toBe(true);
    expect(hasVisual("![](shot.WEBP)")).toBe(true);
  });

  it("does not count words, a picture from the web, code, or a file that is no picture", () => {
    expect(hasVisual("テストがすべて通った")).toBe(false);
    expect(hasVisual("![](https://example.com/shot.png)")).toBe(false);
    expect(hasVisual("`![](shot.png)`")).toBe(false);
    expect(hasVisual("```\n![](shot.png)\n```")).toBe(false);
    expect(hasVisual("![](notes.md)")).toBe(false);
    expect(hasVisual("[shot](shot.png)")).toBe(false);
  });

  it("counts the figure blocks that show, and only those", () => {
    expect(
      hasVisual(fence("svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBe(true);
    expect(
      hasVisual(fence("xml", '<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBe(true);
    expect(hasVisual(fence("vega-lite", '{"mark": "bar"}'))).toBe(true);
    expect(hasVisual(fence("SVG title", "<svg></svg>"))).toBe(true);
    expect(hasVisual(fence("vega-lite", "  "))).toBe(false);
    expect(hasVisual(fence("xml", "<a/>"))).toBe(false);
    expect(hasVisual(fence("ts", "const a = 1;"))).toBe(false);
    expect(hasVisual(fence("diff", "-a\n+b"))).toBe(false);
    expect(hasVisual("```svg\n<svg></svg>")).toBe(false);
  });

  it("does not count Mermaid, which is drawn all the same", () => {
    const flow = "flowchart LR\n  a --> b";
    expect(figureOfFence("mermaid", flow)).toBe("mermaid");
    expect(hasVisual(fence("mermaid", flow))).toBe(false);
    expect(hasVisual(`${fence("mermaid", flow)}\n\n![修正後](shot.png)`)).toBe(
      true,
    );
    expect(figureFenceWords(true)).toEqual(["svg", "vega-lite"]);
    expect(figureFenceWords(false)).toEqual(["mermaid"]);
  });

  it("reads the figures from the one list", () => {
    expect(figureOfFence("mermaid", "a")).toBe("mermaid");
    expect(figureOfFence("vl", "{}")).toBe("vega-lite");
    expect(figureOfFence("html", "<p>")).toBeUndefined();
    expect(pictureFileKind("/a/b/Shot.PNG")).toBe("image");
    expect(pictureFileKind("flow.svg")).toBe("svg");
    expect(pictureFileKind(".png")).toBeUndefined();
  });

  it("names the attachments the body does not place, by file name, outside code", () => {
    expect(
      unreferencedAttachments("![a](shot.png)\n\n`![b](flow.svg)`", [
        "shot.png",
        "flow.svg",
        "before.png",
      ]),
    ).toEqual(["flow.svg", "before.png"]);
    expect(
      unreferencedAttachments("![a](<shot%201.png>)", ["shot 1.png"]),
    ).toEqual([]);
  });

  it("is required unless the raiser opts out", () => {
    expect(visualRule(false)).toBe("required");
    expect(visualRule(true)).toBe("not-appropriate");
  });
});

describe("the person's pictures placed in their words", () => {
  it("references a picture by its name, bracketing a name with spaces", () => {
    expect(pictureReference("shot.png")).toBe("![shot](shot.png)");
    expect(pictureReference("画面 (1).png")).toBe(
      "![画面 (1)](<画面 (1).png>)",
    );
  });

  it("names a picture no other of the message has", () => {
    expect(pictureNamesBeside([])("image.png")).toBe("image.png");
    const beside = pictureNamesBeside(["a.png"]);
    expect([beside("a.png"), beside("a.png")]).toEqual(["a-2.png", "a-3.png"]);
    expect(pictureNamesBeside(["image.png", "image-2.png"])("image.png")).toBe(
      "image-3.png",
    );
    expect(pictureNamesBeside(["shot"])("shot")).toBe("shot-2");
    expect(pictureNamesBeside(["shot.png"])("Shot.png")).toBe("Shot-2.png");
  });

  it("adds references on lines of their own at the end, and takes one out with its line", () => {
    expect(withPictureReferences("", ["a.png"])).toBe("![a](a.png)\n");
    const text = withPictureReferences("見て  ", ["a.png", "b.png"]);
    expect(text).toBe("見て\n\n![a](a.png)\n![b](b.png)\n");
    expect(withoutPictureReference(text, "a.png")).toBe(
      "見て\n\n![b](b.png)\n",
    );
    expect(withoutPictureReference("![a](a.png)\n", "a.png")).toBe("");
    // A reference inside code is the words', not the picture's.
    expect(withoutPictureReference("`![a](a.png)`", "a.png")).toBe(
      "`![a](a.png)`",
    );
  });

  it("points each reference at the kept copy, keeping the words' alt", () => {
    expect(
      pointReferences("前 ![崩れ](shot.png) 後 ![](b.png)", [
        { name: "shot.png", path: "/k/1.png" },
        { name: "b.png", path: "/k/2.png", alt: "説明" },
      ]),
    ).toBe("前 ![崩れ](</k/1.png>) 後 ![説明](</k/2.png>)");
    expect(
      pointReferences("```\n![](shot.png)\n```", [
        { name: "shot.png", path: "/k/1.png" },
      ]),
    ).toBe("```\n![](shot.png)\n```");
  });

  it("finds names shared by two pictures, and refuses unplaced ones naming each and how", () => {
    expect(sharedNames(["a.png", "b.png", "a.png"])).toEqual(["a.png"]);
    expect(sharedNames(["a.png", "b.png"])).toEqual([]);
    const refusal = unplacedPicturesRefusal(["shot.png"]);
    expect(refusal).toContain("shot.png");
    expect(refusal).toContain("![shot](shot.png)");
    expect(refusal).toContain("画像を外して");
  });
});
