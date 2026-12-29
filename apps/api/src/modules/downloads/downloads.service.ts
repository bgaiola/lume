import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, appendFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import {
  macosArm64ReleaseVersion,
  windowsX64ReleaseVersion,
  type DesktopPlatform,
  type DesktopVersionsResponse,
} from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';

export type DownloadResolution =
  | {
      kind: 'local';
      filename: string;
      size: number;
      stream: NodeJS.ReadableStream;
    }
  | {
      kind: 'redirect';
      url: string;
    }
  | {
      kind: 'unavailable';
    };

const STATIC_ROOT = resolve(__dirname, '..', '..', '..', 'public', 'downloads');
const WAITLIST_FILE = resolve(__dirname, '..', '..', '..', 'data', 'waitlist.jsonl');

const macInstaller = `Lume_${macosArm64ReleaseVersion}_aarch64.dmg`;
const macReleaseUrl = `https://github.com/bgaiola/lume/releases/download/macos-arm64-v${macosArm64ReleaseVersion}/${macInstaller}`;

const windowsInstaller = `Lume_${windowsX64ReleaseVersion}_x64_es-ES.msi`;
const windowsReleaseUrl = `https://github.com/bgaiola/lume/releases/download/windows-x64-v${windowsX64ReleaseVersion}/${windowsInstaller}`;

const LOCAL_FILENAMES: Record<DesktopPlatform, string> = {
  'macos-arm64': macInstaller,
  'macos-intel': 'lume-macos-intel.dmg',
  'windows-x64': windowsInstaller,
  'linux-x64': 'lume-linux-x64.AppImage',
};

// Linux still follows the cross-platform release. Intel macOS has no installer yet.
const ASSET_MATCHERS = {
  'macos-intel': null,
  'linux-x64': /(?:amd64|x86_64).*\.(?:deb|AppImage)$/i,
};

/** `Lume_0.4.1_amd64.deb`. An asset may also be called without its version. */
const assetVersion = /_(\d+\.\d+\.\d+)_/;

const RELEASES_API = 'https://api.github.com/repos/bgaiola/lume/releases/latest';

/** How long a resolved asset list is reused before asking GitHub again. */
const RELEASE_CACHE_TTL_MS = 10 * 60_000;

interface ReleaseAsset {
  name: string;
  url: string;
}

@Injectable()
export class DownloadsService {
  private readonly logger = new Logger(DownloadsService.name);
  private release: Promise<ReleaseAsset[]> = Promise.resolve([]);
  private releaseAskedAt = 0;

  /**
   * Resolve a platform to either a local stream or a 302 to a GitHub
   * Release asset, in that order. Returns 'unavailable' only when both
   * sources are empty (which should never happen once a release is
   * published, but lets the controller emit a clean 404 if it does).
   */
  async resolve(platform: DesktopPlatform): Promise<DownloadResolution> {
    const localFilename = LOCAL_FILENAMES[platform];
    const localPath = join(STATIC_ROOT, localFilename);
    if (existsSync(localPath)) {
      const stat = statSync(localPath);
      return {
        kind: 'local',
        filename: localFilename,
        size: stat.size,
        stream: createReadStream(localPath),
      };
    }

    // Apple notarizes this specific image. Other platforms have their own release cycle.
    if (platform === 'macos-arm64') {
      return { kind: 'redirect', url: macReleaseUrl };
    }
    if (platform === 'windows-x64') {
      return { kind: 'redirect', url: windowsReleaseUrl };
    }

    const asset = await this.releaseAsset(platform);
    return asset ? { kind: 'redirect', url: asset.url } : { kind: 'unavailable' };
  }

  /**
   * The current version for each system that has an installer, as the
   * application itself knows it: a Mac image packed again (`-r2`) carries the
   * same application, and is not a reason to tell anybody to update.
   */
  async versions(): Promise<DesktopVersionsResponse['versions']> {
    const linux = await this.releaseAsset('linux-x64');
    const linuxVersion = linux && assetVersion.exec(linux.name)?.[1];
    return {
      'macos-arm64': macosArm64ReleaseVersion.replace(/-r\d+$/, ''),
      'windows-x64': windowsX64ReleaseVersion,
      ...(linuxVersion ? { 'linux-x64': linuxVersion } : {}),
    };
  }

  /**
   * Find this platform's asset in the newest GitHub Release.
   *
   * Cached so a burst of downloads does not spend the unauthenticated GitHub
   * rate limit, and so a slow GitHub does not slow the download button.
   * Whoever arrives while GitHub is being asked waits for the same answer.
   */
  private async releaseAsset(platform: keyof typeof ASSET_MATCHERS): Promise<ReleaseAsset | null> {
    const matcher = ASSET_MATCHERS[platform];
    if (!matcher) {
      return null;
    }
    if (Date.now() - this.releaseAskedAt >= RELEASE_CACHE_TTL_MS) {
      const last = this.release;
      this.releaseAskedAt = Date.now();
      // Serve the stale list rather than nothing when GitHub is unreachable:
      // a slightly old installer beats a dead button.
      this.release = this.fetchLatestReleaseAssets().then((assets) => assets ?? last);
    }
    return (await this.release).find(({ name }) => matcher.test(name)) ?? null;
  }

  private async fetchLatestReleaseAssets(): Promise<ReleaseAsset[] | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lume-api' },
        signal: controller.signal,
      });
      if (!res.ok) {
        this.logger.warn(`GitHub releases responded ${res.status}`);
        return null;
      }
      const body = (await res.json()) as {
        assets?: { name?: string; browser_download_url?: string }[];
      };
      return (body.assets ?? [])
        .filter(
          (a): a is { name: string; browser_download_url: string } =>
            typeof a.name === 'string' && typeof a.browser_download_url === 'string',
        )
        .map((a) => ({ name: a.name, url: a.browser_download_url }));
    } catch (err) {
      this.logger.warn(`could not reach GitHub releases: ${String(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Appends a waitlist entry as one JSONL line. Phase 1 keeps this off
   * the database to avoid a migration; the file is small and append-only.
   */
  async addToWaitlist(email: string, platform: DesktopPlatform): Promise<void> {
    const entry = {
      email: email.toLowerCase().trim(),
      platform,
      createdAt: new Date().toISOString(),
    };
    await mkdir(dirname(WAITLIST_FILE), { recursive: true });
    await appendFile(WAITLIST_FILE, `${JSON.stringify(entry)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    this.logger.log(`Waitlist registration for ${entry.platform}`);
  }
}
