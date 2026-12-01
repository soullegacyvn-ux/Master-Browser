# Release audit

Master Browser 0.2.30 with Decky plugin 0.1.21.

- npm and pnpm reported zero known dependency vulnerabilities. A clean install with the frozen lockfile, type checking, and the build passed under pnpm 9.4.0, the version used by the official Decky store workflow.
- Website renderers use Electron's sandbox and context isolation with Node integration disabled. Browser actions are checked against their sending renderer. The page permission handlers allow fullscreen only for the visible active tab.
- The Decky backend runs without root. Its installer uses the companion source bundled with the plugin. The only executable fetched by that installer is the pinned official Electron release, checked against its published SHA-256 before unpacking. Decky handles plugin updates.
- The Master Keyboard install action opens Decky's native confirmation with the fixed release URL and SHA-256 for the companion. If a version of Master Keyboard is already installed, the action leaves it in place. A request from the browser toolbar is accepted only when it is recent and the browser's Gaming Mode window has focus.
- The browser fetches the pinned yt-dlp release after a YouTube download is requested and a local helper is unavailable. The managed copy is cached in the browser profile only after its size and SHA-256 match. The helper receives the selected video URL and does not receive browser cookies.
- Drive's transfer windows inherit the originating tab's browser session and sandbox settings. A recent user gesture is required and the transfer tab's top-level navigation is restricted to approved Drive download endpoints. Other script-opened pop-ups remain blocked.
- An isolated Electron test covered immediate Drive download status, Google's confirmation form, missing permissions, unavailable files, cancellation, a stalled response, a lost connection, and retry in the same Downloads entry. A 24 MiB fixture completed with the expected SHA-256 over both the confirmation and retry paths. Drive POST forms, delayed pop-ups, pasted share links, unrelated pop-up blocking, ordinary video downloads, and the YouTube Skip control also passed.
- A live 184 MiB public Drive file downloaded to completion after Google's confirmation. The saved file matched the transfer's reported size.
- Verified fresh installation, repeat installation, and upgrading from 0.2.29 with the pinned Electron 45.5.0 runtime. Controller and keyboard automation used isolated Electron on a GPD running Bazzite. A trusted click and touch opened the keyboard bridge for editable fields in same-origin and cross-origin frames. Read-only fields and scripted focus were rejected. Page scripts in the embedded frame could not access Node or the browser's IPC bridge.
- Isolated tests exercised returning to the active page, restoring the originating toolbar control after closing a panel, and emitting Electron's resume event. Physical suspend and SteamOS Stable, Beta, and Preview still need hardware coverage.

Master Collection by Vincent.
