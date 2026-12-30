"""Make npm's Electron app bundle say DevHub.

macOS takes an application's name from the *running bundle's* `Info.plist`, not
from anything the process says about itself. `app.setName()` renames what
Electron and JavaScript produce; it cannot reach the menu bar's application
menu, the Dock tile, Mission Control or the window switcher. Those read
`CFBundleName`, so DevHub runs in a bundle of its own:
`scripts/package-nightly.py` brands the one it ships with these functions, and
`apps/desktop/scripts/dev.sh` runs this as a command to make the one a source
run boots:

    scripts/darwin_bundle.py <destination-directory>
"""

from __future__ import annotations

import hashlib
import plistlib
import shlex
import shutil
import subprocess
import sys
from pathlib import Path

from made_folder import emptied
from product_metadata import DARWIN_MINIMUM_VERSION, DESKTOP_DIR, PRODUCT, PRODUCT_FILE, REPO_ROOT, devhub_version, npm_electron

APP_NAME = PRODUCT["nameShort"]
BUNDLE_IDENTIFIER = PRODUCT["darwinBundleIdentifier"]

ICON_FILE = REPO_ROOT / "distribution" / f"{APP_NAME}.icns"

BASE_PRODUCT_NAME = "Electron"


def base_app() -> Path:
	return npm_electron(DESKTOP_DIR).parents[2]


# "About DevHub" says who made it from the bundle's `NSHumanReadableCopyright`,
# and Electron's own bundle arrives with GitHub's. The licences of what DevHub
# redistributes are in `Contents/Resources/licenses`, written by
# package-nightly.py.
def copyright_line(license_text: str) -> str:
	for line in license_text.splitlines():
		if line.startswith("Copyright "):
			return f"{line.strip()}. MIT licensed."
	raise SystemExit("LICENSE has no `Copyright` line for the bundle's About panel")


COPYRIGHT = copyright_line((REPO_ROOT / "LICENSE").read_text())


# Without a text for its microphone prompt macOS does not ask at all: it ends
# the process that touched the microphone.
MICROPHONE_USAGE = (
	"DevHub listens only while you dictate into an Agent's message box, and "
	"transcribes what you say on this Mac. Nothing you say is sent anywhere."
)


# What Finder's "Open With" offers DevHub for; `shell/openFromFinder.ts` opens
# them.
DOCUMENT_EXTENSIONS: dict[str, tuple[str, ...]] = {
	"Plain text": ("txt", "text", "log", "csv", "tsv"),
	"Markdown": ("md", "markdown", "mdx"),
	"Configuration": ("json", "jsonc", "toml", "yaml", "yml", "ini", "cfg", "conf", "env", "xml", "plist"),
	"Shell script": ("sh", "bash", "zsh", "fish"),
	"Source code": (
		"c", "h", "cc", "cpp", "hpp", "m", "mm", "swift", "rs", "go", "java", "kt", "scala",
		"py", "rb", "php", "pl", "lua", "js", "mjs", "cjs", "jsx", "ts", "tsx", "css", "scss",
		"less", "html", "htm", "vue", "svelte", "sql", "r", "dart", "ex", "exs", "erl", "hs",
		"ml", "clj", "zig", "nim", "vim", "el", "tex", "proto", "graphql", "dockerfile",
	),
}


def document_types() -> list[dict]:
	"""Ranked `Alternate`: installing DevHub never makes it what a double click
	opens."""
	seen: dict[str, str] = {}
	types: list[dict] = []
	for name, extensions in DOCUMENT_EXTENSIONS.items():
		for extension in extensions:
			if extension in seen:
				raise ValueError(f"'{extension}' is declared by both '{seen[extension]}' and '{name}'")
			seen[extension] = name
		types.append(
			{
				"CFBundleTypeName": name,
				"CFBundleTypeRole": "Editor",
				"CFBundleTypeExtensions": list(extensions),
				"LSHandlerRank": "Alternate",
				"CFBundleTypeIconFile": ICON_FILE.name,
			}
		)
	return types


# Where a `devhub:` link leads: `docs/orchestrator.md`, "And opens one from outside
# DevHub". Only the packaged app declares it: a source run is another DevHub with other
# Agents, and Launch Services must not hand it a link meant for the one the person
# uses.
URL_SCHEME = "devhub"


def url_types() -> list[dict]:
	return [
		{
			"CFBundleURLName": f"{BUNDLE_IDENTIFIER}.link",
			"CFBundleURLSchemes": [URL_SCHEME],
			"CFBundleTypeRole": "Viewer",
		}
	]


def read_plist(path: Path) -> dict:
	with path.open("rb") as handle:
		return plistlib.load(handle)


def patch_plist(path: Path, values: dict[str, object]) -> None:
	plist = read_plist(path)
	plist.update(values)
	with path.open("wb") as handle:
		plistlib.dump(plist, handle, fmt=plistlib.FMT_XML)


