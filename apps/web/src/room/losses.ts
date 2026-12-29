import { t } from '@lume/ui';

import { type NotesState } from './notes';
import { type TechnicianRoom } from './technician-room';

import { type Loss } from '@/components/leave-guard';

/** What only this page has, during the session and after it. */
export function lossesIn(room: TechnicianRoom, notes: NotesState): Loss[] {
  const losses: Loss[] = [];
  if (room.received.unsaved > 0) {
    losses.push({
      text: t('Hay archivos recibidos que no has guardado. Al salir se borran.'),
      save: () => {
        room.received.saveRest();
        return Promise.resolve(true);
      },
    });
  }
  if (notes.status === 'failed') {
    losses.push({
      text: t('Las últimas notas aún no se han podido guardar.'),
      save: notes.flush,
    });
  }
  return losses;
}
