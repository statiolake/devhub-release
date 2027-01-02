import { PASSPHRASE_KEPT, PASSWORD_NOT_KEPT } from "../../model/sshWords.js";
import { OPTIONS_ARE_BUTTONS } from "../../model/ruleCards.js";
import {
	EACH_HANDED,
	NO_OWN_BROWSER,
	SSH_GRANT_OFF_SAYS,
} from "../../model/grants.js";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CHILD_INSTRUCTIONS,
	guiAgentInstructions,
	PAGES_LOOKED_AT,
} from "./conversation/linkInstructions.js";
import { parseTellArguments } from "../cli/tell/command.js";
import {
	DEVHUB_SKILLS,
	codexDevhubInstructions,
	configSkillAnswer,
	codexGuiInstructions,
	devhubSkillAnswer,
	devhubSkillPaths,
	devhubSkillText,
	withDevhubSkill,
	writeDevhubSkill,
	terminalSkillText,
	browserSkillText,
	memberSkillText,
} from "./devhubSkill.js";
import { configSkillText } from "./configSkill.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const skill = devhubSkillPaths("/Users/d/Library/Application Support/DevHub");

describe("the /devhub skill", () => {
	let scratch: string | undefined;
	afterEach(() => {
		if (scratch) rmSync(scratch, { recursive: true, force: true });
	});

	it("lives in DevHub's own directory, where Claude's --add-dir finds skills", () => {
		expect(skill).toEqual({
			root: "/Users/d/Library/Application Support/DevHub/devhub/agent-skill",
			skillFile:
				"/Users/d/Library/Application Support/DevHub/devhub/agent-skill/.claude/skills/devhub/SKILL.md",
			configSkillFile:
				"/Users/d/Library/Application Support/DevHub/devhub/agent-skill/.claude/skills/devhub-config/SKILL.md",
			cli: "/Users/d/Library/Application Support/DevHub/devhub/agent-skill/bin/devhub",
		});
	});

	it("adds itself to a Claude profile's arguments, after the person's own, once", () => {
		const profile = { kind: "claude" as const, args: ["--model", "opus"] };
		const skilled = withDevhubSkill(profile, skill);
		expect(skilled.args).toEqual([
			"--model",
			"opus",
			`--add-dir=${skill.root}`,
		]);
		expect(withDevhubSkill(skilled, skill).args).toHaveLength(3);
		expect(profile.args).toEqual(["--model", "opus"]);
	});

	it("leaves other kinds, and machines without the skill, alone", () => {
		const codex = { kind: "codex" as const, args: ["app-server"] };
		expect(withDevhubSkill(codex, skill)).toBe(codex);
		const claude = { kind: "claude" as const, args: [] };
		expect(withDevhubSkill(claude, undefined)).toBe(claude);
	});

	it("is a skill named devhub that runs this DevHub's launcher, quoted", () => {
		const text = devhubSkillText(skill.cli);
		expect(text.startsWith("---\nname: devhub\ndescription: ")).toBe(true);
		expect(text).toContain(`"${skill.cli}" --tell agent list`);
		expect(text).toContain("123-fix-login-timeout");
		expect(text).toContain("任せる");
		expect(text).toContain("DevHub で答えるもの");
	});

	it("says how to orchestrate other agents, leaving permission prompts to the person", () => {
		const text = devhubSkillText(skill.cli);
		expect(text).toContain("## ほかのエージェントを指揮する");
		expect(text).toContain("agent wait --any");
		expect(text).toContain("agent read A --since SINCE");
		expect(text).toContain("質問だけ");
		expect(text).toContain("agent stop A");
		expect(text).toContain("agent restart A");
		expect(text).toContain("agent resume ID");
		expect(text).toContain("devhub --tell notify");
		expect(text).toContain("承認しようとしない。");
	});

	it("has work handed on to a child of DevHub before the CLI's own subagent, wherever an Agent reads of it", () => {
		const text = devhubSkillText(skill.cli);
		const description = /^description: (.*)$/mu.exec(text)?.[1] ?? "";
		for (const said of [
			description,
			DEVHUB_SKILLS.devhub.when,
			CHILD_INSTRUCTIONS,
		]) {
			expect(said).toContain("「サブエージェントで」");
			expect(said).toContain("組み込みのサブエージェント");
		}
		expect(text).toContain("agent child --profile codex");
		expect(text).not.toContain("サブエージェントも使ってよい");
	});

	it("says how to run in, show and drive the workspace's terminal through pane and term, and find a pane the person split", () => {
		expect(devhubSkillText(skill.cli)).not.toContain("term capture");
		const text = terminalSkillText(skill.cli);
		expect(text).toContain("name: devhub-terminal");
		expect(text).toContain("devhub --tell term run -- npm test");
		expect(text).toContain("term run --detach");
		expect(text).toContain("term wait <id> --text");
		expect(text).toContain("pane show terminal");
		expect(text).not.toContain("pane hide");
		expect(text).toContain("devhub --tell pane list");
		expect(text).toContain("term keys <id> '<CR>'");
		expect(text).toContain(`"${skill.cli}" toolchain -- cargo test`);
		expect(text).toContain("右のターミナル");
		expect(text).not.toMatch(/right area|Cmd\+Q V/u);
		expect(text).toContain("右下のペーン");
		expect(text).toContain("bottom-right");
		expect(text).toContain("どちらかをマスターに聞く");
		expect(text).toContain("## マスターが指すペーンを 4 手で");
		expect(text).toContain("devhub --tell term keys bottom '<CR>'");
		expect(text).toContain("自分で開いたペーンも含めて");
		expect(DEVHUB_SKILLS["devhub-terminal"]!.when).toContain("下のターミナル");
		expect(text).toContain("マスターに確認が行く");
		expect(text).toContain("答えがなければ不許可");
		expect(text).not.toContain("terminal open");
		expect(text).not.toContain("terminal status");
		expect(text).not.toContain("send-keys");
		expect(text).not.toContain("capture-pane");
		expect(text).not.toContain("Cmd+Q S");
		// The template literal kept its own quoting: no stray backslash.
		expect(text).not.toContain("\\`");
		expect(codexDevhubInstructions(skill)).toContain("devhub-terminal");
	});

	it("never names the backend: no skill text says tmux", () => {
		for (const text of [
			devhubSkillText(skill.cli),
			terminalSkillText(skill.cli),
			browserSkillText(skill.cli),
			memberSkillText(skill.cli),
			codexDevhubInstructions(skill),
		])
			expect(text).not.toMatch(/tmux/iu);
	});

	it("says how to use the browser: a deliverable's screenshots first, Playwright MCP's verbs, no waiting of its own, only with this Agent's grants", () => {
		expect(devhubSkillText(skill.cli)).not.toContain("browser snapshot");
		const text = browserSkillText(skill.cli);
		expect(text).toContain("name: devhub-browser");
		expect(text).toContain(
			`**${PAGES_LOOKED_AT}・スクリーンショットを撮るには、これを使う。**`,
		);
		expect(text).toContain(NO_OWN_BROWSER);
		expect(text).toMatch(
			/description: 成果物のスクリーンショットを撮りたいとき.*ローカルの開発サーバー.*Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり/u,
		);
		expect(text).toContain(
			"**成果物のスクリーンショットを撮りたいとき** (いちばんよく使う)",
		);
		expect(text).toContain("Playwright を入れるのではない");
		expect(text).toContain(
			`(許可がなければ同じく断られる)。${NO_OWN_BROWSER}。`,
		);
		expect(text).not.toContain("Playwright スクリプトの実行");
		expect(text).toContain("devhub --tell browser wait-for --load");
		expect(text).toContain("devhub --tell browser take-screenshot --full-page");
		expect(text).toContain(
			"(バックグラウンドで: python3 -m http.server 8000 --directory <folder>、",
		);
		expect(
			DEVHUB_SKILLS["devhub-browser"]!.when.startsWith(
				"成果物のスクリーンショットを撮りたいとき",
			),
		).toBe(true);
		expect(DEVHUB_SKILLS["devhub-browser"]!.when).toContain(
			"Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり",
		);
		expect(codexDevhubInstructions(skill)).toContain(
			"Playwright・puppeteer・ヘッドレスブラウザを入れたり使ったり",
		);
		expect(text).toContain("devhub --tell browser snapshot");
		expect(text).toContain("**ひとりでには待たない。**");
		expect(text).toContain(
			"**使えるのは、マスターがあなた (このエージェント) に許可したときだけ。**",
		);
		expect(text).toContain("許可はエージェントごと");
		expect(text).toContain("[browser] agent_access");
		expect(text).not.toContain("Secret Only");
		expect(text).toContain("自前のブラウザに逃げない");
		expect(text).not.toContain("\\`");
		expect(text).toContain("browser ask");
		expect(text).toContain("--incognito");
		expect(text).toContain("cdp-endpoint");
		expect(text).toContain("devhub --tell browser run sign-in.js");
		expect(text).toContain("**ここでもひとりでには待たない:**");
		expect(text).toContain("DevHub のブラウザでは使えない");
		expect(text).toContain("「ログイン情報を入力する」");
		expect(text).toContain("devhub --tell browser logins");
		expect(text).toContain("fill-login --user");
		expect(text).toContain("fill-login --otp");
		expect(text).toContain("browser fill-secret --ref eN");
		expect(text).toContain("page.fillLogin");
		expect(text).toContain("読み込み直してから、使わずに頼む");
		expect(text).toContain("パスワードを自分で入力しない");
	});

	it("says to move inside a site as a person does: click through from the page it is on, navigate only for the way in, a CAPTCHA the person's", () => {
		const text = browserSkillText(skill.cli);
		const walk = text.indexOf("**サイトの中は、人と同じようにたどる。**");
		expect(walk).toBeGreaterThan(text.indexOf("browser take-screenshot"));
		expect(walk).toBeLessThan(text.indexOf("**使えるのは、"));
		expect(text).toContain("**`navigate` は入口だけ**");
		expect(text).toContain(
			"サイトのトップページに戻り、そこからクリックでたどる",
		);
		expect(text).toContain("`evaluate` は読むためのもの");
		expect(text).toContain(
			"自分で解いたり避けたりしようとせず、出たらすぐ頼む",
		);
		// The examples do as the text says.
		for (const [, url] of text.matchAll(
			/(?:browser navigate |page\.goto\(")(https?:[^\s")]+)/gu,
		))
			expect(new URL(url!).pathname).toBe("/");
		expect(text).not.toContain("--submit");
	});

	it("sends a member and a /devhub reader to DevHub's browser for a page, never a Playwright of their own", () => {
		const member = memberSkillText(skill.cli);
		expect(member).toContain(
			"成果物のスクリーンショットを撮りたいとき: 見た目のある成果物 (UI や Web ページの変更) が完成したら、報告にスクリーンショットを添える。",
		);
		expect(member).toContain(NO_OWN_BROWSER);
		expect(devhubSkillText(skill.cli)).toContain(
			"ブラウザは /devhub-browser (成果物のスクリーンショットを撮る、Web ページやローカルの開発サーバーを見る・試す。Playwright・puppeteer・ヘッドレスブラウザは使わない)",
		);
	});

	it("asks a member to give options to a question whose answer is a choice", () => {
		expect(memberSkillText(skill.cli)).toContain(
			`${OPTIONS_ARE_BUTTONS}。答えが選べる質問では必ずそうする。`,
		);
	});

	it("points Codex at the same file", () => {
		expect(codexDevhubInstructions(skill)).toContain(skill.skillFile);
		expect(codexDevhubInstructions(skill)).toContain("/devhub");
		expect(codexDevhubInstructions(skill)).toContain(skill.configSkillFile);
	});

	it("tells a Codex GUI Agent how to link files, with the skill's pointer or without it", () => {
		expect(codexGuiInstructions(skill)).toBe(
			`${codexDevhubInstructions(skill)}\n\n${guiAgentInstructions(skill.cli)}`,
		);
		expect(codexGuiInstructions(undefined)).toBe(
			guiAgentInstructions(undefined),
		);
	});

	it("writes the skill and an executable launcher", () => {
		scratch = makeTempDir("dh-skill-");
		const paths = devhubSkillPaths(scratch);
		writeDevhubSkill(paths, "#!/bin/sh\nexit 0\n");
		expect(readFileSync(paths.skillFile, "utf8")).toBe(
			devhubSkillText(paths.cli),
		);
		expect(readFileSync(paths.cli, "utf8")).toBe("#!/bin/sh\nexit 0\n");
		expect(statSync(paths.cli).mode & 0o777).toBe(0o700);
		expect(devhubSkillAnswer(scratch)).toEqual({
			text: readFileSync(paths.skillFile, "utf8"),
			cli: paths.cli,
		});
		expect(paths.configSkillFile).toBe(
			join(paths.root, ".claude", "skills", "devhub-config", "SKILL.md"),
		);
		expect(readFileSync(paths.configSkillFile, "utf8")).toBe(
			configSkillText(paths.cli),
		);
		expect(configSkillAnswer(scratch)).toEqual({
			text: readFileSync(paths.configSkillFile, "utf8"),
			cli: paths.cli,
			skillFile: paths.configSkillFile,
		});
		expect(
			withDevhubSkill({ kind: "claude" as const, args: [] }, paths).args,
		).toEqual([`--add-dir=${paths.root}`]);
		// Again, as every start does.
		writeDevhubSkill(paths, "#!/bin/sh\nexit 1\n");
		expect(readFileSync(paths.cli, "utf8")).toBe("#!/bin/sh\nexit 1\n");
	});
});

