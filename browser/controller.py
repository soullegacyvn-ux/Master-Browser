"""Read SDL's standardized gamepad state and report changes to Electron."""

import ctypes as c
import json
import os
import select
import sys
import time

SDL_INIT_GAMECONTROLLER = 0x2000
BUTTONS = (0, 1, 2, 3, 9, 10, None, None, 4, 6, 7, 8, 11, 12, 13, 14, 5)


def load_sdl():
    sdl = c.CDLL("libSDL2-2.0.so.0")
    bindings = {
        "SDL_SetHint": (c.c_int, [c.c_char_p, c.c_char_p]),
        "SDL_Init": (c.c_int, [c.c_uint32]),
        "SDL_NumJoysticks": (c.c_int, []),
        "SDL_IsGameController": (c.c_int, [c.c_int]),
        "SDL_JoystickGetDeviceInstanceID": (c.c_int32, [c.c_int]),
        "SDL_GameControllerOpen": (c.c_void_p, [c.c_int]),
        "SDL_GameControllerClose": (None, [c.c_void_p]),
        "SDL_GameControllerUpdate": (None, []),
        "SDL_GameControllerGetAttached": (c.c_int, [c.c_void_p]),
        "SDL_GameControllerGetButton": (c.c_uint8, [c.c_void_p, c.c_int]),
        "SDL_GameControllerGetAxis": (c.c_int16, [c.c_void_p, c.c_int]),
        "SDL_JoystickGetDeviceVendor": (c.c_uint16, [c.c_int]),
        "SDL_JoystickGetDeviceProduct": (c.c_uint16, [c.c_int]),
    }
    for name, (result, arguments) in bindings.items():
        function = getattr(sdl, name)
        function.restype = result
        function.argtypes = arguments
    sdl.SDL_SetHint(b"SDL_NO_SIGNAL_HANDLERS", b"1")
    sdl.SDL_SetHint(b"SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS", b"1")
    # Steam may already own the HID interface. Read its virtual controller via evdev.
    sdl.SDL_SetHint(b"SDL_JOYSTICK_HIDAPI", b"0")
    if sdl.SDL_Init(SDL_INIT_GAMECONTROLLER) != 0:
        raise RuntimeError("SDL GameController initialization failed")
    return sdl


def state(sdl, controller):
    buttons = [bool(sdl.SDL_GameControllerGetButton(controller, index))
               if index is not None else False for index in BUTTONS]
    axes = [round(sdl.SDL_GameControllerGetAxis(controller, index) / 32768, 4)
            for index in range(4)]
    return [buttons, axes]


def run(focus_fd=None):
    sdl = None
    controllers = {}
    last_report = object()
    active = None
    next_scan = 0
    interval = None  # Block on the focus pipe before first use and while hidden.
    parent = os.getppid()
    while os.getppid() == parent:
        if focus_fd is not None and select.select([focus_fd], [], [], interval)[0]:
            commands = os.read(focus_fd, 4096)
            if not commands:
                return
            if not commands.endswith(b"1"):
                interval = None
                continue
            if interval is not None and b"0" not in commands:
                continue
            # A quick blur/focus can arrive in a single read. A held button
            # is the new baseline, never a press carried over from the game.
            if sdl is not None:
                print("null", flush=True)
                last_report = None
            next_scan = 0

        if sdl is None:
            sdl = load_sdl()
            sdl.SDL_PumpEvents.argtypes = []
        sdl.SDL_PumpEvents()
        sdl.SDL_GameControllerUpdate()
        now = time.monotonic()
        if now >= next_scan:
            next_scan = now + 0.5
            for instance, (controller, _) in list(controllers.items()):
                if not sdl.SDL_GameControllerGetAttached(controller):
                    sdl.SDL_GameControllerClose(controller)
                    del controllers[instance]
            for index in range(sdl.SDL_NumJoysticks()):
                instance = sdl.SDL_JoystickGetDeviceInstanceID(index)
                if instance in controllers or not sdl.SDL_IsGameController(index):
                    continue
                controller = sdl.SDL_GameControllerOpen(index)
                if controller:
                    virtual = (sdl.SDL_JoystickGetDeviceVendor(index) == 0x28DE
                               and sdl.SDL_JoystickGetDeviceProduct(index) == 0x11FF)
                    controllers[instance] = (controller, virtual)

        snapshots = {instance: state(sdl, controller)
                     for instance, (controller, _) in controllers.items()}
        if active not in snapshots:
            active = next(iter(snapshots), None)
        moving = [instance for instance, (buttons, axes) in snapshots.items()
                  if any(buttons) or any(abs(axis) > 0.23 for axis in axes)]
        if moving:
            # Prefer the Steam Input copy when both the physical and virtual devices moved.
            active = max(moving, key=lambda instance: (controllers[instance][1], instance == active))
        report = snapshots.get(active)
        if report != last_report:
            print(json.dumps(report, separators=(",", ":")), flush=True)
            last_report = report
        # Only discovery needs to run when no controller is attached.
        interval = 0.012 if controllers else 0.1
        if focus_fd is None:
            time.sleep(interval)


if __name__ == "__main__":
    run(sys.stdin.fileno() if "--watch-focus" in sys.argv else None)
