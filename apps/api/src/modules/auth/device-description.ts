import { type Request } from 'express';

import { nativeAppOrigins } from '../../common/config/app.config';

/** The first that matches counts: most browsers also claim to be another one. */
const browsers: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|Chromium|CriOS)\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];
const systems: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac(?:intosh| OS X)\b/, 'Mac'],
  [/\bLinux\b/, 'Linux'],
];

/** "Chrome en Windows": enough for somebody to recognise their own computer. */
export function describeDevice(req: Pick<Request, 'headers'>): string {
  const agent = req.headers['user-agent'] ?? '';
  const nameIn = (known: [RegExp, string][]) => known.find(([mark]) => mark.test(agent))?.[1];
  const program = nativeAppOrigins.includes(req.headers.origin ?? '') ? 'Lume' : nameIn(browsers);
  const system = nameIn(systems);
  if (!system) {
    return program ?? 'Dispositivo desconocido';
  }
  return `${program ?? 'Navegador'} en ${system}`;
}
