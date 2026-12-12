#!/usr/bin/env python3
"""Close an X window as a window manager's close button does, for Xvfb, which has none.

    x-close.py WINDOW

A window manager asks a window to close by sending it a `WM_PROTOCOLS`
client message naming `WM_DELETE_WINDOW`; the window decides what a close
is (DevHub's window hides, `shellWindow.ts`). A page's own `window.close()`
is not that: Electron destroys the page's window without asking it. Through
libX11 by ctypes, as `x-minimize.py`: no X tool beyond xdotool is
provisioned (`scripts/test-local.sh`).
"""

import ctypes
import ctypes.util
import sys

CLIENT_MESSAGE = 33
NO_EVENT_MASK = 0


class ClientMessage(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("serial", ctypes.c_ulong),
        ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p),
        ("window", ctypes.c_ulong),
        ("message_type", ctypes.c_ulong),
        ("format", ctypes.c_int),
        ("data", ctypes.c_long * 5),
    ]


class Event(ctypes.Union):
    # XEvent is a union padded to 24 longs.
    _fields_ = [("client", ClientMessage), ("pad", ctypes.c_long * 24)]


def main() -> int:
    window = int(sys.argv[1], 0)
    x = ctypes.cdll.LoadLibrary(ctypes.util.find_library("X11") or "libX11.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    x.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x.XInternAtom.restype = ctypes.c_ulong
    x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x.XSendEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long,
        ctypes.POINTER(Event),
    ]
    x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x.XCloseDisplay.argtypes = [ctypes.c_void_p]
    display = x.XOpenDisplay(None)
    if not display:
        print("no X display", file=sys.stderr)
        return 1
    atom = lambda name: x.XInternAtom(display, name.encode(), 0)  # noqa: E731
    event = Event()
    event.client.type = CLIENT_MESSAGE
    event.client.send_event = 1
    event.client.display = display
    event.client.window = window
    event.client.message_type = atom("WM_PROTOCOLS")
    event.client.format = 32
    event.client.data[0] = atom("WM_DELETE_WINDOW")
    event.client.data[1] = 0  # CurrentTime
    if not x.XSendEvent(display, window, 0, NO_EVENT_MASK, ctypes.byref(event)):
        print(f"the close could not be sent to {window:#x}", file=sys.stderr)
        return 1
    x.XSync(display, 0)
    x.XCloseDisplay(display)
    return 0


if __name__ == "__main__":
    sys.exit(main())
