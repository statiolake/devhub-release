#!/usr/bin/env python3
"""Build the speech recogniser DevHub carries.

What it is, how it runs, why its model is `small` in f16 and how a source run
gets one: `docs/agent-gui.md`, "Voice input". The model is never bundled:
`docs/bundled-binaries.md`, "The first exception". What this leaves in the bundle:

    DevHub.app/Contents/Resources/whisper/
      devhub-whisper                 whisper.cpp's `whisper-cli`, renamed
      devhub-whisper-server          whisper.cpp's `whisper-server`, renamed
      whisper.json                   the statement: which build, and hashes
      LICENSE-whisper.cpp            MIT, travels with the binary

## Why whisper.cpp

It is the one implementation of Whisper that is a single native executable on
Apple Silicon with nothing to install beside it: Metal for the GPU, Accelerate
for the CPU, no Python, no ONNX runtime, no Core ML model to compile on first
use. MLX-based ports are as fast or faster on the GPU, but they are Python
packages, and a Python in the bundle is two hundred megabytes of runtime for
one feature. Core ML (`WHISPER_COREML`) speeds up the encoder further, but it
needs a second, separately converted model next to the ggml one and a first
run that compiles it for the device — minutes, in front of the person, the
first time they press the button. Metal alone is fast enough that this is not
worth it.

It is run as a program, not loaded as a Node addon. An addon would have to be
built against Electron's ABI and rebuilt with every Electron bump, and a crash
in it — a Metal driver fault, an out-of-memory on a long recording — would take
DevHub's main process with it.

    scripts/build_whisper.py [--out-dir dist/whisper] [--no-cache] [--model NAME]
    scripts/build_whisper.py --check DIR      only say what is wrong with DIR

It builds on macOS on Apple Silicon alone.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_recipe import libraries_outside_macos  # noqa: E402
from built_app import LAYOUT  # noqa: E402
from product_metadata import DARWIN_MINIMUM_VERSION, DESKTOP_DIR, PRODUCT, devhub_cache, pinned_clone  # noqa: E402
DEFAULT_OUT_DIR = Path(os.path.normpath(DESKTOP_DIR / LAYOUT["speechIn"]["checkout"]))

WHISPER_CPP_REPOSITORY = "https://github.com/ggml-org/whisper.cpp"
WHISPER_CPP_VERSION = "v1.9.4"
WHISPER_CPP_COMMIT = "927cfce34f31707e17f2bff35c349632fb9e2c3a"


class Model(NamedTuple):
	sha1: str
	# The size upstream lists, for what is said while downloading.
	size: str
	# Anything far below the listed size is not this model.
	min_bytes: int
	url: str
	sha256: str | None = None


def pinned_models(product: dict | None = None) -> dict[str, Model]:
	product = PRODUCT if product is None else product
	return {
		pin["file"]: Model(pin["sha1"], pin["size"], pin["minBytes"], pin["url"], pin.get("sha256"))
		for pin in product["whisperModels"].values()
	}


MODELS: dict[str, Model] = pinned_models()
# What the app downloads unless told otherwise (`[voice] model = "small"`).
DEFAULT_MODEL = PRODUCT["whisperModels"]["small"]["file"]
MODEL_ENV = "DEVHUB_WHISPER_MODEL"


def model_url(model: str) -> str:
	return MODELS[model].url


def chosen_model(env: dict[str, str] | None = None) -> str | None:
	named = (os.environ if env is None else env).get(MODEL_ENV, "")
	if not named:
		return None
	if named not in MODELS:
		fail(f"{MODEL_ENV}={named} is not one of {', '.join(MODELS)}")
	return named

BINARY = LAYOUT["speech"]["program"]
SERVER_BINARY = LAYOUT["speech"]["server"]
# (cmake target, installed name)
PROGRAMS = (("whisper-cli", BINARY), ("whisper-server", SERVER_BINARY))
STATEMENT = "whisper.json"
LICENSE = "LICENSE-whisper.cpp"

# Static libraries, so the binary is one file; the Metal shaders compiled into
# it (EMBED_LIBRARY), so it does not look for a `.metal` file beside itself;
# not -march=native, so a build on an M3 still runs on an M1. No libcurl: the
# program cannot fetch anything, which is the property this feature promises.
CMAKE_FLAGS = (
	"-DCMAKE_BUILD_TYPE=Release",
	"-DBUILD_SHARED_LIBS=OFF",
	"-DGGML_METAL=ON",
	"-DGGML_METAL_EMBED_LIBRARY=ON",
	"-DGGML_NATIVE=OFF",
	"-DGGML_BLAS=ON",
	"-DWHISPER_CURL=OFF",
	"-DWHISPER_SDL2=OFF",
	"-DWHISPER_BUILD_TESTS=OFF",
	"-DWHISPER_BUILD_SERVER=ON",
	"-DWHISPER_BUILD_EXAMPLES=ON",
	"-DCMAKE_OSX_ARCHITECTURES=arm64",
	f"-DCMAKE_OSX_DEPLOYMENT_TARGET={DARWIN_MINIMUM_VERSION}",
)

# Bump when the meaning of the binary key changes without its inputs changing.
KEY_VERSION = "2"



def binary_key(commit: str = WHISPER_CPP_COMMIT, flags: tuple[str, ...] = CMAKE_FLAGS) -> str:
	h = hashlib.sha256()
	for part in (f"key-version:{KEY_VERSION}", f"commit:{commit}", *flags):
		h.update(part.encode() + b"\0")
	return h.hexdigest()[:16]


def statement(binary_sha256: str, server_sha256: str = "") -> dict[str, str]:
	return {
		"engine": "whisper.cpp",
		"version": WHISPER_CPP_VERSION,
		"commit": WHISPER_CPP_COMMIT,
		"binary": BINARY,
		"binarySha256": binary_sha256,
		"serverBinary": SERVER_BINARY,
		"serverSha256": server_sha256,
	}


def hash_file(path: Path, algorithm: str) -> str:
	digest = hashlib.new(algorithm)
	with path.open("rb") as handle:
		while chunk := handle.read(1 << 20):
			digest.update(chunk)
	return digest.hexdigest()


def model_problem(path: Path, model: str = DEFAULT_MODEL) -> str | None:
	if not path.is_file():
		return f"{path} is missing"
	if path.stat().st_size < MODELS[model].min_bytes:
		return f"{path} is {path.stat().st_size} bytes, too small to be {model}"
	if hash_file(path, "sha1") != MODELS[model].sha1:
		return f"{path} does not hash to the SHA-1 whisper.cpp publishes for {model}"
	sha256 = MODELS[model].sha256
	if sha256 is not None and hash_file(path, "sha256") != sha256:
		return f"{path} does not hash to the sha256 product.json pins for {model}"
	return None


def install_problems(directory: Path, *, deep: bool = True, model: str | None = None) -> list[str]:
	"""`deep` hashes the programs against the statement: a half-copied binary is a
	recogniser that fails on first use. `model` names one the directory should
	have for development; any other model in it is not looked at.
	"""
	try:
		said = json.loads((directory / STATEMENT).read_text())
	except (OSError, ValueError):
		return [f"no readable {directory / STATEMENT}"]
	problems = []
	if said.get("commit") != WHISPER_CPP_COMMIT:
		problems.append(f"built from {said.get('commit')}, not {WHISPER_CPP_COMMIT} ({WHISPER_CPP_VERSION})")
	if "model" in said:
		# Written when the model was bundled: install again for a statement
		# that says what the bundle now carries.
		problems.append(f"{directory / STATEMENT} names a model, from when the model was bundled")
	for name, key in ((BINARY, "binarySha256"), (SERVER_BINARY, "serverSha256")):
		binary = directory / name
		if not binary.is_file() or not os.access(binary, os.X_OK):
			problems.append(f"{binary} is missing or not executable")
		elif deep and hash_file(binary, "sha256") != said.get(key):
			problems.append(f"{binary} does not hash to its statement")
	if model is not None:
		path = directory / model
		problem = model_problem(path, model) if deep else (None if path.is_file() else f"{path} is missing")
		if problem is not None:
			problems.append(problem)
	return problems


def bundled_files(directory: Path) -> list[Path]:
	"""A development model (`--model`) stays where it is, for source runs."""
	return sorted(
		path
		for path in directory.iterdir()
		if path.is_file() and not path.name.endswith((".bin", ".part"))
	)



def cache_root() -> Path:
	override = os.environ.get("DEVHUB_WHISPER_CACHE")
	if override:
		return Path(override)
	return devhub_cache("whisper")


def say(message: str) -> None:
	print(f"==> {message}", file=sys.stderr, flush=True)


def fail(message: str) -> "None":
	print(f"\nbuild_whisper.py: {message}", file=sys.stderr)
	raise SystemExit(1)


def downloaded(url: str, partial: Path) -> OSError | None:
	"""`url`'s body put into `partial`; why not, with nothing left of it, when it could not be."""
	try:
		with urllib.request.urlopen(url, timeout=60) as response, partial.open("wb") as out:
			shutil.copyfileobj(response, out, 1 << 20)
	except OSError as error:
		partial.unlink(missing_ok=True)
		return error
	return None


