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


def gamescope_window_focus(window_id):
    if type(window_id) is not int or window_id <= 0:
        return {}
    root, _ = gamescope_session()
    if not root:
        return {}
    focus = x_properties(root, "GAMESCOPE_FOCUSED_WINDOW", "GAMESCOPE_FOCUSED_APP")
    return focus if focus.get("GAMESCOPE_FOCUSED_WINDOW") == window_id else {}


def focused_gaming_app(window_id):
    return gamescope_window_focus(window_id).get("GAMESCOPE_FOCUSED_APP")


def has_gaming_focus(window_id):
    return bool(gamescope_window_focus(window_id))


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
    with tempfile.TemporaryDirectory(prefix="master-browser-launch-", dir=runtime) as directory:
        ready = Path(directory) / "ready"
        process = await asyncio.create_subprocess_exec(
            str(launcher), "--decky-launch", f"--decky-ready={ready}",
            cwd=launcher.parent, env=environment, start_new_session=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        deadline = time.monotonic() + 7
        while time.monotonic() < deadline:
            if ready.is_file():
                return "opened"
            if process.returncode not in (None, 0):
                return "failed"
            await asyncio.sleep(0.05)
    return "restart-needed" if process.returncode == 0 else "failed"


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


def browser_install_healthy(root, version, fingerprint=None):
    app = root / f"app-{version}"
    try:
        runtime_version = (app / "electron-version").read_text().strip()
        if not re.fullmatch(r"\d+\.\d+\.\d+", runtime_version):
            return False
        if fingerprint and (app / "bundle-sha256").read_text().strip() != fingerprint:
            return False
        app_files = ("main.cjs", "index.html", "preload.cjs", "ui.js", "style.css",
                     "node_modules/@ghostery/adblocker/package.json")
        installed_version = tuple(map(int, version.split(".")))
        if installed_version >= (0, 2, 31):
            app_files += ("hevc-playback.cjs", "hevc-preload.cjs")
        if installed_version >= (0, 2, 36):
            app_files += ("context-menu.html", "context-menu.js", "download-access.cjs", "filter-lists/easylist.txt")
        if installed_version >= (0, 2, 42):
            app_files += ("adblock.cjs", "filter-lists/easylist.bin")
        if installed_version >= (0, 2, 43):
            app_files += ("filter-lists/easylist-popup.bin",)
        if not all((app / name).is_file() and (app / name).stat().st_size > 0 for name in app_files):
            return False
        if not all(os.access(root / launcher, os.X_OK) for launcher in ("deck-browser", "launch-gaming.sh")):
            return False
        for runtime in (root / "electron", root / f"electron-{runtime_version}"):
            try:
                if (os.access(runtime / "electron", os.X_OK) and
                        (runtime / "version").read_text().strip() == runtime_version and
                        all((runtime / name).stat().st_size > 0 for name in
                            ("libffmpeg.so", "resources.pak", "icudtl.dat"))):
                    return True
            except OSError:
                continue
    except OSError:
        pass
    return False


def install_packaged_browser(root):
    kit = Path(__file__).parent / "assets" / "browser-kit"
    if not (kit / "VERSION").is_file():
        return
    bundled = (kit / "VERSION").read_text().strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", bundled):
        raise ValueError("Invalid packaged browser version.")
    installed = local_browser_version(root)
    if installed and tuple(map(int, installed.split("."))) >= tuple(map(int, bundled.split("."))):
        fingerprint_file = kit / "BUNDLE_SHA256"
        fingerprint = fingerprint_file.read_text().strip() if installed == bundled and fingerprint_file.is_file() else None
        if browser_install_healthy(root, installed, fingerprint):
            return
        if installed != bundled:
            raise ValueError("Reinstall the current Master Browser version to repair its files.")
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


def parse_steam_shortcuts(data):
    offset = 0

    def string():
        nonlocal offset
        end = data.index(0, offset)
        value = data[offset:end]
        offset = end + 1
        return value

    def object_at(depth):
        nonlocal offset
        if depth > 4:
            raise ValueError("Unexpected Steam shortcut nesting.")
        fields = {}
        while offset < len(data):
            kind = data[offset]
            offset += 1
            if kind == 8:
                return fields
            key = string()
            if kind == 0:
                value = object_at(depth + 1)
            elif kind == 1:
                value = string()
            elif kind == 2 and offset + 4 <= len(data):
                value = int.from_bytes(data[offset:offset + 4], "little")
                offset += 4
            else:
                raise ValueError("Unsupported Steam shortcut field.")
            fields[key.lower()] = value
        raise ValueError("Incomplete Steam shortcut file.")

    shortcuts = object_at(0).get(b"shortcuts")
    if not isinstance(shortcuts, dict) or offset != len(data):
        raise ValueError("Invalid Steam shortcut file.")
    return shortcuts.values()


def saved_steam_shortcut(steam_id, home):
    if not isinstance(steam_id, str) or not re.fullmatch(r"[0-9]{17}", steam_id):
        return None
    account = int(steam_id) - 76561197960265728  # Public individual SteamID64 prefix.
    if not 0 < account <= 0xffffffff:
        return None
    userdata = next((root for root in (home / ".steam/steam/userdata", home / ".local/share/Steam/userdata")
                     if root.is_dir()), None)
    if userdata is None:
        return None
    directory = userdata / str(account) / "config"
    if not directory.is_dir():
        return None
    file = directory / "shortcuts.vdf"
    max_size = 4 * 1024 * 1024
    try:
        fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        # Steam has not needed to write this profile's shortcut file yet.
        return 0
    except OSError:
        return None
    try:
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                return None
            data = stream.read(max_size + 1)
        if len(data) > max_size:
            return None
        launcher = (home / "Applications/DeckBrowser/launch-gaming.sh").resolve()
        matches = []
        for shortcut in parse_steam_shortcuts(data):
            if not isinstance(shortcut, dict):
                continue
            app_id = shortcut.get(b"appid")
            exe = shortcut.get(b"exe", b"")
            if not isinstance(app_id, int) or app_id < 0x80000000 or not isinstance(exe, bytes):
                continue
            path = Path(os.fsdecode(exe.strip(b'"')))
            if path.is_absolute() and path.name == launcher.name and path.resolve() == launcher:
                played = shortcut.get(b"lastplaytime", 0)
                matches.append((played if isinstance(played, int) else 0, app_id))
        return max(matches, default=(0, 0))[1]
    except (OSError, ValueError, RuntimeError):
        return None


class Plugin:
    def __init__(self):
        self.keyboard_status = None
        self.keyboard_visibility = None
        self.served_keyboard_request = None
        self.pending_premium_request = None

    async def _read_premium_request(self, directory):
        request_path = directory / "premium-request.json"
        request = read_runtime_request(request_path)
        if request is None:
            return None
        try:
            request_path.unlink(missing_ok=True)
        except OSError:
            return None
        request_id, browser_id = request.get("id"), request.get("browserId")
        action, code = request.get("action"), request.get("code")
        timestamp, window_id = request.get("time"), request.get("windowId")
        if (not valid_id(request_id) or not valid_id(browser_id)
                or action not in ("checkout", "activate", "trial")
                or type(timestamp) is not int or not 0 <= time.time() * 1000 - timestamp < 1800
                or type(window_id) is not int or window_id <= 0):
            return None
        if action == "activate" and (not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9 -]{1,60}", code)):
            return None
        browser = read_runtime_request(directory / "browser-window.json")
        if browser != {"id": browser_id, "windowId": window_id}:
            return None
        if not await asyncio.to_thread(has_gaming_focus, window_id):
            return None
        self.pending_premium_request = (request_id, browser_id, time.monotonic() + 34)
        return {"id": request_id, "action": action, "code": code if action == "activate" else None}

    async def premium_reply(self, request_id, ok, url=None):
        directory = runtime_directory()
        pending = self.pending_premium_request
        if directory is None or not pending or pending[0] != request_id or pending[2] < time.monotonic():
            return
        if url is not None and (not isinstance(url, str) or not re.fullmatch(
                r"https://master-keyboard\.soullegacyvn\.workers\.dev/checkout/device\?id=[a-f0-9]{32}", url)):
            ok, url = False, None
        self.pending_premium_request = None
        write_json(directory / f"premium-{request_id}.json", {
            "id": request_id, "browserId": pending[1], "ok": ok is True, "url": url
        })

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

    async def steam_saved_shortcut(self, steam_id):
        return await asyncio.to_thread(saved_steam_shortcut, steam_id, Path.home())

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

    async def _publish_keyboard_visibility(self, directory, visible, browser_app):
        previous = self.keyboard_visibility
        if not visible and not (previous and previous[2]):
            return
        browser = read_runtime_request(directory / "browser-window.json")
        if browser is None or not valid_id(browser.get("id")):
            self.keyboard_visibility = None
            return
        browser_id = browser["id"]
        now = int(time.time() * 1000)
        observed = (visible, browser_app)
        if previous and previous[:2] == (browser_id, observed) and 0 <= now - previous[3] < 650:
            return
        in_browser = visible and (browser_app or await asyncio.to_thread(has_gaming_focus, browser.get("windowId")))
        if in_browser or (previous and previous[0] == browser_id and previous[2]):
            try:
                write_json(directory / "keyboard-visibility.json", {"id": browser_id, "time": now, "visible": in_browser})
            except OSError:
                return
        self.keyboard_visibility = (browser_id, observed, in_browser, now)

    async def keyboard_sync(self, acknowledged: str, visible: bool, browser_app: int = 0):
        directory = runtime_directory()
        if directory is None:
            return None
        visible = visible is True
        browser_app = browser_app if type(browser_app) is int and 0 < browser_app <= 0xffffffff else 0
        await self._publish_keyboard_visibility(directory, visible, bool(browser_app))
        premium = await self._read_premium_request(directory)
        if premium is not None:
            return {"premium": premium}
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
        request_path = directory / "request.json"
        request = read_runtime_request(request_path)
        if request is None:
            return None
        request_id = request.get("id")
        if not valid_id(request_id):
            return None
        now = int(time.time() * 1000)
        served = self.served_keyboard_request
        if acknowledged == request_id and served == (request_id, browser_app):
            status = self.keyboard_status
            if status and status[:2] == (request_id, visible):
                # The browser only needs a fresh heartbeat while the keyboard is open.
                if not visible or 0 <= now - status[2] < 650:
                    return None
            try:
                write_json(directory / "status.json", {"id": request_id, "time": now, "visible": visible})
            except OSError:
                pass
            else:
                self.keyboard_status = (request_id, visible, now)
            return None
        if not browser_app or (served and served[0] == request_id):
            return None
        bounds = request.get("bounds")
        timestamp = request.get("time")
        window_id = request.get("windowId")
        if (type(timestamp) is not int or not 0 <= now - timestamp < 1100 or not isinstance(bounds, list)
                or len(bounds) != 4 or not all(type(value) is int and -32768 <= value <= 32768 for value in bounds)
                or bounds[2] <= 0 or bounds[3] <= 0 or type(window_id) is not int or window_id <= 0):
            return None
        observer_path = directory / "browser-window.json"
        observer = read_runtime_request(observer_path)
        if not (observer and valid_id(observer.get("id")) and observer.get("windowId") == window_id):
            return None
        if await asyncio.to_thread(focused_gaming_app, window_id) != browser_app:
            return None
        served = self.served_keyboard_request
        if ((served and served[0] == request_id) or not 0 <= time.time() * 1000 - timestamp < 1100
                or read_runtime_request(request_path) != request or read_runtime_request(observer_path) != observer):
            return None
        self.served_keyboard_request = (request_id, browser_app)
        return {"id": request_id, "appId": browser_app, "expiresAt": timestamp + 1100,
                "bounds": bounds, "multiline": request.get("multiline") is True}
