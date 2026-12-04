/**
 * `/devhub-config`: the skill that teaches an Agent every DevHub setting, so
 * it can read and edit the person's `settings.toml` for them — which is how
 * the person mostly changes settings, more than through the Settings window.
 *
 * Generated, never hand-written: the keys, types, defaults and examples are
 * `model/configReference.ts` (held to the parser by its test), the retired
 * keys are the parser's own `RETIRED_KEYS` and `RETIRED_EVENT_TYPES`. It is
 * written beside `/devhub` in the same skill root on every start
 * (`writeDevhubSkill`), so every Claude Agent DevHub starts on this machine
 * has it through the same `--add-dir`, and a Codex GUI thread is pointed at it
 * (`codexDevhubInstructions`). `devhub --tell skill --config` prints it.
 */

import { RETIRED_KEYS } from "../../model/config.js";
import {
	CONFIG_REFERENCE,
	type ConfigKeyReference,
} from "../../model/configReference.js";
import { RETIRED_EVENT_TYPES } from "../../model/orchestratorSettings.js";
import { injectedTextsDoc } from "../../model/injectedTexts.js";

export const CONFIG_SKILL_NAME = "devhub-config";

function keyLine(entry: ConfigKeyReference, section: string): string {
	const name = entry.key.startsWith(`${section}.`)
		? entry.key.slice(section.length + 1)
		: entry.key.startsWith(`${section}[].`)
			? entry.key.slice(section.length + 3)
			: entry.key;
	const fallback =
		entry.default === undefined ? "" : `; default \`${entry.default}\``;
	return `- \`${name} = ${entry.example}\` ${entry.type}${fallback}. ${entry.means}${entry.machine === true ? " (this machine)" : ""}`;
}

/** The section's own prefix, for shortening its keys' names: its first key's table. */
function sectionPrefix(keys: readonly ConfigKeyReference[]): string {
	const first = keys[0]?.key ?? "";
	if (first.includes("[].")) return first.split("[].")[0] ?? "";
	return first.split(".").slice(0, -1).join(".");
}

export function configSkillText(cli: string): string {
	const sections = CONFIG_REFERENCE.map((section) => {
		const prefix = sectionPrefix(section.keys);
		return [
			`### ${section.header}${section.docs === undefined ? "" : ` (${section.docs})`}`,
			...(section.note === undefined ? [] : [section.note]),
			...section.keys.map((entry) => keyLine(entry, prefix)),
		].join("\n");
	});
	const retired = [
		...Object.entries(RETIRED_KEYS).map(
			([key, replacement]) => `- \`${key}\`: ${replacement}`,
		),
		...Object.entries(RETIRED_EVENT_TYPES).map(
			([type, replacement]) =>
				`- \`orchestrator.events\` pattern \`${type}\`: ${replacement}`,
		),
	];
	return `---
name: ${CONFIG_SKILL_NAME}
description: Every DevHub setting - the keys of settings.toml (sections, types, allowed values, defaults, examples), the retired keys and what replaced them, where the file lives, and how to check it after editing. Use when the person asks to change, explain or check a DevHub setting (theme, fonts, agent profiles, Smart Buttons, orchestrator, keybindings...).
---

# /devhub-config - DevHub's settings

## The file

- \`~/.config/devhub/settings.toml\` (\`$XDG_CONFIG_HOME/devhub/\` when set;
  a non-default DevHub profile \`DEVHUB_PROFILE=<p>\` reads
  \`~/.config/devhub-<p>/settings.toml\`). It is the only settings file of
  DevHub's own: there is no layering. An old \`settings.local.toml\` or \`config.toml\` is
  folded in once on start and renamed; never write one.
- Unknown keys are refused. The whole file is validated before any of it is
  adopted; DevHub picks up a saved edit at once, and a file that does not
  load leaves the last good settings in effect (the window says why).
- What the language servers are told (VS Code's settings: \`"rust-analyzer.check.command" = "clippy"\`,
  \`[gopls]\`) is not in it: it is \`editor-settings.toml\` beside it, under each
  Workspace's \`.vscode/settings.json\` and \`.devhub/settings.toml\`; top-level
  keys only are dotted paths. \`[editor.language_servers.<name>]\` here says how
  to run a server (\`command\`, \`languages\`, \`root_markers\`, \`init_options\`,
  \`init_options_section\`) and a \`settings\` key there is refused.
- Themes are \`[themes."<name>"]\` tables in this same file
  (docs/themes.md). Runtime state (\`state.json\` in DevHub's user data) is
  DevHub's own: never edit it by hand.

## Editing it

- Edit the file yourself for the person: DevHub never rewrites it on its
  own. It writes it only on the first start (the defaults) and when the
  person saves in the Settings window, which keeps comments and order and
  refuses to overwrite a file changed underneath it.
- Read the file first, including its header comment: if the settings file
  is generated from elsewhere (e.g. the person's dotfiles), edit the source,
  not the generated file; check for a header saying so.
- Change only the keys asked about; keep comments and order. Leave out a key
  to get its default.
- Then check it, always:

      "${cli}" --tell settings check                 # the settings file DevHub reads
      "${cli}" --tell settings check --file PATH     # any file, e.g. a draft before it is put in place

  It loads the file through DevHub's own parser and prints OK, or the
  refusal (code, key, line), and every retired key it still names. It exits
  non-zero when the file would be refused. Fix and re-run until OK.

## Keys

One line per key: \`key = example\`, its type and allowed values, its
default (none: unset), what it means. "(this machine)": a path or program
true of one machine only. \`[[...]]\` is an array of tables, one per entry.

${sections.join("\n\n")}

## Injected texts (\`[orchestrator.texts]\`)

Name ({placeholders}): what it is. Default.

${injectedTextsDoc()}

## Retired keys

They load, are ignored, and are reported once; remove them and use what replaced them.

${retired.join("\n")}
`;
}
