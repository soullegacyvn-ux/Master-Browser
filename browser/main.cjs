const { app, BrowserWindow, WebContentsView, ipcMain, protocol, session, shell, dialog, clipboard, powerMonitor, nativeTheme, net } = require('electron');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { createDownloads } = require('./downloads.cjs');
const { createDownloadAccess } = require('./download-access.cjs');
const { findVideoSources } = require('./video-sources.cjs');
const { youtubeVideoURL, createYouTubeDownloader } = require('./youtube-video.cjs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { createSteamKeyboard } = require('./steam-keyboard.cjs');
const { webURL, resolveAddress, searchEngines } = require('./address.cjs');
const { loadPreferences } = require('./preferences.cjs');
const { isAdvertisingPopup, isAdvertisingRequest, cosmeticStyles, isYouTubeAdSurface } = require('./adblock.cjs');
const { createTabSession, historyLimit, normalizeHistory, normalizeScroll } = require('./tab-session.cjs');
const { enableGamescopeTouch, gamescopeRoot } = require('./gamescope-touch.cjs');
const { createGamescopeLaunch } = require('./gamescope-launch.cjs');
const { createHevcPlayback, registerHevcScheme } = require('./hevc-playback.cjs');

const gaming = process.argv.includes('--gaming');
const steamShortcut = gaming && process.argv.includes('--steam-shortcut');
const defaultChromeHeight = 106;
const pageZoomSteps = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];
const keyboardHeight = 288;
const driveConnectionTimeout = 30_000;
const keyboardReleaseAPI = 'https://api.github.com/repos/soullegacyvn-ux/Master-Keyboard/releases/latest';
const keyboardReleaseRoot = 'https://github.com/soullegacyvn-ux/Master-Keyboard/releases/download/';
const keyboardAssetRoot = 'https://release-assets.githubusercontent.com/github-production-release-asset/1467139518/';
const premiumStore = 'https://master-keyboard.soullegacyvn.workers.dev';
const plasmaPage = 'https://github.com/soullegacyvn-ux/Master-Keyboard-Plasma';
const controllerShortcuts = [[4, 'back'], [5, 'forward'], [2, 'address'],
  [3, 'bookmarks'], [8, 'tabs'], [9, 'address'], [10, 'toolbar']];
app.enableSandbox();
registerHevcScheme(protocol);
let window;
let deckyLaunch;
let chromeReady = false;
let pendingDeckyLaunch = process.argv.includes('--decky-launch');
const launchResponses = new Set();

function addLaunchResponse(argv) {
  if (!gaming || !argv.includes('--decky-launch')) return;
  const file = argv.find((argument) => argument.startsWith('--decky-ready='))?.slice('--decky-ready='.length);
  if (!file) return;
  const parent = path.dirname(file);
  if (path.basename(file) !== 'ready' || path.dirname(parent) !== '/run/user/' + process.getuid() ||
      !/^master-browser-launch-[a-z0-9_]+$/.test(path.basename(parent))) return;
  launchResponses.add(file);
}

function showDeckyWindow() {
  if (!pendingDeckyLaunch || !chromeReady || !deckyLaunch) return;
  pendingDeckyLaunch = false;
  const shown = deckyLaunch.show();
  for (const file of launchResponses) {
    try {
      const directory = fs.lstatSync(path.dirname(file));
      if (shown && directory.isDirectory() && directory.uid === process.getuid() && !(directory.mode & 0o077)) {
        fs.writeFileSync(file, 'ready\n', { flag: 'wx', mode: 0o600 });
      }
    } catch {}
  }
  launchResponses.clear();
}
addLaunchResponse(process.argv);

function isKeyboardTransfer(entry) {
  return entry.companion === 'master-keyboard' ||
    (/^Master-Keyboard-\d+\.\d+\.\d+(?: \(\d+\))?\.zip$/.test(entry.name) &&
      (entry.url?.startsWith(keyboardReleaseRoot) || entry.url?.startsWith(keyboardAssetRoot)));
}

function isDriveDownload(target) {
  const address = webURL(target);
  if (!address) return false;
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.port) return false;
  if (url.hostname !== 'drive.google.com' && url.hostname !== 'drive.usercontent.google.com') return false;
  if (url.pathname === '/uc') return url.searchParams.get('export') === 'download';
  return url.hostname === 'drive.usercontent.google.com' && url.pathname === '/download';
}

function driveShareDownload(address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com' || url.port) return null;
  const id = /^\/file\/d\/([\w-]+)(?:\/|$)/.exec(url.pathname)?.[1] ||
    (url.pathname === '/open' ? url.searchParams.get('id') : null);
  if (!id || !/^[\w-]{1,200}$/.test(id)) return null;
  const download = new URL('https://drive.usercontent.google.com/download');
  download.searchParams.set('id', id);
  download.searchParams.set('export', 'download');
  for (const key of ['resourcekey', 'authuser']) {
    const value = url.searchParams.get(key);
    if (value) download.searchParams.set(key, value);
  }
  return download.href;
}

function driveRetryAddress(target, source) {
  const origin = webURL(source);
  if (!isDriveDownload(target)) return origin && (driveShareDownload(origin) || origin);
  const url = new URL(target);
  url.hash = '';
  url.searchParams.delete('confirm');
  url.searchParams.delete('uuid');
  return url.href;
}

