type CompanionRelease = {
  name: string;
  version: string;
  artifact: string;
  checksum: string;
};

type InstallPrompt = (name: string, version: string, requestId: string, hash: string, type: number) => void;

type DeckyBackend = {
  call<T>(route: string, ...args: Array<string | number>): Promise<T>;
  eventListeners?: Map<string, Set<InstallPrompt>>;
  addEventListener(event: string, listener: InstallPrompt): void;
  removeEventListener(event: string, listener: InstallPrompt): void;
};

type DeckyWindow = Window & {
  DeckyBackend?: DeckyBackend;
  DeckyPluginLoader?: { deckyState?: { publicState(): { versionInfo?: { current?: string } | null } } };
};

const requests = new Set<string>();
const promptEvent = 'loader/add_plugin_install_prompt';
const firstInstall = 0;

async function isInstalled(backend: DeckyBackend, name: string) {
  const plugins = await backend.call<Array<{ name: string }>>('loader/get_plugins');
  return plugins.some((plugin) => plugin.name === name);
}

function withTimeout<T>(operation: Promise<T>, milliseconds: number) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Decky took too long to respond')), milliseconds);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export async function requestCompanionInstall(release: CompanionRelease) {
  if (requests.has(release.name)) return 'pending';
  const { DeckyBackend: backend, DeckyPluginLoader: loader } = window as DeckyWindow;
  if (!backend) throw new Error('Decky installer is unavailable');

  requests.add(release.name);
  try {
    if (await withTimeout(isInstalled(backend, release.name), 5000)) return 'already-installed';
    const start = () => backend.call<void>(
      'utilities/install_plugin', release.artifact, release.name, release.version, release.checksum, firstInstall,
    );
    const version = loader?.deckyState?.publicState().versionInfo?.current?.replace(/^v/, '');
    const prompts = [...(backend.eventListeners?.get(promptEvent) ?? [])]
      .filter((listener) => listener.name === 'bound addPluginInstallPrompt');
    if (version !== '3.3.1' || prompts.length !== 1) {
      await withTimeout(start(), 5000);
      return 'confirm';
    }

    // The labeled Install button authorizes this exact, checksum-pinned companion.
    // Forward every other Decky prompt to its original listener.
    const [nativePrompt] = prompts;
    let requestId: string | undefined;
    let accept: () => void = () => undefined;
    const received = new Promise<void>((resolve) => { accept = resolve; });
    const capture: InstallPrompt = (name, version, id, hash, type) => {
      if (!requestId && name === release.name && version === release.version &&
          hash === release.checksum && type === firstInstall) {
        requestId = id;
        accept();
      } else {
        nativePrompt(name, version, id, hash, type);
      }
    };

    backend.removeEventListener(promptEvent, nativePrompt);
    backend.addEventListener(promptEvent, capture);
    try {
      await withTimeout(Promise.all([start(), received]), 5000);
    } catch (error) {
      if (requestId) {
        await withTimeout(backend.call<void>('utilities/cancel_plugin_install', requestId), 5000).catch(() => undefined);
      }
      throw error;
    } finally {
      backend.removeEventListener(promptEvent, capture);
      backend.addEventListener(promptEvent, nativePrompt);
    }

    if (!requestId) throw new Error('Decky did not register the companion install');
    const alreadyInstalled = await withTimeout(isInstalled(backend, release.name), 5000).catch(async (error) => {
      await withTimeout(backend.call<void>('utilities/cancel_plugin_install', requestId!), 5000).catch(() => undefined);
      throw error;
    });
    if (alreadyInstalled) {
      await withTimeout(backend.call<void>('utilities/cancel_plugin_install', requestId), 5000);
      return 'already-installed';
    }
    await withTimeout(backend.call<void>('utilities/confirm_plugin_install', requestId), 45000);
    if (!await withTimeout(isInstalled(backend, release.name), 5000)) {
      throw new Error('Decky did not load the companion plugin');
    }
    return 'installed';
  } finally {
    requests.delete(release.name);
  }
}
