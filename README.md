# Master Browser

Master Collection by Vincent

A Chromium browser for Linux and Steam Gaming Mode. English is the default. Use the language selector to switch to Vietnamese. The browser saves your choice.

## Launch

Install Node.js 22.12 or newer and run from this directory.

```sh
cd browser
npm ci
npm start
```

Linux controller auto-detection uses Python 3 and the SDL2 runtime (`libSDL2-2.0.so.0`). The browser can also use the Chromium Gamepad API. Electron downloads its runtime on first launch if needed.

## Shields and restoring tabs

Master Keyboard Premium enables ad blocking in normal and private tabs. EasyList blocks matching ad requests and pop-ups and hides matching banner elements. **Settings → Privacy** shows the protection status and counts matched requests and pop-ups for the current page. YouTube-specific filtering covers recognized ad requests, ad slots, and player ad metadata. Ads delivered in the same media stream may still appear.

Open regular tabs and the selected regular tab are saved locally and restored at startup. Chromium keeps persistent cookies and site storage in the local profile. Use **Settings → Privacy → Clear website data** to clear the current website's storage and cookies. Cookies can share a registrable domain, so the confirmation explains the potential sign-out scope.

Open a **New private tab** from Privacy or with `Ctrl+Shift+N`. Private tabs use an isolated in-memory browsing profile and are omitted from session restore. Their downloads list is temporary. When you close the last private tab with unfinished downloads, you can keep the tab open or cancel those transfers. Completed files stay in the selected folder.

## Toolbar placement

The toolbar and tabs start at the top. Set **Settings → Appearance → Toolbar position** to move them to the bottom. In that position the toolbar moves above the Steam keyboard when it opens.

Choose **Dark** or **Light** under **Settings → Appearance → Theme**. Websites that respond to the browser's preferred color scheme can adapt to this choice.

## Touch

On a touchscreen, drag a finger to scroll and tap links, browser controls, or text fields directly. In Gamescope, Master Browser requests native touch input while its window has focus.

## Tabs, bookmarks, and search

On a new tab, type a web address or search term. Google is the default. Choose another engine under **Settings → Search**. Matching open tabs and bookmarks appear as you type. These suggestions are matched locally. Private tabs stay out of regular suggestions and vice versa.

Choose **+** to open a tab without raising the Steam keyboard. **Ctrl+T** opens a tab ready for typing. Press **Ctrl+1** through **Ctrl+8** to switch to a numbered tab, or **Ctrl+9** for the last tab. Use **All tabs** or **View / Back** for the preview grid. **LB / RB** move through the current page’s history.

Select **×** or middle-click a tab to close it. Scroll the wheel over the tab strip to reach tabs beyond the screen. Use **All tabs → Reopen closed tab** or **Ctrl+Shift+T** to restore a regular tab. The browser remembers up to ten closed regular tabs in memory. Closing the browser or clearing site data in a regular tab clears that list.

Use **Ctrl+F** or the page context menu to **Find in page**. Press **Enter** for the next match and **Shift+Enter** for the previous one. **Esc** closes the search. Find text is discarded when you leave the tab.

Adjust **Page zoom** in Settings, or press **Ctrl++**, **Ctrl+−** or **Ctrl+0** to enlarge, shrink or reset the site. The toolbar stays the same size.

Tap the star in the address bar to save or remove the page. Open **Bookmarks** or press **Y** to manage saved pages. Use **Ctrl+Shift+B** to show or hide the bookmarks bar. The latest six bookmarks take priority over the bundled shortcuts on new tabs. Turn off suggested shortcuts under **Settings → Appearance**.

## Downloads

Open **Downloads** on the toolbar or press `Ctrl+J`. Paste a file URL into Downloads or use the website’s download button. The manager shows progress and recent transfer speed. It offers pause, resume, cancel, retry and **Show in folder** where applicable. Select **Delete file** on a completed transfer and confirm to remove it from disk.

Choose **Delete all** to review the number of files that will be permanently deleted from disk. For failed or canceled transfers and older downloads with no recorded file identity or modification time, this clears only the history entry. Downloads still running or paused when you open the confirmation stay in the list.

Standard downloads use one connection. Master Browser limits direct file and video transfers to 2 MiB/s in Standard. Website-managed transfers keep Chromium’s connection. Master Keyboard Premium removes the speed limit and enables up to four connections when the server supports verified range requests. Transfers already in progress keep their settings.

Choose **Get faster downloads** in Downloads to open checkout, start an available trial or restore a purchase inside Master Browser in Gaming Mode. The same Master Keyboard entitlement applies to both plugins.

Select **Download video** in the lower-right corner of the player. You can hide this button in **Settings → Video** or use **Downloads → Find videos**. The playing direct video or the only matching file downloads immediately. If several files are found and there is no clear match, choose one from the list. Regular MP4 and WebM videos can also be detected when the page adds a player after loading.

For a supported YouTube page, **Download video** starts a single-video download. If yt-dlp is missing, Master Browser downloads the pinned upstream helper, verifies its SHA-256, and caches it for later browser updates. The helper uses Python 3 and the browser's Node.js runtime. An installed FFmpeg enables downloads that need separate audio and video tracks merged. Use it for videos you have permission to save. Videos with DRM or requiring verification or sign-in may be unavailable.

