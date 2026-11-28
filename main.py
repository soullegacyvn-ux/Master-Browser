"""Launch Master Browser and connect its settings and keyboard to Gaming Mode."""

import asyncio
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import stat
import tempfile
import time


INSTALL_LOCK = asyncio.Lock()
STEAM_ARTWORK = {"capsule", "hero", "logo", "header", "icon"}
QUICK_SETTINGS = {
    "theme": ("dark", "light"),
    "toolbarPosition": ("top", "bottom"),
    "engine": ("google", "duckduckgo", "bing", "coccoc"),
    "videoButton": (True, False),
}


def config_directory():
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return (config if config.is_absolute() else Path.home() / ".config") / "deck-browser"


def read_json(file):
    try:
        with file.open() as stream:
            return json.loads(stream.read(1024 * 1024))
    except (OSError, ValueError):
        return None


def valid_setting(key, value):
    allowed = QUICK_SETTINGS.get(key, ())
    return any(type(value) is type(option) and value == option for option in allowed)


def get_quick_settings():
    profile = config_directory()
    legacy = read_json(profile / "browser-preferences.json")
    if not isinstance(legacy, dict):
        legacy = {}
    settings = {}
    for key, options in QUICK_SETTINGS.items():
        value = read_json(profile / "quick-settings" / f"{key}.json")
        if not valid_setting(key, value):
            value = legacy.get(key)
        settings[key] = value if valid_setting(key, value) else options[0]
    return settings


def write_json(file, payload):
    with tempfile.NamedTemporaryFile(mode="w", dir=file.parent, delete=False) as stream:
        tmp = Path(stream.name)
        try:
            json.dump(payload, stream)
            stream.flush()
            os.replace(tmp, file)
        finally:
            tmp.unlink(missing_ok=True)


def x_properties(display, *names, window=None):
    target = ["-id", str(window)] if window else ["-root"]
    try:
        result = subprocess.run(["/usr/bin/xprop", "-display", display, *target, *names],
                                capture_output=True, timeout=0.6, text=True)
    except (OSError, subprocess.TimeoutExpired):
        return {}
    return {key: int(value) for key, value in
            re.findall(r"^([A-Z_]+)\(CARDINAL\) = (\d+)$", result.stdout, flags=re.M)}


def gamescope_displays():
    displays = []
    for socket in Path("/tmp/.X11-unix").glob("X*"):
        if not socket.name[1:].isdigit() or not socket.is_socket():
            continue
        display = f":{socket.name[1:]}"
        props = x_properties(display, "GAMESCOPE_PID", "GAMESCOPE_XWAYLAND_SERVER_ID")
        if props.get("GAMESCOPE_PID") and "GAMESCOPE_XWAYLAND_SERVER_ID" in props:
            displays.append((display, props["GAMESCOPE_PID"], props["GAMESCOPE_XWAYLAND_SERVER_ID"]))
    return displays


def gamescope_session():
    displays = gamescope_displays()
    for main, pid, server in displays:
        if server == 0:
            return main, next((display for display, owner, index in displays if owner == pid and index == 1), main)
    return None, None


def has_gaming_focus(window_id):
    if type(window_id) is not int or window_id <= 0:
        return False
    root, _ = gamescope_session()
    return bool(root and x_properties(root, "GAMESCOPE_FOCUSED_WINDOW").get("GAMESCOPE_FOCUSED_WINDOW") == window_id)


