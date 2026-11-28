import { callable, definePlugin, toaster, useQuickAccessVisible } from '@decky/api';
import { ButtonItem, DropdownItem, getReactRoot, Navigation, PanelSection, PanelSectionRow, staticClasses, ToggleField } from '@decky/ui';
import { cloneElement, isValidElement, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { requestCompanionInstall } from './install-companion';

const NAME = 'Master Browser';
const MENU_KEY = 'deck-browser-launch';
const NON_STEAM = 1073741824;
const BIG_PICTURE = 200;
const steam = window as any;

type KeyboardRequest = {
  id: string;
  bounds: [number, number, number, number];
  multiline: boolean;
};
type ChildProps = { children?: ReactNode; route?: string };
type RunningMenuItemProps = { app?: { app_type?: number; display_name?: string } };
const syncKeyboard = callable<[string, boolean], KeyboardRequest | { menu: true } | { installKeyboard: true } | null>('keyboard_sync');
const launchBrowser = callable<[], 'opened' | 'missing' | 'no-session' | 'failed'>('open_browser');
type Shortcut = { launcher: string; directory: string; version: string; icon: string };
const getShortcut = callable<[], Shortcut | null>('steam_shortcut');
const getArtwork = callable<[string], string>('steam_artwork');
type Settings = { theme: string; engine: string; toolbarPosition: string; videoButton: boolean };
const getBrowserSettings = callable<[], Settings>('get_browser_settings');
const setBrowserSetting = callable<[keyof Settings, string | boolean], Settings>('set_browser_setting');

function steamMainWindow() {
  return steam.SteamUIStore?.WindowStore?.GamepadUIMainWindowInstance;
}

function openBrowserReleases() {
  Navigation.CloseSideMenus();
  Navigation.NavigateToExternalWeb('https://github.com/soullegacyvn-ux/Master-Browser/releases/latest');
}

async function installMasterKeyboard() {
  try {
    const result = await requestCompanionInstall({
      name: 'Master Keyboard',
      version: '1.2.14',
      artifact: 'https://github.com/soullegacyvn-ux/Master-Keyboard/releases/download/v1.2.14/Master-Keyboard-1.2.14.zip',
      checksum: 'cdafe32b22b49d8896be02f10a599d81727b51347d485d7691d65f215cc3bf22',
    });
    if (result === 'already-installed') toaster.toast({ title: NAME, body: 'Master Keyboard is already installed.' });
    if (result === 'installed') toaster.toast({ title: NAME, body: 'Master Keyboard installed.' });
  } catch (error) {
    console.debug('[Master Browser] Companion install:', error);
    toaster.toast({ title: NAME, body: 'Could not start the Master Keyboard install in Decky.' });
  }
}

function installedShortcut() {
  return [...(steam.appStore?.m_mapApps?.values() ?? [])].find((app: any) =>
    app.app_type === NON_STEAM && app.display_name === NAME && typeof app.GetGameID === 'function');
}

let shortcutSetup: Promise<boolean> | undefined;

function ensureShortcut() {
  shortcutSetup ??= (async () => {
    const config = await getShortcut();
    const apps = steam.SteamClient?.Apps;
    if (!config || typeof apps?.AddShortcut !== 'function' || !steam.appStore?.m_mapApps) return false;
    const current = installedShortcut();
    const id = current?.appid ?? await apps.AddShortcut(NAME, config.launcher, '', config.launcher);
    if (!id) return false;
    const setupKey = `master-browser-shortcut:${id}:${config.version}`;
    if (!current || !localStorage.getItem(setupKey)) {
      apps.SetShortcutName(id, NAME);
      apps.SetShortcutExe(id, JSON.stringify(config.launcher));
      apps.SetShortcutStartDir(id, JSON.stringify(config.directory));
      apps.SetShortcutLaunchOptions(id, '--steam-shortcut');
      apps.SetShortcutIcon(id, config.icon);
      localStorage.setItem(setupKey, '1');
      if (typeof apps.SetCustomArtworkForApp === 'function') {
        const artwork = ['capsule', 'hero', 'logo', 'header', 'icon'];
        for (const [assetType, kind] of artwork.entries()) {
          try {
            const data = await getArtwork(kind);
            if (data) await apps.SetCustomArtworkForApp(id, data, 'png', assetType);
          } catch (error) {
            console.debug('[Master Browser] Steam artwork:', kind, error);
          }
        }
      }
    }
    return true;
  })().finally(() => { shortcutSetup = undefined; });
  return shortcutSetup;
}

function dismissSteamKeyboard(main = steamMainWindow()) {
  const keyboard = main?.VirtualKeyboardManager;
  if (keyboard?.IsShowingVirtualKeyboard?.Value) keyboard.SetVirtualKeyboardHidden?.();
  if (main?.BRouteMatch?.('/keyboard')) {
    if (main.MainRunningAppID) main.NavigateToRunningApp?.();
    else main.Navigate?.('/home');
  }
}

async function openBrowser() {
  dismissSteamKeyboard();
  Navigation.CloseSideMenus();
  try {
    const ready = installedShortcut() || await ensureShortcut();
    if (ready) {
      for (let attempt = 0; attempt < 10 && !installedShortcut(); attempt++) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      const browser = installedShortcut();
      const store = steam.SteamUIStore;
      if (browser) {
        if (store?.RunningApps?.some((app: any) => app.appid === browser.appid) &&
            typeof store?.SetRunningApp === 'function' && typeof store?.NavigateToRunningApp === 'function') {
          store.SetRunningApp(browser.appid);
          store.NavigateToRunningApp();
        } else {
          steam.SteamClient.Apps.RunGame(browser.GetGameID(), '', -1, BIG_PICTURE);
        }
        return;
      }
    }
    const result = await launchBrowser();
    if (result === 'opened') return;
    toaster.toast({ title: NAME, body: result === 'missing' ? 'Run the Master Browser desktop installer first.'
      : result === 'no-session' ? 'Open Master Browser from Steam Gaming Mode.' : 'Could not open Master Browser.' });
  } catch (error) {
    console.debug('[Master Browser] Launch:', error);
    toaster.toast({ title: NAME, body: 'Could not open Master Browser.' });
  }
}

function BrowserIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5" />
      <path d="M7.8 15.8V8.2L12 12.7l4.2-4.5v7.6" />
    </svg>
  );
}

