import { type ReactNode } from 'react';

import { isDesktop, openExternal } from '@/lib/desktop-share';

const site = 'https://lumeapp.es';

/** Another page, without leaving this one: a session may be open here. `/privacidad` is ours. */
export function OutsideLink({ to, children }: { to: string; children: ReactNode }): JSX.Element {
  const address = to.startsWith('/') && isDesktop ? site + to : to;
  return (
    <a
      className="underline underline-offset-2"
      href={address}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        if (isDesktop) {
          event.preventDefault();
          void openExternal(address);
        }
      }}
    >
      {children}
    </a>
  );
}