async def launch_browser():
    if os.geteuid() == 0:
        raise PermissionError("Launch Master Browser as the desktop user.")
    launcher = Path.home() / "Applications" / "DeckBrowser" / "launch-gaming.sh"
    if not launcher.is_file():
        return "missing"
    _, display = await asyncio.to_thread(gamescope_session)
    if not display:
        return "no-session"
    runtime = Path("/run/user") / str(os.getuid())
    environment = {
        **os.environ,
        "DISPLAY": display,
        "XDG_RUNTIME_DIR": str(runtime),
        "XDG_CONFIG_HOME": str(config_directory().parent),
        "XDG_CURRENT_DESKTOP": "gamescope",
        "DBUS_SESSION_BUS_ADDRESS": f"unix:path={runtime / 'bus'}",
    }
    for key in ("SteamAppId", "SteamGameId", "LD_PRELOAD", "WAYLAND_DISPLAY"):
        environment.pop(key, None)
    process = await asyncio.create_subprocess_exec(
        str(launcher), "--decky-launch", cwd=launcher.parent, env=environment, start_new_session=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        status = await asyncio.wait_for(process.wait(), timeout=0.25)
    except TimeoutError:
        return "opened"
    return "opened" if status == 0 else "failed"


def local_browser_version(root):
    marker = root / "current-version"
    if marker.is_file():
        version = marker.read_text().strip()
    elif (root / "deck-browser").is_file():
        match = re.search(r"app-(\d+\.\d+\.\d+)", (root / "deck-browser").read_text())
        version = match[1] if match else ""
    else:
        version = ""
    return version if re.fullmatch(r"\d+\.\d+\.\d+", version) else ""


def install_packaged_browser(root):
    kit = Path(__file__).parent / "assets" / "browser-kit"
    if not (kit / "VERSION").is_file():
        return
    bundled = (kit / "VERSION").read_text().strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", bundled):
        raise ValueError("Invalid packaged browser version.")
    installed = local_browser_version(root)
    if installed and tuple(map(int, installed.split("."))) >= tuple(map(int, bundled.split("."))):
        if os.access(root / "launch-gaming.sh", os.X_OK):
            return
        if installed != bundled:
            raise ValueError("Reinstall the current Master Browser version to repair its launcher.")
    if os.geteuid() == 0:
        raise PermissionError("Install Master Browser as the desktop user.")
    environment = {key: value for key, value in os.environ.items() if key not in {"LD_LIBRARY_PATH", "LD_PRELOAD"}}
    environment["DECK_BROWSER_INSTALL_DIR"] = str(root)
    result = subprocess.run(["/bin/bash", str(kit / "install.sh")], env=environment,
                            timeout=350, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip()[-512:] or "The packaged browser could not be installed.")


def runtime_directory():
    location = Path("/run/user") / str(os.getuid()) / "deck-browser"
    try:
        info = location.lstat()
    except OSError:
        return None
    if stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077:
        return location
    return None


def valid_id(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f-]{36}", value)


def read_runtime_request(file):
    try:
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd) as stream:
            if stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                value = json.loads(stream.read(1024))
                if isinstance(value, dict):
                    return value
    except (OSError, ValueError):
        pass
    return None


class Plugin:
    async def steam_shortcut(self):
        root = Path.home() / "Applications" / "DeckBrowser"
        async with INSTALL_LOCK:
            await asyncio.to_thread(install_packaged_browser, root)
        launcher = root / "launch-gaming.sh"
        version = local_browser_version(root)
        if not version or not os.access(launcher, os.X_OK):
            return None
        assets = root / f"app-{version}" / "assets"
        return {"launcher": str(launcher), "directory": str(root), "version": version,
                "icon": str(assets / "steam-icon.png")}

    async def steam_artwork(self, kind):
        if not isinstance(kind, str) or kind not in STEAM_ARTWORK:
            raise ValueError("Invalid Steam artwork type.")
        root = Path.home() / "Applications" / "DeckBrowser"
        version = local_browser_version(root)
        asset = root / f"app-{version}" / "assets" / f"steam-{kind}.png"
        return base64.b64encode(asset.read_bytes()).decode("ascii") if asset.is_file() else ""

    async def open_browser(self):
        return await launch_browser()

    async def get_browser_settings(self):
        return await asyncio.to_thread(get_quick_settings)

    async def set_browser_setting(self, key, value):
        if not isinstance(key, str) or not valid_setting(key, value):
            raise ValueError("Invalid Master Browser setting.")
        directory = config_directory() / "quick-settings"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        await asyncio.to_thread(write_json, directory / f"{key}.json", value)
        return await asyncio.to_thread(get_quick_settings)

    async def keyboard_sync(self, acknowledged: str, visible: bool):
        directory = runtime_directory()
        if directory is None:
            return None
        menu_path = directory / "menu.json"
        menu = read_runtime_request(menu_path)
        if menu is not None:
            menu_path.unlink(missing_ok=True)
            timestamp = menu.get("time")
            if type(timestamp) is int and 0 <= time.time() * 1000 - timestamp < 1500:
                if menu.get("action") == "install-keyboard":
                    if await asyncio.to_thread(has_gaming_focus, menu.get("windowId")):
                        return {"installKeyboard": True}
                elif "action" not in menu:
                    return {"menu": True}
        request = read_runtime_request(directory / "request.json")
        if request is None:
            return None
        request_id = request.get("id")
        if not valid_id(request_id):
            return None
        now = int(time.time() * 1000)
        if acknowledged == request_id:
            try:
                write_json(directory / "status.json", {"id": request_id, "time": now, "visible": visible is True})
            except OSError:
                pass
            return None
        bounds = request.get("bounds")
        timestamp = request.get("time")
        window_id = request.get("windowId")
        if (type(timestamp) is int and 0 <= now - timestamp < 1100 and isinstance(bounds, list)
                and len(bounds) == 4 and all(type(value) is int and -32768 <= value <= 32768
                                            for value in bounds)
                and bounds[2] > 0 and bounds[3] > 0):
            if await asyncio.to_thread(has_gaming_focus, window_id):
                return {"id": request_id, "bounds": bounds, "multiline": request.get("multiline") is True}
        return None