function findFiber(root: any, predicate: (node: any) => boolean) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (predicate(node)) return node;
    stack.push(node.sibling, node.child);
  }
  return undefined;
}

function changeChildren(node: ReactNode, update: (node: ReactNode[]) => ReactNode[]): ReactNode {
  if (Array.isArray(node)) {
    const updated = update(node);
    if (node !== updated) return updated;
    const children = node.map((child) => changeChildren(child, update));
    return children.some((child, index) => child !== node[index]) ? children : node;
  }
  if (!isValidElement<ChildProps>(node) || !node.props.children) return node;
  const children = changeChildren(node.props.children, update);
  return children === node.props.children ? node : cloneElement(node, {}, children);
}

function patchSteamMenu() {
  const container = document.getElementById('root');
  if (!container) return;
  const root = getReactRoot(container);
  const current = root?.stateNode?.current ?? root;
  const menu = findFiber(current, (node) =>
    node.memoizedProps?.navID === 'MainNavMenuContainer' && typeof node.return?.type === 'function'
  );
  const owner = menu?.return;
  const list = findFiber(menu?.child, (node) =>
    typeof node.type === 'function' && typeof node.memoizedProps?.loggedIn === 'boolean' &&
    typeof node.memoizedProps?.menuOpen === 'boolean'
  );
  const library = findFiber(list?.child, (node) =>
    node.memoizedProps?.route === '/library' && typeof node.child?.memoizedProps?.action === 'function'
  );
  if (!owner || !list || !library || typeof library.child.type !== 'function') return;

  const originalOwner = owner.type;
  const renderOwner = originalOwner.name === 'DeckBrowserMenuOwner' ? owner.elementType : originalOwner;
  const wrappedLists = new WeakMap();
  const SteamMenuItem = library.child.type;
  const nativeProps = library.child.memoizedProps;
  const entry =
    <SteamMenuItem key={MENU_KEY} label={NAME} icon={<BrowserIcon />} action={openBrowser}
      location={nativeProps.location} featureForParentalControl={nativeProps.featureForParentalControl}
      routeForParentalControl={nativeProps.routeForParentalControl} active={false} />;

  function DeckBrowserRunningMenuItem({ renderItem, itemProps }: {
    renderItem: (props: RunningMenuItemProps) => ReactNode;
    itemProps: RunningMenuItemProps;
  }): ReactNode {
    const item = renderItem(itemProps);
    return isValidElement<{ icon?: ReactNode }>(item) && item.type === SteamMenuItem
      ? cloneElement(item, { icon: <BrowserIcon /> })
      : item;
  }

  function DeckBrowserMenuOwner(props: object): ReactNode {
    return changeChildren(renderOwner(props), (children) => {
      const index = children.findIndex((child) =>
        isValidElement<{ loggedIn?: boolean; menuOpen?: boolean }>(child) &&
        typeof child.type === 'function' && child.type.name !== 'DeckBrowserMenuList' &&
        typeof child.props.loggedIn === 'boolean' && typeof child.props.menuOpen === 'boolean'
      );
      if (index < 0) return children;
      const original = children[index] as ReactElement<object>;
      const renderList = original.type as (props: object) => ReactNode;
      let wrapped = wrappedLists.get(renderList);
      if (!wrapped) {
        wrapped = function DeckBrowserMenuList(listProps: object) {
          return changeChildren(renderList(listProps), (items) => {
            const i = items.findIndex((item) => isValidElement<ChildProps>(item) && item.props.route === '/library');
            if (i < 0) return items;
            const withBrowserIcon = items.map((item) => {
              if (!isValidElement<RunningMenuItemProps>(item) || typeof item.type !== 'function') return item;
              const app = item.props.app;
              if (app?.app_type !== NON_STEAM || app.display_name !== NAME || item.type.prototype?.isReactComponent) {
                return item;
              }
              const renderItem = item.type as (props: RunningMenuItemProps) => ReactNode;
              return <DeckBrowserRunningMenuItem key={item.key} renderItem={renderItem} itemProps={item.props} />;
            });
            if (withBrowserIcon.some((item) => isValidElement(item) && item.key === MENU_KEY)) return withBrowserIcon;
            withBrowserIcon.splice(i + 1, 0, entry);
            return withBrowserIcon;
          });
        };
        wrappedLists.set(renderList, wrapped);
      }
      const PatchedList = wrapped;
      return [...children.slice(0, index), <PatchedList {...original.props} key={original.key} />, ...children.slice(index + 1)];
    });
  }

  const fibers = [owner, owner.alternate].filter(Boolean);
  for (const fiber of fibers) fiber.type = DeckBrowserMenuOwner;
  return () => {
    for (const fiber of fibers) {
      if (fiber.type === DeckBrowserMenuOwner) fiber.type = renderOwner;
    }
  };
}