/** A command line split as a shell would: words, and "quoted words". */
function shellWords(line: string): string[] {
	const words: string[] = [];
	for (const match of line.matchAll(/"([^"]*)"|(\S+)/gu))
		words.push(match[1] ?? match[2]!);
	return words;
}

describe("the /devhub skill's secrets for programs", () => {
	const text = devhubSkillText("/x/devhub");

	it("says ssh's prompts and signatures are DevHub's, approved each time", () => {
		expect(text).toContain("## SSH (パスワード、鍵)");
		expect(text).toContain("DevHub のあるマシンで動くエージェントの ssh には");
		expect(text).toContain("devhub --tell secrets askpass");
		expect(text).toContain("SSH_ASKPASS_REQUIRE=force");
		expect(text).toContain("ssh://<ホスト>");
		expect(text).toContain("[[ssh.keys]]");
		expect(text).toContain("これらの変数を変えたり消したりしない");
		expect(text).toContain("REMOTE HOST IDENTIFICATION HAS CHANGED");
		expect(text).toContain(PASSPHRASE_KEPT);
		expect(text).toContain(PASSWORD_NOT_KEPT);
		expect(text).toContain("「SSH を使う」の許可が要る");
		expect(text).toContain(SSH_GRANT_OFF_SAYS);
		expect(text).toContain("IdentityAgent");
	});

	it("hands a token to a program through secrets exec, never through an argv", () => {
		expect(text).toContain("## シークレットの要るコマンド");
		expect(text).toContain(
			"devhub --tell secrets exec --env GITHUB_TOKEN=devhub://local/github-token -- gh api user",
		);
		expect(text).toContain("-H @-");
		expect(text).toContain("[secrets] for_agents");
		expect(text).toContain("値は引数に入れない");
		expect(text).toContain(EACH_HANDED);
	});

	it("says what a refusal means and how the grant is asked for", () => {
		expect(text).toContain("「コマンドにシークレットを渡す」の許可が要る");
		expect(text).toContain("値を別の方法で手に入れようとしない");
		expect(text).not.toContain("\\`");
	});
});

