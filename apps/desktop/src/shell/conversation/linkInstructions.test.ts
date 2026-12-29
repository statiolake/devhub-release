import { defaultUrlTransform } from "react-markdown";
import { describe, expect, it } from "vitest";
import { pathOfHref } from "./textLinks";
import {
  BROWSER_INSTRUCTIONS,
  CHILD_INSTRUCTIONS,
  FROM_THE_TOP_AGAIN,
  LOST_PAGES,
  FILE_LINK_INSTRUCTIONS,
  LOOP_INSTRUCTIONS,
  guiAgentInstructions,
  RICH_OUTPUT_INSTRUCTIONS,
  SECRETS_INSTRUCTIONS,
} from "../../main/agent/conversation/linkInstructions";
import { devhubCommandIs } from "../../main/agent/devhubCommand";
import { previewKindOfFence, previewKindsOfPath } from "./previewKinds";

/** The `[text](target)` links the instructions give as examples, as Markdown reads their targets. */
function exampleTargets(text: string): readonly string[] {
  return [...text.matchAll(/\]\((?:<([^>]*)>|([^)\s]*))\)/gu)].map((match) =>
    match[1] !== undefined ? encodeURI(match[1]) : (match[2] ?? ""),
  );
}

describe("what GUI Agents are told about file links", () => {
  it("gives examples that the conversation opens as files, at their line", () => {
    const targets = exampleTargets(FILE_LINK_INSTRUCTIONS);
    expect(targets).toEqual([
      "src/app.ts#L42",
      "README.md",
      "docs/my%20file.ts#L3",
    ]);
    for (const target of targets) {
      // Kept by the transcript's Markdown, not dropped as a scheme.
      expect(defaultUrlTransform(target)).toBe(target);
      expect(pathOfHref(target)).toBeDefined();
    }
    expect(pathOfHref("src/app.ts#L42")).toEqual({
      path: "src/app.ts",
      range: { line: 42, column: 1 },
    });
    expect(pathOfHref("docs/my%20file.ts#L3")?.path).toBe("docs/my file.ts");
  });

  it("asks for #L positions, which survive a file at the top of the folder", () => {
    expect(defaultUrlTransform("a.ts#L42-L50")).toBe("a.ts#L42-L50");
    // The form it does not ask for: Markdown would read `a.ts:` as a scheme.
    expect(defaultUrlTransform("a.ts:42")).toBe("");
  });

  it("rules out remote links for local files", () => {
    expect(FILE_LINK_INSTRUCTIONS).toContain(
      "GitHub などリモートの URL でリンクしない",
    );
    expect(FILE_LINK_INSTRUCTIONS).toContain("作業フォルダからの相対パス");
  });
});

