import { t } from '@lume/ui';
import {
  FolderOpen,
  Info,
  MessageSquareText,
  NotebookPen,
  PanelRightClose,
  PanelRightOpen,
  type LucideIcon,
} from 'lucide-react';

import { useNamesThatFit } from './names-that-fit';
import { panels, type Panel, type SidePanel } from './side-panel';
import { Tool } from './toolbar';

const icons: Record<Panel, LucideIcon> = {
  chat: MessageSquareText,
  files: FolderOpen,
  notes: NotebookPen,
  info: Info,
};
export const panelNames: Record<Panel, () => string> = {
  chat: () => t('Chat'),
  files: () => t('Archivos'),
  notes: () => t('Notas'),
  info: () => t('Datos'),
};

/** What can be seen beside the picture, and the way to have nothing there. */
export function PanelTabs({
  side,
  unseen,
}: {
  side: SidePanel;
  /** How much there is in each one that this person has not seen. */
  unseen: Partial<Record<Panel, number>>;
}): JSX.Element {
  const row = useNamesThatFit();
  const { panel } = side;
  return (
    <div ref={row} className="room-tabs" role="group" aria-label={t('Paneles')}>
      {panels.map((each) => {
        const label = panelNames[each]();
        const count = unseen[each];
        return (
          <Tool
            key={each}
            icon={icons[each]}
            label={label}
            // The one that is open says which it is.
            kept={panel === each ? 'first' : 'middle'}
            aria-expanded={panel === each}
            aria-controls="room-panel"
            aria-label={count ? t('{panel}, {count} sin ver', { panel: label, count }) : undefined}
            data-badge={count || undefined}
            onClick={() => (panel === each ? side.close() : side.open(each))}
          />
        );
      })}
      <button
        type="button"
        className="tool room-side"
        title={panel ? t('Esconder la barra') : t('Mostrar la barra')}
        aria-label={panel ? t('Esconder la barra') : t('Mostrar la barra')}
        onClick={() => (panel ? side.close() : side.reopen())}
      >
        {panel ? (
          <PanelRightClose size={17} aria-hidden />
        ) : (
          <PanelRightOpen size={17} aria-hidden />
        )}
      </button>
    </div>
  );
}
