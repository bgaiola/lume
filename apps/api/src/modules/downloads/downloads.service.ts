import {
  desktopPlatformSchema,
  knownInstallers,
  newestInstaller,
  type DesktopPlatform,
  type DesktopVersionsResponse,
} from '@lume/protocol';
import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

const repository = 'bgaiola/lume';
const releasesUrl = `https://api.github.com/repos/${repository}/releases?per_page=100`;
const downloads = `https://github.com/${repository}/releases/download/`;

/** Drafts are not in this list. A pre-release is, and nobody receives it. */
const releasesSchema = z.array(
  z.object({
    prerelease: z.boolean(),
    assets: z.array(z.object({ browser_download_url: z.string().startsWith(downloads) })),
  }),
);

/** How long an answer of GitHub is used before asking again. */
const freshMs = 10 * 60_000;

/**
 * Gives each person the newest installer that is published for their system.
 *
 * Publishing a release is all it takes: nothing here has to change. Deleting one,
 * or marking it as a pre-release, brings back the one before.
 */
@Injectable()
export class DownloadsService {
  private readonly logger = new Logger(DownloadsService.name);
  private published: Promise<readonly string[]> = Promise.resolve(
    knownInstallers.map((name) => downloads + name),
  );
  private askedAt = 0;

  async address(platform: DesktopPlatform): Promise<string | null> {
    return newestInstaller(platform, await this.installers())?.name ?? null;
  }

  async versions(): Promise<DesktopVersionsResponse['versions']> {
    const installers = await this.installers();
    return Object.fromEntries(
      desktopPlatformSchema.options.flatMap((platform) => {
        const newest = newestInstaller(platform, installers);
        return newest ? [[platform, newest.version]] : [];
      }),
    );
  }

  /**
   * The addresses of everything published. Whoever arrives while GitHub is being
   * asked waits for the same answer, so it is asked once and not once for each.
   */
  private installers(): Promise<readonly string[]> {
    if (Date.now() - this.askedAt >= freshMs) {
      this.askedAt = Date.now();
      const last = this.published;
      // An installer that is a little old beats a button that does nothing.
      this.published = this.ask().catch((error: unknown) => {
        this.logger.warn(`GitHub did not say what is published: ${String(error)}`);
        return last;
      });
    }
    return this.published;
  }

  private async ask(): Promise<string[]> {
    const response = await fetch(releasesUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lume-api' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error(`it answered ${response.status}`);
    }
    return releasesSchema
      .parse(await response.json())
      .filter(({ prerelease }) => !prerelease)
      .flatMap(({ assets }) => assets.map((asset) => asset.browser_download_url));
  }
}
