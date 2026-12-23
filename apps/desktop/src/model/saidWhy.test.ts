import { describe, expect, it } from "vitest";
import { saidWhy } from "./saidWhy.js";

describe("the line that says why a program failed", () => {
  it.each([
    [
      "git's reason, not what it says to try",
      "fatal: '/srv/gone' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      "fatal: '/srv/gone' does not appear to be a git repository",
    ],
    [
      "GitHub's own, which git passes on",
      "Cloning into 'widget'...\nERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      "ERROR: Repository not found.",
    ],
    [
      "what git's ssh said, where git says only that it failed",
      "Warning: Permanently added 'example.com' (ED25519) to the list of known hosts.\ngit@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      "git@example.com: Permission denied (publickey).",
    ],
    [
      "git's own when its ssh said nothing",
      "Cloning into 'widget'...\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n",
      "fatal: Could not read from remote repository.",
    ],
    [
      "the first of git's marked lines, with what a colon leads to",
      "error: The following untracked working tree files would be overwritten by checkout:\n\tnotes.txt\nPlease move or remove them before you switch branches.\nAborting\n",
      "error: The following untracked working tree files would be overwritten by checkout: notes.txt",
    ],
    [
      "the daemon's, not what the client makes of it",
      "Error response from daemon: driver failed programming external connectivity: port is already allocated\nError: failed to start containers: api\n",
      "Error response from daemon: driver failed programming external connectivity: port is already allocated",
    ],
    [
      "docker's own, before how to read more",
      "docker: Error response from daemon: No such image: api:1\n\nRun 'docker run --help' for more information\n",
      "docker: Error response from daemon: No such image: api:1",
    ],
    [
      "an error thrown in Node, not the end of its stack",
      "node:internal/modules/cjs/loader:1386\n  throw err;\n  ^\n\nError: Cannot find module '/x/host.js'\n    at Module._load (node:internal/modules/cjs/loader:1000:12)\n\nNode.js v24.1.0\n",
      "Error: Cannot find module '/x/host.js'",
    ],
    [
      "the end of Python's",
      "Traceback (most recent call last):\n  File \"x.py\", line 1, in <module>\nModuleNotFoundError: No module named 'x'\n",
      "ModuleNotFoundError: No module named 'x'",
    ],
    [
      "the ref that was refused, not that some were",
      "To https://example.com/widget.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://example.com/widget.git'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally.\n",
      "! [rejected]        main -> main (fetch first)",
    ],
    [
      "npm's reason, not where its log is",
      "npm warn config ignored\nnpm error code E404\nnpm error 404 Not Found\nnpm error A complete log of this run can be found in: /x/npm.log\n",
      "npm error code E404",
    ],
    [
      "ssh's last",
      'Load key "/home/user/.ssh/id_ed25519": error in libcrypto\nuser@box: Permission denied (publickey).\n',
      "user@box: Permission denied (publickey).",
    ],
    [
      "why the jump failed, not that the way through it closed",
      "ssh: connect to host jump port 22: Connection refused\nConnection closed by UNKNOWN port 65535\n",
      "ssh: connect to host jump port 22: Connection refused",
    ],
    [
      "which file tar could not write, not that it stops",
      "tar: node/bin/node: Cannot write: No space left on device\ntar: Exiting with failure status due to previous errors\n",
      "tar: node/bin/node: Cannot write: No space left on device",
    ],
    [
      "the refusal, before how to call the program",
      "unknown flag: --quick\n\nUsage:  gh release download [<tag>] [flags]\n\nFlags:\n  -D, --dir string   The directory to download files into\n",
      "unknown flag: --quick",
    ],
    [
      "the reason after a usage line",
      "usage: tmux [-2CDlNuVv]\nno server running on /tmp/tmux-0/default\n",
      "no server running on /tmp/tmux-0/default",
    ],
    [
      "the one line there is",
      "  usage: kill-session [-aC]  \n",
      "usage: kill-session [-aC]",
    ],
    [
      "a warning, with nothing else said",
      "warning: nothing\n",
      "warning: nothing",
    ],
    ["nothing", " \n\n", ""],
  ])("is %s", (_what, output, why) => {
    expect(saidWhy(output)).toBe(why);
  });
});
