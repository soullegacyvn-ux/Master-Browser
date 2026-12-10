# Release audit

Master Browser 0.2.39 with Decky plugin 0.1.24.

- Website renderers use Electron's sandbox and context isolation with Node integration disabled. The packaged toolbar owns the browser actions bridge. Website permissions are denied by default, with fullscreen available only to the visible active tab.
- The Decky backend runs as the desktop user. The browser installer checks the official Electron 45.7.0 ZIP against its upstream SHA-256 and checks that the menu, download access verifier and popup rules are present. The Browser shortcut stays tied to the active Steam account.
- The Decky keyboard bridge delivers each page request once to the active Master Browser Steam shortcut. It checks both Steam's active app and the Gamescope window before opening the keyboard. Manual Steam keyboard commands use Steam's normal controls.
- Locally verified parallel and authenticated single-connection transfers resumed after deliberately interrupted responses and produced byte-for-byte matches. Range requests require a stable validator and the expected response range. Pause, cancel, server backoff and manual resume were exercised.
- Compatible HEVC playback uses host FFmpeg in a Bubblewrap sandbox with networking disabled. Playback is limited to unencrypted, same-origin direct media. The preload restores the site's original player attributes when its media policy prevents compatible playback. HEVC Main and Main10 passed on the Bazzite test machine. Host media tools are needed to offer this option.
- Tab crash recovery, history and scroll restoration were covered by isolated Electron tests. Premium pop-up blocking respects recent user actions, matches the bundled EasyList pop-up rules and checks redirects in newly opened tabs. Download paths and browser profiles are separate from the installation directory.
- An isolated Electron Gaming Mode run checked LB and RB with two tabs open, A and RS clicks, and the context menu with both B and a mouse. The page stays visible, websites can supply their own context menu, and the fallback menu stays within the viewport. The menu renderer is created on demand and released after 45 seconds of inactivity.
- A local 12 MiB test measured about six seconds at Standard speed, with manual pause and resume, and about 0.3 seconds in Premium across four connections. Premium fell back to one connection when a server rejected range requests and recovered a deliberately interrupted segment. Every resulting file matched the fixture checksum. These values describe a local fixture. Public servers and Wi-Fi were outside the throughput test.
- Test purchases and trials used disposable signed fixtures. Invalid signatures, different device IDs and expired trials kept Standard speed. The PRO indicator follows verified access and links to the Premium panel. The shared store bridge was exercised with simulated activation and a substituted checkout destination.
- Deleting a completed download required confirmation and a recorded file identity. The tests kept both a replacement file at the same path and a same-size file associated with legacy history. Legacy entries retain history removal and Show in folder.
- Testing used Bazzite Gaming Mode on a GPD handheld and isolated Linux fixtures. SteamOS Stable, Beta and Preview hardware coverage remains pending.

Master Collection by Vincent.
