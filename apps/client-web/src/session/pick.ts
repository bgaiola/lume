import { type ShareSource } from '@lume/protocol';
import { t } from '@lume/ui';

export interface Picked {
  stream: MediaStream;
  source: ShareSource;
  title: string;
}

const cancelled = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === 'NotAllowedError' || error.name === 'AbortError');

/** Null when the person changes their mind. */
export async function pickScreen(): Promise<Picked | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'monitor', frameRate: { ideal: 30 } },
      audio: false,
      // Seeing this same page inside itself helps nobody.
      ...{
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include',
      },
    });
  } catch (error) {
    if (cancelled(error)) {
      return null;
    }
    throw new Error(
      t('Este navegador no ha podido compartir la pantalla. Prueba con Chrome, Edge o Firefox.'),
      { cause: error },
    );
  }
  const [track] = stream.getVideoTracks();
  if (track) {
    // Letters have to stay readable, even if there are fewer pictures.
    track.contentHint = 'detail';
  }
  const surface = track?.getSettings().displaySurface;
  return {
    stream,
    source: surface === 'monitor' ? 'display' : surface === 'window' ? 'window' : 'browser',
    title:
      surface === 'monitor'
        ? t('Toda la pantalla')
        : surface === 'window'
          ? t('Una ventana')
          : t('Una pestaña del navegador'),
  };
}

/** The back camera of a phone, to show a machine, a cable or another screen. */
export async function pickCamera(): Promise<Picked | null> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
    return { stream, source: 'camera', title: t('La cámara') };
  } catch (error) {
    throw new Error(
      cancelled(error)
        ? t('El navegador no deja usar la cámara. Revisa su permiso junto a la dirección.')
        : t('No se ha podido abrir la cámara. Cierra otras aplicaciones que la estén usando.'),
      { cause: error },
    );
  }
}
