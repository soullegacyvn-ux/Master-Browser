# Release audit

Master Browser 0.2.24 with Decky plugin 0.1.14.

- npm reported zero known vulnerabilities for the browser and the Decky dependency lockfiles. The pnpm lock used for the store build also passed its audit. Rollup and its CommonJS plugin were upgraded before packaging.
- Website renderers use Electron's sandbox and context isolation with Node integration disabled. Browser actions are checked against their sending renderer. The page permission handlers allow fullscreen only for the visible active tab.
- The Decky backend runs without root. Its installer uses the companion source bundled with the plugin. The only executable fetched by that installer is the pinned official Electron release, checked against its published SHA-256 before unpacking. Decky handles plugin updates.
- The browser profile stays under the user's configuration directory. The default package contains no optional video downloader executable. The project includes third-party license notices and publishes release checksums.
- Verified a fresh bundled install using the cached official Electron runtime, repeat installation, production dependency resolution, archive checksums, and video fullscreen entry and exit in a local X11 fixture. Development and integration testing used Bazzite Gaming Mode. SteamOS Stable, Beta and Preview still need hardware coverage.

Master Collection by Vincent. This project used AI assistance for implementation and artwork.
