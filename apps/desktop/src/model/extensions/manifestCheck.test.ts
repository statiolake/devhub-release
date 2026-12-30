import { PAGE_OPENS } from "./manifest.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Draft, docker, valid, SAMPLE } from "./manifest.testKit.js";
import {
  validateManifest,
  parseManifest,
  describeProblems,
  manifestRefusal,
} from "./manifestCheck.js";

function refusals(change: (m: Draft) => void): string[] {
  const manifest = structuredClone(docker()) as Draft;
  change(manifest);
  const result = validateManifest(manifest);
  if (result.kind === "ok") throw new Error("accepted");
  return result.refusal.map((p) => `${p.path}: ${p.message}`);
}

describe("validateManifest", () => {
  it("loads a published manifest with a key nothing reads any more, and says so", () => {
    const manifest = structuredClone(docker()) as Draft;
    manifest.settings.interval.scope = "person";
    const result = validateManifest(manifest);
    expect(
      result.kind === "ok" && result.value.unread.map((one) => one.path),
    ).toEqual(["settings.interval.scope"]);
    expect(
      result.kind === "ok" &&
        "scope" in result.value.manifest.settings.interval,
    ).toBe(false);
  });

  it("takes the design's example, with the defaults filled in", () => {
    const manifest = valid(docker());
    expect(manifest.page).toEqual({
      title: "Docker",
      icon: "container",
    });
    expect(manifest.command).toEqual({
      part: "ui",
      palette: [{ id: "open", title: "Docker: Show Containers" }],
      task: [],
      fileTree: [],
    });
    expect(manifest.parts.machine?.node).toEqual({
      fs: { read: ["${root}"], write: [] },
      exec: ["docker"],
      worker: false,
      net: false,
    });
    expect(manifest.parts.ui?.servers).toEqual([]);
    expect(manifest.settings.interval).toEqual({
      scopes: ["global"],
      schema: {
        type: "number",
        integer: true,
      },
      default: 5000,
      description: "Poll while shown, ms",
    });
  });

  it("takes an ex command from an Editor extension", () => {
    const input = docker();
    input.editor = true;
    (input.command as Record<string, unknown>).ex = "Docker";
    const manifest = valid(input);
    expect(manifest.command?.ex).toBe("Docker");
  });

  it("takes the sample extension's manifest, all three roles", () => {
    const result = parseManifest(readFileSync(SAMPLE, "utf8"));
    if (result.kind === "refused")
      throw new Error(describeProblems(result.refusal));
    const { manifest } = result.value;
    expect(Object.keys(manifest.parts)).toEqual(["ui", "machine", "toolchain"]);
    expect(manifest.page).toEqual({
      title: "Sample",
      icon: "beaker",
    });
    expect(manifest.parts.toolchain?.servers).toEqual([
      {
        id: "rust-analyzer",
        command: ["rust-analyzer"],
        languages: ["rust"],
        initializationOptions: {},
        settings: {},
      },
    ]);
    expect(manifest.parts.toolchain?.node?.worker).toBe(true);
  });

  it("takes a ui part's host declarations", () => {
    const manifest = valid({
      ...docker(),
      parts: {
        ui: {
          main: "dist/ui.js",
          capabilities: ["page", "host.fs", "host.exec", "host.net", "secrets"],
          host: {
            fs: { read: ["~/.config/github-copilot"] },
            exec: ["gh"],
            net: ["https://api.github.com"],
          },
        },
      },
    });
    expect(manifest.parts.ui?.host).toEqual({
      fs: { read: ["~/.config/github-copilot"], write: [] },
      exec: ["gh"],
      net: ["https://api.github.com"],
    });
  });

  it("refuses another API version with the design's sentence", () => {
    expect(refusals((m) => (m.apiVersion = 2))).toEqual([
      "apiVersion: この拡張機能は拡張 API 2 向けです。この DevHub は API 5 です。設定の「拡張機能」で API 5 向けの版に上げてください。その版がまだ出ていなければ、出るまでこの拡張機能は動きません。",
    ]);
  });

  it("says another API version to the person in Japanese, and what to do", () => {
    const problems = (api: number) => {
      const result = validateManifest({ ...docker(), apiVersion: api });
      if (result.kind === "ok") throw new Error("accepted");
      return result.refusal;
    };
    expect(manifestRefusal(problems(4), "me/copilot.devhub v0.10.0")).toBe(
      "me/copilot.devhub v0.10.0 は拡張 API 4 向けです。この DevHub は API 5 です。設定の「拡張機能」で API 5 向けの版に上げてください。その版がまだ出ていなければ、出るまでこの拡張機能は動きません。",
    );
    expect(manifestRefusal(problems(6), "me/copilot.devhub v2.0.0")).toBe(
      "me/copilot.devhub v2.0.0 は拡張 API 6 向けです。この DevHub は API 5 です。DevHub を更新してください。",
    );
  });

  it("refuses text that is not JSON", () => {
    const result = parseManifest("{");
    expect(result.kind === "ok").toBe(false);
    expect(
      result.kind === "refused" && describeProblems(result.refusal),
    ).toMatch(/^マニフェスト: JSON として読めません: /u);
  });

  it.each<[string, (m: Draft) => void, string]>([
    [
      "an unknown top-level key",
      (m) => (m.contributes = {}),
      "contributes: ここに置けるキーではありません",
    ],
    [
      "a bad name",
      (m) => (m.name = "Docker"),
      "name: 英小文字・数字・`-`（先頭は英字）にしてください",
    ],
    [
      "a bad version",
      (m) => (m.version = "v1"),
      "version: 1.2.0 のようなバージョンにしてください",
    ],
    [
      "no parts",
      (m) => (m.parts = {}),
      "parts: パートを 1 つ以上書いてください",
    ],
    [
      "an unknown role",
      (m) => (m.parts.wasm = { main: "a.wasm" }),
      "parts.wasm: ここに置けるキーではありません",
    ],
    [
      "an unknown part key",
      (m) => (m.parts.machine.kind = "wasm"),
      "parts.machine.kind: ここに置けるキーではありません",
    ],
    [
      "node on a ui part",
      (m) => (m.parts.ui.node = { worker: true }),
      "parts.ui.node: ui パートは Node を持たない Worker のため、node は書けません",
    ],
    [
      "an unknown node key",
      (m) => (m.parts.machine.node.network = true),
      "parts.machine.node.network: ここに置けるキーではありません",
    ],
    [
      "a node flag that is not a boolean",
      (m) => (m.parts.machine.node.worker = "yes"),
      "parts.machine.node.worker: true か false にしてください",
    ],
    [
      "an unknown capability",
      (m) => m.parts.machine.capabilities.push("fs"),
      `parts.machine.capabilities[4]: "fs" という機能はありません`,
    ],
    [
      "page on a machine part",
      (m) => m.parts.machine.capabilities.push("page"),
      `parts.machine.capabilities[4]: "page" は ui パートだけが宣言できます`,
    ],
    [
      "a repeated capability",
      (m) => m.parts.machine.capabilities.push("terminal"),
      `parts.machine.capabilities[4]: "terminal" が重複しています`,
    ],
    [
      "an absolute main",
      (m) => (m.parts.ui.main = "/etc/x.js"),
      "parts.ui.main: 拡張機能の中のパスにしてください",
    ],
    [
      "a main with ..",
      (m) => (m.parts.ui.main = "dist/../../x.js"),
      "parts.ui.main: 拡張機能の中のパスにしてください",
    ],
    [
      "a main with a backslash",
      (m) => (m.parts.ui.main = "dist\\ui.js"),
      "parts.ui.main: 拡張機能の中のパスにしてください（`..` と `\\` は使えません）",
    ],
    [
      "a path that only starts as the folder's",
      (m) => (m.parts.machine.node.fs.read = ["${root}-other"]),
      "parts.machine.node.fs.read[0]: 絶対パスにするか、",
    ],
    [
      "an unknown variable",
      (m) => (m.parts.machine.node.fs.read = ["${home}/x"]),
      "parts.machine.node.fs.read[0]: ${home} は使えません",
    ],
    [
      "${git} inside a path",
      (m) => (m.parts.machine.node.fs.read = ["${git}/refs"]),
      "parts.machine.node.fs.read[0]: ${git} は node.fs.read の 1 項目全体としてだけ使えます",
    ],
    [
      "${git} to write",
      (m) => (m.parts.machine.node.fs.write = ["${git}"]),
      "parts.machine.node.fs.write[0]: ${git} は node.fs.read の 1 項目全体としてだけ使えます",
    ],
    [
      "a relative place path",
      (m) => (m.parts.machine.node.fs.write = ["target"]),
      "parts.machine.node.fs.write[0]: 絶対パスにするか",
    ],
    [
      "a program by a relative path",
      (m) => (m.parts.machine.node.exec = ["bin/core"]),
      "parts.machine.node.exec[0]: 絶対パスにするか",
    ],
    [
      "a page's placement (one placement: a pane of its own)",
      (m) => (m.page.placement = "editor"),
      `page.placement: マニフェストにはもう書けません。${PAGE_OPENS}削除してください`,
    ],
    [
      "a chord in the manifest (keys are the person's, decision 13)",
      (m) => (m.page.chord = "Cmd+r"),
      "page.chord: ここに置けるキーではありません",
    ],
    [
      "an editor marker that is not a boolean",
      (m) => (m.editor = "yes"),
      "editor: true か false にしてください",
    ],
    [
      "a page with no ui part",
      (m) => delete m.parts.ui,
      "page: ページを描くのは ui パートですが",
    ],
    [
      "a page without the page capability",
      (m) => m.parts.ui.capabilities.shift(),
      `parts.ui.capabilities: ページには ui パートの 機能 "page" が必要です`,
    ],
    [
      "page declared with no page",
      (m) => delete m.page,
      `parts.ui.capabilities: "page" を宣言していますが、マニフェストに page がありません`,
    ],
    [
      "a page event, which is implied",
      (m) => m.activation.unshift("page"),
      `activation[0]: "page" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください（activation に書くのは、それより早く起動させるもの: startup、language:<id>）`,
    ],
    [
      "a command event, which is implied",
      (m) => m.activation.push("command"),
      `activation[2]: "command" は書かなくても含まれます。どの拡張機能もページが開かれたときやコマンドが実行されたときに起動します。削除してください`,
    ],
    [
      "an unknown event",
      (m) => m.activation.push("onStartupFinished"),
      `activation[2]: "onStartupFinished" は activation のイベントではありません（使えるもの: startup、language:<id>）`,
    ],
    [
      "a lower-case ex command",
      (m) => {
        m.editor = true;
        m.command.ex = "docker";
      },
      "command.ex: ex コマンドの名前",
    ],
    [
      "an ex command of an extension that is not an Editor extension",
      (m) => (m.command.ex = "Docker"),
      'command.ex: ex コマンドを足せるのはエディタの拡張機能（"editor": true）だけです。command.palette を使ってください',
    ],
    [
      "a command part that is absent",
      (m) => (m.command.part = "toolchain"),
      "command.part: toolchain パートを指定していますが、そのパートはありません",
    ],
    [
      "two palette entries with one id",
      (m) => m.command.palette.push({ ...m.command.palette[0] }),
      "command.palette[1].id: open はこのマニフェストの",
    ],
    [
      "a secret for an absent part",
      (m) => (m.secrets[0].part = "toolchain"),
      "secrets[0].part: 拡張機能のパートのどれかを指定してください",
    ],
    [
      "a secret for a part without secrets",
      (m) => (m.secrets[0].part = "machine"),
      `secrets[0].part: machine パートは "secrets" を宣言していません`,
    ],
    [
      "secrets with no slot",
      (m) => (m.secrets = []),
      `parts.ui.capabilities: "secrets" を宣言していますが、ui パートを指定するスロットがありません`,
    ],
    [
      "a repeated slot",
      (m) => m.secrets.push({ ...m.secrets[0] }),
      `secrets[1].slot: "token" が重複しています`,
    ],
    [
      "a setting's default of another type",
      (m) => (m.settings.interval.default = 1.5),
      "settings.interval.default: integer にしてください",
    ],
    [
      "a setting of an unknown type",
      (m) => (m.settings.interval.type = "array"),
      "settings.interval.type: string、integer、number、boolean のどれかにしてください",
    ],
    [
      "languages with no server",
      (m) => m.parts.machine.capabilities.push("languages"),
      `parts.machine.capabilities: "languages" が届くのはこのパート自身のサーバーですが、サーバーを 1 つも宣言していません`,
    ],
    [
      "a server with no languages",
      (m) =>
        (m.parts.machine.servers = [
          { id: "ra", command: ["ra"], languages: [] },
        ]),
      "parts.machine.servers[0].languages: 言語を 1 つ以上指定してください",
    ],
    [
      "a server's ${extension} word climbing out with ..",
      (m) =>
        (m.parts.machine.servers = [
          {
            id: "ra",
            command: ["${extension}/bin/../../elsewhere/ra"],
            languages: ["rust"],
          },
        ]),
      "parts.machine.servers[0].command[0]: ${extension} に `..` を付けています。拡張機能のフォルダの外に出るおそれがあります",
    ],
    [
      "a server id twice",
      (m) => {
        m.parts.machine.servers = [
          { id: "ra", command: ["ra"], languages: ["rust"] },
        ];
        m.parts.ui.servers = [
          { id: "ra", command: ["ra"], languages: ["rust"] },
        ];
      },
      `parts.machine.servers: サーバー "ra" は ui パートでも宣言されています`,
    ],
    [
      "a server's options naming an unknown variable",
      (m) =>
        (m.parts.ui.servers = [
          {
            id: "copilot",
            command: ["copilot"],
            languages: ["*"],
            initializationOptions: { editorInfo: { version: "${version}" } },
          },
        ]),
      "parts.ui.servers[0].initializationOptions.editorInfo.version: ${version} は使えません。使えるのは ${devhub.version} と ${extension.version} です",
    ],
    [
      "a server's settings not an object",
      (m) =>
        (m.parts.ui.servers = [
          {
            id: "copilot",
            command: ["copilot"],
            languages: ["*"],
            settings: [],
          },
        ]),
      "parts.ui.servers[0].settings: オブジェクトにしてください",
    ],
    [
      "host.fs with nothing declared",
      (m) => m.parts.ui.capabilities.push("host.fs"),
      `parts.ui.host.fs: "host.fs" が届くのはここで宣言したものだけですが、何も宣言されていません`,
    ],
    [
      "host paths without host.fs",
      (m) => (m.parts.ui.host = { fs: { read: ["~/x"] } }),
      `parts.ui.host.fs: "host.fs" が届く先を宣言していますが、このパートは "host.fs" を宣言していません`,
    ],
    [
      "a host path that is relative",
      (m) => {
        m.parts.ui.capabilities.push("host.fs");
        m.parts.ui.host = { fs: { read: ["x"] } };
      },
      "parts.ui.host.fs.read[0]: このマシンのパス",
    ],
    [
      "a host origin with a path",
      (m) => {
        m.parts.ui.capabilities.push("host.net");
        m.parts.ui.host = { net: ["https://a.example/x"] };
      },
      "parts.ui.host.net[0]: https://api.github.com のようなオリジンにしてください",
    ],
    [
      "a setting's scopes without global",
      (m) => {
        m.settings.interval.scopes = ["language"];
      },
      "settings.interval.scopes: global を含めてください",
    ],
    [
      "a setting's window scope",
      (m) => {
        m.settings.interval.scopes = ["global", "window"];
      },
      'settings.interval.scopes: "window" は範囲ではありません（使える範囲: global, language, buffer）',
    ],
    [
      "a server's gate that is no setting of its own",
      (m) => {
        m.parts.ui.servers = [
          {
            id: "s",
            command: ["s"],
            languages: ["*"],
            enabledBy: "nope",
          },
        ];
      },
      'parts.ui.servers[0].enabledBy: "nope" を指定していますが、この拡張機能の設定ではありません',
    ],
    [
      "a server's gate that is not a boolean",
      (m) => {
        m.parts.ui.servers = [
          {
            id: "s",
            command: ["s"],
            languages: ["*"],
            enabledBy: "interval",
          },
        ];
      },
      "parts.ui.servers[0].enabledBy: interval を指定していますが、boolean の設定ではありません",
    ],
    [
      "a server's status command that is no palette entry",
      (m) => {
        m.parts.ui.servers = [
          {
            id: "s",
            command: ["s"],
            languages: ["*"],
            statusCommand: "dashboard",
          },
        ];
      },
      `parts.ui.servers[0].statusCommand: "dashboard" を指定していますが、この拡張機能の command.palette の id ではありません`,
    ],
    [
      "a server's status page with a status command too",
      (m) => {
        m.parts.ui.servers = [
          {
            id: "s",
            command: ["s"],
            languages: ["*"],
            statusCommand: "open",
            statusPage: true,
          },
        ];
      },
      "parts.ui.servers[0].statusPage: statusCommand と同時には指定できません",
    ],
    [
      "a server's status page in an extension with no page",
      (m) => {
        delete (m as { page?: unknown }).page;
        m.parts.ui.servers = [
          { id: "s", command: ["s"], languages: ["*"], statusPage: true },
        ];
      },
      "parts.ui.servers[0].statusPage: この拡張機能には page がありません",
    ],
  ])("refuses %s", (_what, change, expected) => {
    expect(refusals(change).join("\n")).toContain(expected);
  });

  it("takes ${git} as a whole fs.read entry", () => {
    const draft = structuredClone(docker()) as Draft;
    draft.parts.machine.node.fs.read = ["${root}", "${git}"];
    expect(valid(draft).parts.machine?.node?.fs.read).toEqual([
      "${root}",
      "${git}",
    ]);
  });

  it("reports every problem, not only the first", () => {
    expect(
      refusals((m) => {
        m.name = "";
        m.parts.ui.main = "/x";
        m.page.placement = "side";
      }),
    ).toHaveLength(3);
  });
});

