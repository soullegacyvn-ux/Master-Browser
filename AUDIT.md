# Release audit

Master Browser 0.2.35 with Decky plugin 0.1.23.

- Website renderers use Electron's sandbox and context isolation with Node integration disabled. The packaged toolbar owns the browser actions bridge. Website permissions are denied by default, with fullscreen available only to the visible active tab.
- The Decky backend runs as the desktop user. The browser installer checks the official Electron 45.6.2 ZIP against its upstream SHA-256 and can repair an incomplete installation. The Browser shortcut stays tied to the active Steam account.
- The Decky keyboard bridge delivers each page request once to the active Master Browser Steam shortcut. It checks both Steam's active app and the Gamescope window before opening the keyboard. Manual Steam keyboard commands use Steam's normal controls.
- Locally verified parallel and authenticated single-connection transfers resumed after deliberately interrupted responses and produced byte-for-byte matches. Range requests require a stable validator and the expected response range. Pause, cancel, server backoff and manual resume were exercised.
- Compatible HEVC playback uses host FFmpeg in a Bubblewrap sandbox with networking disabled. Playback is limited to unencrypted, same-origin direct media. The preload restores the site's original player attributes when its media policy prevents compatible playback. HEVC Main and Main10 passed on the Bazzite test machine. Host media tools are needed to offer this option.
- Tab crash recovery, popup restrictions, history and scroll restoration were covered by isolated Electron tests. A website popup needs a recent user activation. Download paths and browser profiles are separate from the installation directory.
- An isolated Electron Gaming Mode run checked controller input with two tabs open. LB and RB used only the active tab's history. A and RS clicked once per press. B delivered a trusted right-click, and the browser's context menu supported controller selection and dismissal. An additional test covered the Chromium Gamepad API fallback and the focus and Steam keyboard guards.
- Testing used Bazzite Gaming Mode on a GPD handheld and isolated Linux fixtures. SteamOS Stable, Beta and Preview hardware coverage remains pending.

Master Collection by Vincent.
