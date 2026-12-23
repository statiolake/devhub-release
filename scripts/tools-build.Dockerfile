# The Linux build root for a tools target that is not the build machine's own
# (scripts/build_tools.py, docs/bundled-binaries.md): on a Mac both Linux
# targets, on Linux the other architecture. scripts/build_tools.py builds it
# for the target's platform (`docker build --platform linux/amd64|arm64 -`,
# no context) and runs itself in it, with the checkout mounted read-only.
#
# Ubuntu 24.04, the release CI's Linux runners (ubuntu-24.04,
# ubuntu-24.04-arm) build on natively: its GCC and musl-tools default to
# baseline x86-64 (Ubuntu 26.04's do not), and its glibc, 2.39, is
# the one the Linux OpenSSH may need (build_openssh.py, GLIBC_CEILING).
# Pinned by the digest of the image index, which names both architectures'
# images. The instructions here are in the key of every Linux tool
# (build_tools.py, `container`): changing one builds them again, on CI's
# runners too. A comment is not.
FROM ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18

# What CI's tools job installs on its runners (.github/workflows/tools.yml),
# what those runners already have that the builds use (bison, for tmux's
# configure, which wants a yacc; pkg-config, which it asks for libevent and
# ncurses), and Python for the build scripts. musl, not glibc, for tmux and
# bash; glibc and MIT Kerberos (libkrb5-dev, for GSSAPI) for OpenSSH
# (build_openssh.py).
RUN apt-get update \
	&& DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
		bison build-essential ca-certificates file libkrb5-dev musl-tools patch pkg-config python3 \
	&& rm -rf /var/lib/apt/lists/*