def hold_minimum_version(plist: dict) -> None:
	"""Refused unless DevHub's programs are built for the macOS it starts at."""
	electrons = plist.get("LSMinimumSystemVersion")
	if electrons != DARWIN_MINIMUM_VERSION:
		raise SystemExit(
			f"this Electron starts on macOS {electrons} or later, and DevHub's own programs are built for "
			f"{DARWIN_MINIMUM_VERSION} (`darwinMinimumVersion`). Set it in {PRODUCT_FILE.relative_to(REPO_ROOT)} to "
			f"{electrons} and build again."
		)


def rebrand(app: Path, main_plist_extra: dict[str, object] | None = None) -> None:
	"""Electron locates its helper processes at
	`Contents/Frameworks/<CFBundleName> Helper*.app`, so the helper bundles are
	renamed in the same pass as the plist. Renaming one without the other
	produces an app that dies at startup with "Unable to find helper app".

	The icon, the copyright, the version and the file types are set here and not
	asked of the caller: a source run and a nightly must not answer them
	differently. `main_plist_extra` is for what only one caller knows: *which*
	build this is, as opposed to which version.
	"""
	contents = app / "Contents"
	main_plist = contents / "Info.plist"
	hold_minimum_version(read_plist(main_plist))

	if not ICON_FILE.exists():
		raise FileNotFoundError(f"missing {ICON_FILE}; produce it with: scripts/package-icon.sh")
	shutil.copyfile(ICON_FILE, contents / "Resources" / ICON_FILE.name)

	executable = contents / "MacOS" / BASE_PRODUCT_NAME
	executable.rename(contents / "MacOS" / APP_NAME)

	for helper in sorted((contents / "Frameworks").glob(f"{BASE_PRODUCT_NAME} Helper*.app")):
		suffix = helper.name[len(BASE_PRODUCT_NAME):-len(".app")]  # " Helper (GPU)"
		renamed = helper.with_name(f"{APP_NAME}{suffix}.app")
		helper.rename(renamed)
		binary = renamed / "Contents" / "MacOS"
		(binary / f"{BASE_PRODUCT_NAME}{suffix}").rename(binary / f"{APP_NAME}{suffix}")
		kind = suffix[len(" Helper"):].strip("() ").lower()  # "", "gpu", "renderer"…
		patch_plist(
			renamed / "Contents" / "Info.plist",
			{
				"CFBundleExecutable": f"{APP_NAME}{suffix}",
				"CFBundleName": f"{APP_NAME}{suffix}",
				"CFBundleDisplayName": f"{APP_NAME}{suffix}",
				"CFBundleIdentifier": f"{BUNDLE_IDENTIFIER}.helper" + (f".{kind}" if kind else ""),
			},
		)

	patch_plist(
		main_plist,
		{
			"CFBundleDocumentTypes": document_types(),
			"CFBundleExecutable": APP_NAME,
			"CFBundleName": APP_NAME,
			"CFBundleDisplayName": APP_NAME,
			"CFBundleIdentifier": BUNDLE_IDENTIFIER,
			"CFBundleIconFile": ICON_FILE.name,
			"NSHumanReadableCopyright": COPYRIGHT,
			"NSMicrophoneUsageDescription": MICROPHONE_USAGE,
			"CFBundleShortVersionString": devhub_version(),
			**(main_plist_extra or {}),
		},
	)


def sign(app: Path) -> None:
	"""Replace the signature the rename invalidated, under a stable identity.

	Apple Silicon will not launch a bundle whose contents no longer match its
	signature. Ad-hoc is the strongest signature available without a certificate.

	An ad-hoc signature's *designated requirement* is the code directory hash, so
	it changes with every build. A macOS keychain ACL records the requirement of
	whoever stored an item, which makes each rebuild of DevHub a stranger to the
	item the previous one wrote: reading it needs the user's consent, and Electron
	asks through a synchronous Security.framework call on the main thread. Until
	that dialog is answered every timer, every socket and the control socket with
	them are silent.

	Naming the requirement after the bundle identifier pins the identity to
	something every build shares, so one grant covers all of them. `--deep` cannot
	carry it: the nested helpers have identifiers of their own, and a requirement
	naming this one would contradict them. So the tree is signed first and the
	outer bundle re-signed with the requirement afterwards.
	"""
	subprocess.run(["codesign", "--force", "--deep", "--sign", "-", str(app)], check=True)
	subprocess.run(
		[
			"codesign",
			"--force",
			"--sign",
			"-",
			"-r",
			f'=designated => identifier "{BUNDLE_IDENTIFIER}"',
			str(app),
		],
		check=True,
	)
	subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)


# --- the source run's bundle -----------------------------------------------


# Beside the real Electron rather than replacing it: `dev.sh` still runs
# `Contents/MacOS/DevHub` directly, and would call itself forever if that name
# were the one taken over.
DEV_LAUNCHER_NAME = f"{APP_NAME} Launcher"

