# Release audit

Master Browser 0.2.49 with Decky plugin 0.1.32.

## Checks for this release

- The browser tests exercise address editing, focus after leaving an edit, controller navigation, closing a background tab with the middle mouse button, scrolling the tab strip, finding text in both directions, and clearing search text on navigation and tab changes. Site zoom tests check the page viewport, toolbar size and isolation between ordinary and private tabs.
- With one active transfer and 99 completed entries, five progress updates sent 415 bytes of serialized arguments. No completed row changed. The same fixture on 0.2.48 sent 112,520 bytes and recorded 4,455 DOM mutations in the completed rows.
- In a local 32 MiB transfer with one stalled range, the file completed in 10.6 seconds versus 60.6 seconds on 0.2.48. A separate 512 MiB test interrupted the connection, went offline, paused, reopened and resumed. Its SHA-256 matched the source. These are local recovery tests and do not predict internet throughput.
- Chromium download recovery tests include servers with only an ETag or only a Last-Modified date. The manager checks file size and modification time during a pause and across a clean exit when no writes are pending. Tests cover same-size edits to partial files for both single and parallel transfers. They cannot detect every possible modification, particularly following a crash.
- Browser testing used isolated Electron on Bazzite with simulated input and network events. Physical network roaming, hardware suspend and SteamOS remain unverified.

## Checks for 0.2.48

- Address editing, tab controls and browser panels are exercised with simulated keyboard, controller and touch input. Reopening a closed tab excludes private tabs.
- The Downloads confirmation separates files to be deleted from history entries. Tests cover cancellation, replacement files, same-size edits, symbolic links, missing modification times, active transfers and changes while the confirmation is open.
- Each tab keeps its own unsubmitted download link. Closing a tab discards the draft. Progress updates within a tab preserve it.
- These tests use an isolated Electron session on Bazzite. Physical controls and SteamOS hardware still need field testing.

## Checks for 0.2.45

- A tap on an editable field now sends one keyboard request. The tests cover touch, mouse, labels, web components and editable text. Tab navigation, a drag selection and automatic focus no longer trigger a request. A separate check covers leaving the field while a request is pending.
- Controller polling pauses when the browser loses focus or the keyboard opens. The tests check that a held button does not trigger a new command on return. Quick settings pick up file changes without rereading four files on every idle poll.
- A direct download paused before a connection loss resumed at its checkpoint after the user selected Resume. Tests covered 19 recovery scenarios and 96 local transfers interrupted three times each. All 96 files matched their SHA-256 digests. The isolated mismatch described below remains unexplained.
- Standard mode avoids the download accelerator's response hook. Switching to Premium enabled parallel transfers. Signing out restored single-connection downloads.
- These checks used simulated input and outages under Bazzite. Physical SteamOS hardware, sleep and roaming still need field testing.

## Checks for 0.2.44

- The download manager recovered after ten temporary server errors. Direct and parallel transfers resumed after a network outage and after reopening the browser. A user pause survived reconnect and reopening. Tests also covered expired or changed responses, private-tab cleanup and rate limiting.
- A regression test disconnects the network while the last block is being written. The browser finishes the disk flush and checks the staged file before publishing a complete response.
- An early sleep and network simulation reported one byte mismatch. Four repeat runs, a separate SHA-256 check and 14 random transfers with three interruptions each passed. The original mismatch remains unexplained. A later run timed out waiting for the sleep indicator. An instrumented rerun recorded a pause command. The test now supplies an idle controller to isolate it from host input. The regression test in `tests/download-events.cjs` checks the resumed byte offsets and SHA-256 digest using the browser toolbar and simulated power events. It also checks that a delayed online notification cannot wake transfers before the OS resumes.
- Isolated Chromium tested focused text fields, web components, simple editable text and hidden or sensitive fields for Typing Preview. The tests use simulated input and power events on Bazzite. Physical sleep, roaming between networks and SteamOS hardware still need field coverage.

## Previous release checks

- Isolated Electron tests on Bazzite covered interrupted and resumed downloads. An 8 MiB single stream recovered automatically from six successive disconnections with progress and matched the original bytes. The four-part downloader released its spare direct connection after validating all four ranges. Tests covered unsupported ranges, a later return to a full transfer, and rejection of changed file identifiers.
- Closing the last private tab with an unfinished download offered a choice with **Keep tab open** focused by default. Canceling a private transfer cleaned up temporary data, including a paused Chromium download.
- Premium cosmetic filtering resumed across a long page and a 1,100-token class list. Tests covered site exceptions, late banners, earlier rules, private tabs, sign-out, and a simulated YouTube player. Live ad delivery varies by provider.
- Simulated controller input covered history, pointer movement between the page and either toolbar edge, tab context menus, and address selection. A separate empty-page test found 6–7 gamepad checks in three seconds with no connected controller, down from 180 on 0.2.42. Hidden pages stayed idle. This measures callbacks, not battery life.
- Both EasyList engines are compiled at packaging time. The Decky installer checks for both generated files. The companion button checks the stable catalog version, repository, asset path, and SHA-256 format before handing the installer request to Decky.