function bridgeKeyboard() {
  let requestId = '';
  let openedAt = 0;
  let busy = false;
  let active = true;
  let previousVisibility = false;
  const timer = window.setInterval(async () => {
    const store = steam.SteamUIStore;
    const main = store?.WindowStore?.GamepadUIMainWindowInstance;
    if (!main || typeof store.OnModalKeyboardMessage !== 'function' || busy) return;
    const appId = main.MainRunningAppID || 0;
    const windows: any[] = [...(store.WindowStore?.SteamUIWindows ?? [])];
    const keyboardOpen = windows.some((window) =>
      (window.MainRunningAppID >>> 0) === (appId >>> 0) &&
      (window.VirtualKeyboardManager?.IsShowingVirtualKeyboard?.Value === true || window.BRouteMatch?.('/keyboard'))
    );
    if (requestId && previousVisibility && !keyboardOpen) openedAt = 0;
    previousVisibility = keyboardOpen;
    const opening = performance.now() - openedAt < 500 && openedAt > 0;
    busy = true;
    try {
      if (opening && !keyboardOpen) return;
      const request = await syncKeyboard(requestId, keyboardOpen);
      if (!active || !request) return;
      if ('installKeyboard' in request) {
        dismissSteamKeyboard(main);
        await installMasterKeyboard();
        return;
      }
      if ('menu' in request) {
        dismissSteamKeyboard(main);
        main.MenuStore?.OpenSideMenu?.(1);
        return;
      }
      if ((main.MainRunningAppID || 0) !== appId) return;
      requestId = request.id;
      if (!keyboardOpen) {
        const [nXPosition, nYPosition, nWidth, nHeight] = request.bounds;
        store.OnModalKeyboardMessage({
          nAppID: appId, nXPosition, nYPosition, nWidth, nHeight,
          bChordInvoked: true, bEnterDismissesKeyboard: !request.multiline,
        });
        openedAt = performance.now();
      }
    } catch (error) {
      console.debug('[Master Browser] Keyboard bridge:', error);
    } finally {
      busy = false;
    }
  }, 180);
  return () => {
    active = false;
    window.clearInterval(timer);
  };
}

