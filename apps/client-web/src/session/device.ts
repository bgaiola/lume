import { type AssistanceFeature, type SessionMetadata } from '@lume/protocol';

import { deviceInfo, isDesktop } from '@/lib/desktop-share';

export interface Device {
  platform: 'windows' | 'macos' | 'linux' | 'browser' | 'mobile';
  /** Of the application. Empty in a browser, which always has the latest. */
  version: string;
  features: readonly AssistanceFeature[];
  /** Whether it can show its screen. No phone's browser can. */
  screen: boolean;
  camera: boolean;
}

const canListen = () => typeof navigator.mediaDevices?.getUserMedia === 'function';
const onPhone = () =>
  /Android|iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // An iPad says it is a Mac.
  (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/**
 * Inside another page, that page decides whether these may be used. When it has
 * not lent them, a browser answers as if the person had said no.
 */
async function allowedHere(name: 'microphone' | 'camera'): Promise<boolean> {
  if (window.top === window.self) {
    return true;
  }
  try {
    const { state } = await navigator.permissions.query({ name });
    return state !== 'denied';
  } catch {
    // Firefox could not say until 131. Better not to offer what may do nothing.
    return false;
  }
}

export async function describeSelf(): Promise<Device> {
  const microphone = canListen() && (await allowedHere('microphone'));
  const voice = microphone ? (['voice'] as const) : [];
  if (isDesktop) {
    const { platform, version } = await deviceInfo();
    return {
      platform,
      version,
      features: ['input', 'displays', 'clipboard', 'files', 'reshare', ...voice],
      screen:
        typeof RTCPeerConnection === 'function' &&
        typeof HTMLCanvasElement.prototype.captureStream === 'function',
      camera: false,
    };
  }
  const phone = onPhone();
  const camera = phone && canListen() && (await allowedHere('camera'));
  return {
    platform: phone ? 'mobile' : 'browser',
    version: '',
    features: ['files', 'reshare', ...(camera ? (['pointer'] as const) : []), ...voice],
    screen: typeof navigator.mediaDevices?.getDisplayMedia === 'function' && !phone,
    camera,
  };
}

/* -------------------------------------------------------------------------- */
/*  For the technician: which computer they are going to look at               */
/* -------------------------------------------------------------------------- */

interface HighEntropyValues {
  platform?: string;
  platformVersion?: string;
}
interface UserAgentData {
  getHighEntropyValues(hints: string[]): Promise<HighEntropyValues>;
}

const browsers: readonly (readonly [string, RegExp])[] = [
  ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /OPR\/(\d+)/],
  ['Samsung Internet', /SamsungBrowser\/(\d+)/],
  ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /Version\/(\d+(?:\.\d+)?).*Safari/],
];

export function readUserAgent(
  agent: string,
): Pick<SessionMetadata, 'os' | 'osVersion' | 'browser' | 'browserVersion'> {
  const found = browsers
    .map(([browser, pattern]) => ({ browser, browserVersion: pattern.exec(agent)?.[1] }))
    .find(({ browserVersion }) => browserVersion);
  const iOS = /(?:iPhone|iPad|iPod).*? OS (\d+(?:_\d+)?)/.exec(agent)?.[1]?.replace('_', '.');
  const android = /Android (\d+(?:\.\d+)?)/.exec(agent)?.[1];
  const os = iOS
    ? 'iOS'
    : android
      ? 'Android'
      : /Windows/.test(agent)
        ? 'Windows'
        : /Mac OS X/.test(agent)
          ? 'macOS'
          : /Linux|X11/.test(agent)
            ? 'Linux'
            : undefined;
  const osVersion = iOS ?? android;
  return {
    ...(os ? { os } : {}),
    ...(osVersion ? { osVersion } : {}),
    ...(found ?? {}),
  };
}

/** Windows 11 calls itself Windows 10 everywhere else. */
export function windowsName(platformVersion: string): string {
  return Number.parseInt(platformVersion, 10) >= 13 ? '11' : '10';
}

export async function describeDevice(): Promise<SessionMetadata> {
  const basic = readUserAgent(navigator.userAgent);
  const data = (navigator as { userAgentData?: UserAgentData }).userAgentData;
  const more = await data
    ?.getHighEntropyValues(['platformVersion'])
    .catch((): HighEntropyValues => ({}));
  const osVersion =
    basic.os === 'Windows' && more?.platformVersion
      ? windowsName(more.platformVersion)
      : (more?.platformVersion ?? basic.osVersion);
  return {
    ...basic,
    ...(osVersion ? { osVersion: osVersion.slice(0, 32) } : {}),
    ...(isDesktop ? { browser: undefined, browserVersion: undefined } : {}),
    screenWidth: Math.round(window.screen.width) || undefined,
    screenHeight: Math.round(window.screen.height) || undefined,
    devicePixelRatio: window.devicePixelRatio || undefined,
    language: navigator.language.slice(0, 16),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
