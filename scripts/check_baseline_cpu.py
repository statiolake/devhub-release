#!/usr/bin/env python3
"""Check that every Linux binary DevHub carries starts on a baseline CPU.

DevHub sends its Linux binaries to whatever SSH host the person has: a NAS
with a Celeron that has no AVX (issue #52), a Raspberry Pi whose Cortex-A53
has no LSE atomics. A binary that uses one instruction such a CPU lacks dies
with SIGILL (`Illegal instruction`) before it prints anything. So:

- **Run it on the baseline CPU.** Each ELF executable found is started with
  `--version` (then `-V`, which is tmux's and ssh's; `START_FLAGS` for a
  program with neither) under qemu-user with the oldest
  CPU model of its architecture: `qemu64` for x86-64 (no SSSE3, no SSE4, no
  AVX) and `cortex-a53` for aarch64 (ARMv8.0-A, no LSE). It must exit 0.
- **With `--disasm`, read every instruction.** For the binaries DevHub
  builds itself (`build_tmux.py`, `build_bash.py`), a `--version` run only
  reaches the code on its own path, so the whole `.text` is disassembled too
  and any AVX/AVX-512/BMI instruction (x86-64) or LSE/RCpc instruction
  (aarch64) fails the check.

The paths are tarballs or directories; tarballs inside tarballs (the tools
release holds one per tool) are unpacked too. Only binaries for this
machine's architecture are checked; qemu runs them with this machine's
libraries, so a glibc-linked binary is checked on its native runner
(`.github/workflows/ci.yml`, `tools.yml`).

A binary linked against musl (Node's musl builds) needs a musl loader this
glibc machine does not have: `--musl-root <dir>` names an Alpine root
(a minirootfs, unpacked) that qemu loads it from (`-L`), with the `lib/`
beside its `bin/` as its `LD_LIBRARY_PATH`, as a host runs it
(`runtime/nodeBuild.ts`). Without it such a binary is not started, and the
check says so and fails: a binary that was never started is not one that
starts.

    scripts/check_baseline_cpu.py dist/devhub-tools-linux-x64-<key>.tar.gz --disasm
    scripts/check_baseline_cpu.py apps/desktop/out/host-tools/linux-x64 --musl-root alpine-root

It needs `qemu-x86_64` or `qemu-aarch64` (`apt-get install qemu-user`) and,
for `--disasm`, `objdump`.
"""

from __future__ import annotations

import argparse
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

# The flags the tools are compiled with, per `platform.machine()`: the
# original ISA of each architecture, never the build machine's or the
# toolchain's default (Ubuntu 26.04's GCC defaults to x86-64-v3).
BASELINE_CFLAGS = {
	"x86_64": "-O2 -g -march=x86-64 -mtune=generic",
	"aarch64": "-O2 -g -march=armv8-a -mtune=generic",
}

# qemu-user's CPU model for each architecture's baseline.
QEMU = {
	"x86_64": ("qemu-x86_64", "qemu64"),
	"aarch64": ("qemu-aarch64", "cortex-a53"),
}

ELF_MACHINE = {62: "x86_64", 183: "aarch64"}

# x86-64: any instruction on a ymm/zmm register or an AVX-512 mask register;
# a v-prefixed (VEX/EVEX) instruction on an xmm register, which is AVX even
# at 128 bits (VMX's vmcall, vmread... take no xmm operand); and BMI1/BMI2.
_X86_WIDE = re.compile(r"%[yz]mm\d+|%k[0-7]\b")
_X86_XMM = re.compile(r"%xmm\d+")
_X86_BMI = {
	"andn", "bextr", "blsi", "blsmsk", "blsr", "bzhi",
	"mulx", "pdep", "pext", "rorx", "sarx", "shlx", "shrx",
}
# aarch64: ARMv8.1 LSE atomics and ARMv8.3 RCpc loads.
_A64 = re.compile(
	r"^(ldadd|ldclr|ldeor|ldset|ldsmax|ldsmin|ldumax|ldumin|swp|casp?|ldapr)[a-z]*$"
)


def baseline_violations(disassembly: str, machine: str) -> list[str]:
	"""Instruction lines a baseline CPU cannot run.

	`disassembly` is `objdump -d --no-show-raw-insn` output (`addr:<TAB>insn`).
	"""
	found = []
	for line in disassembly.splitlines():
		_, sep, text = line.partition(":\t")
		text = text.strip()
		if not sep or not text:
			continue
		mnemonic = text.split()[0]
		if machine == "x86_64":
			bad = (
				_X86_WIDE.search(text)
				or (mnemonic.startswith("v") and _X86_XMM.search(text))
				or mnemonic in _X86_BMI
			)
		else:
			bad = _A64.match(mnemonic)
		if bad:
			found.append(line.strip())
	return found


def disasm_violations(binary: Path, machine: str) -> list[str]:
	listing = subprocess.run(
		["objdump", "-d", "--no-show-raw-insn", str(binary)],
		capture_output=True,
		text=True,
		check=True,
	).stdout
	return baseline_violations(listing, machine)


def elf_executable(path: Path) -> str | None:
	"""The architecture of an ELF executable (not a shared library), else None."""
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
	"""Every regular file under `paths`, tarballs (nested too) unpacked into `into`."""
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
	"""The ELF's PT_INTERP (its dynamic loader), or None when it has none."""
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
	"""qemu's arguments for a binary's loader, or why it cannot be started here."""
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


# How a program with no version flag is started instead: OpenSSH's PKCS#11
# helper (`build_openssh.py`) takes only `-v`, and with stdin at its end it
# starts, reads EOF and exits 0.
START_FLAGS = {"ssh-pkcs11-helper": ("-v",)}


def run_on_baseline(binary: Path, machine: str, prefix: list[str] = []) -> tuple[bool, str]:
	"""Start `binary --version` (or `-V`, or its `START_FLAGS`) on the baseline CPU model."""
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

	machine = platform.machine()
	machine = {"amd64": "x86_64", "arm64": "aarch64"}.get(machine.lower(), machine)
	if machine not in QEMU:
		raise SystemExit(f"no baseline CPU known for {machine}")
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