function Content() {
  const [settings, setSettings] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const visible = useQuickAccessVisible();

  useEffect(() => {
    if (!visible || saving) return;
    let mounted = true;
    async function refresh() {
      try {
        const current = await getBrowserSettings();
        if (mounted) setSettings((previous) => previous && previous.theme === current.theme &&
          previous.toolbarPosition === current.toolbarPosition && previous.engine === current.engine &&
          previous.videoButton === current.videoButton ? previous : current);
      } catch (error) {
        console.debug('[Master Browser] Settings:', error);
        if (mounted) setSettingsError('Could not read browser settings.');
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [visible, saving]);

  async function changeSetting(key: keyof Settings, value: string | boolean) {
    if (saving) return;
    setSaving(true);
    setSettingsError('');
    try {
      setSettings(await setBrowserSetting(key, value));
    } catch {
      setSettingsError('Could not save the setting.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PanelSection>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={openBrowser}>Open browser</ButtonItem>
        </PanelSectionRow>
      </PanelSection>
      <PanelSection title="Settings">
        {settings && <>
          <PanelSectionRow>
            <DropdownItem label="Theme" selectedOption={settings.theme} disabled={saving}
              rgOptions={[{ label: 'Dark', data: 'dark' }, { label: 'Light', data: 'light' }]}
              onChange={({ data }) => void changeSetting('theme', data)} />
          </PanelSectionRow>
          <PanelSectionRow>
            <DropdownItem label="Toolbar position" selectedOption={settings.toolbarPosition} disabled={saving}
              rgOptions={[{ label: 'Top', data: 'top' }, { label: 'Bottom', data: 'bottom' }]}
              onChange={({ data }) => void changeSetting('toolbarPosition', data)} />
          </PanelSectionRow>
          <PanelSectionRow>
            <DropdownItem label="Search engine" selectedOption={settings.engine} disabled={saving}
              rgOptions={[
                { label: 'Google', data: 'google' }, { label: 'DuckDuckGo', data: 'duckduckgo' },
                { label: 'Bing', data: 'bing' }, { label: 'Cốc Cốc', data: 'coccoc' },
              ]} onChange={({ data }) => void changeSetting('engine', data)} />
          </PanelSectionRow>
          <PanelSectionRow>
            <ToggleField label="Video download button" checked={settings.videoButton} disabled={saving}
              onChange={(checked) => void changeSetting('videoButton', checked)} />
          </PanelSectionRow>
        </>}
        {settingsError && <PanelSectionRow><div role="status">{settingsError}</div></PanelSectionRow>}
      </PanelSection>
      <PanelSection title="Master Collection">
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={() => void installMasterKeyboard()}>Install Master Keyboard</ButtonItem>
        </PanelSectionRow>
        <PanelSectionRow>
          <ButtonItem layout="below" onClick={openBrowserReleases}>Master Browser releases</ButtonItem>
        </PanelSectionRow>
      </PanelSection>
    </>
  );
}

export default definePlugin(() => {
  function setupSteamShortcut() {
    void ensureShortcut().then((installed) => {
      if (installed) window.clearInterval(shortcutTimer);
    }).catch((error) => console.debug('[Master Browser] Steam shortcut:', error));
  }
  const shortcutTimer = window.setInterval(setupSteamShortcut, 5000);
  setupSteamShortcut();
  let unpatch = patchSteamMenu();
  const patchTimer = window.setInterval(() => {
    unpatch ??= patchSteamMenu();
    if (unpatch) window.clearInterval(patchTimer);
  }, 1200);
  const stopKeyboard = bridgeKeyboard();
  return {
    name: NAME,
    titleView: <div className={staticClasses.Title}>{NAME}</div>,
    icon: <BrowserIcon />,
    content: <Content />,
    onDismount() {
      window.clearInterval(shortcutTimer);
      window.clearInterval(patchTimer);
      unpatch?.();
      stopKeyboard();
    },
  };
});
