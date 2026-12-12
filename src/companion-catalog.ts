import { fetchNoCors } from '@decky/api';

const catalog = 'https://master-keyboard-decky-store.soullegacyvn.workers.dev/plugins/versions';

export async function companionRelease<T extends 'Master Keyboard' | 'Master Browser'>(name: T, minimum: string) {
  const response = await fetchNoCors(catalog, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Release catalog unavailable');
  const entry: unknown = (await response.json())?.[name];
  if (!Array.isArray(entry) || entry.length !== 3) throw new Error('Missing companion release');
  const [version, checksum, artifact] = entry;
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version) ||
      typeof checksum !== 'string' || !/^[a-f0-9]{64}$/.test(checksum)) throw new Error('Invalid release metadata');
  const floor = minimum.split('.').map(Number);
  const change = version.split('.').map((n, index) => Number(n) - floor[index]).find((n) => n !== 0);
  if (change && change < 0) throw new Error('Outdated companion release');
  const project = name.replace(' ', '-');
  const prefix = name === 'Master Keyboard' ? project : 'Master-Browser-Decky';
  const expected = `https://github.com/soullegacyvn-ux/${project}/releases/download/v${version}/${prefix}-${version}.zip`;
  if (artifact !== expected) throw new Error('Unexpected companion URL');
  return { name, version, checksum, artifact: expected };
}
