import { type Place } from './picture';

/** How the picture is placed on the stage. `zoom` 1 shows all of it. */
export interface View {
  zoom: number;
  x: number;
  y: number;
}
interface Size {
  width: number;
  height: number;
}

export const wholePicture: View = { zoom: 1, x: 0, y: 0 };
const largestZoom = 8;

function keepInside({ zoom, x, y }: View, stage: Size): View {
  const inside = (value: number, size: number) => Math.min(0, Math.max(size * (1 - zoom), value));
  return { zoom, x: inside(x, stage.width), y: inside(y, stage.height) };
}

/** Closer or further, keeping still the point under the fingers. */
export function zoomAt(view: View, stage: Size, at: Place, factor: number): View {
  const zoom = Math.min(largestZoom, Math.max(1, view.zoom * factor));
  const ratio = zoom / view.zoom;
  return keepInside(
    { zoom, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio },
    stage,
  );
}

export const panBy = (view: View, stage: Size, dx: number, dy: number): View =>
  keepInside({ zoom: view.zoom, x: view.x + dx, y: view.y + dy }, stage);

/** The zoom at which one pixel there is one pixel here. */
export function actualSizeZoom(stage: Size, picture: Size, pixelRatio: number): number {
  if (!picture.width || !picture.height || !stage.width || !stage.height) {
    return 1;
  }
  const fitted = Math.min(stage.width / picture.width, stage.height / picture.height);
  return Math.min(largestZoom, Math.max(1, 1 / (fitted * pixelRatio)));
}

const edge = 40;
const fastest = 14;

/** With the pointer next to an edge, the hidden part on that side comes into view. */
export function edgePan(stage: Size, pointer: Place): { dx: number; dy: number } {
  const push = (value: number, size: number) => {
    if (value < edge) {
      return Math.round(((edge - Math.max(0, value)) / edge) * fastest);
    }
    return value > size - edge
      ? -Math.round(((Math.min(size, value) - (size - edge)) / edge) * fastest)
      : 0;
  };
  return { dx: push(pointer.x, stage.width) || 0, dy: push(pointer.y, stage.height) || 0 };
}
