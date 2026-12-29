#!/usr/bin/env python3
"""What DevHub redistributes, under which licence, and where its text and source are.

One list (`components`), taken from what the build itself pins: the tools'
`Source`s and patches (`build_tmux.py`, `build_bash.py`, `build_openssh.py`),
whisper.cpp's and libghostty-vt's tags (`build_whisper.py`,
`build_libghostty_vt.py`), ripgrep, Node.js and Alpine's libraries
(`apps/desktop/product.json`), Electron (`apps/desktop/package.json`), the
`devhub` command's Go modules (`cli/go.mod`), and every npm package the app
carries, walked from `apps/desktop/package.json` through the installed
tree. What has no manifest to read it from (musl, the fonts and icons
inlined in DevHub's own sources, the types vendored from Codex) is
written here, in `HAND_WRITTEN`, and nowhere else.

Everything else derives from the list:

- `distribution/THIRD-PARTY-NOTICES.txt` is its rendering (`--write`;
  `third_party_test.py` fails when the committed file is not what it
  renders, so a pin moved without the notice moving fails the tests).
- `write_licenses` puts every licence text in the bundle's
  `Contents/Resources/licenses` (`package-nightly.py`), the npm packages'
  in one generated file, `npm-packages.txt`.
- `bundle_faults` reads a bundle and names every shipped component that
  has no entry or no licence text (`smoke_packaged_app.py` runs it).
- `--sources DIR` fetches the source of every tool DevHub builds and of the
  GCC runtime libraries it carries from Alpine, each checked against its
  pin, with the patches and the build scripts: what each nightly release
  attaches (`.github/workflows/nightly.yml`).

    scripts/third_party.py --write              render THIRD-PARTY-NOTICES.txt
    scripts/third_party.py --check              fail when it is not up to date
    scripts/third_party.py --sources DIR [--tar FILE]
                                                fetch every source the release attaches into DIR
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build_bash  # noqa: E402
import build_libghostty_vt  # noqa: E402
import build_openssh  # noqa: E402
import build_tmux  # noqa: E402
import build_whisper  # noqa: E402
from built_app import OWN_TOOLS, host_tools_directory, tool_directory  # noqa: E402
from build_sources import Source, fetch  # noqa: E402
from product_metadata import DESKTOP_DIR, PRODUCT, REPO_ROOT  # noqa: E402

NOTICE_FILE = REPO_ROOT / "distribution" / "THIRD-PARTY-NOTICES.txt"
LICENSES_DIR = REPO_ROOT / "distribution" / "licenses"
DESKTOP_MANIFEST = json.loads((DESKTOP_DIR / "package.json").read_text())

# What the bundle's licence directory holds besides `distribution/licenses/`:
# written by `write_licenses`, named here so the notice and the checks name
# the same files.
NPM_PACKAGES_FILE = "npm-packages.txt"
SOURCES_ASSET = "DevHub-third-party-sources.tar"

# Each tool source's licence, by its `Source.name`. A `Source` added to a
# build script without one here fails `third_party_test.py`.
TOOL_LICENCES = {
	"tmux": "ISC",
	"libevent": "BSD-3-Clause",
	"ncurses": "X11 (MIT-style)",
	"bash": "GPL-3.0-or-later (readline, built in, likewise)",
	"openssh": "BSD-style, as its LICENCE states",
	"libressl": "OpenSSL and SSLeay, ISC, as its COPYING states",
	"zlib": "Zlib",
}

# The source of the GCC runtime libraries the musl Node.js tarballs carry
# (`nodeMuslLibraries` in product.json: Alpine's `libgcc_s.so.1` and
# `libstdc++.so.6`, as Alpine built them): GCC's release tarball, and
# Alpine's recipe and patches at the aports commit those packages were built
# from. `third_party_test.py` fails when the shipped packages' version is not
# ALPINE_GCC_PACKAGE. It does not check that ALPINE_APORTS_COMMIT is those
# packages' commit: whoever moves the pin reads it from the new .apk's
# `.PKGINFO` (`tar xzOf <file>.apk .PKGINFO`, the `commit =` line). The recipe
# at that commit names the tarball and its sha512.
ALPINE_GCC_PACKAGE = "14.2.0-r4"
ALPINE_GCC = Source(
	name="gcc",
	version="14.2.0",
	url="https://ftp.gnu.org/gnu/gcc/gcc-14.2.0/gcc-14.2.0.tar.xz",
	sha256="a7b39bc69cbf9e25826c5a60ab26477001f7c08d85cec04bc0e29cabed6f3cc9",
	license_file="COPYING.RUNTIME",
)
ALPINE_APORTS_REPOSITORY = "https://github.com/alpinelinux/aports"
ALPINE_APORTS_COMMIT = "1a03a2a9c9e77f1a07d48b6f6805e72c8c63c03f"


@dataclass(frozen=True)
class Component:
	"""One thing DevHub redistributes, as the notice states it.

	`texts` are where its licence texts are in the bundle, relative to
	`Contents/Resources`. `sources` are the pinned files its source is
	(a tool DevHub builds, and Alpine's GCC runtime); empty for the rest.
	"""

	name: str
	version: str
	licence: str
	where: str
	texts: tuple[str, ...]
	upstream: str
	sources: tuple = ()
	note: str = ""
	group: str = "Shipped"


def _pinned_in(path: str, pattern: str) -> str:
	"""What was fetched, as the file it was fetched into says it."""
	found = re.search(pattern, (REPO_ROOT / path).read_text(encoding="utf-8"))
	if found is None:
		raise SystemExit(f"{path} does not say what it was fetched from ({pattern})")
	return found.group(1)


def _tool_components() -> list[Component]:
	"""tmux, bash and OpenSSH, with what is linked into each, from their `Source`s."""
	tools = (
		("tmux", build_tmux.SOURCES, "the tmux DevHub runs, and each Linux host's (static, musl)"),
		("bash", build_bash.SOURCES, "the shell Claude Agents run in, and each Linux host's (static, musl)"),
		("openssh", build_openssh.SOURCES, "the ssh client every SSH Workspace runs, this Mac's only"),
	)
	result = []
	for tool, sources, where in tools:
		tree = tool_directory(Path("app"), tool).as_posix()
		for source in sources:
			pinned: tuple = (source,)
			note = ""
			if source is build_bash.BASH:
				pinned = (source, *build_bash.PATCHES)
				note = (
					f"With its {len(build_bash.PATCHES)} official patches (bash53-001 to "
					f"bash53-{len(build_bash.PATCHES):03d}) and the readline it carries, built "
					"by scripts/build_bash.py."
				)
			elif source is build_tmux.TMUX:
				note = (
					"With DevHub's patches from scripts/tmux-patches/ "
					f"({', '.join(build_tmux.TMUX_PATCHES)}), built by scripts/build_tmux.py."
				)
			elif tool == "tmux":
				note = "Linked into tmux statically."
			elif tool == "openssh" and source is not build_openssh.OPENSSH:
				note = "Linked into ssh statically."
			result.append(
				Component(
					name=source.name,
					version=source.version,
					licence=TOOL_LICENCES[source.name],
					where=f"Resources/{tree} ({where})",
					texts=(f"{tree}/licenses/{source.name}.txt",),
					upstream=source.url,
					sources=pinned,
					note=note,
				)
			)
	return result


def _go_requires(go_mod: str) -> list[str]:
	"""The modules `cli/go.mod` requires, `path version` each."""
	requires = []
	block = False
	for line in go_mod.splitlines():
		line = line.split("//", 1)[0].strip()
		if line.startswith("require ("):
			block = True
		elif block and line == ")":
			block = False
		elif block and line:
			requires.append(line)
		elif line.startswith("require "):
			requires.append(line.removeprefix("require ").strip())
	return requires


def components() -> list[Component]:
	"""Everything DevHub redistributes, from the build's own pins."""
	electron = DESKTOP_MANIFEST["devDependencies"]["electron"]
	listed = [
		Component(
			name="DevHub",
			version=DESKTOP_MANIFEST["version"],
			licence="MIT",
			where="the App Shell, the main process, the helpers and the `devhub` command",
			texts=("licenses/DevHub-MIT.txt",),
			upstream=PRODUCT["homepage"],
		),
		Component(
			name="Electron",
			version=electron,
			licence="MIT; Chromium's and Node.js's notices are the ones Electron ships",
			where="the application itself (npm's `electron` build, renamed)",
			texts=("licenses/Electron-MIT.txt", "licenses/Chromium-LICENSES.html"),
			upstream="https://github.com/electron/electron",
		),
		*_tool_components(),
		Component(
			name="musl",
			version="1.2.4 (Ubuntu 24.04's musl-tools, scripts/tools-build.Dockerfile)",
			licence="MIT",
			where="linked statically into each Linux host's tmux and bash",
			texts=("licenses/musl-MIT.txt",),
			upstream="https://musl.libc.org/",
		),
		Component(
			name="libgcc",
			version="13 (Ubuntu 24.04's GCC, which musl-gcc runs, scripts/tools-build.Dockerfile)",
			licence="GPL-3.0-or-later WITH GCC-exception-3.1",
			where="linked statically into each Linux host's tmux and bash",
			texts=("licenses/GPL-3.0.txt", "licenses/GCC-Runtime-Library-Exception-3.1.txt"),
			upstream="https://gcc.gnu.org/",
			note=(
				"Compiled into programs GCC built, which the exception lets be conveyed under "
				"their own terms. Not the GCC the Alpine libraries below come from."
			),
		),
		Component(
			name="ripgrep",
			version=PRODUCT["rgVersion"],
			licence="MIT OR Unlicense",
			where=(
				"Resources/app/out/rg (the Editor's search) and each Linux host's, "
				"ripgrep's own release builds as published"
			),
			texts=("app/out/rg/LICENSE-MIT", "app/out/rg/UNLICENSE", "app/out/rg/COPYING"),
			upstream="https://github.com/BurntSushi/ripgrep",
			note="Each host tarball is ripgrep's release tarball, with the same three files.",
		),
		Component(
			name="Node.js",
			version=f"{PRODUCT['nodeVersion']} ({', '.join(sorted(PRODUCT['nodeDownloadUrls']))})",
			licence="MIT, with the licences of what it bundles",
			where="Resources/app/out/host-tools: the Node.js each Linux host's extension host runs",
			texts=(),
			upstream="https://nodejs.org/",
			note="Each tarball is Node.js's own build, with its LICENSE at the top of the tarball.",
		),
		*(
			Component(
				name=f"Alpine {Path(library['url']).name.rsplit('-', 2)[0]}",
				version=Path(library["url"]).name.removesuffix(".apk").rsplit("-", 2)[1],
				licence="GPL-3.0-or-later WITH GCC-exception-3.1",
				where=f"`{Path(library['file']).name}` in the {build} Node.js tarball (Alpine v3.21's package)",
				texts=("licenses/GPL-3.0.txt", "licenses/GCC-Runtime-Library-Exception-3.1.txt"),
				upstream=library["url"],
				sources=(ALPINE_GCC,),
				note=(
					f"Its source, GCC {ALPINE_GCC.version} and Alpine's recipe and patches (aports "
					f"commit {ALPINE_APORTS_COMMIT}), is in `{SOURCES_ASSET}`, under `gcc/`."
				),
			)
			for build, libraries in sorted(PRODUCT["nodeMuslLibraries"].items())
			for library in libraries
		),
		Component(
			name="Go",
			version="the toolchain that built this app's `devhub` command",
			licence="BSD-3-Clause",
			where="the Go runtime and standard library, compiled into Resources/app/out/cli/*/devhub",
			texts=("licenses/Go-BSD-3-Clause.txt",),
			upstream="https://go.dev/",
			note=(
				"cli/go.mod requires no module."
				if not _go_requires((REPO_ROOT / "cli" / "go.mod").read_text())
				else "cli/go.mod requires: " + ", ".join(_go_requires((REPO_ROOT / "cli" / "go.mod").read_text()))
			),
		),
		Component(
			name="whisper.cpp",
			version=f"{build_whisper.WHISPER_CPP_VERSION} ({build_whisper.WHISPER_CPP_COMMIT})",
			licence="MIT (ggml, built in, likewise)",
			where="Resources/whisper: the speech recogniser the composer dictates with",
			texts=(f"whisper/{build_whisper.LICENSE}",),
			upstream=build_whisper.WHISPER_CPP_REPOSITORY,
			note="Built by scripts/build_whisper.py; no model is bundled.",
		),
		Component(
			name="libghostty-vt",
			version=f"{build_libghostty_vt.TAG} ({build_libghostty_vt.COMMIT})",
			licence="MIT",
			where="Resources/app/out/vt/ghostty-vt.wasm, the control-mode terminal's engine",
			texts=("licenses/Ghostty-MIT.txt",),
			upstream=build_libghostty_vt.GHOSTTY_GIT.removesuffix(".git"),
			note="Compiled to WebAssembly by scripts/build_libghostty_vt.py.",
		),
		Component(
			name="npm packages",
			version="as installed from pnpm-lock.yaml",
			licence="each package's own",
			where=(
				"Resources/app/node_modules (what the main process loads) and the App "
				"Shell's bundles (dist/): every package of apps/desktop's production "
				"dependencies and their dependencies"
			),
			texts=(f"licenses/{NPM_PACKAGES_FILE}",),
			upstream="https://www.npmjs.com/",
			note=(
				f"`{NPM_PACKAGES_FILE}` names every package and version with the licence its "
				"package.json states and each licence file it ships, generated when the app is "
				"packaged. Among them, worth naming: the "
				"Mermaid, Marp, Vega and Shiki packages and DOMPurify (MPL-2.0 OR Apache-2.0); "
				"tldts with the public suffix list it embeds (MPL-2.0); KaTeX with its fonts; "
				"monaco-editor with its ThirdPartyNotices.txt."
			),
		),
		*HAND_WRITTEN,
	]
	return listed


# What no manifest states: written here once.
HAND_WRITTEN = (
	Component(
		name="Codicons",
		version="as monaco-editor ships them",
		licence="CC-BY-4.0 (the icons), MIT (the code)",
		where="the icon font and its stylesheet, unmodified: the design language's icons",
		texts=("licenses/Codicons-CC-BY-4.0.txt",),
		upstream="https://github.com/microsoft/vscode-codicons",
	),
	Component(
		name="Symbols Nerd Font Mono",
		version=_pinned_in("distribution/licenses/Nerd-Fonts-Symbols-Only.txt", r"\((Nerd Fonts [0-9.]+),")
		+ " (`NerdFontsSymbolsOnly.zip`, unmodified)",
		licence="MIT (the font); its glyphs' sets under CC-BY-4.0, Apache-2.0, OFL-1.1 and MIT",
		where="apps/desktop/src/shell/grid/fonts/SymbolsNerdFontMono-Regular.ttf, the terminal grid's icon font",
		texts=("licenses/Nerd-Fonts-Symbols-Only.txt",),
		upstream="https://github.com/ryanoasis/nerd-fonts",
	),
	Component(
		name="Octicons",
		version="19.36.0",
		licence="MIT",
		where=(
			"the Sidebar's Issue and pull-request marks, GitHub's 16px path data inlined "
			"in apps/desktop/src/shell/components/sidebar/icons.tsx; nothing else of the package"
		),
		texts=("licenses/Octicons-MIT.txt",),
		upstream="https://github.com/primer/octicons",
	),
	Component(
		name="TextMate grammars and themes",
		version="as Shiki packages them",
		licence="MIT, each as its NOTICE names",
		where="the grammars and the Light+ and Dark+ themes a GUI Agent's transcript colours code with",
		texts=("licenses/Shiki-grammars-and-themes-NOTICE.txt",),
		upstream="https://github.com/shikijs/textmate-grammars-themes",
	),
	Component(
		name="iTerm2 Color Schemes",
		version="commit "
		+ _pinned_in("apps/desktop/src/model/themes/builtinThemes.generated.ts", r'BUILTIN_THEMES_COMMIT = "([0-9a-f]{40})"'),
		licence="MIT (the collection); each theme under the permissive licence its licenses.yml names",
		where=(
			"DevHub's built-in colour themes, apps/desktop/src/model/themes/builtinThemes.generated.ts, "
			"converted by apps/desktop/scripts/import-terminal-themes.mjs"
		),
		texts=("licenses/iTerm2-Color-Schemes.txt", "licenses/Apache-2.0.txt"),
		upstream="https://github.com/mbadolato/iTerm2-Color-Schemes",
	),
	Component(
		name="OpenAI Codex",
		version=_pinned_in(
			"apps/desktop/src/main/agent/conversation/codex/protocol/README.md", r"\*\*Version\*\*: tag `([^`]+)`"
		),
		licence="Apache-2.0",
		where=(
			"the TypeScript protocol types `codex app-server generate-ts` prints, vendored in part "
			"into apps/desktop/src/main/agent/conversation/codex/protocol/ with upstream's LICENSE "
			"and NOTICE beside them; types only, none of their code reaches the bundle. Upstream's "
			"NOTICE: \"OpenAI Codex, Copyright 2025 OpenAI. This project includes code derived from "
			"Ratatui, licensed under the MIT license. Copyright (c) 2016-2022 Florian Dehau, "
			"Copyright (c) 2023-2025 The Ratatui Developers.\""
		),
		texts=("licenses/openai-codex-Apache-2.0.txt",),
		upstream="https://github.com/openai/codex",
		group="Ported source",
	),
)


# --- the notice ------------------------------------------------------------


def _wrap(text: str, indent: str, width: int = 78) -> list[str]:
	lines, line = [], ""
	for word in text.split():
		if line and len(indent) + len(line) + 1 + len(word) > width:
			lines.append(indent + line)
			line = word
		else:
			line = f"{line} {word}" if line else word
	if line:
		lines.append(indent + line)
	return lines


def render_notice(listed: list[Component] | None = None) -> str:
	"""THIRD-PARTY-NOTICES.txt, from `components`."""
	listed = components() if listed is None else listed
	out = [
		"DevHub — third-party notices",
		"============================",
		"",
		*_wrap(
			"This notice accompanies the DevHub macOS application bundle and lists what it "
			"redistributes. Each licence text it names ships in the bundle, at the path given "
			"relative to `DevHub.app/Contents/Resources/`. Generated by scripts/third_party.py "
			"from the build's own pins; do not edit it by hand.",
			"",
		),
		"",
		"Source",
		"------",
		"",
		*_wrap(
			f"Each nightly release carries `{SOURCES_ASSET}`: the source of every tool DevHub "
			"builds and ships (GNU bash with readline under the GPL among them), as the pinned "
			"upstream tarballs and patches its build used, each checked against the sha256 "
			"pinned in the build scripts, with the build scripts that built them; and the source "
			"of the GCC runtime libraries it carries from Alpine Linux, GCC's release tarball with "
			"Alpine's build recipe and patches. The release's own source archive is the rest of "
			"the build at the same commit.",
			"",
		),
	]
	for group in dict.fromkeys(component.group for component in listed):
		heading = f"{group} components" if group == "Shipped" else group
		out += ["", heading, "-" * len(heading), ""]
		for component in (c for c in listed if c.group == group):
			head = _wrap(f"{component.name} {component.version} — {component.licence}.", "  ")
			out += ["* " + head[0][2:], *head[1:]]
			body = [f"Where: {component.where}."]
			if component.note:
				body.append(component.note)
			if component.texts:
				body.append("Licence text: " + ", ".join(f"`{text}`" for text in component.texts) + ".")
			body.append(f"Upstream: {component.upstream}")
			for paragraph in body:
				out += _wrap(paragraph, "  ")
			out.append("")
	out += _wrap(
		"Build-only tools (Vite, TypeScript, ESLint, Prettier, esbuild, Zig, CMake and the rest "
		"of the toolchain) are not part of the bundle and are not listed.",
		"",
	)
	return "\n".join(out).rstrip("\n") + "\n"


# --- the npm packages ------------------------------------------------------

# Every package reachable from `roots` through `dependencies` and installed
# `optionalDependencies`, one entry per installed directory (so two versions
# of one name are two entries), by Node's own resolver: the only thing that
# reads pnpm's layout.
CLOSURE_HELPER = """
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// Node's lookup of a package's own directory (node_modules up from `from`),
// without its entry point: a package that exports no `package.json` or has
// no CommonJS entry is still found.
function packageDirectory(name, from) {
	for (let directory = from; ; directory = path.dirname(directory)) {
		const candidate = path.join(directory, 'node_modules', name);
		if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
		if (path.dirname(directory) === directory) throw new Error(`${name} is not installed where ${from} looks`);
	}
}

const [base, ...roots] = process.argv.slice(1);
const found = new Map();
const queue = roots.map((name) => [name, base, false]);
while (queue.length) {
	const [name, from, optional] = queue.shift();
	let directory;
	try {
		directory = fs.realpathSync(packageDirectory(name, from));
	} catch (error) {
		if (optional) continue;
		throw error;
	}
	if (found.has(directory)) continue;
	const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
	found.set(directory, manifest);
	for (const dependency of Object.keys(manifest.dependencies ?? {})) queue.push([dependency, directory, false]);
	for (const dependency of Object.keys(manifest.optionalDependencies ?? {})) queue.push([dependency, directory, true]);
}
console.log(JSON.stringify([...found].map(([directory, manifest]) => ({
	directory,
	name: manifest.name,
	version: manifest.version,
	license: manifest.license ?? manifest.licenses ?? null,
}))));
"""


def npm_closure(roots: list[str], base: Path = DESKTOP_DIR) -> list[dict]:
	"""`roots` as `base` sees them installed and everything they depend on: `directory`, `name`, `version`, `license`."""
	result = subprocess.run(
		["node", "-e", CLOSURE_HELPER, str(base), *roots],
		cwd=base, capture_output=True, text=True,
	)
	if result.returncode != 0:
		raise SystemExit(f"third_party.py: could not walk the npm packages:\n{result.stderr}")
	return json.loads(result.stdout)


LICENCE_FILE = re.compile(r"^(licen[cs]e|copying|notice|unlicense|copyright)([.\-_].*)?$", re.IGNORECASE)


@dataclass
class NpmPackage:
	name: str
	version: str
	declared: str
	texts: list[tuple[str, str]] = field(default_factory=list)


def _declared(license_field) -> str:
	if isinstance(license_field, str):
		return license_field
	if isinstance(license_field, dict):
		return str(license_field.get("type", "?"))
	if isinstance(license_field, list):
		return " OR ".join(_declared(item) for item in license_field)
	return "not stated"


def _package_at(directory: Path, name: str, version: str, license_field) -> NpmPackage:
	package = NpmPackage(name, version, _declared(license_field))
	for path in sorted(directory.iterdir()):
		if path.is_file() and LICENCE_FILE.match(path.name):
			package.texts.append((path.name, path.read_text(errors="replace")))
	return package


def npm_packages(carried: Path | None = None, base: Path = DESKTOP_DIR) -> list[NpmPackage]:
	"""Every npm package the app carries: apps/desktop's production
	dependencies and everything they depend on, as installed, and each
	package in `carried` (a bundle's `node_modules`, what the main process
	imports, devDependencies among them)."""
	roots = sorted(DESKTOP_MANIFEST["dependencies"])
	packages = {}
	for entry in npm_closure(roots, base):
		package = _package_at(Path(entry["directory"]), entry["name"], entry["version"], entry["license"])
		packages[(package.name, package.version)] = package
	if carried is not None:
		for directory, name, version, data in _installed_packages(carried):
			package = _package_at(directory, name, version, data.get("license", data.get("licenses")))
			packages.setdefault((package.name, package.version), package)
	return [packages[key] for key in sorted(packages)]


def render_npm_packages(packages: list[NpmPackage]) -> str:
	"""`npm-packages.txt`: every package and version, its licence, and its licence files' texts."""
	out = [
		"npm packages DevHub carries",
		"===========================",
		"",
		*_wrap(
			"Every npm package of apps/desktop's production dependencies and their "
			"dependencies, as installed for this build: name, version and the licence its "
			"package.json states, then each licence file it ships, verbatim. A package that "
			"ships none is listed with the licence its package.json states.",
			"",
		),
		"",
	]
	for package in packages:
		out += ["-" * 78, "", f"{package.name} {package.version} ({package.declared})", ""]
		if not package.texts:
			out += ["(no licence file in the package)", ""]
		for name, text in package.texts:
			out += [f"--- {name}", "", text.rstrip("\n"), ""]
	return "\n".join(out) + "\n"


# --- the bundle ------------------------------------------------------------


def write_licenses(resources: Path, electron_dir: Path) -> None:
	"""`resources/licenses`: every licence text the notice names under `licenses/`."""
	licenses = resources / "licenses"
	licenses.mkdir(parents=True, exist_ok=True)
	for source, name in (
		(REPO_ROOT / "LICENSE", "DevHub-MIT.txt"),
		(NOTICE_FILE, NOTICE_FILE.name),
		(electron_dir / "LICENSE", "Electron-MIT.txt"),
		(electron_dir / "LICENSES.chromium.html", "Chromium-LICENSES.html"),
	):
		if not source.is_file():
			raise SystemExit(f"third_party.py: missing licence text {source}")
		shutil.copyfile(source, licenses / name)
	for text in sorted(LICENSES_DIR.glob("*.txt")):
		shutil.copyfile(text, licenses / text.name)
	(licenses / NPM_PACKAGES_FILE).write_text(render_npm_packages(npm_packages(resources / "app" / "node_modules")))


def _installed_packages(node_modules: Path) -> list[tuple[Path, str, str, dict]]:
	"""Each package in a `node_modules`: its directory, name, version and manifest."""
	found = []
	for manifest in sorted(node_modules.glob("*/package.json")) + sorted(node_modules.glob("@*/*/package.json")):
		data = json.loads(manifest.read_text())
		found.append((manifest.parent, data.get("name", manifest.parent.name), data.get("version", "?"), data))
	return found


def bundle_faults(resources: Path) -> list[str]:
	"""What `Contents/Resources` ships without its notice entry or licence text.

	Read from the bundle, not from the list: each tool directory, each
	host tool in the manifest, each package in `node_modules`, the speech
	recogniser, and each text the notice names."""
	faults = []
	licenses = resources / "licenses"
	notice = licenses / NOTICE_FILE.name
	if not notice.is_file():
		return [f"{notice.relative_to(resources)} is missing: the bundle names none of what it redistributes"]
	notice_text = notice.read_text()
	app = resources / "app"
	for tool in OWN_TOOLS:
		directory = tool_directory(app, tool)
		texts = list((directory / "licenses").glob("*.txt")) if tool != "rg" else list(directory.glob("LICENSE*"))
		if not texts:
			faults.append(f"{directory.relative_to(resources)} ships no licence text")
		for text in texts:
			rel = text.relative_to(resources).as_posix()
			if text.stat().st_size == 0:
				faults.append(f"{rel} is empty")
			if f"`{rel}`" not in notice_text:
				faults.append(f"{rel} ships but THIRD-PARTY-NOTICES.txt does not name it")
	manifest_file = host_tools_directory(app) / "manifest.json"
	if manifest_file.is_file():
		names = {"tmux": "tmux", "bash": "bash", "rg": "ripgrep", "node": "Node.js"}
		for tool in json.loads(manifest_file.read_text()).get("tools", {}):
			if f"* {names.get(tool, tool)} " not in notice_text:
				faults.append(f"{manifest_file.parent.relative_to(app)} carries {tool}, which THIRD-PARTY-NOTICES.txt does not list")
	npm_file = licenses / NPM_PACKAGES_FILE
	npm_text = npm_file.read_text() if npm_file.is_file() else ""
	if not npm_text:
		faults.append(f"licenses/{NPM_PACKAGES_FILE} is missing or empty")
	for _, name, version, _ in _installed_packages(app / "node_modules"):
		if f"\n{name} {version} (" not in npm_text:
			faults.append(f"node_modules/{name} {version} ships but licenses/{NPM_PACKAGES_FILE} does not list it")
	if (resources / "whisper").is_dir() and not (resources / "whisper" / build_whisper.LICENSE).is_file():
		faults.append(f"whisper/{build_whisper.LICENSE} is missing")
	for rel in re.findall(r"`((?:licenses|app|whisper)/[^`]+)`", notice_text):
		if rel.startswith("whisper/") and not (resources / "whisper").is_dir():
			continue
		path = resources / rel
		if not path.is_file() or path.stat().st_size == 0:
			faults.append(f"THIRD-PARTY-NOTICES.txt names {rel}, which the bundle does not carry")
	return faults


# --- the source ------------------------------------------------------------


def _copy_build_scripts(into: Path) -> list[str]:
	"""The scripts that built the tools, as they are at this commit."""
	into.mkdir(parents=True, exist_ok=True)
	names = []
	for path in sorted(
		[
			*(REPO_ROOT / "scripts").glob("build_*.py"),
			# What those run and import.
			*(
				REPO_ROOT / "scripts" / name
				for name in ("built_app.py", "check_baseline_cpu.py", "log_tail.py", "product_metadata.py", "tools-build.Dockerfile")
			),
		]
	):
		if path.name.endswith("_test.py"):
			continue
		shutil.copy2(path, into / path.name)
		names.append(path.name)
	return names


def _archive_commit(repository: str, ref: str, commit: str, path: str, prefix: str, archive: Path) -> None:
	"""`path` ("" for all) of `repository` at `ref`, as a tar.gz, once `ref` is the pinned `commit`."""
	archive.parent.mkdir(parents=True, exist_ok=True)
	with tempfile.TemporaryDirectory() as clone:
		git = ["git", "-C", clone]
		subprocess.run([*git, "init", "--quiet"], check=True)
		subprocess.run([*git, "fetch", "--quiet", "--depth", "1", repository, ref], check=True)
		head = subprocess.run(
			[*git, "rev-parse", "FETCH_HEAD^{commit}"], check=True, capture_output=True, text=True
		).stdout.strip()
		if head != commit:
			raise SystemExit(f"third_party.py: {repository} {ref} is {head} upstream, not the pinned {commit}")
		subprocess.run(
			[*git, "archive", "--format=tar.gz", f"--prefix={prefix}/", "-o", str(archive.resolve()), f"{commit}:{path}"],
			check=True,
		)


def collect_sources(out: Path) -> list[str]:
	"""Every source a release attaches, fetched and checked against its pin, into `out`.

	Returns the lines of its `SOURCES.txt`. Fails on the first source that
	cannot be fetched or does not match: a release without its source is not
	published."""
	out.mkdir(parents=True, exist_ok=True)
	lines = [
		"The source of every tool DevHub builds and ships, and of the GCC runtime",
		"libraries it carries from Alpine Linux",
		"",
		"Each file is the upstream one its build fetched, checked against its pin.",
		"`build-scripts/` holds the scripts that built the tools; `tmux/patches/` the",
		"patches applied to tmux, and `bash/` bash's official patches, applied in",
		"order with `patch -p0`. `gcc/` is the source of Alpine's libgcc and libstdc++",
		f"{ALPINE_GCC_PACKAGE} (in the musl Node.js tarballs), which DevHub does not build:",
		"GCC's release, and Alpine's APKBUILD (the recipe) with the patches it applies.",
		"",
	]
	pinned = [
		("tmux", build_tmux.SOURCES),
		("bash", (*build_bash.SOURCES, *build_bash.PATCHES)),
		("openssh", build_openssh.SOURCES),
		("gcc", (ALPINE_GCC,)),
	]
	for tool, sources in pinned:
		for source in sources:
			path = fetch(source, out / tool)
			lines.append(f"{tool}/{path.name}  sha256 {source.sha256}  {source.url}")
	patches = out / "tmux" / "patches"
	patches.mkdir(parents=True, exist_ok=True)
	for name in build_tmux.TMUX_PATCHES:
		shutil.copy2(build_tmux.TMUX_PATCH_DIR / name, patches / name)
		lines.append(f"tmux/patches/{name}  DevHub's, scripts/tmux-patches/")
	whisper = f"whisper.cpp-{build_whisper.WHISPER_CPP_VERSION}"
	aports = f"alpine-aports-gcc-{ALPINE_GCC_PACKAGE}"
	for directory, name, repository, ref, commit, path in (
		(
			"whisper.cpp", whisper, build_whisper.WHISPER_CPP_REPOSITORY,
			f"refs/tags/{build_whisper.WHISPER_CPP_VERSION}", build_whisper.WHISPER_CPP_COMMIT, "",
		),
		("gcc", aports, ALPINE_APORTS_REPOSITORY, ALPINE_APORTS_COMMIT, ALPINE_APORTS_COMMIT, "main/gcc"),
	):
		_archive_commit(repository, ref, commit, path, name, out / directory / f"{name}.tar.gz")
		lines.append(f"{directory}/{name}.tar.gz  commit {commit}  {repository}{path and f' ({path})'}")
	for script in _copy_build_scripts(out / "build-scripts"):
		lines.append(f"build-scripts/{script}  DevHub's, scripts/")
	(out / "SOURCES.txt").write_text("\n".join(lines) + "\n")
	return lines


def pack(directory: Path, archive: Path) -> None:
	"""`directory` as one uncompressed tar (its contents are compressed already)."""
	archive.parent.mkdir(parents=True, exist_ok=True)
	with tarfile.open(archive, "w") as tar:
		tar.add(directory, arcname=archive.name.removesuffix(".tar"))


def main(argv: list[str]) -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	action = parser.add_mutually_exclusive_group(required=True)
	action.add_argument("--write", action="store_true", help="render THIRD-PARTY-NOTICES.txt")
	action.add_argument("--check", action="store_true", help="fail when THIRD-PARTY-NOTICES.txt is not up to date")
	action.add_argument("--sources", metavar="DIR", help="fetch every source the release attaches into DIR")
	parser.add_argument("--tar", metavar="FILE", help="with --sources: also pack DIR into FILE")
	args = parser.parse_args(argv)
	if args.write:
		NOTICE_FILE.write_text(render_notice())
		print(f"wrote {NOTICE_FILE.relative_to(REPO_ROOT)}")
		return 0
	if args.check:
		if NOTICE_FILE.read_text() != render_notice():
			print(
				f"{NOTICE_FILE.relative_to(REPO_ROOT)} is not what scripts/third_party.py renders: "
				"run scripts/third_party.py --write",
				file=sys.stderr,
			)
			return 1
		return 0
	lines = collect_sources(Path(args.sources))
	print("\n".join(lines))
	if args.tar:
		pack(Path(args.sources), Path(args.tar))
		print(f"packed {args.tar}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main(sys.argv[1:]))