def ensure_model(root: Path, *, use_cache: bool = True, model: str = DEFAULT_MODEL) -> Path:
	target = root / "models" / model
	if use_cache and target.is_file():
		problem = model_problem(target, model)
		if problem is None:
			return target
		say(f"cached model unusable ({problem}); downloading again")
		target.unlink()
	target.parent.mkdir(parents=True, exist_ok=True)
	partial = target.with_suffix(".part")
	url = model_url(model)
	say(f"downloading {model} (~{MODELS[model].size}) from {url}")
	failed = downloaded(url, partial)
	if failed is not None:
		fail(f"could not download {model}: {failed}")
	problem = model_problem(partial, model)
	if problem is not None:
		partial.unlink(missing_ok=True)
		fail(problem)
	partial.replace(target)
	return target


def ensure_binary(root: Path, *, use_cache: bool = True) -> Path:
	key = binary_key()
	cached_dir = root / "bin" / key
	if use_cache and all(
		(cached_dir / name).is_file() and os.access(cached_dir / name, os.X_OK) for _, name in PROGRAMS
	):
		return cached_dir
	for tool in ("git", "cmake"):
		if shutil.which(tool) is None:
			fail(f"{tool} is missing; whisper.cpp needs it to build. Install it with: brew install {tool}")
	say(f"building whisper.cpp {WHISPER_CPP_VERSION} with Metal (a few minutes, once)")
	with tempfile.TemporaryDirectory(prefix="devhub-whisper-") as scratch:
		source = pinned_clone(
			WHISPER_CPP_REPOSITORY, WHISPER_CPP_VERSION, WHISPER_CPP_COMMIT, Path(scratch) / "whisper.cpp"
		)
		build = source / "build"
		subprocess.run(["cmake", "-S", str(source), "-B", str(build), *CMAKE_FLAGS], check=True)
		subprocess.run(
			["cmake", "--build", str(build), "--target", *(t for t, _ in PROGRAMS), "--parallel", str(os.cpu_count() or 4)],
			check=True,
		)
		cached_dir.mkdir(parents=True, exist_ok=True)
		# Before the programs, whose being there says the entry is whole.
		shutil.copyfile(source / "LICENSE", cached_dir / LICENSE)
		for target, name in PROGRAMS:
			built = build / "bin" / target
			if not built.is_file():
				fail(f"the build finished without {built}")
			otool = subprocess.run(["otool", "-L", str(built)], check=True, capture_output=True, text=True).stdout
			foreign = libraries_outside_macos(otool)
			if foreign:
				fail(f"{target} links libraries a stock macOS does not have: {', '.join(foreign)}")
			partial = cached_dir / (name + ".part")
			shutil.copyfile(built, partial)
			partial.chmod(0o755)
			partial.replace(cached_dir / name)
	return cached_dir


