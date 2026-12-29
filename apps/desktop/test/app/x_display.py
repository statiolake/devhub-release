"""The X display through libX11 by ctypes: no X tool beyond xdotool is
provisioned (`scripts/test-local.sh`)."""

import ctypes
import ctypes.util
from collections.abc import Callable, Iterator
from contextlib import contextmanager


@contextmanager
def x_display() -> Iterator[tuple[ctypes.CDLL, int, Callable[[str], int]]]:
    """libX11, its display opened, and an atom by its name; what was asked of
    the server has been done when the block ends."""
    x = ctypes.cdll.LoadLibrary(ctypes.util.find_library("X11") or "libX11.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    x.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x.XInternAtom.restype = ctypes.c_ulong
    x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x.XOpenDisplay(None)
    if not display:
        raise SystemExit("no X display")
    yield x, display, lambda name: x.XInternAtom(display, name.encode(), 0)
    x.XSync(display, 0)
    x.XCloseDisplay(display)
