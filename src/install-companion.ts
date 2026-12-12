import { companionRelease } from './companion-catalog';

type DeckyBackend = {
  call<T>(route: string, ...args: Array<string | number>): Promise<T>;
};

const requests = new Set<string>();

function withTimeout<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Decky took too long to respond')), 5000);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export async function requestCompanionInstall() {
  const name = 'Master Keyboard';
  if (requests.has(name)) return 'pending';
  const backend = (window as Window & { DeckyBackend?: DeckyBackend }).DeckyBackend;
  if (!backend) throw new Error('Decky installer is unavailable');

  requests.add(name);
  try {
    const plugins = await withTimeout(backend.call<Array<{ name: string }>>('loader/get_plugins'));
    if (plugins.some((plugin) => plugin.name === name)) return 'already-installed';

    const release = await companionRelease(name, '1.2.24');
    await withTimeout(backend.call<void>(
      'utilities/install_plugin', release.artifact, name, release.version, release.checksum, 0,
    ));
    return 'confirm';
  } finally {
    requests.delete(name);
  }
}