DEV_LAUNCHER_SOURCE = """#!/bin/sh
# Generated by scripts/darwin_bundle.py. Editing it is pointless: the clone is
# rebuilt from scratch whenever anything it was made from changes.
#
# Launch Services starts an application by running its bundle's executable with
# no arguments. This bundle's real executable is Electron, and Electron with no
# application to run exits immediately — so opening the clone from the Dock,
# from Finder or with `open -b` produced a process that was gone before anyone
# could see it, and a `devhub` that waited thirty seconds for a window that was
# never coming.
#
# A source run's application is the checkout this clone was branded from, and
# the script below is the one that knows how to run it. Everything about how
# DevHub starts — the Electron's arguments, the data directories, the staged
# built-ins, the environment — stays there and is not repeated here.
set -eu

# `open` hands its own environment to the application it starts, and one
# variable in it decides whether Electron is Electron at all. The `devhub` CLI
# is this same Electron run as Node, with ELECTRON_RUN_AS_NODE=1 to make it so;
# a bare `devhub` that finds DevHub missing starts it with `open`, and the
# variable travelled. DevHub then booted as a Node process, could not find
# `Menu` on the electron module, and died — which looked from the outside
# exactly like the bug this launcher exists to fix, an app that starts and is
# instantly gone. Whoever is asking, the application this bundle names is an
# Electron application.
unset ELECTRON_RUN_AS_NODE

LOG="$HOME/Library/Logs/DevHub/source-run.log"
mkdir -p "$(dirname "$LOG")"
# Opened from the Dock there is no terminal to print to, and a start-up that
# fails silently is a start-up nobody can diagnose. Everything from here on —
# this script's own failures, dev.sh's, and then Electron's — lands in the log.
exec >>"$LOG" 2>&1
echo "--- $(date '+%Y-%m-%dT%H:%M:%S') opening {root} ---"
exec {dev_sh} "$@"
"""


def install_dev_launcher(app: Path) -> None:
	"""Launch Services runs a bundle's executable with no arguments, which for a bare
	Electron means exiting at once. The dev clone is the bundle it resolves
	`net.statiolake.devhub` to on a development machine, so a bare `devhub` opens
	the clone too.
	"""
	launcher = app / "Contents" / "MacOS" / DEV_LAUNCHER_NAME
	launcher.write_text(
		DEV_LAUNCHER_SOURCE.format(
			root=shlex.quote(str(REPO_ROOT)),
			dev_sh=shlex.quote(str(DESKTOP_DIR / "scripts" / "dev.sh")),
		)
	)
	launcher.chmod(0o755)
	patch_plist(app / "Contents" / "Info.plist", {"CFBundleExecutable": DEV_LAUNCHER_NAME})


def _stamp_state(base: Path) -> str:
	"""What the clone was made from. The checkout's path is written into the launcher, so a clone
	carried to a new path would point at a checkout that is no longer there. This file holds how a
	bundle is renamed, launched and signed: without it a fix to `sign()` keeps the clone from before
	the fix, and its signature.

	The whole file is hashed, so an edit that changes nothing observable rebrands too: the clone is an
	APFS copy-on-write and costs almost no disk or time, while a stamp that misses a real change costs
	an afternoon of not believing your own build.
	"""
	electron_version = (base.parent / "version").read_text().strip()
	overrides = PRODUCT_FILE.read_bytes()
	icon = ICON_FILE.read_bytes()
	checkout = str(REPO_ROOT).encode()
	recipe = Path(__file__).read_bytes()
	return hashlib.sha256(
		electron_version.encode()
		+ devhub_version().encode()
		+ overrides
		+ icon
		+ checkout
		+ recipe
	).hexdigest()


def clone_and_rebrand(destination: Path) -> Path:
	"""A clone whose stamp does not match is rebuilt from scratch: a half-renamed
	bundle is not repairable by renaming it again.
	"""
	app = destination / f"{APP_NAME}.app"
	stamp = destination / ".brand.stamp"
	base = base_app()
	state = _stamp_state(base)
	if app.is_dir() and stamp.is_file() and stamp.read_text() == state:
		print(f"{app.name} already branded from this Electron and these names")
		return app

	emptied(destination, frozenset({app.name, stamp.name}))

	# `-c` clones on APFS: the copy shares the originals' blocks until written
	# to, so 295 MB of Electron costs the few files the rename rewrites. `-R`
	# alone is the fallback for a volume without clone support.
	try:
		subprocess.run(["cp", "-Rc", str(base), str(app)], check=True)
	except subprocess.CalledProcessError:
		subprocess.run(["cp", "-R", str(base), str(app)], check=True)

	rebrand(app)
	install_dev_launcher(app)
	sign(app)
	stamp.write_text(state)
	print(f"branded {app.name} from {base.name}")
	return app


def main(argv: list[str]) -> int:
	if sys.platform != "darwin":
		print("error: an app bundle is a macOS thing", file=sys.stderr)
		return 1
	if len(argv) != 1:
		print(f"usage: {Path(__file__).name} <destination-directory>", file=sys.stderr)
		return 2
	clone_and_rebrand(Path(argv[0]))
	return 0


if __name__ == "__main__":
	raise SystemExit(main(sys.argv[1:]))
