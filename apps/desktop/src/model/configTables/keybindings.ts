import {
  checkKeybindings,
  COMMAND_FORMS,
  EDITOR_MODES,
  KEY_REGIONS,
  KEYS_COMMAND,
  USER_COMMANDS_FILE,
  type KeybindingSpec,
} from "../keybindings.js";
import { PLATFORMS } from "../keyNotation.js";
import { PAGE_PLACE_NAMES } from "../pagePlaces.js";
import { setting, type ConfigPart, type ValueRefusal } from "./declare.js";

const KEY_EXAMPLE =
  '例: `keys = "<D-q><D-j>" in = "global" command = "show_terminal"`（`docs/keybindings.md`）';

/** The first problem of the person's bindings together (`checkKeybindings`). */
function bindingsRefusal(
  bindings: readonly KeybindingSpec[],
): ValueRefusal | undefined {
  const [problem] = checkKeybindings(bindings);
  return problem === undefined
    ? undefined
    : {
        code:
          problem.code === "unknown_command"
            ? "unknown_command"
            : "invalid_keybinding",
        at: problem.path.slice(1),
        hint: `${problem.detail}。`,
      };
}

/**
 * `[[keybindings]]`: the person's bindings, over DevHub's defaults
 * (`model/keybindings.ts`, `docs/keybindings.md`). Overrides only: a
 * default the file does not mention stays, so a file written today keeps
 * every key DevHub adds tomorrow; one it binds the same keys of in the
 * same place is replaced, and `command = ""` removes it.
 */
export const KEYBINDINGS = {
  name: "keybindings",
  header: "[[keybindings]]",
  docs: "docs/keybindings.md",
  rule: bindingsRefusal,
  entry: {
    keys: {
      keys: setting(
        { type: "string" },
        {
          required: true,
          typeNote: ": Vim の書き方のキーの並び",
          means:
            "キー: `<D-q>N`（`<D-q>` のあと `N`）、`<D-b>`、`gd`、`<C-w>n`。場所ごとに 1 つの並びに 1 つの割り当て。どれもほかの並びの先頭であってはならない。",
          example: "<D-q><D-j>",
        },
      ),
      in: setting(
        { type: "list", of: { type: "string" } },
        {
          required: true,
          alone: true,
          typeNote: `: global、領域（${KEY_REGIONS.join(" ")}）、エディタのモード（${EDITOR_MODES.join(" ")}）、ページの場所（${PAGE_PLACE_NAMES.join(" ")}）`,
          means:
            "キーを受け取る場所。メインの層は global とフォーカスのある領域を先に、エディタのエンジンはそのモードのものを取る。",
          example: ["normal", "visual"],
        },
      ),
      on: setting(
        { type: "list", of: { type: "string" } },
        {
          alone: true,
          typeNote: `: ${PLATFORMS.join("、")}`,
          means:
            "この割り当てが効く OS（なければすべて）。DevHub の既定も同じ書き方で、その OS で同じキー・同じ場所の行が既定を置き換える。確かめるのはすべての OS について。",
          example: ["windows", "linux"],
        },
      ),
      command: setting(
        { type: "string" },
        {
          required: true,
          typeNote: ': コマンドの id、またはこのキーのその場所の既定を外す ""',
          means: `DevHub のもの（\`devhub --tell command list\`）、\`${COMMAND_FORMS.extension}\`、\`${COMMAND_FORMS.person}\`（自分の \`${USER_COMMANDS_FILE}\`）、エディタの \`${COMMAND_FORMS.editor}\`、または \`${KEYS_COMMAND}\`。`,
          example: "show_terminal",
        },
      ),
      args: setting(
        { type: "list", of: { type: "string" } },
        {
          default: [],
          means:
            "コマンドの引数: 拡張機能や自分のコマンドは語として受け取る。`keys` は 1 つ、入力するキーを取る（`<Cmd>cmd args<CR>` で途中でコマンドを実行する）。",
          example: [">gv"],
        },
      ),
    },
  },
} as const satisfies ConfigPart;

/** The table `[keybindings]` of before the bindings were a list. */
export const RETIRED_KEYBINDINGS = {
  "keybindings.prefix": {
    moved: `キーバインドは \`[[keybindings]]\` の項目で、それぞれ Vim 記法のキー列です。プレフィックスは各キー列の最初のキーとして書きます（${KEY_EXAMPLE}）。`,
  },
  "keybindings.chords": {
    moved: `各コードは \`[[keybindings]]\` の項目で、プレフィックスをキー列に含めて書きます（${KEY_EXAMPLE}）。`,
  },
} as const;