On a supported Drive file page, select **Download file** in the browser toolbar or paste the link into **Downloads**. The browser shows when it is connecting. If Drive asks for confirmation, use **Open Google confirmation** in Downloads to return to the confirmation page. Downloads shows permission and connection errors with a retry action.

Master Browser also clicks the YouTube player’s existing **Skip** button when it is visible and enabled.

Select **Choose folder** to set the destination. In Gaming Mode, use the location field, folder list or shortcuts, then select **Use this folder**. **System picker** opens the platform folder dialog, which is also the default in Desktop Mode. The destination and recent download history are saved on the device. For eligible HTTP(S) files of at least 2 MiB, Premium checks range support and can use four connections.

If the network drops or the device sleeps, the manager automatically retries eligible transfers when the connection returns. A server can ask the browser to wait longer. Normal tabs save verified progress for direct single-stream and parallel transfers. Reopen Master Browser to continue an active download. A file you paused stays paused until you choose **Resume**.

The server must return the same file and support byte ranges to continue from a saved position. A server that sends the entire file may require a restart from zero. If access expires or the file changes, get a new link. Chromium controls website-managed downloads and may require a manual retry. Private tabs do not save recovery data after closing.

## HEVC playback

On Linux installations with FFmpeg, ffprobe, Bubblewrap and prlimit, **Play compatible video** can open a direct, unencrypted, same-origin HEVC video inside its page. The limit is 96 MiB and 10 minutes per video. FFmpeg converts the video locally in a sandbox. The site's media policy still applies.

## Steam and Decky

1. Install Master Browser from Decky's store when available, or install the project ZIP using **Decky → Settings → Developer → Install Plugin from ZIP File**.
2. Open from **Steam → Master Browser** on the left, or **Quick Access → Decky → Master Browser → Open browser**.

Decky installs the browser bundled with the plugin, creates its Steam shortcut, and applies its library artwork. The initial setup downloads the pinned Electron runtime and verifies its checksum. Steam handles switching among the browser and running games.

The Decky panel offers settings for the theme, toolbar position, default search engine, and video download button. Changes also apply to the open browser. Press **L3** then **A** to open the Steam menu with the controller.

Select **Steam menu** on the browser toolbar to choose a running game while the browser stays open. Select **Master Browser** in the left menu to return to your tabs.

In Gaming Mode, tap or click an editable field in the Master Browser Steam shortcut to open the Steam keyboard through Decky. Tab navigation, page autofocus, and dragging to select text leave it closed. Enable Master Keyboard in Decky to use its Steam keyboard customizations. `Steam + X` also opens the keyboard manually. The standalone desktop browser supports regular hardware keyboard input.

In Gaming Mode, choose **Install Master Keyboard** on the new tab page or in Master Browser's Decky panel to open Decky's installer. The install button reads the stable release and SHA-256 from the Master Keyboard update catalog and checks the GitHub download path before opening Decky’s installer. On the desktop, **Download Master Keyboard** saves the stable release ZIP through Downloads.

The Linux x86-64 installer archive also includes a standalone browser installer. See `INSTALL.txt` in the archive. Update the Decky plugin through the same channel you used to install it. Quit and reopen the browser to use the installed version.

| Controller | Action |
| --- | --- |
| Left stick | Move the pointer between the webpage and toolbar |
| D-pad on a webpage | Move the pointer within the webpage |
| Right stick | Scroll vertically |
| A or RS (right-stick click) | Left-click or select |
| D-pad in browser controls | Move focus |
| Menu / Start or X | Focus the address bar and open the keyboard in Gaming Mode |
| View / Back | Open the tab list |
| LB / RB | Back / forward in the current tab's history |
| L3 (left-stick click) | Focus the toolbar |
| Y | Open bookmarks |
| B | Right-click a webpage or a tab under the pointer, or close a browser panel |

Use Steam Input's Gamepad layout when playing through Steam. To move the cursor with a trackpad, bind that trackpad to **As Mouse** in the same layout. `Ctrl+L` or `F6` focuses the address bar, `Enter` submits the address, `Esc` returns focus to the webpage, and `F11` toggles fullscreen. `Ctrl+T` opens a tab, `Ctrl+W` closes it, `Ctrl+Tab` switches tabs, and `Ctrl+D` saves or removes the current bookmark.

## Build the Decky plugin

```sh
pnpm install --frozen-lockfile
pnpm run build
```

The installable ZIP must contain a top-level `Master Browser/` directory with `plugin.json`, `package.json`, `main.py`, `dist/index.js`, and the generated `assets/browser-kit` directory.

To compare the installable ZIP with the release tag, match `assets/browser-kit/app/` to `browser/` and `assets/browser-kit/install.sh` to `browser/packaging/install.sh`. Rollup builds `dist/` from `src/`. The browser kit builds `filter-lists/easylist.bin` and `filter-lists/easylist-popup.bin` from the bundled EasyList and installs the production dependencies pinned in `browser/package-lock.json` under `runtime-dependencies/`. Decky's builder strips `node_modules` from its output, so the installer restores that directory name at installation.

## Third-party blocking components

Master Browser uses the MPL-2.0 [Ghostery adblocker library](https://github.com/ghostery/adblocker). The EasyList and EasyPrivacy snapshots retain their own license and attribution in [filter-lists/NOTICE.md](browser/filter-lists/NOTICE.md).

The YouTube download helper is [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.23). It is fetched when needed and kept outside the browser application folder.
