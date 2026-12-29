import { type SessionDetailResponse } from '@lume/protocol';
import { formatDate, locale, t, useObservable } from '@lume/ui';
import { type ConnectionStats, type TechnicianDeskState } from '@lume/webrtc';

import { type TechnicianRoom } from './technician-room';

const platforms: Record<
  NonNullable<NonNullable<TechnicianDeskState['customer']>['platform']>,
  () => string
> = {
  windows: () => t('Aplicación para Windows'),
  macos: () => t('Aplicación para Mac'),
  linux: () => t('Aplicación para Linux'),
  browser: () => t('Navegador'),
  mobile: () => t('Móvil'),
};

export type Quality = 'good' | 'fair' | 'poor';
/** How a click feels, which is what matters when working on somebody else's screen. */
export function qualityOf({ rttMs }: ConnectionStats): Quality | null {
  if (rttMs === null) {
    return null;
  }
  return rttMs <= 150 ? 'good' : rttMs <= 350 ? 'fair' : 'poor';
}
export const qualityWords: Record<Quality, () => string> = {
  good: () => t('Conexión buena'),
  fair: () => t('Conexión aceptable'),
  poor: () => t('Conexión lenta'),
};

export function InfoPanel({
  room,
  detail,
}: {
  room: TechnicianRoom;
  detail: SessionDetailResponse | undefined;
}): JSX.Element {
  const { stats } = useObservable(room);
  const { customer } = useObservable(room.desk);
  const session = detail?.session;
  const device = session?.metadata;
  const quality = qualityOf(stats);
  const rows: [string, string | null | undefined][] = [
    [
      t('Entra desde'),
      customer?.platform &&
        [platforms[customer.platform](), customer.version].filter(Boolean).join(' '),
    ],
    [t('Sistema'), [device?.os, device?.osVersion].filter(Boolean).join(' ')],
    [t('Navegador'), [device?.browser, device?.browserVersion].filter(Boolean).join(' ')],
    [
      t('Pantalla'),
      device?.screenWidth && device.screenHeight
        ? `${device.screenWidth} × ${device.screenHeight}`
        : null,
    ],
    [t('Hora local'), device?.timezone && localTime(device.timezone)],
    [t('Conexión'), quality && qualityWords[quality]()],
    [
      t('Camino'),
      stats.route &&
        (stats.route === 'relay' ? t('A través del servidor, cifrado') : t('Directo, cifrado')),
    ],
    [t('Respuesta'), stats.rttMs === null ? null : `${stats.rttMs} ms`],
    [
      t('Imagen'),
      stats.width && stats.height
        ? `${stats.width} × ${stats.height}${stats.fps === null ? '' : ` · ${stats.fps} fps`}`
        : null,
    ],
    [t('Referencia'), session?.externalRef],
    [t('Creada'), session && formatDate(session.createdAt)],
    [t('Caduca'), session && formatDate(session.expiresAt)],
  ];
  return (
    <dl className="facts">
      {rows
        .filter((row): row is [string, string] => Boolean(row[1]))
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function localTime(timeZone: string): string | null {
  try {
    const time = new Intl.DateTimeFormat(locale(), {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
    return `${time} (${timeZone.replaceAll('_', ' ')})`;
  } catch {
    return null;
  }
}
