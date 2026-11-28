# Release audit

Master Browser 0.2.25 with Decky plugin 0.1.16.

- npm and pnpm reported zero known dependency vulnerabilities. A clean install with the frozen lockfile, type checking, and the build passed under pnpm 9.4.0, the version used by the official Decky store workflow.
- Website renderers use Electron's sandbox and context isolation with Node integration disabled. Browser actions are checked against their sending renderer. The page permission handlers allow fullscreen only for the visible active tab.
- The Decky backend runs without root. Its installer uses the companion source bundled with the plugin. The only executable fetched by that installer is the pinned official Electron release, checked against its published SHA-256 before unpacking. Decky handles plugin updates.
- The Master Keyboard install action uses Decky's installer with the fixed release URL and SHA-256 for the companion. If a version of Master Keyboard is already installed, the action leaves it in place. A request from the browser toolbar is accepted only when it is recent and the browser's Gaming Mode window has focus.
- The browser profile stays under the user's configuration directory. The default package contains no optional video downloader executable. The project includes third-party license notices and publishes release checksums.
- Verified a fresh bundled install with the cached official Electron runtime, repeat installation, and production dependency resolution. Bazzite Gaming Mode testing covered the left Steam menu icons on both Browser entries and the companion button when Master Keyboard is installed. The prior release also passed video fullscreen entry and exit in an isolated X11 fixture. SteamOS Stable, Beta and Preview still need hardware coverage.

Master Collection by Vincent.
