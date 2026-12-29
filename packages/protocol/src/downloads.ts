import { z } from 'zod';

import { emailSchema } from './common';

// The DMG revision can change independently of the signed app version.
export const macosArm64ReleaseVersion = '0.3.4-r2';
export const windowsX64ReleaseVersion = '0.3.5';

/**
 * Platforms the desktop bundle pipeline emits. The web UI maps these
 * to display names ("Apple Silicon", "Windows 10/11", etc).
 */
export const desktopPlatformSchema = z.enum([
  'macos-arm64',
  'macos-intel',
  'windows-x64',
  'linux-x64',
]);
export type DesktopPlatform = z.infer<typeof desktopPlatformSchema>;

/**
 * Notify a customer when a build for a given platform becomes available.
 * Phase 1 stores these in a JSONL file on the API host.
 */
export const desktopNotifyRequestSchema = z.object({
  email: emailSchema,
  platform: desktopPlatformSchema,
});
export type DesktopNotifyRequest = z.infer<typeof desktopNotifyRequestSchema>;

export const desktopNotifyResponseSchema = z.object({
  ok: z.literal(true),
});
export type DesktopNotifyResponse = z.infer<typeof desktopNotifyResponseSchema>;

/** Current version for each system, so an installed app can say a newer one exists. */
export const desktopVersionsResponseSchema = z.object({
  versions: z.partialRecord(desktopPlatformSchema, z.string()),
});
export type DesktopVersionsResponse = z.infer<typeof desktopVersionsResponseSchema>;