These tests used isolated profiles and virtual input. Physical SteamOS coverage remains pending.

## Architecture and earlier release checks

- Website renderers use Electron's sandbox and context isolation with Node integration disabled. The packaged toolbar owns the browser actions bridge. Website permissions are denied by default, with fullscreen available only to the visible active tab.
- The Decky backend runs as the desktop user. The browser installer checks the official Electron 45.7.0 ZIP against its upstream SHA-256 and checks that the menu, download access verifier and popup rules are present. The Browser shortcut stays tied to the active Steam account.
- The Decky keyboard bridge delivers each page request once to the active Master Browser Steam shortcut. It checks both Steam's active app and the Gamescope window before opening the keyboard. Manual Steam keyboard commands use Steam's normal controls.
- Locally verified parallel and authenticated single-connection transfers resumed after deliberately interrupted responses and produced byte-for-byte matches. Range requests require a stable validator and the expected response range. Pause, cancel, server backoff and manual resume were exercised.
- Compatible HEVC playback uses host FFmpeg in a Bubblewrap sandbox with networking disabled. Playback is limited to unencrypted, same-origin direct media. The preload restores the site's original player attributes when its media policy prevents compatible playback. HEVC Main and Main10 passed on the Bazzite test machine. Host media tools are needed to offer this option.
- Tab crash recovery, history and scroll restoration were covered by isolated Electron tests. Premium pop-up blocking respects recent user actions, matches the bundled EasyList pop-up rules and checks redirects in newly opened tabs. Download paths and browser profiles are separate from the installation directory.
- The Premium filter passed normal and private browsing tests for ad requests and banners, including dynamically inserted elements, named exceptions and revocation without restarting. Genuine user-opened windows, login-like navigation and local download attachments passed. A fresh AnkerGames page loaded while its advertising script was blocked by the packaged filter.
- A sandboxed YouTube fixture passed filtering of ad-only requests, page elements and recognized player metadata. It kept media details and protected playback states intact. The fixture does not cover ads combined with the video stream upstream.
- An isolated Electron Gaming Mode run checked LB and RB with two tabs open, A and RS clicks, and the context menu with both B and a mouse. The page stays visible, websites can supply their own context menu, and the fallback menu stays within the viewport. The menu renderer is created on demand and released after 45 seconds of inactivity.
- The controller test moved the virtual pointer between the page and the toolbar with both toolbar positions. A tab context menu opened under the pointer via B, and its duplicate command opened a new tab. Selected tab icons and focus outlines were checked in both themes.
- The Steam and Decky icon retains transparent outlines under white selection styling. The compact browser layout was checked at 640×480 and 1280×800, in both themes and at both toolbar edges. The page view follows the measured toolbar height when the bookmarks strip appears or disappears.
- Vertical D-pad navigation follows the visible layout when the toolbar is docked at either edge.
- Address entry selects the full URL on first mouse, touch, or D-pad focus. A second tap places the caret, controller A requests the Steam keyboard, and Enter and Go submit the replacement address. These paths passed in an isolated Electron test.
- A local 12 MiB test measured about six seconds at Standard speed, with manual pause and resume, and about 0.3 seconds in Premium across four connections. Premium fell back to one connection when a server rejected range requests and recovered a deliberately interrupted segment. Every resulting file matched the fixture checksum. These values describe a local fixture. Public servers and Wi-Fi were outside the throughput test.
- Test purchases and trials used disposable signed fixtures. Invalid signatures, different device IDs and expired trials kept Standard speed. The PRO indicator follows verified access and links to the Premium panel. The shared store bridge was exercised with simulated activation and a substituted checkout destination.
- Deleting a completed download required confirmation and a recorded file identity. The tests kept both a replacement file at the same path and a same-size file associated with legacy history. Legacy entries retain history removal and Show in folder.
- Testing used Bazzite Gaming Mode on a GPD handheld and isolated Linux fixtures. SteamOS Stable, Beta and Preview hardware coverage remains pending.
- The Decky and standalone bundles share the same browser kit. The README documents how source paths map to the packaged files.

Master Collection by Vincent.
