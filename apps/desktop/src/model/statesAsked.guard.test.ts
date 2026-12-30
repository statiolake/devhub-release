/**
 * A state that a function answers is asked of that function: the raw field
 * it is read from is tested in its owner alone. The places that ask another
 * question of the same field are named, each with what it asks.
 */
import { describe, expect, it } from "vitest";
import { shippedSources } from "./sourceImports.testKit.js";

interface Asked {
  readonly by: string;
  readonly owner: string;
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
    by: "hasLeaderTurn",
    owner: "model/taskMoment.ts",
    raw: /\bleaderTurn [!=]== undefined/u,
    others: {},
  },
  {
    by: "silentOnWords",
    owner: "model/memberState.ts",
    raw: /\bsilentSince [!=]== undefined/u,
    others: {
      "main/agent/conversation/heldRecord.ts":
        "whether there is a time to keep",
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
    raw: /\btask\.memberId\b/u,
    others: {},
  },
  {
    by: "isOwnEntry",
    owner: "model/conversation.ts",
    raw: /\b(?:entry|one|each|call)\.parent [!=]== null|\bentryParent\(\w+\) [!=]== null/u,
    others: {},
  },
  {
    by: "comesOnce",
    owner: "model/agentLoop.ts",
    raw: /\bmaxRuns [!=]== 1\b/u,
    others: {},
  },
  {
    by: "placeRan",
    owner: "model/taskAgents.ts",
    raw: /machine: machineRanOn\(\w+\), root: \w+\.folder\b/u,
    others: {},
  },
  {
    by: "isTaskMember",
    owner: "ipc/boardReading.ts",
    raw: /=== \w+\.memberAgentId\b/u,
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
    raw: /\btab\.id === (?:\w+\.)*activeId\b/u,
    others: {
      "editor/session/treeTabs.ts": "its place in the row of tabs",
    },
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
  {
    by: "ruledOff",
    owner: "ipc/contextMenu.ts",
    raw: /separatorBefore === true &&|separatorBefore (?:===|!==) \w+ \? <hr/u,
    others: {},
  },
  {
    by: "isOneCharacter, typesCharacter",
    owner: "model/graphemes.ts",
    raw: /\[\.\.\.(?:\w+\.)?(?:key|text|name|char|character)\]\.length [<>!=]+ 1\b|\bevent\.key\.length [<>!=]+ 1\b|graphemes\(\w+\)\.length [<>!=]+ 1\b/u,
    others: {
      "main/browser/filledPage.ts":
        "whether an Agent's key may reach a filled page",
    },
  },
  {
    by: "readKey, pressesControl, arrowBy (or leavesBy, entersBy, characterKey, placeCommandOf)",
    owner: "model/keyPress.ts",
    raw: /\b(?:event|pressed|native|nativeEvent)(?: as KeyboardEvent\))?\.(?:key|code|keyCode)\b|\{[^{}]*\bkey\b[^{}]*\} = event;/u,
    others: {
      "main/agent/conversation/claude/drawnMessages.ts": "no key: a stream's",
      "main/diagnostics/notices.ts": "no key: a notice's",
      "main/shell/framesProtocol.ts":
        "Escape twice, in a script that can call nothing here",
      "main/tokenUsage/usageStore.ts": "no key: a request's",
      "model/ime.ts": "whether an input method composes",
      "model/tasksStorage/old/versions1to5.ts": "no key: a file's",
      "model/vimKeys.ts": "which key it is, in Vim's notation",
      "settings/KeyboardSection.tsx": "Return, which ends a recording",
      "shell/accessibility/roleKeys.ts": "the keys of the ARIA roles",
      "shell/accessibility/tabStops.ts": "Tab, within what stands over",
      "shell/agents/GraphPopover.tsx": "its arrow (`arrowBy`)",
      "shell/components/OptionList.tsx": "Home and End, given to `stepTo`",
      "shell/components/dividerKeys.ts": "its arrow (`arrowBy`)",
      "shell/components/shell/Picker.tsx":
        "what of a composition's keys the sheet round it must not hear",
      "shell/components/shell/answerKey.ts": "Return on a question",
      "shell/components/shell/entersBy.ts": "Return in a field of one line",
      "shell/components/shell/leavesBy.ts": "Escape",
      "shell/components/sidebar/Sidebar.tsx": "Home and End, its two widths",
      "shell/conversation/Composer.tsx": "its arrow (`arrowBy`)",
      "shell/conversation/MarpPreview.tsx":
        "a deck's steps, which do not go round",
      "shell/conversation/SettingPicker.tsx":
        "Space and Tab, as a pop-up button has them",
      "shell/conversation/followScroll.ts": "what a browser scrolls by",
      "shell/conversation/linkMenu.ts": "the keyboard's right-click",
      "shell/conversation/pageKeys.ts": "Page Up, Page Down, Home and End",
      "shell/conversation/requestKeys.ts":
        "what a browser does on a control the focus is not on",
      "shell/find/finds.ts": "F3",
      "shell/pageHost/BrowserQuestion.tsx": "a Return that `answerKey` leaves",
      "shell/picker/CookieImport.tsx": "a grid's arrows (`arrowBy`)",
      "shell/picker/TrustReview.tsx": "Return, which answers nothing there",
      "shell/surfaces/baseKeys.ts": "what a physical key types",
      "shell/surfaces/optionKey.ts": "which Option it is",
      "shell/terminal/control/controlKeys.ts": "a key copied with Option held",
      "shell/terminal/control/keyboard.ts": "the trace of the keys",
      "shell/typesText.ts": "a surface's keys of one character",
      "shell/window/pointerDrag.ts":
        "Escape with whatever the drag is held with",
    },
  },
  {
    by: "isChord, isAlone, commandHeld, platformChord",
    owner: "model/keyPress.ts",
    raw: /\.(?:metaKey|ctrlKey|altKey|shiftKey)\b/u,
    others: {
      "editor/page/lspTrace/TraceView.tsx": "Shift with a click: a range",
      "main/shell/editingCommands.ts":
        "Command alone, whatever the platform: the Mac's Edit menu",
      "main/shell/framesProtocol.ts": "a script that can call nothing here",
      "model/vimKeys.ts": "the modifiers of a key",
      "settings/KeyboardSection.tsx": "whether Option was lost",
      "shell/accessibility/roleKeys.ts": "Control with a list's two letters",
      "shell/accessibility/tabStops.ts": "Shift: the way back",
      "shell/components/shell/Picker.tsx":
        "the modifiers of a bound key, held with a click",
      "shell/components/tabStrip/TabStrip.tsx":
        "Shift, handed on with where the tab is",
      "shell/pageDrops/registry.ts": "Shift offers a dragged page to a page",
      "shell/conversation/Lightbox.tsx": "a click with nothing held but Option",
      "shell/conversation/Markdown.tsx": "Option with a click: a glance",
      "shell/conversation/linkMenu.ts": "Shift+F10",
      "shell/conversation/pageKeys.ts": "Control or Command, one of them",
      "shell/conversation/pathLinks.tsx": "Option with a click: a glance",
      "shell/conversation/requestKeys.ts": "Shift+Space: a page up",
      "shell/find/FindBar.tsx": "Shift: the way back",
      "shell/find/finds.ts": "Shift: the way back",
      "shell/surfaces/baseKeys.ts": "what a key types with Shift",
      "shell/surfaces/optionKey.ts": "whether Option is held still",
      "shell/terminal/control/controlKeys.ts": "Option as Meta",
      "shell/terminal/control/mouse.ts": "what a program is told of a press",
      "shell/terminal/control/pointedLinks.ts": "Option with a click",
      "shell/window/pointerDrag.ts": "a Mac's Ctrl-click",
    },
  },
  {
    by: "isImeComposing",
    owner: "model/ime.ts",
    raw: /\bevent\.isComposing\b|\bkeyCode === 229\b/u,
    others: {
      "main/shell/framesProtocol.ts": "a script that can call nothing here",
      "shell/terminal/control/controlKeys.ts":
        "whether one is in flight, not whether the key is its",
      "shell/terminal/control/keyboard.ts": "the trace of the keys",
    },
  },
  {
    by: "englishBeside",
    owner: "model/commandLine.ts",
    raw: /english [!=]== (?:\w+\.)*title/u,
    others: {},
  },
  {
    by: "isPictureType",
    owner: "model/pictures.ts",
    raw: /startsWith\("image\/"\)|kind\.mediaType === mediaType/u,
    others: {},
  },
  {
    by: "drawnLine, drawnText",
    owner: "model/notice.ts",
    raw: /\$\{\w+\.summary\}(?:。|\\n| |\\u0000)\$\{\w+\.detail/u,
    others: {},
  },
  {
    by: "succeeded",
    owner: "model/endedWords.ts",
    raw: /\bcode [!=]== 0\b/u,
    others: {
      "main/pty/tmux/restore.ts": "whether a colour's code is the reset",
      "main/pty/tmux/tmuxControl.ts": "which character a byte is",
      "main/runtime/dockerJson.ts":
        "the same: the extension API's own file, which imports nothing",
      "main/secrets/ssh/sshPeer.ts": "the same, not asked of it yet",
    },
  },
  {
    by: "isFailed",
    owner: "editor/session/model.ts",
    raw: /\.beep [!=]== true/u,
    others: {
      "editor/core/run.ts": "whether it failed without a word",
      "editor/page/extensionPage/model.ts": "a page's key, not the session's",
      "editor/page/extensionPage/surface.ts": "a page's key, not the session's",
    },
  },
  {
    by: "goesOn",
    owner: "editor/core/parser.ts",
    raw: /command [!=]== undefined\s*(?:&&|\|\|)\s*\w+\.cancelled/u,
    others: {},
  },
  {
    by: "rangesOf",
    owner: "editor/core/targets.ts",
    raw: /[?:] \[\w+\.range\]|\.ranges\[\w+\.ranges\.length - 1\]/u,
    others: {},
  },
  {
    by: "alreadyReported",
    owner: "model/failure.ts",
    raw: /\.wire\.reported\b/u,
    others: {},
  },
  {
    by: "saysNothing",
    owner: "model/draft.ts",
    raw: /=== "" && (?:\w+\.)?pictures\.length === 0/u,
    others: {
      "shell/draftBook.ts": "whether the field is empty: spaces in it are kept",
    },
  },
  {
    by: "isInjectedOrigin",
    owner: "model/conversation.ts",
    raw: /\bINJECTED_ORIGINS\b(?!`)[\s\S]{0,3}\.|isOneOf\(INJECTED_ORIGINS/u,
    others: {},
  },
  {
    by: "suppressionOf",
    owner: "model/escalationKinds.ts",
    raw: /subject === "" \? "" : linkId\(/u,
    others: {},
  },
  {
    by: "emptiedGate",
    owner: "main/orchestrator/taskStore.ts",
    raw: /\.emptiedGates(?:\(\))?\s*\.findLast\(/u,
    others: {},
  },
  {
    by: "answerPictures",
    owner: "main/orchestrator/events.ts",
    raw: /\((\w+)\) => \1\.pictures \?\? \[\]/u,
    others: {
      "main/orchestrator/orchestratorService.ts":
        "the pictures of a member's words",
    },
  },
  {
    by: "openForCaller",
    owner: "main/cli/tell/openForCaller.ts",
    raw: /\bports\.openWorkspace\(/u,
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
