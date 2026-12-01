# Release audit

Master Browser 0.2.28 with Decky plugin 0.1.19.

- npm and pnpm reported zero known dependency vulnerabilities. A clean install with the frozen lockfile, type checking, and the build passed under pnpm 9.4.0, the version used by the official Decky store workflow.
- Website renderers use Electron's sandbox and context isolation with Node integration disabled. Browser actions are checked against their sending renderer. The page permission handlers allow fullscreen only for the visible active tab.
- The Decky backend runs without root. Its installer uses the companion source bundled with the plugin. The only executable fetched by that installer is the pinned official Electron release, checked against its published SHA-256 before unpacking. Decky handles plugin updates.
- The Master Keyboard install action opens Decky's native confirmation with the fixed release URL and SHA-256 for the companion. If a version of Master Keyboard is already installed, the action leaves it in place. A request from the browser toolbar is accepted only when it is recent and the browser's Gaming Mode window has focus.
- The browser fetches the pinned yt-dlp release after a YouTube download is requested and a local helper is unavailable. The managed copy is cached in the browser profile only after its size and SHA-256 match. The helper receives the selected video URL and does not receive browser cookies.
- Drive's transfer windows inherit the originating tab's browser session and sandbox settings. A recent user gesture is required and the transfer tab's top-level navigation is restricted to approved Drive download endpoints. Other script-opened pop-ups remain blocked.
- Verified a fresh bundled install with the cached official Electron runtime, repeat installation, and a Bazzite Gaming Mode launch from the Steam menu. An isolated Electron test covered Drive form POST downloads, delayed Drive pop-ups, pasted Drive links, ordinary video downloads, and the YouTube Skip control. On a live Drive file, Drive's own Download button opened Google's confirmation and the transfer began receiving data after confirmation. The packaged browser also downloaded a public YouTube video using the managed helper. SteamOS Stable, Beta and Preview still need hardware coverage.

Master Collection by Vincent.
