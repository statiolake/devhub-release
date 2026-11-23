/**
 * Screens for the OpenCode manifest, captured from `opencode` 1.19.6 in tmux
 * (`capture-pane -p`), 120x40, with the working directory generalised to
 * `/home/user/project` and the branch to `main`. Trailing spaces trimmed;
 * nothing else touched.
 *
 * They were captured without an OpenCode account, on the free model the CLI
 * offers to anyone (`opencode/big-pickle`). Signing in (OpenCode Go or another
 * provider) changes the model name in the prompt box and nothing the rules
 * read.
 */

export interface OpenCodeScreen {
	readonly oscTitle: string;
	readonly screen: string;
}

/** The home screen of a fresh session: the empty prompt box with its placeholder. */
export const OPENCODE_IDLE_HOME: OpenCodeScreen = {
	oscTitle: "OpenCode",
	screen: `












                                                                          ▄
                                         █▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█
                                         █  █ █  █ █▀▀▀ █  █ █    █  █ █  █ █▀▀▀
                                         ▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀


                       ┃
                       ┃  Ask anything… "Fix broken tests"
                       ┃
                       ┃  Build · Big Pickle OpenCode
                       ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
                                                                       tab agents  ctrl+p commands



                                ● Tip Run /connect to add an AI provider and start coding









  /home/user/project:main               1.19.6`,
};

/** A turn running: the footer offers `esc interrupt`. */
export const OPENCODE_WORKING: OpenCodeScreen = {
	oscTitle: "OpenCode",
	screen: `
  ┃
  ┃  Run the shell command 'sleep 20; ls' with your bash tool.
  ┃

     ▣  Build · Big Pickle



























  ┃
  ┃
  ┃
  ┃  Build · Big Pickle OpenCode
  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
   ⬝⬝⬝⬝⬝⬝⬝⬝  esc interrupt                                                                 tab agents  ctrl+p commands`,
};

/** A shell command waiting for permission. The prompt box is replaced by the permission card. */
export const OPENCODE_PERMISSION: OpenCodeScreen = {
	oscTitle: "OC | Running sleep 20; ls command",
	screen: `
  ┃
  ┃  Run the shell command 'sleep 20; ls' with your bash tool.
  ┃

     $ sleep 20; ls

     ▣  Build · Big Pickle






















  ┃
  ┃  △ Permission required
  ┃    # Shell command
  ┃
  ┃  $ sleep 20; ls
  ┃
  ┃
  ┃   Allow once   Allow always   Reject                                 ctrl+f fullscreen  ⇆ select  enter confirm
  ┃`,
};

/** The turn over and the prompt box empty again. The title still names the last tool: the title is not evidence of anything. */
export const OPENCODE_IDLE_AFTER_TURN: OpenCodeScreen = {
	oscTitle: "OC | Running sleep 20; ls command",
	screen: `
  ┃
  ┃  Run the shell command 'sleep 20; ls' with your bash tool.
  ┃

  ┃
  ┃  $ sleep 20; ls
  ┃
  ┃  a.txt
  ┃  opencode.json
  ┃

     + Thought: Reporting results · 703ms

     sleep 20; ls returned: a.txt, opencode.json.

     ▣  Build · Big Pickle · 44.3s
















  ┃
  ┃
  ┃
  ┃  Build · Big Pickle OpenCode
  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
   /home/user/project                                  7.3K (4%)  ctrl+p commands`,
};