def install(out_dir: Path, *, use_cache: bool = True, model: str | None = None) -> None:
	"""A model already in `out_dir` is left alone: a source run may be using it."""
	root = cache_root()
	binaries = ensure_binary(root, use_cache=use_cache)
	out_dir.mkdir(parents=True, exist_ok=True)
	copies = [(binaries / name, name) for _, name in PROGRAMS]
	copies.append((binaries / LICENSE, LICENSE))
	if model is not None:
		copies.append((ensure_model(root, use_cache=use_cache, model=model), model))
	for source, name in copies:
		partial = out_dir / (name + ".part")
		shutil.copyfile(source, partial)
		partial.replace(out_dir / name)
	for _, name in PROGRAMS:
		(out_dir / name).chmod(0o755)
	(out_dir / STATEMENT).write_text(
		json.dumps(
			statement(hash_file(out_dir / BINARY, "sha256"), hash_file(out_dir / SERVER_BINARY, "sha256")),
			indent="\t",
		)
		+ "\n"
	)


def ensure(out_dir: Path = DEFAULT_OUT_DIR) -> int:
	if not install_problems(out_dir):
		return 0
	install(out_dir)
	problems = install_problems(out_dir)
	for problem in problems:
		print(f"  {problem}", file=sys.stderr)
	return 1 if problems else 0


def main(argv: list[str]) -> int:
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
	parser.add_argument("--no-cache", action="store_true", help="build and download again")
	parser.add_argument("--check", metavar="DIR", help="only say what is wrong with DIR")
	parser.add_argument(
		"--model",
		choices=tuple(MODELS),
		help=f"also install this model, for a source run (default: ${MODEL_ENV}, else none: the app downloads it)",
	)
	args = parser.parse_args(argv)
	model = args.model or chosen_model()
	if args.check:
		problems = install_problems(Path(args.check), model=model)
		for problem in problems:
			print(problem)
		return 1 if problems else 0
	if sys.platform != "darwin" or platform.machine() != "arm64":
		fail("the recogniser is built for the bundle: macOS on Apple Silicon only")
	install(Path(args.out_dir).resolve(), use_cache=not args.no_cache, model=model)
	problems = install_problems(Path(args.out_dir).resolve(), model=model)
	if problems:
		fail("; ".join(problems))
	say(f"recogniser ready in {args.out_dir}")
	return 0


if __name__ == "__main__":
	raise SystemExit(main(sys.argv[1:]))