describe("no when on the extension side", () => {
  const NO_WHEN =
    "マニフェストにはもう書けません。ページは人が開いたときに表示され（show_page:<owner/repo>、専用のペーン）、パレットの項目は拡張機能が動く場所ならどこでも並びます。削除してください";

  it("refuses files, a page's when and a palette entry's when, naming the fix", () => {
    expect(
      refusals((m) => {
        m.files = { dockerfile: { glob: ["**/Dockerfile"] } };
        m.page.when = { workspaceHas: "dockerfile" };
        m.command.palette[0].when = { workspaceHas: "dockerfile" };
      }),
    ).toEqual([
      `files: ${NO_WHEN}`,
      `page.when: ${NO_WHEN}`,
      `command.palette[0].when: ${NO_WHEN}`,
    ]);
  });

  it("refuses a name every object has as one that is not declared", () => {
    expect(
      refusals((m) => {
        m.secrets[0].part = "constructor";
        m.parts.ui.servers = [
          {
            id: "s",
            command: ["s"],
            languages: ["*"],
            enabledBy: "constructor",
          },
        ];
      }),
    ).toEqual([
      "secrets[0].part: 拡張機能のパートのどれかを指定してください",
      `parts.ui.capabilities: "secrets" を宣言していますが、ui パートを指定するスロットがありません`,
      `parts.ui.servers[0].enabledBy: "constructor" を指定していますが、この拡張機能の設定ではありません`,
    ]);
  });

  it("refuses a list that is another value, saying of what", () => {
    expect(
      refusals((m) => {
        m.parts.ui.servers = {};
        m.command.palette = {};
        m.command.fileTree = {};
        m.secrets = {};
      }),
    ).toEqual([
      "parts.ui.servers: サーバーのリストにしてください",
      "command.palette: { id, title } のリストにしてください",
      "command.fileTree: { id, title, when? } のリストにしてください",
      "secrets: { slot, description, part } のリストにしてください",
      `parts.ui.capabilities: "secrets" を宣言していますが、ui パートを指定するスロットがありません`,
    ]);
  });

  it("refuses a null as a value, not as what is absent", () => {
    expect(
      refusals((m) => {
        m.activation = null;
        m.editor = null;
        m.page.icon = null;
        m.settings = null;
        m.parts.machine.node = { exec: null, fs: { read: null } };
        m.parts.ui.servers = [
          { id: "s", command: ["s"], languages: ["*"], settings: null },
        ];
      }),
    ).toEqual([
      "parts.ui.servers[0].settings: オブジェクトにしてください",
      "parts.machine.node.fs.read: 文字列のリストにしてください",
      "parts.machine.node.exec: 文字列のリストにしてください",
      "editor: true か false にしてください",
      "page.icon: 空でない文字列にしてください",
      "activation: 文字列のリストにしてください",
      "settings: オブジェクトにしてください",
    ]);
  });

  it("takes a server's status command that names a palette entry", () => {
    const draft = structuredClone(docker()) as Draft;
    draft.parts.ui.servers = [
      { id: "s", command: ["s"], languages: ["*"], statusCommand: "open" },
    ];
    expect(valid(draft).parts.ui?.servers[0]?.statusCommand).toBe("open");
  });

  it("takes a server's status page in an extension that has a page", () => {
    const draft = structuredClone(docker()) as Draft;
    draft.parts.ui.servers = [
      { id: "s", command: ["s"], languages: ["*"], statusPage: true },
    ];
    const server = valid(draft).parts.ui?.servers[0];
    expect(server?.statusPage).toBe(true);
    expect(server?.statusCommand).toBeUndefined();
  });

  it("shows a page and lists a palette entry with no condition", () => {
    const manifest = valid(docker());
    expect(manifest.page).toEqual({
      title: "Docker",
      icon: "container",
    });
    expect(manifest.command?.palette).toEqual([
      { id: "open", title: "Docker: Show Containers" },
    ]);
  });

  it("takes command.task entries beside the command line's, in their order", () => {
    const draft = docker() as Draft;
    draft.command.task = [
      {
        id: "diff",
        title: "差分を開く",
        key: "d",
        when: { taskHas: "workspace" },
      },
      { id: "pr", title: "PR を見る", when: { taskHas: "pr" } },
      { id: "plain", title: "Plain" },
    ];
    expect(valid(draft).command?.task).toEqual([
      {
        id: "diff",
        title: "差分を開く",
        key: "d",
        when: { taskHas: "workspace" },
      },
      { id: "pr", title: "PR を見る", when: { taskHas: "pr" } },
      { id: "plain", title: "Plain" },
    ]);
  });

  it("takes command.fileTree entries, with a row's kind as their when", () => {
    const draft = docker() as Draft;
    draft.command.fileTree = [
      { id: "lint", title: "Lint" },
      { id: "build", title: "Build here", when: { pathIs: "folder" } },
    ];
    expect(valid(draft).command?.fileTree).toEqual([
      { id: "lint", title: "Lint" },
      { id: "build", title: "Build here", when: { pathIs: "folder" } },
    ]);
  });

  it("refuses a file tree entry whose id is taken or whose when is another", () => {
    expect(
      refusals((m) => {
        m.command.task = [{ id: "diff", title: "Diff" }];
        m.command.fileTree = [
          { id: "open", title: "Open" },
          { id: "diff", title: "Diff" },
          { id: "x", title: "X", when: { pathIs: "link" } },
        ];
      }),
    ).toEqual([
      "command.fileTree[2].when.pathIs: file か folder にしてください",
      "command.fileTree[0].id: open はこのマニフェストの command.palette、command.task、command.fileTree のどれかで既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
      "command.fileTree[1].id: diff はこのマニフェストの command.palette、command.task、command.fileTree のどれかで既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
    ]);
  });

  it("refuses a task entry's reserved or repeated key, an id the command line has, and another when", () => {
    expect(
      refusals((m) => {
        m.command.task = [
          { id: "a", title: "A", key: "t" },
          { id: "b", title: "B", key: "d" },
          { id: "c", title: "C", key: "d" },
          { id: "open", title: "Open" },
          { id: "e", title: "E", key: "Enter" },
          { id: "f", title: "F", when: { taskHas: "issue" } },
          { id: "g", title: "G", when: { workspaceHas: "x" } },
        ];
      }),
    ).toEqual([
      "command.task[0].key: t はタスクの操作欄が使うキーです",
      "command.task[4].key: 英小文字か数字 1 文字にしてください",
      "command.task[5].when.taskHas: workspace か pr にしてください",
      "command.task[6].when.workspaceHas: ここに置けるキーではありません（置けるキー: taskHas）",
      "command.task[6].when.taskHas: workspace か pr にしてください",
      "command.task[3].id: open はこのマニフェストの command.palette、command.task、command.fileTree のどれかで既にサブコマンドになっています。1 つの id が実行するサブコマンドは 1 つです",
      "command.task[2].key: d は既に別の command.task の項目のキーです",
    ]);
    expect(
      refusals((m) => {
        m.command.task = { id: "a" };
      }),
    ).toEqual([
      "command.task: { id, title, key?, when? } のリストにしてください",
    ]);
  });
});