function createWindow() {
  const browsing = session.fromPartition('persist:deck-browser-web');
  configurePagePermissions(browsing);

  function configurePagePermissions(session) {
    const allow = (contents, permission) => permission === 'fullscreen' && !!active &&
      contents === active?.view.webContents && active.view.getVisible() && window.isVisible();
    session.setPermissionCheckHandler(allow);
    session.setPermissionRequestHandler((contents, permission, reply) => reply(allow(contents, permission)));
  }

  const webPreferences = {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  };
  const preferences = loadPreferences(app.getPath('userData'));
  nativeTheme.themeSource = preferences.read().theme;
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 440,
    fullscreen: gaming,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#fafafa',
    icon: path.join(__dirname, 'assets', 'master-browser.png'),
    webPreferences: { ...webPreferences, additionalArguments: ['--deck-chrome'] },
  });
  const chrome = window.webContents;
  const keyboardPlugin = path.join(app.getPath('home'), 'homebrew', 'plugins', 'Master Keyboard', 'plugin.json');
  const readPremiumAccess = createDownloadAccess(path.join(app.getPath('home'), 'homebrew', 'settings', 'Master Keyboard'));
  const hasPremium = () => !!readPremiumAccess();
  let premiumAccess = readPremiumAccess();
  const tabSession = createTabSession(app.getPath('userData'));
  const tabs = [];
  const recentlyClosed = [];
  const pageTabs = new Map();
  const adSessions = new Set([browsing]);
  let adsUpdateTimer;
  let active;
  const hevc = createHevcPlayback(ipcMain, (page) => active?.view.webContents === page && active.view.getVisible());
  hevc.install(browsing);
  let fullscreenTab;
  let lastNormalTab;
  let saveTabsTimer;
  let panel = null;
  let folderView;
  let videoSearch;
  let uiLanguage = 'en';
  let nextId = 0;
  let closing = false;
  let clearingSite = false;
  let keyboardDownloadPending = false;
  let purchasePending = false;

  function configureAdRequests(browser) {
    if (premiumAccess) {
      browser.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (request, respond) => {
        const tab = pageTabs.get(request.webContentsId);
        let cancel = false;
        if (premiumAccess && tab && !tab.driveOpener && request.resourceType !== 'mainFrame') {
          try {
            const source = webURL(request.initiatorOrigin) || webURL(request.frame?.url) ||
              webURL(tab.view.webContents.getURL());
            cancel = isAdvertisingRequest(request.url, source, request.resourceType);
          } catch {
            // The source frame can disappear while Chromium is sending the event.
          }
        }
        respond({ cancel });
        if (cancel) {
          tab.blockedRequests += 1;
          if (tab === active && panel === 'settings' && !adsUpdateTimer) {
            adsUpdateTimer = setTimeout(() => {
              adsUpdateTimer = undefined;
              update();
            }, 180);
          }
        }
      });
    } else browser.webRequest.onBeforeRequest(null);
  }

  function refreshPremiumAccess() {
    const access = readPremiumAccess();
    if (access === premiumAccess) return;
    const changedFiltering = !!access !== !!premiumAccess;
    premiumAccess = access;
    if (changedFiltering) {
      for (const browser of adSessions) configureAdRequests(browser);
      for (const manager of downloadManagers()) manager.refreshAccess();
    }
    for (const tab of tabs) syncPageControls(tab);
    update();
  }

  if (premiumAccess) configureAdRequests(browsing);
  const downloadFolder = app.getPath('downloads');
  const youtube = createYouTubeDownloader({
    directory: path.join(app.getPath('userData'), 'tools'), fetch, electron: process.execPath,
  });
  function sendDownloadProgress(rows) {
    if (!closing && active && panel === 'downloads' && !chrome.isDestroyed() && !chrome.isCrashed()) {
      chrome.send('download-progress', rows);
    }
  }
  const downloads = createDownloads(browsing, {
    directory: app.getPath('userData'), defaultFolder: downloadFolder, update, youtube, onStart: onDownloadStart,
    fullSpeed: hasPremium, online: net.isOnline(), onProgress: sendDownloadProgress,
    progressVisible: () => panel === 'downloads' && !active?.privacy,
  });
  const downloadsFor = (tab = active) => tab?.privacy?.downloads || downloads;
  function finishDriveTab(tab) {
    clearTimeout(tab.driveTimer);
    setImmediate(() => {
      if (closing || !tabs.includes(tab)) return;
      const returnToDownloads = tab === active;
      if (returnToDownloads) {
        const opener = tabs.includes(tab.driveOpener) ? tab.driveOpener :
          tabs.find((entry) => entry !== tab && !entry.driveOpener && entry.privacy === tab.privacy);
        if (opener) activate(opener);
        else createTab(null, true, false, null, tab.privacy);
      }
      closeTab(tab);
      if (returnToDownloads) openDownloads();
    });
  }

  function onDownloadStart(contents, explicit) {
    const tab = tabs.find((item) => item.view.webContents === contents);
    if (tab?.driveOpener) finishDriveTab(tab);
    else if (!explicit && tab && tab === active && !panel) openDownloads();
  }

  function createPrivateSession() {
    const browser = session.fromPartition('deck-browser-private-' + randomUUID(), { cache: false });
    configurePagePermissions(browser);
    hevc.install(browser);
    adSessions.add(browser);
    if (premiumAccess) configureAdRequests(browser);
    return {
      browser,
      downloads: createDownloads(browser, {
        defaultFolder: downloads.folder(), update, youtube, onStart: onDownloadStart,
        fullSpeed: hasPremium, online: net.isOnline(), onProgress: sendDownloadProgress,
        progressVisible: () => panel === 'downloads' && active?.privacy?.browser === browser,
      }),
    };
  }
  const steamKeyboard = gaming ? createSteamKeyboard(window.getNativeWindowHandle().readUInt32LE()) : null;
  let controllerState = null;
  let keyboardVisible = false;
  let steamKeyboardOpen = false;
  let keyboardTimer;
  let textTarget;
  let typingPreviewRequest;
  let inputSurface = 'chrome';
  let restoreSurface;
  let panelReturnTo;
  let pageMenu;
  let menuView;
  let menuReady;
  let menuIdle;
  let chromeHeight = defaultChromeHeight;

  function broadcastInput(contents) {
    if (contents && !contents.isDestroyed() && !contents.isCrashed()) {
      contents.send('deck-input', controllerState, keyboardVisible);
    }
  }

  function broadcast() {
    broadcastInput(chrome);
    if (active) broadcastInput(active.view.webContents);
    if (pageMenu && menuView?.getVisible()) broadcastInput(menuView.webContents);
  }

  function refreshKeyboard() {
    clearTimeout(keyboardTimer);
    if (closing) return;
    const state = steamKeyboard?.state();
    const cadence = state ? 100 : !stopKeyboardWatch && window.isFocused() ? 250 : 0;
    keyboardTimer = cadence ? setTimeout(refreshKeyboard, cadence) : undefined;
    const open = state === 'open';
    if (steamKeyboardOpen !== open) {
      steamKeyboardOpen = open;
      deckyLaunch?.restoreAfterKeyboardChange();
      resize();
      if (open) {
        const page = active?.view.getVisible() && active.view.webContents;
        const frame = page && textTarget?.contents === page ? textTarget.frame : page?.focusedFrame;
        if (frame && !frame.isDestroyed()) frame.send('scroll-text-into-view');
      }
      update();
    }
    const visible = !!state;
    if (visible !== keyboardVisible) {
      keyboardVisible = visible;
      syncControllerFocus();
      if (visible) dismissPageMenu();
      broadcast();
      if (!visible) restoreInputFocus();
    }
  }

  const stopKeyboardWatch = steamKeyboard?.watchVisibility(refreshKeyboard);
  const preferencesTimer = setInterval(() => {
    refreshPremiumAccess();
    if (preferences.pollSettings()) applyPreferences();
  }, 500);
  let controller;
  let controllerActive;
  function syncControllerFocus() {
    if (!controller || closing) return;
    const enabled = !keyboardVisible && window.isVisible() && window.isFocused() && !window.isMinimized();
    if (enabled === controllerActive) return;
    controllerActive = enabled;
    if (!enabled) controllerState = null;
    if (controller.stdin?.writable) controller.stdin.write(enabled ? '1' : '0');
  }
  if (process.platform === 'linux') {
    controller = spawn('/usr/bin/python3', [path.join(__dirname, 'controller.py'), '--watch-focus'], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    controller.on('error', () => {});
    controller.stdin?.on('error', () => {}); // The helper may exit while the window is changing focus.
    syncControllerFocus();
    controller.on('exit', () => {
      controllerState = null;
      if (!closing) broadcast();
    });
    createInterface({ input: controller.stdout }).on('line', (line) => {
      if (closing || !controllerActive) return;
      const previous = controllerState?.[0];
      try { controllerState = JSON.parse(line); } catch { return; }
      broadcast();
      if (!previous || !controllerState || !window?.isFocused() || keyboardVisible) return;
      const buttons = controllerState[0];
      const shortcut = controllerShortcuts.find(([button]) => buttons[button] && !previous[button]);
      if (shortcut) action(shortcut[1], true);
    });
  }
  function resize() {
    if (!active) return;
    const { width, height } = window.getContentBounds();
    const pageFullscreen = active && active === fullscreenTab;
    const available = Math.max(0, height - (pageFullscreen ? 0 : chromeHeight));
    const reserved = steamKeyboardOpen ? Math.min(keyboardHeight, Math.max(0, available - 40)) : 0;
    const y = !pageFullscreen && preferences.read().toolbarPosition === 'top' ? chromeHeight : 0;
    const current = active.view.getBounds();
    const pageHeight = available - reserved;
    if (current.x === 0 && current.y === y && current.width === width && current.height === pageHeight) return;
    dismissPageMenu();
    active.view.setBounds({ x: 0, y, width, height: pageHeight });
    sendPointerLayout();
  }

  function onChromeLayout(event, height) {
    if (event.sender !== chrome || !Number.isInteger(height) || height < 44 || height > 224 ||
        height === chromeHeight) return;
    chromeHeight = height;
    resize();
  }

  function sendPointerLayout() {
    const page = active?.view;
    const bounds = page?.getVisible() && page.getBounds();
    const { height } = window.getContentBounds();
    let layout = null;
    if (bounds?.height) {
      const edge = bounds.y > 0 ? 'top' : bounds.height < height ? 'bottom' : null;
      if (edge) layout = { edge, boundary: edge === 'top' ? bounds.y : bounds.height };
    }
    if (!chrome.isDestroyed()) chrome.send('pointer-layout', layout);
    if (page && !page.webContents.isDestroyed()) page.webContents.send('pointer-layout', layout);
  }

  function saveTabs() {
    clearTimeout(saveTabsTimer);
    saveTabsTimer = undefined;
    const normalTabs = tabs.filter((tab) => !tab.privacy && !tab.driveOpener && !tab.popupOpener);
    tabSession.save({
      index: Math.max(0, normalTabs.indexOf(active?.privacy ? lastNormalTab : active?.driveOpener || active?.popupOpener || active)),
      tabs: normalTabs.map((tab) => ({
        url: tab.rememberedURL || null, title: tab.rememberedTitle || '', showPage: tab.showPage,
        navigation: tab.restoredNavigation || tab.navigation, scroll: tab.scroll,
      })),
    });
  }

  function saveTabsSoon() {
    if (closing) return;
    clearTimeout(saveTabsTimer);
    saveTabsTimer = setTimeout(saveTabs, 220);
  }

  function pageZoom(page) {
    if (!active.showPage || active.crashed || active.driveOpener || active.failure || !webURL(page.getURL())) return null;
    const percent = Math.round(page.getZoomFactor() * 100);
    return {
      percent,
      smaller: pageZoomSteps.findLast(step => step < percent),
      larger: pageZoomSteps.find(step => step > percent),
    };
  }

  function update() {
    if (closing || !active || chrome.isDestroyed() || chrome.isCrashed()) return;
    const page = active.view.webContents;
    if (!page || page.isDestroyed()) return;
    const url = webURL(page.getURL()) || active.pendingURL || (active.crashed && active.rememberedURL) || '';
    const { engine, bookmarks, videoButton, toolbarPosition, theme, keyboardArchive } = preferences.read();
    const installKeyboardInDecky = canInstallKeyboardInDecky();
    const hasKeyboard = !active.privacy && fs.existsSync(keyboardPlugin);
    const manager = downloadsFor();
    const transfers = manager.list();
    const keyboardTransfers = active.privacy ? [] : transfers.filter(isKeyboardTransfer);
    const savedKeyboard = keyboardTransfers.find((entry) => entry.state === 'completed' && fs.existsSync(entry.file));
    if (savedKeyboard && keyboardArchive !== savedKeyboard.file) {
      preferences.save({ ...preferences.read(), keyboardArchive: savedKeyboard.file });
    }
    chrome.send('browser-state', {
      url,
      canDownloadDriveFile: !active.driveOpener && !!url && (isDriveDownload(url) || !!driveShareDownload(url)),
      premium: !!premiumAccess,
      premiumAccess,
      purchasePending,
      canManagePremium: installKeyboardInDecky && hasKeyboard,
      title: page.getTitle() || active.rememberedTitle || '',
      back: page.navigationHistory.canGoBack(),
      forward: page.navigationHistory.canGoForward(),
      loading: page.isLoading(),
      failure: active.failure,
      crashed: active.crashed === true,
      visible: active.view.getVisible(),
      panel,
      engine,
      bookmarks,
      activeId: active.id,
      canReopenTab: !active.privacy && recentlyClosed.length > 0,
      tabs: tabs.map(({ id, view, preview, pendingURL, rememberedTitle, privacy }) => ({
        id, title: view.webContents?.getTitle() || rememberedTitle, url: webURL(view.webContents?.getURL()) || pendingURL || '',
        preview: panel === 'tabs' ? preview : undefined, private: !!privacy,
      })),
      private: !!active.privacy,
      canClearSite: !!webURL(page.getURL()),
      pageZoom: panel === 'settings' ? pageZoom(page) : undefined,
      clearingSite,
      keyboardDownloadPending: keyboardDownloadPending || keyboardTransfers.some((entry) => !entry.terminal),
      showKeyboardDownload: !active.privacy && (installKeyboardInDecky || !savedKeyboard) && canOfferKeyboard(hasKeyboard),
      installKeyboardInDecky,
      blockedPopups: active.blockedPopups,
      blockedRequests: active.blockedRequests,
      videoButton, toolbarPosition, theme,
      steamKeyboardOpen,
      deckyLaunch: deckyLaunch?.wasOpened() === true,
      steamMenu: steamShortcut || deckyLaunch?.wasOpened() === true,
      fullscreen: window.isFullScreen(),
      downloadCount: transfers.filter((entry) => !entry.terminal).length,
      standardDownloadActive: !premiumAccess && transfers.some((entry) => !entry.terminal &&
        ['connecting', 'progressing', 'retrying', 'video-starting', 'drive-connecting'].includes(entry.state) &&
        !isKeyboardTransfer(entry)),
      driveState: manager.entry(active.driveDownload)?.state,
      downloads: panel === 'downloads' ? transfers : [],
      videoSearch: panel === 'videos' ? videoSearch : undefined,
      downloadFolder: manager.folder(),
      folderView: panel === 'download-folder'
        ? { ...folderView, shortcuts: [
          { key: 'defaultFolder', path: downloadFolder },
          { key: 'homeFolder', path: app.getPath('home') },
          { key: 'documentsFolder', path: app.getPath('documents') },
          { key: 'desktopFolder', path: app.getPath('desktop') },
        ] } : undefined,
    });
  }

  function resetText() {
    if (textTarget && keyboardVisible && !steamKeyboardOpen) {
      steamKeyboard?.cancelPending();
      refreshKeyboard();
    }
    textTarget = undefined;
    finishTypingPreview(null);
  }

  function focusInput(surface, restoreChrome = false) {
    inputSurface = surface;
    if (!window.isFocused()) return;
    const target = surface === 'page' ? active.view.webContents : chrome;
    if (!target || target.isDestroyed() || target.isCrashed()) return;
    target.focus();
    if (surface === 'chrome' && restoreChrome) chrome.send('restore-chrome-focus');
  }

  function rememberInputFocus() {
    restoreSurface ??= inputSurface;
    finishTypingPreview(null);
  }

  function restoreInputFocus() {
    if (!active || !restoreSurface || !window.isFocused() || keyboardVisible) return;
    const toPage = active.view.getVisible() && (fullscreenTab === active || restoreSurface === 'page');
    restoreSurface = undefined;
    focusInput(toPage ? 'page' : 'chrome', true);
  }

  function leavePageFullscreen() {
    if (!fullscreenTab) return;
    const page = fullscreenTab.view.webContents;
    fullscreenTab = undefined;
    if (page && !page.isDestroyed() && !page.isCrashed()) page.send('exit-page-fullscreen');
    resize();
  }

  // Search only the displayed tab. No search terms enter saved state or history.
  let finding;
  function stopFinding() {
    if (!finding) return;
    const page = finding.tab.view.webContents;
    finding = undefined;
    if (page && !page.isDestroyed() && !page.isCrashed()) page.stopFindInPage('clearSelection');
    if (!closing && chromeReady && !chrome.isDestroyed()) chrome.send('page-find', { close: true });
  }

  function openFind(keyboard) {
    const page = active.view.webContents;
    if (active.crashed || !webURL(page.getURL()) || (panel && panel !== 'settings')) return;
    leavePageFullscreen();
    if (panel === 'settings') {
      panel = null;
      active.showPage = true;
      showActive(false);
    }
    if (!active.view.getVisible()) return;
    resetText();
    finding ??= { tab: active };
    focusInput('chrome');
    chrome.send('page-find', { open: true, keyboard: keyboard && gaming, tab: active.id });
  }

  function findText(value) {
    if (!finding || finding.tab !== active || !active.view.getVisible() || value?.tab !== active.id ||
        typeof value.text !== 'string' || value.text.length > 512) return;
    const page = active.view.webContents;
    if (!value.text) {
      finding.request = undefined;
      page.stopFindInPage('clearSelection');
      return;
    }
    finding.request = page.findInPage(value.text, { forward: !value.reverse, findNext: !value.advance });
  }

  function showActive(focus = true) {
    dismissPageMenu(false);
    const visible = active.showPage && !panel && !active.crashed;
    if (finding && (!visible || finding.tab !== active)) stopFinding();
    if (panel) panelReturnTo ??= inputSurface;
    else panelReturnTo = undefined;
    if (!visible || fullscreenTab !== active) leavePageFullscreen();
    active.view.setVisible(visible);
    syncPageControls(active);
    resize();
    sendPointerLayout();
    if (visible && active.pendingURL) {
      const tab = active;
      const page = tab.view.webContents;
      const url = tab.pendingURL;
      tab.pendingURL = undefined;
      if (tab.restoredNavigation) {
        const navigation = tab.restoredNavigation;
        tab.restoredNavigation = undefined;
        tab.navigation = navigation;
        void page.navigationHistory.restore(navigation).catch(() => {
          if (tabs.includes(tab) && !page.isDestroyed() && tab.rememberedURL === url && !page.getURL()) {
            void page.loadURL(url).catch(() => {});
          }
        });
      } else void page.loadURL(url).catch(() => {});
    }
    saveTabsSoon();
    if (focus) focusInput(visible ? 'page' : 'chrome');
    update();
  }

  function dismissPanel() {
    const restoreChrome = panelReturnTo === 'chrome';
    panel = null;
    showActive(!restoreChrome);
    if (restoreChrome) focusInput('chrome', true);
  }

  function dismissPageMenu(restore = true) {
    if (!pageMenu) return;
    const { tab, surface } = pageMenu;
    pageMenu = undefined;
    menuView?.setVisible(false);
    clearTimeout(menuIdle);
    menuIdle = setTimeout(() => releaseMenuView(), 45_000);
    menuIdle.unref();
    if (restore && surface === 'chrome') focusInput('chrome');
    else if (restore && tab === active && tab.view.getVisible()) focusInput('page');
  }

  function releaseMenuView() {
    const view = menuView;
    clearTimeout(menuIdle);
    menuView = menuReady = undefined;
    if (!view) return;
    if (!closing) window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }

  function showPageMenu(tab, params) {
    if (tab !== active || !tab.view.getVisible() || !window.isFocused() || keyboardVisible) return;
    const page = tab.view.webContents;
    const link = webURL(params.linkURL);
    const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags;
    const history = page.navigationHistory;
    const sections = [
      link ? ['open-link', 'copy-link'] : [],
      [params.isEditable && canCut && 'cut', canCopy && 'copy', params.isEditable && canPaste && 'paste',
        canSelectAll && 'select-all'].filter(Boolean),
      [history.canGoBack() && 'back', history.canGoForward() && 'forward', 'reload', 'find'].filter(Boolean),
    ].filter((section) => section.length);
    void showFloatingMenu({ tab, surface: 'page', link, url: page.getURL(), sections },
      tab.view.getBounds(), params.x, params.y);
  }

  function showTabMenu(value) {
    if (!window.isFocused() || keyboardVisible || !value || !Number.isInteger(value.id) ||
        ![value.x, value.y].every(Number.isFinite)) return;
    const tab = tabs.find(({ id }) => id === value.id);
    const area = window.getContentBounds();
    if (!tab || value.x < 0 || value.y < 0 || value.x >= area.width || value.y >= area.height) return;
    const page = tab.view.webContents;
    const url = webURL(page?.isDestroyed() ? tab.rememberedURL : page?.getURL()) || tab.pendingURL || tab.rememberedURL;
    const sections = [
      ['tab-new', 'tab-duplicate', url && 'tab-reload'].filter(Boolean),
      [url && 'tab-copy-link', 'tab-close'].filter(Boolean),
    ];
    void showFloatingMenu({ tab, url, surface: 'chrome', sections },
      { x: 0, y: 0, width: area.width, height: area.height }, value.x, value.y);
  }

  async function showFloatingMenu(menu, area, anchorX, anchorY) {
    pageMenu = menu;
    clearTimeout(menuIdle);
    if (!menuView) {
      const view = new WebContentsView({
        webPreferences: { ...webPreferences, additionalArguments: ['--deck-chrome', '--deck-context-menu'] },
      });
      menuView = view;
      view.setVisible(false);
      view.setBorderRadius(8);
      window.contentView.addChildView(view);
      view.webContents.once('render-process-gone', () => {
        if (view !== menuView) return;
        dismissPageMenu();
        releaseMenuView();
      });
      menuReady = view.webContents.loadFile(path.join(__dirname, 'context-menu.html')).then(() => true, () => false);
    }
    if (!await menuReady) {
      if (pageMenu === menu) dismissPageMenu();
      return;
    }
    const { tab, surface, sections } = menu;
    if (closing || pageMenu !== menu || !window.isFocused() || !tabs.includes(tab) ||
        (surface === 'page' && (active !== tab || !tab.view.getVisible()))) return;
    const width = Math.min(270, area.width);
    const height = Math.min(area.height, 14 + sections.flat().length * 40 + (sections.length - 1) * 9);
    if (width <= 0 || height <= 0) {
      dismissPageMenu();
      return;
    }
    const x = area.x + Math.max(0, Math.min(area.width - width, Math.round(anchorX)));
    const y = area.y + Math.max(0, Math.min(area.height - height, Math.round(anchorY)));
    menuView.setBounds({ x, y, width, height });
    window.contentView.addChildView(menuView);
    menuView.webContents.send('show-context-menu', {
      sections, surface, language: uiLanguage, theme: preferences.read().theme,
    });
    menuView.setVisible(true);
    menuView.webContents.focus();
    broadcastInput(menuView.webContents);
  }

  function onPageMenuAction(event, command) {
    if (event.sender !== menuView?.webContents || !menuView.getVisible() || !pageMenu || !window.isFocused()) return;
    const { tab, link, url, sections, surface } = pageMenu;
    dismissPageMenu();
    const page = tab.view.webContents;
    if (!sections.flat().includes(command) || !tabs.includes(tab)) return;
    if (surface === 'chrome') {
      switch (command) {
        case 'tab-new': action('new-tab'); break;
        case 'tab-duplicate':
          createTab(null, true, false, {
            url, title: tab.rememberedTitle, showPage: !!url, navigation: tab.restoredNavigation || tab.navigation,
            scroll: tab.scroll,
          }, tab.privacy);
          break;
        case 'tab-reload':
          if (!page || page.isDestroyed()) break;
          if (tab.pendingURL || tab.crashed) navigate(tab, url);
          else page.reload();
          break;
        case 'tab-copy-link': clipboard.writeText(url); break;
        case 'tab-close': requestCloseTab(tab); break;
      }
      return;
    }
    if (tab !== active || page.isDestroyed() || page.getURL() !== url) return;
    switch (command) {
      case 'open-link': createTab(link); break;
      case 'copy-link': clipboard.writeText(link); break;
      case 'find': openFind(true); break;
      case 'cut': page.cut(); break;
      case 'copy': page.copy(); break;
      case 'paste': page.paste(); break;
      case 'select-all': page.selectAll(); break;
      default: action(command);
    }
  }

  async function capturePreview(tab) {
    const page = tab.view.webContents;
    const url = page.getURL();
    if (tab.capturing || !webURL(url) || !tab.view.getBounds().height) return;
    tab.capturing = true;
    try {
      const image = await page.capturePage(undefined, { stayHidden: true });
      if (!tabs.includes(tab) || image.isEmpty() || page.getURL() !== url) return;
      const thumbnail = image.resize({ width: 360, quality: 'good' });
      tab.preview = 'data:image/jpeg;base64,' + thumbnail.toJPEG(65).toString('base64');
      if (panel === 'tabs') update();
    } catch {} finally {
      tab.capturing = false;
    }
  }

  function activate(tab, { keepPanel = false } = {}) {
    if (!tab) return;
    if (active && active !== tab) {
      if (active.view.getVisible()) void capturePreview(active);
      resetText();
      active.view.setVisible(false);
      syncPageControls(active);
    }
    active = tab;
    if (!tab.privacy && !tab.driveOpener && !tab.popupOpener) lastNormalTab = tab;
    if (!keepPanel) panel = null;
    broadcastInput(tab.view.webContents);
    showActive();
  }

  function navigate(tab, url) {
    if (!url || closing || !tabs.includes(tab)) return;
    if (tab === active) resetText();
    tab.failure = '';
    tab.crashed = false;
    tab.preview = undefined;
    tab.pendingURL = undefined;
    tab.restoredNavigation = undefined;
    tab.restoreScroll = undefined;
    tab.scroll = undefined;
    tab.rememberedTitle = '';
    tab.rememberedURL = url;
    tab.showPage = true;
    tab.view.webContents.loadURL(url).catch(() => {});
    if (tab === active) showActive();
    else update();
  }

  function rememberHistory(tab, url) {
    if (tab.privacy || tab.driveOpener || tab.popupOpener || !url) return;
    const history = tab.view.webContents.navigationHistory;
    const index = history.getActiveIndex();
    if (index < 0) return;
    const start = Math.max(0, Math.min(index - Math.floor(historyLimit * 0.75), history.length() - historyLimit));
    const entries = [];
    for (let offset = start; offset < Math.min(history.length(), start + historyLimit); offset += 1) {
      entries.push(history.getEntryAtIndex(offset));
    }
    tab.navigation = normalizeHistory({ index: index - start, entries }, url);
  }

  let pendingPrivateClose;
  function requestCloseTab(tab) {
    if (!tab || !tabs.includes(tab)) return;
    if (tab.privacy && !tabs.some((other) => other !== tab && other.privacy === tab.privacy) &&
        tab.privacy.downloads.list().some((entry) => !entry.terminal && entry.state !== 'saving')) {
      pendingPrivateClose = tab.id;
      resetText();
      panel = 'private-close';
      showActive();
      chrome.send('focus-panel');
      return;
    }
    // Only explicit closes belong in the undo stack. Never retain a view or a private session.
    if (!tab.privacy && !tab.driveOpener && !tab.popupOpener && tab.rememberedURL?.length <= 8192) {
      const url = webURL(tab.rememberedURL);
      if (url) {
        recentlyClosed.push({
          url, title: tab.rememberedTitle?.slice(0, 256), showPage: true, position: tabs.indexOf(tab),
          navigation: normalizeHistory(tab.restoredNavigation || tab.navigation, url), scroll: tab.scroll,
        });
        if (recentlyClosed.length > 10) recentlyClosed.shift();
      }
    }
    closeTab(tab);
  }

  function closeTab(tab) {
    const index = tabs.indexOf(tab);
    if (index < 0) return;
    if (tab.driveDownload) {
      clearTimeout(tab.driveTimer);
      downloadsFor(tab).updateDrive(tab.view.webContents, 'cancelled');
    }
    if (pendingPrivateClose === tab.id) {
      pendingPrivateClose = undefined;
      if (panel === 'private-close') panel = null;
    }
    const wasActive = tab === active;
    if (wasActive) resetText();
    tabs.splice(index, 1);
    window.contentView.removeChildView(tab.view);
    if (wasActive) {
      active = undefined;
      if (tabs.includes(tab.popupOpener)) activate(tab.popupOpener, { keepPanel: true });
      else if (tabs.length) activate(tabs[Math.min(index, tabs.length - 1)], { keepPanel: true });
      else createTab(null, true, true);
    }
    const page = tab.view.webContents;
    if (page && !page.isDestroyed()) page.close();
    if (tab.privacy && !tabs.some((entry) => entry.privacy === tab.privacy)) {
      tab.privacy.downloads.close();
      adSessions.delete(tab.privacy.browser);
      tab.privacy.browser.webRequest.onBeforeRequest(null);
      void tab.privacy.browser.clearData().catch(() => {});
    }
    saveTabsSoon();
    update();
  }

  function savePreferences(next) {
    if (!preferences.save(next)) chrome.send('preferences-error');
    else applyPreferences();
  }

  function applyPreferences() {
    const { theme } = preferences.read();
    if (nativeTheme.themeSource !== theme) {
      nativeTheme.themeSource = theme;
      window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#fafafa');
    }
    if (active) syncPageControls(active);
    resize();
    update();
  }

  function setQuickSetting(key, value) {
    if (preferences.setSetting(key, value)) applyPreferences();
    else chrome.send('preferences-error');
  }

  function toggleBookmark() {
    if (active.privacy) return;
    const page = active.view.webContents;
    const url = webURL(page.getURL());
    if (!url) return;
    const state = preferences.read();
    const bookmarks = state.bookmarks.some((item) => item.url === url)
      ? state.bookmarks.filter((item) => item.url !== url)
      : [...state.bookmarks, { url, title: page.getTitle() || url }];
    savePreferences({ ...state, bookmarks });
  }

  function openDownloads() {
    resetText();
    panel = 'downloads';
    showActive();
    chrome.send('focus-panel');
  }

  function syncPageControls(tab) {
    const page = tab.view.webContents;
    if (!page || page.isDestroyed() || page.isCrashed()) return;
    const url = page.getURL();
    const visible = tab === active && tab.view.getVisible();
    const settings = preferences.read();
    const adsEnabled = !!premiumAccess && !tab.driveOpener;
    page.send('ad-cosmetic-access', adsEnabled);
    page.send('youtube-ad-filter', adsEnabled);
    page.send('youtube-ad-skip', visible && adsEnabled);
    page.send('video-button-settings', {
      enabled: visible && settings.videoButton,
      youtube: youtubeVideoURL(url),
      language: uiLanguage,
    });
  }

  async function downloadVideo(page) {
    const tab = active;
    const url = page.getURL();
    if (!webURL(url)) return;
    const youtubeURL = youtubeVideoURL(url);
    if (youtubeURL) {
      openDownloads();
      downloadsFor(tab).startVideo(youtubeURL, page.getTitle());
      return;
    }
    resetText();
    panel = 'videos';
    const search = { tab: tab.id, url, pending: true, sources: [] };
    videoSearch = search;
    showActive();
    const sources = await findVideoSources(page).catch(() => []);
    if (closing || panel !== 'videos' || videoSearch !== search || active !== tab || page.getURL() !== url) return;
    search.sources = sources;
    search.pending = false;
    const playing = sources.filter((source) => source.playing);
    const preferred = sources.filter((source) => source.preferred);
    const direct = playing.length === 1 ? playing[0] : sources.length === 1 ? sources[0]
      : playing.length === 0 && preferred.length === 1 ? preferred[0] : null;
    if (direct) {
      openDownloads();
      if (direct.kind === 'youtube') downloadsFor(tab).startVideo(direct.url, direct.name);
      else startDownload(page, direct.url);
    } else {
      update();
      chrome.send('focus-panel');
    }
  }

  function useDownloadFolder(directory) {
    try {
      if (!fs.statSync(directory).isDirectory()) return false;
      fs.accessSync(directory, fs.constants.W_OK | fs.constants.X_OK);
      if (!downloadsFor().setFolder(directory)) return false;
      openDownloads();
      return true;
    } catch {
      return false;
    }
  }

  async function systemFolder() {
    try {
      const selected = await dialog.showOpenDialog(window, {
        defaultPath: folderView?.path || downloadsFor().folder(),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (closing || selected.canceled) return;
      if (!useDownloadFolder(selected.filePaths[0])) chrome.send('preferences-error');
    } catch {
      if (!closing) browseFolder(downloadsFor().folder());
    }
  }

  function browseFolder(directory) {
    try {
      const entries = fs.readdirSync(directory, { withFileTypes: true }).filter((entry) => {
        if (entry.name.startsWith('.')) return false;
        if (entry.isDirectory()) return true;
        if (!entry.isSymbolicLink()) return false;
        try { return fs.statSync(path.join(directory, entry.name)).isDirectory(); } catch { return false; }
      })
        .map((entry) => ({ name: entry.name, path: path.join(directory, entry.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      folderView = { path: directory, parent: path.dirname(directory), entries };
    } catch {
      folderView = { path: directory, parent: path.dirname(directory), entries: [], inaccessible: true };
    }
    panel = 'download-folder';
    showActive();
    chrome.send('focus-panel');
  }

  function startDownload(page, value, pasted = false) {
    const url = typeof value === 'string' ? webURL(value.trim()) : null;
    if (!url) {
      chrome.send('address-error');
      return;
    }
    const drive = isDriveDownload(url) ? url : pasted && driveShareDownload(url);
    const youtube = pasted && youtubeVideoURL(url);
    if (drive) createTab(drive, true, false, null, active.privacy, {
      opener: active, title: page.getURL() === url && driveShareDownload(url) ? page.getTitle() : '',
    });
    else if (youtube) downloadsFor().startVideo(youtube);
    else downloadsFor().start(page, url);
  }

  function canOfferKeyboard(installed = fs.existsSync(keyboardPlugin)) {
    const { keyboardArchive } = preferences.read();
    return !installed && (canInstallKeyboardInDecky() || !keyboardArchive || !fs.existsSync(keyboardArchive));
  }

  function canInstallKeyboardInDecky() {
    return Boolean(steamKeyboard && (steamShortcut || deckyLaunch?.wasOpened()));
  }

  async function downloadMasterKeyboard() {
    if (keyboardDownloadPending || active.privacy || !canOfferKeyboard()) return;
    if (canInstallKeyboardInDecky()) {
      if (!steamKeyboard.requestMasterKeyboardInstall()) chrome.send('browser-notice', 'keyboard-install-error');
      return;
    }
    if (downloads.list().some((entry) => isKeyboardTransfer(entry) && !entry.terminal)) return;
    keyboardDownloadPending = true;
    update();
    let failed = false;
    try {
      const response = await fetch(keyboardReleaseAPI, {
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Master Browser' },
      });
      if (!response.ok) throw new Error('Release unavailable');
      const release = await response.json();
      const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
      if (!version || release.draft || release.prerelease) throw new Error('Invalid release');
      const filename = 'Master-Keyboard-' + version + '.zip';
      const url = keyboardReleaseRoot + release.tag_name + '/' + filename;
      if (!release.assets?.some((asset) => asset.name === filename && asset.browser_download_url === url)) {
        throw new Error('Release has no stable ZIP');
      }
      if (!closing && !active.privacy && canOfferKeyboard()) {
        downloads.start(active.view.webContents, url, { companion: 'master-keyboard' });
        openDownloads();
      }
    } catch {
      failed = true;
    } finally {
      keyboardDownloadPending = false;
      update();
      if (failed && !closing) chrome.send('browser-notice', 'keyboard-download-error');
    }
  }

  async function managePremium(action, code) {
    if (purchasePending || readPremiumAccess() === 'paid' || !canInstallKeyboardInDecky() || !fs.existsSync(keyboardPlugin) ||
        active.privacy || panel !== 'premium') return;
    if (action === 'activate' && (typeof code !== 'string' || !/^[a-z0-9 -]{1,60}$/i.test(code.trim()))) {
      chrome.send('browser-notice', 'premium-invalid-key');
      return;
    }
    purchasePending = true;
    update();
    let notice;
    try {
      const result = await steamKeyboard.requestPremium(action, action === 'activate' ? code.trim() : undefined);
      if (closing) return;
      if (!result?.ok) {
        notice = action === 'activate' ? 'premium-activate-error' : 'premium-store-error';
        return;
      }
      if (action === 'checkout') {
        const url = new URL(result.url);
        if (url.origin !== premiumStore || url.pathname !== '/checkout/device' || url.username || url.password ||
            !/^[a-f0-9]{32}$/.test(url.searchParams.get('id') || '')) throw new Error('Invalid checkout URL');
        createTab(url.href, true, false, null, null);
      } else {
        refreshPremiumAccess();
        if (premiumAccess && panel === 'premium') openDownloads();
      }
    } catch {
      notice = 'premium-store-error';
    } finally {
      purchasePending = false;
      if (!closing) {
        update();
        if (notice) chrome.send('browser-notice', notice);
      }
    }
  }

  async function clearSite(tab, expectedOrigin) {
    const page = tab.view.webContents;
    const url = webURL(page.getURL());
    if (clearingSite || !url || new URL(url).origin !== expectedOrigin) return;
    clearingSite = true;
    if (!tab.privacy) recentlyClosed.length = 0;
    update();
    let result = 'site-data-cleared';
    try {
      await page.session.clearData({
        origins: [expectedOrigin],
        dataTypes: ['cookies', 'cache', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers', 'webSQL'],
        originMatchingMode: 'origin-in-all-contexts',
      });
      if (!page.isDestroyed() && webURL(page.getURL()) && new URL(page.getURL()).origin === expectedOrigin) {
        page.reload();
      }
    } catch {
      result = 'site-data-error';
    } finally {
      clearingSite = false;
      update();
      if (!closing) chrome.send('browser-notice', result);
    }
  }

  function action(name, value) {
    if (name !== 'ui-language') dismissPageMenu();
    const page = active.view.webContents;
    const history = page.navigationHistory;
    switch (name) {
      case 'open': {
        const url = typeof value === 'string' ? resolveAddress(value, preferences.read().engine) : null;
        if (url) {
          panel = null;
          if (active.driveOpener) {
            const transfer = active;
            createTab(url, true, false, null, transfer.privacy);
            closeTab(transfer);
          } else navigate(active, url);
        } else if (typeof value === 'string' && value.trim()) chrome.send('address-error');
        break;
      }
      case 'find': openFind(value === 'touch'); break;
      case 'find-text': findText(value); break;
      case 'find-close':
        if (finding) {
          stopFinding();
          if (value !== 'address') focusInput('page');
        }
        break;
      case 'address':
        stopFinding();
        leavePageFullscreen();
        if (panel) {
          panel = null;
          showActive(false);
        }
        focusInput('chrome');
        chrome.send('focus-address', value === true);
        break;
      case 'page':
        if (panel === 'download-folder' || panel === 'videos') {
          action('download-back');
          break;
        }
        if (panel) dismissPanel();
        else if (active.crashed) action('reload');
        else {
          if (webURL(page.getURL()) || active.pendingURL || page.isLoading()) active.showPage = true;
          showActive();
        }
        break;
      case 'panel':
        if (['tabs', 'bookmarks', 'settings', 'downloads', 'premium'].includes(value)) {
          if (value === 'tabs' && panel !== 'tabs') {
            void capturePreview(active);
            for (const tab of tabs) if (tab !== active && !tab.preview) void capturePreview(tab);
          }
          resetText();
          if (panel === value) dismissPanel();
          else {
            panel = value;
            showActive();
            chrome.send('focus-panel');
          }
        }
        break;
      case 'tabs': action('panel', 'tabs'); break;
      case 'tab-menu': showTabMenu(value); break;
      case 'download-url': startDownload(page, value, true); break;
      case 'download-master-keyboard': void downloadMasterKeyboard(); break;
      case 'premium-checkout': void managePremium('checkout'); break;
      case 'premium-activate': void managePremium('activate', value); break;
      case 'premium-trial': void managePremium('trial'); break;
      case 'premium-recover':
        if (panel === 'premium') createTab(premiumStore + '/recover', true, false, null, null);
        break;
      case 'plasma-page':
        if (panel === 'premium' || panel === 'settings') createTab(plasmaPage, true, false, null, null);
        break;
      case 'clear-site': void clearSite(active, value); break;
      case 'new-private-tab':
        createTab(null, true, false, null, active.privacy || createPrivateSession());
        chrome.send('focus-chrome-control', 'new-tab');
        break;
      case 'new-regular-tab':
        createTab(null, true, false, null, null);
        chrome.send('focus-chrome-control', 'new-tab');
        break;
      case 'download-paste': {
        const url = webURL(clipboard.readText().trim());
        if (url) startDownload(page, url, true);
        else chrome.send('address-error');
        break;
      }
      case 'find-videos': void downloadVideo(page); break;
      case 'download-current': {
        const url = webURL(page.getURL()) || active.pendingURL;
        if (url && (isDriveDownload(url) || driveShareDownload(url))) startDownload(page, url, true);
        break;
      }
      case 'download-video':
        if (panel === 'videos' && videoSearch?.tab === active.id && videoSearch.url === page.getURL() &&
            videoSearch.sources.some(({ url }) => url === value)) {
          const source = videoSearch.sources.find(({ url }) => url === value);
          openDownloads();
          if (source.kind === 'youtube') downloadsFor().startVideo(source.url, source.name);
          else startDownload(page, source.url);
        }
        break;
      case 'download-retry': {
        const entry = downloadsFor().entry(value);
        if (entry?.terminal && entry.state !== 'completed' && entry.url) {
          if (isKeyboardTransfer(entry)) void downloadMasterKeyboard();
          else if (entry.kind === 'youtube') downloadsFor().startVideo(entry.url, entry.name);
          else if (entry.kind === 'drive') {
            const retry = webURL(entry.driveURL);
            if (isDriveDownload(retry)) {
              createTab(retry, true, false, null, active.privacy, { opener: active, retryId: entry.id, title: entry.name });
            } else if (retry) {
              const source = tabs.find((tab) => tab.privacy === active.privacy && tab.view.webContents.getURL() === retry);
              if (source) activate(source);
              else createTab(retry);
              chrome.send('browser-notice', 'drive-try-again');
            }
          } else if (isDriveDownload(entry.url)) startDownload(page, driveRetryAddress(entry.url));
          else startDownload(page, entry.url);
        }
        break;
      }
      case 'download-confirm': {
        const transfer = tabs.find((tab) => tab.privacy === active.privacy && tab.driveDownload === value);
        if (transfer && downloadsFor().entry(value)?.state === 'drive-confirm') activate(transfer);
        break;
      }
      case 'download-reveal': {
        const entry = downloadsFor().entry(value);
        if (entry?.state === 'completed' && fs.existsSync(entry.file)) shell.showItemInFolder(entry.file);
        break;
      }
      case 'download-remove':
        if (downloadsFor().remove(value) === false) chrome.send('preferences-error');
        break;
      case 'download-delete':
        if (panel === 'downloads') chrome.send('browser-notice', downloadsFor().deleteFile(value));
        break;
      case 'download-delete-all':
        if (panel === 'downloads' && active.id === value?.tab) {
          chrome.send('browser-notice', downloadsFor().deleteAll(value.entries));
        }
        break;
      case 'download-pause': case 'download-resume': case 'download-cancel':
        {
          const transfer = name === 'download-cancel' && tabs.find((tab) =>
            tab.privacy === active.privacy && tab.driveDownload === value);
          if (transfer && downloadsFor(transfer).updateDrive(transfer.view.webContents, 'cancelled')) finishDriveTab(transfer);
          else downloadsFor().command(name.slice('download-'.length), value);
        }
        break;
      case 'download-folder':
        resetText();
        if (gaming) browseFolder(downloadsFor().folder());
        else void systemFolder();
        break;
      case 'system-folder': void systemFolder(); break;
      case 'folder-browse':
        if (panel === 'download-folder' && typeof value === 'string') {
          const input = value.trim();
          const home = app.getPath('home');
          const directory = input === '~' ? home
            : input.startsWith('~/') ? path.resolve(home, input.slice(2))
            : path.resolve(folderView.path, input || '.');
          browseFolder(directory);
        }
        break;
      case 'folder-select':
        if (panel === 'download-folder' && !folderView.inaccessible && !useDownloadFolder(folderView.path)) {
          chrome.send('preferences-error');
        }
        break;
      case 'ui-language':
        uiLanguage = value === 'vi' ? 'vi' : 'en';
        syncPageControls(active);
        break;
      case 'toolbar-position':
        if (value === 'top' || value === 'bottom') setQuickSetting('toolbarPosition', value);
        break;
      case 'theme':
        if (value === 'light' || value === 'dark') setQuickSetting('theme', value);
        break;
      case 'video-button':
        if (preferences.refreshSettings()) applyPreferences();
        setQuickSetting('videoButton', !preferences.read().videoButton);
        break;
      case 'return-to-steam':
        rememberInputFocus();
        deckyLaunch?.returnToSteam();
        break;
      case 'steam-menu':
        if ((steamShortcut || deckyLaunch?.wasOpened()) && steamKeyboard?.requestSteamMenu()) {
          rememberInputFocus();
          deckyLaunch?.yieldToSteam();
        }
        break;
      case 'quit-browser':
        window.close();
        break;
      case 'download-back':
        if (panel === 'download-folder' || panel === 'videos') {
          panel = 'downloads';
          showActive();
          chrome.send('focus-panel');
        }
        break;
      case 'bookmarks': action('panel', 'bookmarks'); break;
      case 'previous-tab':
      case 'next-tab': {
        const i = tabs.indexOf(active);
        const direction = name === 'previous-tab' ? -1 : 1;
        if (tabs.length > 1) activate(tabs[(i + direction + tabs.length) % tabs.length]);
        break;
      }
      case 'new-tab':
        createTab();
        if (value === 'address') chrome.send('focus-address', false);
        else chrome.send('focus-chrome-control', 'new-tab');
        break;
      case 'toolbar':
        leavePageFullscreen();
        if (panel) dismissPanel();
        focusInput('chrome');
        chrome.send('focus-chrome-control', steamShortcut ? 'steam-menu' : deckyLaunch?.wasOpened() ? 'return-to-steam' : 'new-tab');
        break;
      case 'switch-tab': activate(tabs.find((tab) => tab.id === value)); break;
      case 'reopen-tab':
        if (!active.privacy && recentlyClosed.length) createTab(null, true, false, recentlyClosed.pop(), null);
        break;
      case 'close-tab': requestCloseTab(value === undefined ? active : tabs.find((tab) => tab.id === value)); break;
      case 'confirm-private-close': {
        if (panel !== 'private-close') break;
        const target = tabs.find((tab) => tab.id === pendingPrivateClose);
        dismissPanel();
        if (target?.privacy) closeTab(target);
        break;
      }
      case 'bookmark': toggleBookmark(); break;
      case 'remove-bookmark': {
        const state = preferences.read();
        savePreferences({ ...state, bookmarks: state.bookmarks.filter((item) => item.url !== value) });
        break;
      }
      case 'engine':
        if (typeof value === 'string' && Object.hasOwn(searchEngines, value)) {
          setQuickSetting('engine', value);
        }
        break;
      case 'back':
      case 'forward':
        if (name === 'back' ? history.canGoBack() : history.canGoForward()) {
          panel = null;
          active.showPage = true;
          showActive();
          if (name === 'back') history.goBack();
          else history.goForward();
        }
        break;
      case 'reload':
        if (active.crashed && active.rememberedURL) {
          active.crashed = false;
          active.failure = '';
          active.showPage = true;
          panel = null;
          if (webURL(page.getURL())) page.reload();
          else navigate(active, active.rememberedURL);
          showActive();
        } else if (page.isLoading()) page.stop();
        else if (webURL(page.getURL()) || active.failure) page.reload();
        break;
      case 'home':
        resetText();
        panel = null;
        active.showPage = false;
        showActive();
        break;
      case 'page-zoom': {
        const zoom = pageZoom(page);
        if (!zoom) break;
        const percent = value === 'reset' ? 100 : value === 'out' ? zoom.smaller : value === 'in' ? zoom.larger : undefined;
        if (percent && percent !== zoom.percent) {
          // Chromium scopes zoom to the site's browsing session. Keep the toolbar at its native size.
          page.setZoomFactor(percent / 100);
          if (panel === 'settings') update();
        }
        break;
      }
      case 'fullscreen':
        if (fullscreenTab) leavePageFullscreen();
        else window.setFullScreen(!window.isFullScreen());
        break;
    }
  }

  function onShortcut(event, input) {
    if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return;
    const key = input.key.toLowerCase();
    if (key === 'escape' && pageMenu) {
      event.preventDefault();
      dismissPageMenu();
      return;
    }
    let command, value;
    const modifier = (input.control || input.meta) && !input.alt;
    if ((modifier && key === 'f' && !input.shift) || key === 'f3' || (modifier && key === 'g')) {
      if (active.view.getVisible() || panel === 'settings') {
        event.preventDefault();
        if (key === 'f' || !finding) openFind(false);
        else chrome.send('page-find', { advance: true, reverse: input.shift });
      }
      return;
    }
    if (key === 'escape' && finding) {
      event.preventDefault();
      action('find-close');
      return;
    }
    if (key === 'f6' || (input.control && key === 'l')) command = 'address';
    // Downloads handles Escape locally so it can dismiss its confirmation first.
    if (key === 'escape' && panel && panel !== 'downloads') command = 'page';
    if (key === 'escape' && fullscreenTab) command = 'fullscreen';
    if (input.control && key === 'tab') command = input.shift ? 'previous-tab' : 'next-tab';
    if ((input.control || input.meta) && !input.alt) {
      if (key === 't') {
        command = input.shift ? 'reopen-tab' : 'new-tab';
        value = 'address';
      } else if (key === '+' || key === '=' || key === '-' || (!input.shift && key === '0')) {
        command = 'page-zoom';
        value = key === '0' ? 'reset' : key === '-' ? 'out' : 'in';
      } else if (!input.shift && /^[1-9]$/.test(key)) {
        command = 'switch-tab';
        value = tabs[key === '9' ? tabs.length - 1 : Number(key) - 1]?.id;
      }
    }
    if (input.control && key === 'w') command = 'close-tab';
    if (input.control && key === 'j') {
      event.preventDefault();
      action('panel', 'downloads');
      return;
    }
    if ((input.control || input.meta) && input.shift && !input.alt && key === 'b') {
      event.preventDefault();
      chrome.send('toggle-bookmark-bar');
      return;
    }
    if (input.control && key === 'd') command = 'bookmark';
    if (input.control && input.shift && key === 'n') command = 'new-private-tab';
    if (key === 'f11') command = 'fullscreen';
    if (key === 'f4' && input.alt && deckyLaunch?.wasOpened()) command = 'return-to-steam';
    if (key === 'f5' || (input.control && key === 'r')) command = 'reload';
    if (input.alt && key === 'arrowleft') command = 'back';
    if (input.alt && key === 'arrowright') command = 'forward';
    if (input.alt && key === 'home') command = 'home';
    if (command) {
      event.preventDefault();
      action(command, value);
    }
  }

  function onAction(event, name, value) {
    const { sender, senderFrame } = event;
    const fromChrome = sender === chrome;
    if (name === 'focus-toolbar-input') {
      if (fromChrome && senderFrame === chrome.mainFrame && window.isFocused() &&
          !fullscreenTab && !chrome.isFocused()) focusInput('chrome');
      return;
    }
    if (fromChrome && name === 'download-network') {
      if (value === 'online' || value === 'offline') downloadNetwork(value === 'online');
      return;
    }
    if (fromChrome && value !== true) {
      action(name, value);
    } else if (senderFrame === sender.mainFrame && window.isFocused() && sender.isFocused() && !keyboardVisible &&
        (fromChrome || sender === active?.view.webContents && active.view.getVisible()) &&
        controllerShortcuts.some(([, command]) => command === name)) {
      action(name, value === true);
    }
  }

  function onPointer(event, type, x, y, delta) {
    const sender = event.sender;
    const view = active?.view;
    const fromChrome = sender === chrome;
    if ((!fromChrome && (sender !== view?.webContents || !view.getVisible())) ||
        keyboardVisible || !sender.isFocused() || !window.isFocused()) return;
    const bounds = fromChrome ? window.getContentBounds() : view.getBounds();
    if (![x, y].every(Number.isInteger) || x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return;
    if (fromChrome && view?.getVisible()) {
      const page = view.getBounds();
      if (y >= page.y && y < page.y + page.height) return;
    }
    if (type === 'right-click' && pageMenu) {
      dismissPageMenu();
      return;
    }
    if (type === 'move') sender.sendInputEvent({ type: 'mouseMove', x, y });
    if (type === 'click' || type === 'right-click') {
      const button = type === 'click' ? 'left' : 'right';
      sender.sendInputEvent({ type: 'mouseDown', x, y, button, clickCount: 1 });
      sender.sendInputEvent({ type: 'mouseUp', x, y, button, clickCount: 1 });
    }
    if (type === 'scroll' && Number.isFinite(delta)) {
      sender.sendInputEvent({ type: 'mouseWheel', x, y, deltaY: Math.max(-120, Math.min(120, delta)) });
    }
  }

  function handOffPointer(event, x, edge) {
    const view = active?.view;
    const fromChrome = event.sender === chrome;
    if (!view?.getVisible() || fullscreenTab || keyboardVisible || pageMenu || !window.isFocused() ||
        !event.sender.isFocused() || (!fromChrome && event.sender !== view.webContents)) return;
    const bounds = view.getBounds();
    const { height } = window.getContentBounds();
    const top = bounds.y > 0;
    const actualEdge = top ? 'top' : bounds.height < height ? 'bottom' : null;
    if (edge !== actualEdge || !['top', 'bottom'].includes(edge) || !Number.isInteger(x) ||
        x < 0 || x >= bounds.width || bounds.height < 2) return;
    const target = fromChrome ? view.webContents : chrome;
    const y = fromChrome ? (top ? 1 : bounds.height - 2) : (top ? bounds.y - 1 : bounds.height);
    focusInput(fromChrome ? 'page' : 'chrome');
    target.send('pointer-entry', x, y);
  }

  function onTextBlur(event) {
    if (textTarget?.contents === event.sender && textTarget.frame === event.senderFrame) resetText();
  }

  function onTextFocus(event, rect, multiline, screenOrigin) {
    if (!steamKeyboard || !active || !window.isFocused() || (keyboardVisible && !steamKeyboardOpen)) return;
    const { sender: contents, senderFrame: frame } = event;
    const fromChrome = contents === chrome;
    if (!frame || !contents.isFocused()) return;
    if (fromChrome ? frame !== chrome.mainFrame :
      contents !== active.view.webContents || !active.view.getVisible() || frame !== contents.focusedFrame) return;
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return;
    if (steamKeyboardOpen) {
      textTarget = { contents, frame };
      frame.send('scroll-text-into-view');
      return;
    }
    const bounds = window.getContentBounds();
    const area = fromChrome ? { x: 0, y: 0, width: bounds.width, height: bounds.height } : active.view.getBounds();
    const areaX = bounds.x + area.x;
    const areaY = bounds.y + area.y;
    let [x, y, width, height] = rect;
    if (x < 0 || y < 0 || width <= 0 || height <= 0) return;
    if (frame === contents.mainFrame) {
      x += areaX;
      y += areaY;
    } else if (Array.isArray(screenOrigin) && screenOrigin.length === 2 && screenOrigin.every(Number.isFinite)) {
      // Trusted pointer coordinates locate the field even when its frame has a different origin.
      x += screenOrigin[0];
      y += screenOrigin[1];
    } else {
      // A focused embedded field reached by keys may have no screen coordinates.
      x = areaX + area.width / 2;
      y = areaY + area.height / 2;
      width = height = 1;
    }
    const left = Math.max(areaX, x);
    const top = Math.max(areaY, y);
    const right = Math.min(areaX + area.width, x + width);
    const bottom = Math.min(areaY + area.height, y + height);
    if (right <= left || bottom <= top) return;
    if (steamKeyboard.request([
      Math.round(left), Math.round(top), Math.max(1, Math.round(right - left)), Math.max(1, Math.round(bottom - top)),
    ], multiline === true)) {
      textTarget = { contents, frame };
      refreshKeyboard();
    }
  }

  function typingPreviewTarget() {
    if (closing || !steamKeyboardOpen || steamKeyboard?.state() !== 'open' ||
        !active || active.privacy || !window.isVisible() || !window.isFocused()) return null;
    try {
      const fromChrome = inputSurface === 'chrome';
      if (!fromChrome && !active.view.getVisible()) return null;
      const contents = fromChrome ? chrome : active.view.webContents;
      if (contents.isDestroyed() || contents.isCrashed() || !contents.isFocused()) return null;
      const frame = fromChrome ? chrome.mainFrame : contents.focusedFrame;
      if (!frame || frame.isDestroyed()) return null;
      const url = frame.url;
      if (!fromChrome) {
        const page = webURL(contents.getURL());
        const target = webURL(url);
        if (!page || !target || new URL(page).origin !== new URL(target).origin) return null;
      }
      return { tab: active, contents, frame, url };
    } catch {
      return null;
    }
  }

  function finishTypingPreview(value) {
    if (!typingPreviewRequest) return;
    const request = typingPreviewRequest;
    typingPreviewRequest = undefined;
    clearTimeout(request.timer);
    request.resolve(value);
  }

  function readTypingPreview() {
    const target = typingPreviewTarget();
    if (!target || typingPreviewRequest) return null;
    return new Promise((resolve) => {
      const id = randomUUID();
      const timer = setTimeout(() => finishTypingPreview(null), 180);
      typingPreviewRequest = { ...target, id, timer, resolve };
      try {
        target.frame.send('read-typing-preview', id);
      } catch {
        finishTypingPreview(null);
      }
    });
  }

  function onTypingPreview(event, id, value) {
    const request = typingPreviewRequest;
    if (!request || id !== request.id || event.sender !== request.contents || event.senderFrame !== request.frame) return;
    const target = typingPreviewTarget();
    if (!target || target.tab !== request.tab || target.contents !== request.contents ||
        target.frame !== request.frame || target.url !== request.url ||
        typeof value?.text !== 'string' || value.text.length > 400 ||
        ![value.anchor, value.caret].every((offset) => Number.isInteger(offset) && offset >= 0 && offset <= value.text.length)) {
      finishTypingPreview(null);
      return;
    }
    finishTypingPreview({ text: value.text, anchor: value.anchor, caret: value.caret });
  }

  function createTab(url = null, foreground = true, keepPanel = false, restored = null, privacy = active?.privacy, drive, popup) {
    const popupOptions = popup?.options || drive?.options;
    const view = new WebContentsView({
      ...popupOptions,
      webPreferences: {
        ...popupOptions?.webPreferences,
        ...webPreferences,
        // This only runs our isolated, sandboxed preload in frames so it can report a user-focused field.
        nodeIntegrationInSubFrames: !!steamKeyboard,
        session: privacy?.browser || browsing,
      },
    });
    const tab = {
      id: ++nextId, view, privacy, showPage: !!(drive || popup || restored?.showPage), failure: '', blockedPopups: 0,
      blockedRequests: 0,
      driveOpener: drive?.opener,
      popupOpener: popup?.opener,
      pendingURL: restored?.url, rememberedURL: restored?.url, rememberedTitle: restored?.title,
      restoredNavigation: restored?.navigation, restoreScroll: restored?.scroll, scroll: restored?.scroll,
    };
    const page = view.webContents;
    const contentsId = page.id;
    pageTabs.set(contentsId, tab);
    page.once('destroyed', () => pageTabs.delete(contentsId));
    if (!drive) hevc.track(page);
    tabs.splice(restored?.position ?? tabs.length, 0, tab);
    view.setVisible(false);
    view.setBackgroundColor('#ffffff');
    window.contentView.addChildView(view);
    page.on('focus', () => {
      if (tab !== active || restoreSurface) return;
      inputSurface = 'page';
      if (!closing && chromeReady) chrome.send('page-focused');
    });
    page.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' && pageMenu?.tab === tab) dismissPageMenu(false);
    });
    page.on('found-in-page', (_event, result) => {
      if (finding?.tab !== tab || tab !== active || finding.request !== result.requestId || !result.finalUpdate) return;
      chrome.send('page-find', { tab: tab.id, matches: result.matches, position: result.activeMatchOrdinal });
    });
    page.on('context-menu', (_event, params) => { void showPageMenu(tab, params); });
    page.on('did-start-navigation', () => {
      if (pageMenu?.tab === tab) dismissPageMenu();
    });
    const manager = drive && downloadsFor(tab);
    const source = drive && (webURL(drive.opener.view.webContents.getURL()) || drive.opener.pendingURL);
    const popupTarget = drive?.target;
    const popupFile = isDriveDownload(popupTarget) && new URL(popupTarget).searchParams.has('id');
    let retryAddress = drive && driveRetryAddress(url || (popupFile ? popupTarget : null), source);
    let driveNavigation = 0;

    function driveFailed(state) {
      if (!drive || closing || !tabs.includes(tab)) return;
      if (manager.updateDrive(page, state)) finishDriveTab(tab);
    }

    function driveConnecting() {
      if (!drive || !manager.updateDrive(page, 'drive-connecting')) return;
      clearTimeout(tab.driveTimer);
      tab.driveTimer = setTimeout(() => driveFailed('drive-timeout'), driveConnectionTimeout);
      tab.driveTimer.unref();
      driveNavigation += 1;
    }

    async function inspectDrivePage() {
      const url = page.getURL();
      if (!drive || !isDriveDownload(url) || manager.entry(tab.driveDownload)?.state !== 'drive-connecting') return;
      const navigation = driveNavigation;
      // Only read the destination of Google's confirmation control. Google handles consent in its own page.
      const confirmation = await page.executeJavaScript(`(() => {
        for (const form of document.forms) {
          if (form.querySelector('[name=confirm], #uc-download-link')) return form.action;
        }
        return document.querySelector('a#uc-download-link')?.href || '';
      })()`).catch(() => '');
      if (closing || page.isDestroyed() || driveNavigation !== navigation || page.getURL() !== url ||
          manager.entry(tab.driveDownload)?.state !== 'drive-connecting') return;
      if (isDriveDownload(confirmation)) {
        clearTimeout(tab.driveTimer);
        manager.updateDrive(page, 'drive-confirm');
      } else driveFailed('drive-no-file');
    }

    if (drive) {
      const title = drive.title || (!url && source && driveShareDownload(source) ? drive.opener.view.webContents.getTitle() : '');
      tab.driveDownload = manager.beginDrive(page, retryAddress, title, drive.retryId);
      driveConnecting();
    }
    page.on('before-input-event', (event, input) => {
      if (tab === active) onShortcut(event, input);
    });
    page.on('enter-html-full-screen', () => {
      if (tab !== active || !view.getVisible()) return;
      stopFinding();
      fullscreenTab = tab;
      if (!keyboardVisible) focusInput('page');
      resize();
      update();
    });
    page.on('leave-html-full-screen', () => {
      if (fullscreenTab === tab) {
        fullscreenTab = undefined;
        if (tab === active && view.getVisible() && !keyboardVisible) focusInput('page');
      }
      if (tab === active) {
        resize();
        update();
      }
    });
    page.on('dom-ready', () => {
      broadcastInput(page);
      if (tab === active) sendPointerLayout();
      syncPageControls(tab);
    });
    if (popup) page.once('destroyed', () => setImmediate(() => {
      if (!closing) closeTab(tab);
    }));
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      page.on(event, (navigation, url) => {
        const target = navigation.url ?? url;
        const guard = tab.popupGuard;
        if (guard && navigation.isMainFrame !== false && !tab.lastActivation && hasPremium() &&
            isAdvertisingPopup(target, guard.source)) {
          navigation.preventDefault();
          recordBlockedPopup(guard.opener);
          setImmediate(() => { if (tabs.includes(tab)) closeTab(tab); });
          return;
        }
        if (drive && navigation.isMainFrame !== false) {
          if (target !== 'about:blank' && !isDriveDownload(target)) {
            navigation.preventDefault();
            const blocked = webURL(target);
            driveFailed(blocked && new URL(blocked).hostname === 'accounts.google.com' ? 'drive-access' : 'drive-no-file');
          } else if (!isDriveDownload(retryAddress) && isDriveDownload(target) && new URL(target).searchParams.has('id')) {
            retryAddress = driveRetryAddress(target, source);
            manager.updateDrive(page, undefined, retryAddress);
          }
        } else if (!webURL(target) && !(popup && target === 'about:blank' && !tab.rememberedURL)) {
          navigation.preventDefault();
        }
      });
    }
    page.setWindowOpenHandler(({ url }) => {
      const opener = webURL(page.getURL());
      const site = opener && new URL(opener);
      const age = Date.now() - (tab.lastGesture || 0);
      const driveDownload = !drive && site?.protocol === 'https:' && !site.port &&
        (site.hostname === 'drive.google.com' || site.hostname === 'docs.google.com') &&
        (url === 'about:blank' ? age < 1500 : age < 30_000 && isDriveDownload(url));
      const canOpenPopup = !drive && !!opener && tab === active && view.getVisible() && window.isFocused() &&
        (url === 'about:blank' || !!webURL(url));
      const subscribed = hasPremium();
      if (!driveDownload && !canOpenPopup) return { action: 'deny' };
      if (!driveDownload && subscribed && (Date.now() - (tab.lastActivation || 0) >= 1500 ||
          isAdvertisingPopup(url, opener))) {
        recordBlockedPopup(tab);
        return { action: 'deny' };
      }
      tab.lastGesture = 0;
      tab.lastActivation = 0;
      return {
        action: 'allow',
        createWindow: (options) => {
          const child = createTab(null, tab === active, false, null, tab.privacy,
            driveDownload ? { opener: tab, options, target: url } : undefined,
            driveDownload ? undefined : { opener: tab, options });
          if (!driveDownload) child.popupGuard = { opener: tab, source: opener };
          return child.view.webContents;
        },
      };
    });
    page.on('did-start-loading', () => {
      driveConnecting();
      if (textTarget?.contents === page) resetText();
      tab.failure = '';
      update();
    });
    page.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) {
        if (finding?.tab === tab) stopFinding();
        tab.lastActivation = 0;
        tab.blockedRequests = 0;
      }
      if (typingPreviewRequest?.contents === page) finishTypingPreview(null);
    });
    page.on('did-navigate', (_event, url, status) => {
      if (drive && isDriveDownload(url)) {
        if (status === 401 || status === 403) driveFailed('drive-access');
        else if (status === 404 || status === 410) driveFailed('drive-unavailable');
        else if (status === 429) driveFailed('drive-quota');
      }
      tab.preview = undefined;
      tab.blockedPopups = 0;
      const address = webURL(url);
      if (address) {
        if (tab.rememberedURL !== address || !tab.restoreScroll) tab.scroll = undefined;
        if (tab.rememberedURL !== address) tab.restoreScroll = undefined;
        tab.rememberedURL = address;
        rememberHistory(tab, address);
      }
      saveTabsSoon();
      if (tab === active && panel === 'videos') {
        videoSearch = undefined;
        panel = 'downloads';
      }
      update();
    });
    page.on('did-stop-loading', update);
    if (drive) {
      page.on('did-finish-load', inspectDrivePage);
      page.on('render-process-gone', () => driveFailed('drive-network'));
    } else {
      page.on('render-process-gone', () => {
        if (closing || !tabs.includes(tab)) return;
        tab.crashed = true;
        tab.failure = 'tabCrash';
        tab.preview = undefined;
        if (tab === active) {
          resetText();
          showActive();
        } else update();
      });
      page.on('did-finish-load', () => {
        const position = tab.restoreScroll;
        tab.restoreScroll = undefined;
        if (position && tab.rememberedURL === webURL(page.getURL())) {
          void page.executeJavaScript('scrollTo(' + position.join(',') + ')').catch(() => {});
        }
      });
    }
    page.on('did-navigate-in-page', (_event, url, mainFrame) => {
      if (mainFrame && webURL(url)) {
        tab.rememberedURL = webURL(url);
        rememberHistory(tab, tab.rememberedURL);
        syncPageControls(tab);
        saveTabsSoon();
      }
      update();
    });
    page.on('page-title-updated', (_event, title) => {
      tab.rememberedTitle = title;
      saveTabsSoon();
      update();
    });
    page.on('did-fail-load', (_event, code, description, _url, mainFrame) => {
      if (!mainFrame || code === -3) return;
      if (drive) {
        driveFailed('drive-network');
        return;
      }
      tab.failure = description;
      update();
    });
    if (active) view.setBounds(active.view.getBounds());
    if (foreground) activate(tab, { keepPanel });
    if (url) navigate(tab, url);
    else update();
    return tab;
  }

  chrome.on('focus', () => {
    if (!restoreSurface) inputSurface = 'chrome';
  });
  chrome.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseDown') dismissPageMenu(false);
  });
  chrome.on('before-input-event', onShortcut);
  chrome.on('dom-ready', () => {
    broadcastInput(chrome);
    sendPointerLayout();
  });

  function recordBlockedPopup(tab) {
    if (!tabs.includes(tab)) return;
    tab.blockedPopups += 1;
    if (tab === active) update();
  }

  function onCosmeticFeatures(event, requestId, ids, classes, initial = true) {
    const tab = pageTabs.get(event.sender.id);
    const address = webURL(event.senderFrame.url);
    if (!premiumAccess || !tab || tab.driveOpener || !address || !Number.isSafeInteger(requestId)) return;
    const validFeatures = (values) => Array.isArray(values) && values.length <= 256 &&
      values.every((value) => typeof value === 'string' && value.length <= 64);
    if (!validFeatures(ids) || !validFeatures(classes)) return;
    const styles = cosmeticStyles(address, {
      ids, classes, getBaseRules: initial === true, getRulesFromHostname: initial === true,
    });
    event.senderFrame.send('ad-cosmetic-css', requestId, address, styles);
  }

  function onYouTubeAdAccess(event) {
    const tab = pageTabs.get(event.sender.id);
    event.returnValue = !!tab && !tab.driveOpener && isYouTubeAdSurface(event.senderFrame.url) && hasPremium();
  }

  function onUserLink(event, address, intent) {
    if (event.sender !== active?.view.webContents || !active.view.getVisible()) return;
    const url = typeof address === 'string' ? webURL(address) : null;
    if (!url) return;
    if (intent === 'download') {
      openDownloads();
      startDownload(event.sender, url);
    } else if (intent === 'background-tab' || intent === 'foreground-tab') {
      const opener = active;
      const source = event.sender.getURL();
      if (hasPremium() && isAdvertisingPopup(url, source)) {
        recordBlockedPopup(opener);
        return;
      }
      const child = createTab(null, intent === 'foreground-tab');
      child.popupGuard = { opener, source };
      navigate(child, url);
    }
  }

  function onPageGesture(event, kind) {
    if (event.sender !== active?.view.webContents || !active.view.getVisible()) return;
    active.lastGesture = Date.now();
    if (kind === 'activate') {
      dismissPageMenu(false);
      active.lastActivation = active.lastGesture;
    }
  }

  function onPageScroll(event, url, position) {
    const tab = tabs.find((entry) => entry.view.webContents === event.sender);
    if (!tab || tab.privacy || tab.driveOpener || tab.popupOpener || !url ||
        url !== tab.rememberedURL || url !== event.sender.getURL()) return;
    tab.scroll = normalizeScroll(position);
    saveTabsSoon();
  }

  async function onVideoButton(event, source) {
    const tab = active;
    if (event.sender !== tab?.view.webContents || !tab.view.getVisible() || !preferences.read().videoButton) return;
    const page = tab.view.webContents;
    const location = page.getURL();
    const youtube = youtubeVideoURL(location);
    if (youtube) {
      openDownloads();
      downloadsFor(tab).startVideo(youtube, page.getTitle());
      return;
    }
    if (typeof source !== 'string' || source.length > 32_768) return;
    const url = webURL(source);
    if (!url) return;
    const sources = await findVideoSources(page).catch(() => []);
    if (closing || active !== tab || page.getURL() !== location ||
        !tab.view.getVisible() || !preferences.read().videoButton) return;
    const matched = sources.find((item) => item.url === url);
    if (!matched) {
      chrome.send('browser-notice', 'video-source-changed');
      return;
    }
    openDownloads();
    if (matched.kind === 'youtube') downloadsFor(tab).startVideo(matched.url, matched.name);
    else startDownload(page, matched.url);
  }

  const ipcListeners = Object.entries({
    'video-button-click': onVideoButton,
    'page-gesture': onPageGesture,
    'page-scroll': onPageScroll,
    'user-link': onUserLink,
    'browser-action': onAction,
    'page-pointer': onPointer,
    'chrome-layout': onChromeLayout,
    'pointer-handoff': handOffPointer,
    'page-context-menu-action': onPageMenuAction,
    'ad-cosmetic-features': onCosmeticFeatures,
    'youtube-ad-filter-access': onYouTubeAdAccess,
  }).map(([channel, listener]) => [channel, (event, ...args) => {
    if (event.senderFrame && event.senderFrame === event.sender.mainFrame) listener(event, ...args);
    else if (channel === 'youtube-ad-filter-access') event.returnValue = false;
  }]);
  ipcListeners.push(['text-field-focus', onTextFocus], ['text-field-blur', onTextBlur],
    ['typing-preview-result', onTypingPreview]);
  for (const [channel, listener] of ipcListeners) ipcMain.on(channel, listener);
  steamKeyboard?.servePreview(readTypingPreview);
  window.on('resize', resize);
  for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) {
    window.on(event, syncControllerFocus);
  }
  function onWindowFocus() {
    setImmediate(() => {
      if (closing) return;
      if (window.isFocused()) steamKeyboard?.markFocused();
      if (steamKeyboard) refreshKeyboard();
      restoreInputFocus();
      update();
    });
  }
  window.on('focus', onWindowFocus);
  window.on('show', onWindowFocus);
  window.on('blur', () => {
    dismissPageMenu(false);
    rememberInputFocus();
  });
  window.on('hide', rememberInputFocus);
  window.on('enter-full-screen', update);
  window.on('leave-full-screen', update);
  function downloadManagers() {
    return new Set([downloads, ...tabs.map(downloadsFor)]);
  }
  let systemSuspended = false;
  function downloadNetwork(online) {
    // A delayed toolbar online event must not wake transfers during OS suspend.
    if (online && systemSuspended) return;
    for (const manager of downloadManagers()) manager.network(online);
  }
  function onSuspend() {
    systemSuspended = true;
    downloadNetwork(false);
  }
  function onResume() {
    systemSuspended = false;
    downloadNetwork(net.isOnline());
    resize();
    refreshKeyboard();
    if (active) {
      broadcast();
      syncPageControls(active);
    }
    onWindowFocus();
  }
  powerMonitor.on('suspend', onSuspend);
  powerMonitor.on('resume', onResume);
  window.on('close', () => {
    saveTabs();
    browsing.flushStorageData();
    void browsing.cookies.flushStore().catch(() => {});
  });
  window.on('closed', () => {
    closing = true;
    recentlyClosed.length = 0;
    finishTypingPreview(null);
    for (const [channel, listener] of ipcListeners) ipcMain.removeListener(channel, listener);
    clearTimeout(keyboardTimer);
    stopKeyboardWatch?.();
    steamKeyboard?.close();
    clearInterval(preferencesTimer);
    preferences.close();
    powerMonitor.removeListener('suspend', onSuspend);
    powerMonitor.removeListener('resume', onResume);
    controller?.kill();
    clearTimeout(saveTabsTimer);
    clearTimeout(adsUpdateTimer);
    for (const browser of adSessions) browser.webRequest.onBeforeRequest(null);
    for (const manager of downloadManagers()) manager.close();
    releaseMenuView();
    hevc.dispose?.();
    for (const tab of tabs) tab.view.webContents?.close();
    chromeReady = false;
    deckyLaunch = undefined;
    window = null;
  });

  const restore = tabSession.restore();
  if (restore.tabs.length) {
    for (const tab of restore.tabs) createTab(null, false, false, tab);
    activate(tabs[restore.index]);
  } else createTab();
  const browserWindow = window;
  let chromeRecovery = 0;
  chrome.on('render-process-gone', async () => {
    if (closing || browserWindow.isDestroyed()) return;
    chromeReady = false;
    stopFinding();
    if (Date.now() - chromeRecovery < 10_000) {
      const { response } = await dialog.showMessageBox(browserWindow, {
        type: 'error', message: 'Master Browser controls stopped responding.',
        buttons: ['Reload controls', 'Close browser'], cancelId: 1,
      }).catch(() => ({ response: 1 }));
      if (browserWindow.isDestroyed()) return;
      if (response === 1) { browserWindow.close(); return; }
    }
    chromeRecovery = Date.now();
    void browserWindow.loadFile(path.join(__dirname, 'index.html')).catch(() => {});
  });
  chrome.on('did-finish-load', () => {
    chromeReady = true;
    showDeckyWindow();
    update();
  });
  void browserWindow.loadFile(path.join(__dirname, 'index.html')).catch(() => {});
  if (gaming) void gamescopeRoot().then((root) => {
    if (!root || browserWindow.isDestroyed()) return;
    deckyLaunch = createGamescopeLaunch(browserWindow, root);
    showDeckyWindow();
    update();
    return enableGamescopeTouch(browserWindow, root);
  }).catch(() => {});
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_event, arguments_) => {
    if (arguments_.includes('--decky-launch') && gaming) {
      addLaunchResponse(arguments_);
      pendingDeckyLaunch = true;
      showDeckyWindow();
      return;
    }
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.whenReady().then(createWindow);
} else {
  app.quit();
}
app.on('window-all-closed', () => app.quit());
