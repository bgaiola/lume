import { describe, expect, it, vi } from 'vitest';

// The bridge to the application looks for itself in the window as soon as it is read.
vi.hoisted(() => {
  globalThis.window = globalThis as unknown as Window & typeof globalThis;
});

import { isNewer } from '@/components/desktop-home';
import { readUserAgent } from '@/session/device';
import { downloadFor } from '@/session/welcome-screen';

const windowsChrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
const windowsEdge = `${windowsChrome} Edg/148.0.0.0`;
const macSafari =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
const linuxFirefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
const iphone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const android =
  'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36';

describe('what the technician is told about the other computer', () => {
  it.each([
    [windowsChrome, 'Windows', 'Chrome', '148'],
    [windowsEdge, 'Windows', 'Edge', '148'],
    [macSafari, 'macOS', 'Safari', '26.1'],
    [linuxFirefox, 'Linux', 'Firefox', '146'],
    [iphone, 'iOS', 'Safari', '26.1'],
    [android, 'Android', 'Chrome', '148'],
  ])('reads %s', (agent, os, browser, browserVersion) => {
    expect(readUserAgent(agent)).toMatchObject({ os, browser, browserVersion });
  });

  it('says nothing it does not know', () => {
    expect(readUserAgent('curl/8.5.0')).toEqual({});
  });
});

describe('the application for this computer', () => {
  it('goes straight to the installer when there is only one that fits', () => {
    expect(downloadFor(windowsEdge)).toMatch(/\/v1\/downloads\/desktop\/windows-x64$/);
    expect(downloadFor(linuxFirefox)).toMatch(/\/v1\/downloads\/desktop\/linux-x64$/);
  });

  it('lets people choose when it cannot be known', () => {
    expect(downloadFor(macSafari)).toBe('/#descargas');
    expect(downloadFor(android)).toBe('/#descargas');
  });

  it('announces a version only when it is newer', () => {
    expect(isNewer('0.4.10', '0.4.9')).toBe(true);
    expect(isNewer('1.0.0', '0.9.9')).toBe(true);
    expect(isNewer('0.4.0', '0.4.0')).toBe(false);
    expect(isNewer('0.3.9', '0.4.0')).toBe(false);
    // The same version, packed again.
    expect(isNewer('0.4.0-r2', '0.4.0')).toBe(false);
  });
});
