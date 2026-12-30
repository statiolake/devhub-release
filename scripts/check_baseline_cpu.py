#!/usr/bin/env python3
"""Check that every Linux binary DevHub carries starts on a baseline CPU.

Why, and what is compiled for it: `docs/bundled-binaries.md`, "For the oldest CPU of each
architecture". Each ELF executable found is started under qemu-user with the oldest CPU model
of its architecture and must exit 0. `--version` reaches only the code on its own path, so with
`--disasm` the whole `.text` is read too, for the binaries DevHub builds itself.

Only binaries for this machine's architecture are checked; qemu runs them with this machine's
libraries, so a glibc-linked binary is checked on its native runner.

A binary linked against musl needs a loader this glibc machine does not have:
`--musl-root <dir>` names an Alpine root (a minirootfs, unpacked).

    scripts/check_baseline_cpu.py dist --disasm
    scripts/check_baseline_cpu.py apps/desktop/out/host-tools/linux-x64 --musl-root alpine-root

`--disasm` needs `objdump`.
"""

from __future__ import annotations

import argparse
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_recipe import baseline_violations  # noqa: E402
from build_tmux import MACHINES  # noqa: E402
from product_metadata import host_target  # noqa: E402

# qemu-user's CPU model for each baseline: `qemu64` has no SSSE3, SSE4 or AVX,
# `cortex-a53` (ARMv8.0-A) no LSE.
QEMU = {
	"x86_64": ("qemu-x86_64", "qemu64"),
	"aarch64": ("qemu-aarch64", "cortex-a53"),
}

ELF_MACHINE = {62: "x86_64", 183: "aarch64"}


def disasm_violations(binary: Path, machine: str) -> list[str]:
	listing = subprocess.run(
		["objdump", "-d", "--no-show-raw-insn", str(binary)],
		capture_output=True,
		text=True,
		check=True,
	).stdout
	return baseline_violations(listing, machine)


def elf_executable(path: Path) -> str | None:
	try:
		with path.open("rb") as f:
			head = f.read(64)
			if len(head) < 64 or head[:4] != b"\x7fELF" or head[4] != 2 or head[5] != 1:
				return None
			e_type, e_machine = struct.unpack_from("<HH", head, 16)
			e_phoff = struct.unpack_from("<Q", head, 32)[0]
			e_phentsize, e_phnum = struct.unpack_from("<HH", head, 54)
			# ET_DYN: a PIE has an interpreter; a static PIE (Rust's musl
			# builds) has none, and neither has a .so, told by its name.
			if e_type == 3 and ".so" not in path.name:
				f.seek(e_phoff)
				table = f.read(e_phentsize * e_phnum)
				types = [
					struct.unpack_from("<I", table, i * e_phentsize)[0] for i in range(e_phnum)
				]
				if 3 not in types and not os.access(path, os.X_OK):  # PT_INTERP
					return None
			elif e_type == 3:
				return None
			elif e_type != 2:  # ET_EXEC
				return None
	except OSError:
		return None
	return ELF_MACHINE.get(e_machine)


def unpack_all(paths: list[Path], into: Path) -> list[Path]:
	files: list[Path] = []
	pending = list(paths)
	count = 0
	while pending:
		path = pending.pop()
		if path.is_dir():
			pending.extend(p for p in path.rglob("*") if p.is_file() and not p.is_symlink())
		elif path.name.endswith((".tar.gz", ".tgz", ".tar.xz", ".tar")):
			count += 1
			dest = into / f"{count}-{path.name}"
			dest.mkdir(parents=True)
			with tarfile.open(path) as tar:
				tar.extractall(dest, filter="data")
			pending.append(dest)
		elif path.is_file():
			files.append(path)
	return files