describe("what GUI Agents are told about rich output", () => {
  const FENCES = [
    "```svg",
    "```mermaid",
    "```markdown",
    "```marp",
    "```diff",
    "```html",
    "```vega-lite",
  ];

  it("names every fence the transcript draws, and each is drawn", () => {
    for (const fence of FENCES) {
      expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
        new RegExp(`${fence}(?![\\w-])`, "u"),
      );
    }
    const samples: Record<string, string> = {
      svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      mermaid: "graph TD",
      markdown: "# A",
      marp: "# A",
      diff: "@@ -1 +1 @@\n-a\n+b",
      html: "<p>a</p>",
      "vega-lite": '{"mark": "bar"}',
    };
    for (const fence of FENCES) {
      const word = fence.slice(3);
      expect(previewKindOfFence(word, samples[word]!)?.id).toBe(word);
    }
    expect(RICH_OUTPUT_INSTRUCTIONS).toContain("`marp: true`");
  });

  it("names the files it embeds by ![alt](path), and that they redraw", () => {
    expect(RICH_OUTPUT_INSTRUCTIONS).toContain("![alt](path)");
    for (const name of [
      "a.png",
      "a.svg",
      "a.md",
      "a.mmd",
      "a.diff",
      "a.html",
      "a.vl.json",
    ]) {
      const extension = name.slice(1);
      expect(RICH_OUTPUT_INSTRUCTIONS).toContain(
        extension === ".png" ? "PNG" : extension,
      );
      expect(previewKindsOfPath(name).length).toBeGreaterThan(0);
    }
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(/ファイルが変わると描き直す/);
  });

  it("says which to use when, as the person asked", () => {
    // A figure: inline SVG first, a file embedded once it is revised.
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /図: まずインラインの ```svg。直していくようになったら SVG をファイルに書いて埋め込む/,
    );
    // A chart: inline Vega-Lite, or a script's output embedded.
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /グラフ: インラインの ```vega-lite か、スクリプトの出力/,
    );
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /スライド: Marp。\.md ファイルを埋め込むのがよい/,
    );
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /文書: HTML。ファイルを埋め込むのがよい/,
    );
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(/変更の提案: ```diff/);
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /アスキーアートは使わない: 絵になるものは SVG で/,
    );
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(
      /スクリプトや外部のリソースは使わない/,
    );
    expect(RICH_OUTPUT_INSTRUCTIONS).toMatch(/小さく描く/);
    // Concise: it is sent with every start and every resume.
    expect(RICH_OUTPUT_INSTRUCTIONS.length).toBeLessThan(1000);
  });

  it("is sent after the file links, on one line", () => {
    expect(guiAgentInstructions(undefined)).toBe(
      `${FILE_LINK_INSTRUCTIONS} ${RICH_OUTPUT_INSTRUCTIONS} ${BROWSER_INSTRUCTIONS} ${SECRETS_INSTRUCTIONS} ${LOOP_INSTRUCTIONS} ${CHILD_INSTRUCTIONS}`,
    );
    expect(guiAgentInstructions(undefined)).not.toContain("\n");
  });

  it("names the /devhub launcher by its full path first, so `devhub` below is that command", () => {
    const cli = "/home/user/.config/DevHub/devhub/agent-skill/bin/devhub";
    const text = guiAgentInstructions(cli);
    expect(text).toBe(
      `${devhubCommandIs(cli)} ${guiAgentInstructions(undefined)}`,
    );
    expect(text).toContain(`"${cli}"`);
    expect(text).not.toContain("\n");
  });

  it("says how to move in the browser: the entrance opened, the rest walked, a captcha the person's", () => {
    expect(BROWSER_INSTRUCTIONS).toMatch(/navigate は入口 \([^)]*\) だけ/u);
    expect(BROWSER_INSTRUCTIONS).toContain("snapshot で読んで click でたどる");
    expect(BROWSER_INSTRUCTIONS).toContain(
      `${LOST_PAGES}なら、${FROM_THE_TOP_AGAIN}`,
    );
    expect(BROWSER_INSTRUCTIONS).toMatch(
      /captcha [^。]*devhub --tell browser ask --text "<頼むこと>" でマスターに頼む/u,
    );
    // Its own example opens the entrance too, never an inner URL.
    expect(BROWSER_INSTRUCTIONS).toContain("navigate <入口の URL>");
    expect(BROWSER_INSTRUCTIONS).not.toContain("navigate <URL>");
    expect(BROWSER_INSTRUCTIONS).not.toContain("\n");
  });

  it("sends a program's secrets through secrets exec, never an argv, and passes a refusal on", () => {
    expect(SECRETS_INSTRUCTIONS).toContain("devhub --tell secrets exec --env");
    expect(SECRETS_INSTRUCTIONS).toContain("--stdin");
    expect(SECRETS_INSTRUCTIONS).toContain("[secrets] for_agents");
    expect(SECRETS_INSTRUCTIONS).toContain("引数に書いたりせず");
    expect(SECRETS_INSTRUCTIONS).toContain(
      "「コマンドにシークレットを渡す」や「SSH を使う」の許可がない",
    );
    expect(SECRETS_INSTRUCTIONS).toContain("繰り返さず");
    expect(SECRETS_INSTRUCTIONS).not.toContain("\n");
  });

  it("leaves ssh's passwords and signatures to DevHub, and keeps passphrases in it", () => {
    expect(SECRETS_INSTRUCTIONS).toContain("SSH_ASKPASS");
    expect(SECRETS_INSTRUCTIONS).toContain("SSH_AUTH_SOCK");
    expect(SECRETS_INSTRUCTIONS).toContain("sshpass");
    expect(SECRETS_INSTRUCTIONS).toContain(
      "変わったホスト鍵は誰も受け入れない",
    );
    expect(SECRETS_INSTRUCTIONS).toContain("パスワードの承認は毎回");
    expect(SECRETS_INSTRUCTIONS).toContain("誰にも渡さない");
    expect(SECRETS_INSTRUCTIONS).toContain(
      "「SSH を使う」の許可がないあいだは何も渡されず",
    );
  });
});
