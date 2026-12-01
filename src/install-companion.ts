type CompanionRelease = {
  name: string;
  version: string;
  artifact: string;
  checksum: string;
};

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

export async function requestCompanionInstall(release: CompanionRelease) {
  if (requests.has(release.name)) return 'pending';
  const backend = (window as Window & { DeckyBackend?: DeckyBackend }).DeckyBackend;
  if (!backend) throw new Error('Decky installer is unavailable');

  requests.add(release.name);
  try {
    const plugins = await withTimeout(backend.call<Array<{ name: string }>>('loader/get_plugins'));
    if (plugins.some((plugin) => plugin.name === release.name)) return 'already-installed';

    await withTimeout(backend.call<void>(
      'utilities/install_plugin', release.artifact, release.name, release.version, release.checksum, 0,
    ));
    return 'confirm';
  } finally {
    requests.delete(release.name);
  }
}
