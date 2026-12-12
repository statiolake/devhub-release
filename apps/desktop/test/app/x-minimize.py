#!/usr/bin/env python3
"""Minimize or restore an X window as a window manager does, for Xvfb, which has none.

    x-minimize.py WINDOW minimize|restore

A window manager minimizing a window marks it hidden (`_NET_WM_STATE_HIDDEN`)
and iconic (`WM_STATE`), and unmaps it; restoring undoes both. Chromium reads
the mark to know its window is minimized. Through libX11 by ctypes: no X tool
beyond xdotool is provisioned (`scripts/test-local.sh`).
"""

import ctypes
import ctypes.util
import sys

PROP_MODE_REPLACE = 0
XA_ATOM = 4
ICONIC, NORMAL = 3, 1


def main() -> int:
    window = int(sys.argv[1], 0)
    minimize = sys.argv[2] == "minimize"
    x = ctypes.cdll.LoadLibrary(ctypes.util.find_library("X11") or "libX11.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    x.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x.XInternAtom.restype = ctypes.c_ulong
    x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x.XChangeProperty.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong,
        ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int,
    ]
    x.XMapWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x.XUnmapWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x.XOpenDisplay(None)
    if not display:
        print("no X display", file=sys.stderr)
        return 1
    atom = lambda name: x.XInternAtom(display, name.encode(), 0)  # noqa: E731
    state = atom("_NET_WM_STATE")
    wm_state = atom("WM_STATE")
    if minimize:
        hidden = (ctypes.c_ulong * 1)(atom("_NET_WM_STATE_HIDDEN"))
        x.XChangeProperty(display, window, state, XA_ATOM, 32, PROP_MODE_REPLACE, hidden, 1)
        iconic = (ctypes.c_ulong * 2)(ICONIC, 0)
        x.XChangeProperty(display, window, wm_state, wm_state, 32, PROP_MODE_REPLACE, iconic, 2)
        x.XUnmapWindow(display, window)
    else:
        none = (ctypes.c_ulong * 1)()
        x.XChangeProperty(display, window, state, XA_ATOM, 32, PROP_MODE_REPLACE, none, 0)
        normal = (ctypes.c_ulong * 2)(NORMAL, 0)
        x.XChangeProperty(display, window, wm_state, wm_state, 32, PROP_MODE_REPLACE, normal, 2)
        x.XMapWindow(display, window)
    x.XSync(display, 0)
    x.XCloseDisplay(display)
    return 0


if __name__ == "__main__":
    sys.exit(main())