def interpreter(path: Path) -> str | None:
	"""The ELF's PT_INTERP: its dynamic loader."""
	with path.open("rb") as f:
		head = f.read(64)
		e_phoff = struct.unpack_from("<Q", head, 32)[0]
		e_phentsize, e_phnum = struct.unpack_from("<HH", head, 54)
		f.seek(e_phoff)
		table = f.read(e_phentsize * e_phnum)
		for i in range(e_phnum):
			p_type, _, p_offset = struct.unpack_from("<IIQ", table, i * e_phentsize)
			if p_type == 3:
				p_filesz = struct.unpack_from("<Q", table, i * e_phentsize + 32)[0]
				f.seek(p_offset)
				return f.read(p_filesz).rstrip(b"\0").decode()
	return None


def qemu_prefix(binary: Path, musl_root: Path | None) -> tuple[list[str], str | None]:
	loader = interpreter(binary)
	if loader is None or "ld-musl-" not in loader:
		return [], None
	if musl_root is None:
		return [], f"links musl ({loader}): give --musl-root to start it"
	args = ["-L", str(musl_root)]
	libraries = binary.parent.parent / "lib"
	if libraries.is_dir():
		args += ["-E", f"LD_LIBRARY_PATH={libraries}"]
	return args, None


# What a program with no version flag is started with instead: OpenSSH's PKCS#11
# helper (`build_openssh.py`) takes only `-v`, and with stdin at its end it
# starts, reads EOF and exits 0.
START_FLAGS = {"ssh-pkcs11-helper": ("-v",)}


def run_on_baseline(binary: Path, machine: str, prefix: list[str] = []) -> tuple[bool, str]:
	qemu, cpu = QEMU[machine]
	last = ""
	for flag in START_FLAGS.get(binary.name, ("--version", "-V")):
		try:
			done = subprocess.run(
				[qemu, "-cpu", cpu, *prefix, str(binary), flag],
				capture_output=True,
				text=True,
				timeout=300,
				stdin=subprocess.DEVNULL,
			)
		except subprocess.TimeoutExpired:
			return False, f"{flag}: timed out"
		output = (done.stdout + done.stderr).strip()
		first = output.splitlines()[0] if output else ""
		if done.returncode == 0:
			return True, f"{flag}: {first}"
		last = f"{flag}: exit {done.returncode}: {first}"
		if done.returncode < 0 or "signal" in output:
			return False, last  # SIGILL and kin: no second try
	return False, last


def main() -> int:
	parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
	parser.add_argument("paths", nargs="+", type=Path, help="tarballs or directories")
	parser.add_argument(
		"--disasm",
		action="store_true",
		help="also refuse any instruction beyond the baseline in the binary (DevHub's own builds)",
	)
	parser.add_argument(
		"--musl-root",
		type=Path,
		help="an Alpine root to start musl-linked binaries in (qemu -L)",
	)
	args = parser.parse_args()

	machine = MACHINES[host_target().partition("-")[2]]
	qemu = QEMU[machine][0]
	if shutil.which(qemu) is None:
		raise SystemExit(f"{qemu} not found: install it with `sudo apt-get install -y qemu-user`")

	failures = 0
	checked = 0
	with tempfile.TemporaryDirectory(prefix="baseline-cpu-") as tmp:
		for path in sorted(unpack_all(args.paths, Path(tmp))):
			if not os.access(path, os.X_OK) or elf_executable(path) != machine:
				continue
			checked += 1
			name = str(path).replace(tmp, "<unpacked>")
			prefix, unstartable = qemu_prefix(path, args.musl_root)
			if unstartable is None:
				ok, said = run_on_baseline(path, machine, prefix)
			else:
				ok, said = False, unstartable
			problems = [] if ok else [said]
			if args.disasm:
				bad = disasm_violations(path, machine)
				if bad:
					problems.append(f"{len(bad)} instructions beyond the baseline, first: {bad[0]}")
			if problems:
				failures += 1
				print(f"FAIL {name}")
				for problem in problems:
					print(f"     {problem}")
			else:
				print(f"ok   {name} ({said})")
	if checked == 0:
		raise SystemExit(f"no {machine} executable found in {', '.join(map(str, args.paths))}")
	cpu = QEMU[machine][1]
	print(f"{checked - failures}/{checked} {machine} executables start on {cpu}")
	return 1 if failures else 0


if __name__ == "__main__":
	sys.exit(main())
