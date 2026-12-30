import { z } from './zod';

/** Every system that has been asked for. The one for an Intel Mac has no installer. */
export const desktopPlatformSchema = z.enum([
  'macos-arm64',
  'macos-intel',
  'windows-x64',
  'linux-x64',
]);
export type DesktopPlatform = z.infer<typeof desktopPlatformSchema>;

/** Current version for each system, so an installed app can say a newer one exists. */
export const desktopVersionsResponseSchema = z.object({
  versions: z.partialRecord(desktopPlatformSchema, z.string()),
});
export type DesktopVersionsResponse = z.infer<typeof desktopVersionsResponseSchema>;

/**
 * What had been published when this was written, for when nobody can say what is
 * now: the page before its first answer, and the API while GitHub does not answer.
 */
export const knownInstallers = [
  'windows-x64-v0.3.5/Lume_0.3.5_x64_es-ES.msi',
  'macos-arm64-v0.3.4-r2/Lume_0.3.4-r2_aarch64.dmg',
  'desktop-v0.3.0/Lume_0.3.0_amd64.deb',
] as const;

/** How the name of an installer ends for each system. Others are published too, and not handed out. */
const endings: Partial<Record<DesktopPlatform, string>> = {
  'windows-x64': 'x64_es-ES.msi',
  'macos-arm64': 'aarch64.dmg',
  'linux-x64': 'amd64.deb',
};

/**
 * The newest installer for a system, of the ones in a list of names or addresses.
 *
 * `-r2` is the same application packed again. It is newer than the first one, but its
 * version is the one the application itself knows: nobody has to be told to update.
 */
export function newestInstaller(
  platform: DesktopPlatform,
  names: readonly string[],
): { name: string; version: string } | null {
  const ending = endings[platform];
  if (!ending) {
    return null;
  }
  const found = names.flatMap((name) => {
    const parts = /(?:^|\/)Lume_(\d+)\.(\d+)\.(\d+)(?:-r(\d+))?_([^/]+)$/.exec(name);
    if (parts?.[5] !== ending) {
      return [];
    }
    const [major = 0, minor = 0, patch = 0, packed = 1] = parts
      .slice(1, 5)
      .map((part) => (part === undefined ? undefined : Number(part)));
    return [{ name, order: [major, minor, patch, packed], version: `${major}.${minor}.${patch}` }];
  });
  found.sort((a, b) => {
    const at = a.order.findIndex((number, index) => number !== b.order[index]);
    return at < 0 ? 0 : (b.order[at] ?? 0) - (a.order[at] ?? 0);
  });
  const [newest] = found;
  return newest ? { name: newest.name, version: newest.version } : null;
}
