/**
 * `/devhub-config`: the skill that teaches an Agent every DevHub setting, so
 * it can read and edit the person's `settings.toml` for them — which is how
 * the person mostly changes settings, more than through the Settings window.
 *
 * Generated, never hand-written: the keys, types, defaults and examples are
 * `model/configReference.ts` (held to the parser by its test), the keys
 * refused by name are the parser's own `REFUSED_KEYS` and
 * `RETIRED_EVENT_TYPES`. It is
 * written beside `/devhub` in the same skill root on every start
 * (`writeDevhubSkill`), so every Claude Agent DevHub starts on this machine
 * has it through the same `--add-dir`, and a Codex GUI thread is pointed at it
 * (`codexDevhubInstructions`). `devhub --tell skill --config` prints it.
 */

import { REFUSED_KEYS } from "../../model/config.js";
import {
	CONFIG_REFERENCE,
	type ConfigKeyReference,
} from "../../model/configReference.js";
import { RETIRED_EVENT_TYPES } from "../../model/orchestratorSettings.js";
import { injectedTextsDoc } from "../../model/injectedTexts.js";
import { settingsFilesWhere } from "../../model/workspaceSettings.js";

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
		...Object.entries(REFUSED_KEYS).map(([key, refused]) => {
			if ("code" in refused)
				return `- \`${key}\`: refused (\`${refused.code}\`)`;
			const hint =
				typeof refused.hint === "string"
					? refused.hint
					: refused.hint(
							key.split(".").map((one) => (one === "*" ? "<name>" : one)),
						);
			return `- \`${key}\`: ${hint}`;
		}),
		...Object.entries(RETIRED_EVENT_TYPES).map(
			([type, replacement]) =>
				`- \`orchestrator.events\` pattern \`${type}\`: ${replacement}`,
		),
	];
	return `---
name: ${CONFIG_SKILL_NAME}
description: Every DevHub setting - the keys of settings.toml (sections, types, allowed values, defaults, examples), the keys refused by name and what replaced them, where the file lives, and how to check it after editing. Use when the person asks to change, explain or check a DevHub setting (theme, fonts, agent profiles, Smart Buttons, orchestrator, keybindings...).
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
- What the language servers are told (VS Code's settings as TOML keys:
  \`rust-analyzer.check.command = "clippy"\`, \`[gopls]\`; a quoted
  \`"a.b"\` is one key and names no setting) is not in it: it is the
  settings tree, ${settingsFilesWhere()}. \`[editor.language_servers.<name>]\` here says how
  to run a server (\`command\`, \`languages\`, \`root_markers\`,
  \`init_options_section\`: the tree's section it takes as its
  \`initializationOptions\`); an \`init_options\` or \`settings\` key there
  is refused.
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

      "${cli}" --tell settings check                 # settings.toml and editor-settings.toml as DevHub reads them
      "${cli}" --tell settings check --workspace W   # ...and Workspace W's own settings files
      "${cli}" --tell settings check --file PATH     # one file by its name
      "${cli}" --tell settings check --file DRAFT --as settings.toml   # a draft, as the file it will be

  It reads each file as DevHub does and prints OK, or the refusal (code,
  key, line), or what would not be taken. It exits non-zero when anything would be refused or not taken.
  Fix and re-run until OK.

## Keys

One line per key: \`key = example\`, its type and allowed values, its
default (none: unset), what it means. "(this machine)": a path or program
true of one machine only. \`[[...]]\` is an array of tables, one per entry.

${sections.join("\n\n")}

## Injected texts (\`[orchestrator.texts]\`)

Name ({placeholders}): what it is. Default.

${injectedTextsDoc()}

## Keys refused by name

A file that names one is refused, as an unknown key is, saying where it
moved or why it went; remove it and use what replaced it.

${retired.join("\n")}
`;
}