describe("the /devhub skill's examples", () => {
	const examples = devhubSkillText("/x/devhub")
		.split("\n")
		.filter((line) => /^ {4,}devhub --tell /u.test(line))
		.map((line) =>
			line
				.replace(/\s+# .*$/u, "")
				// A redirect (`< message.md`) is the shell's, not the command's.
				.replace(/\s+<\s+\S+$/u, "")
				.replace(/\[[^\]]*\]/gu, "")
				.trim(),
		);

	it("are there", () => {
		expect(examples.length).toBeGreaterThan(20);
	});

	it("pass free text as flags, as the parser wants it (agent send --text, trouble new --title/--body)", () => {
		const verbs = examples.flatMap((example) => {
			const parsed = parseTellArguments(
				shellWords(example).slice("devhub --tell".split(" ").length),
			);
			return parsed.kind === "tell" ? [parsed.command.verb] : [];
		});
		for (const verb of ["agent-send", "trouble-new"])
			expect(verbs).toContain(verb);
	});

	it("name every choice of the commands that start something", () => {
		const commands = examples
			.map((example) =>
				parseTellArguments(
					shellWords(example).slice("devhub --tell".split(" ").length),
				),
			)
			.flatMap((parsed) => (parsed.kind === "tell" ? [parsed.command] : []));
		const starting = commands.filter(
			(command) =>
				command.verb === "agent-new" || command.verb === "issue-assign",
		);
		expect(starting.map((command) => command.verb).sort()).toEqual([
			"agent-new",
			// Work with no Issue yet: a worktree, then an agent in it.
			"agent-new",
			"issue-assign",
		]);
		for (const command of starting) {
			if (command.verb === "agent-new") {
				expect(command.workspace).toBeDefined();
				expect(command.profile).toBeDefined();
			}
			if (command.verb === "issue-assign") {
				expect(command.branch ?? command.place).toBeDefined();
				expect(command.profile).toBeDefined();
				expect(command.action).toBeDefined();
			}
		}
	});

	it("close a workspace in the full form, every question's flag named", () => {
		const closes = examples
			.map((example) =>
				parseTellArguments(
					shellWords(example).slice("devhub --tell".split(" ").length),
				),
			)
			.flatMap((parsed) =>
				parsed.kind === "tell" && parsed.command.verb === "workspace-close"
					? [parsed.command]
					: [],
			);
		expect(closes).toEqual([
			{
				verb: "workspace-close",
				workspace: "W",
				worktree: "keep",
				agents: "stop",
				terminals: "close",
				discardUnsaved: true,
			},
		]);
	});
});
