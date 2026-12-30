import {
  desktopPlatformSchema,
  type DesktopPlatform,
  type DesktopVersionsResponse,
} from '@lume/protocol';
import { Controller, Get, HttpStatus, NotFoundException, Param, Redirect } from '@nestjs/common';

import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';

import { DownloadsService } from './downloads.service';

@Controller('downloads')
export class DownloadsController {
  constructor(private readonly downloads: DownloadsService) {}

  /** Lets an installed application say that a newer one exists. Before `:platform`, or it would be one. */
  @Get('desktop/versions')
  async versions(): Promise<DesktopVersionsResponse> {
    return { versions: await this.downloads.versions() };
  }

  /** The same address always, whatever version is the current one. Other programs have it written. */
  @Get('desktop/:platform')
  @Redirect()
  async desktop(
    @Param('platform', new ZodValidationPipe(desktopPlatformSchema))
    platform: DesktopPlatform,
  ): Promise<{ url: string; statusCode: number }> {
    const url = await this.downloads.address(platform);
    if (!url) {
      throw new NotFoundException({
        code: 'DOWNLOAD_NOT_AVAILABLE',
        message: `No published build for ${platform} yet.`,
      });
    }
    return { url, statusCode: HttpStatus.FOUND };
  }
}
