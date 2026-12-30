import { formatClock, t } from '@lume/ui';
import { type Permission } from '@lume/webrtc';
import {
  Camera,
  Circle,
  Clipboard,
  Hand,
  Keyboard,
  Maximize,
  Mic,
  MicOff,
  Minimize,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  Square,
  ZoomIn,
  type LucideIcon,
} from 'lucide-react';
import { useRef, type ButtonHTMLAttributes } from 'react';

import { useNamesThatFit } from './names-that-fit';
import { type RecordingState } from './recording';

import { Menu, type MenuItem } from '@/components/ui/menu';

/**
 * When there is no room for every name: `first` keeps it to the end, because it
 * says what is going on. `last` is the first one to become just a picture.
 */
export type NameKept = 'first' | 'middle' | 'last';

interface ToolProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  on?: boolean;
  kept?: NameKept;
}

export function Tool({ icon: Icon, label, on, kept, ...props }: ToolProps): JSX.Element {
  return (
    <button
      type="button"
      className="tool"
      aria-pressed={on}
      title={label}
      data-kept={kept}
      {...props}
    >
      <Icon size={17} aria-hidden />
      <span>{label}</span>
    </button>
  );
}

/** The second half of a double click would undo what the first one has just done. */
const doubleClickMs = 600;

/** Something the customer has to allow: ask, wait, use, give back. */
function PermissionTool({
  permission,
  icon,
  label,
  onLabel,
  disabled,
  kept,
  onAsk,
  onStop,
}: {
  permission: Permission;
  icon: LucideIcon;
  label: string;
  onLabel: string;
  disabled: boolean;
  kept?: NameKept;
  onAsk: () => void;
  onStop: () => void;
}) {
  const pressedAt = useRef(-Infinity);
  const once = (run: () => void) => () => {
    const now = performance.now();
    if (now - pressedAt.current > doubleClickMs) {
      pressedAt.current = now;
      run();
    }
  };
  if (permission === 'asked') {
    return (
      <Tool
        icon={Hand}
        label={t('Esperando permiso')}
        data-asked
        kept="first"
        title={t('Pulsa para retirar la petición')}
        onClick={once(onStop)}
      />
    );
  }
  const on = permission === 'granted';
  return (
    <Tool
      icon={icon}
      label={on ? onLabel : label}
      on={on}
      disabled={disabled && !on}
      kept={kept}
      onClick={once(on ? onStop : onAsk)}
    />
  );
}

export interface ToolbarProps {
  /** Somebody is there and their screen can be seen. */
  ready: boolean;
  permissions: {
    control: Permission;
    capture: Permission;
    record: Permission;
    clipboard: Permission;
    display: Permission;
  };
  recording: RecordingState;
  recordable: boolean;
  monitors: readonly MenuItem[];
  keys: readonly MenuItem[];
  microphone: 'off' | 'asking' | 'on' | 'blocked';
  /** The customer's version can hear and be heard, or this microphone is still open. */
  talks: boolean;
  /** Theirs can share the clipboard. */
  clipboard: boolean;
  view: 'whole' | 'actual' | 'custom';
  fullscreen: boolean | null;
  /** On a phone or a tablet there is no keyboard until somebody opens it. */
  onScreenKeyboard: (() => void) | null;
  onControl: (on: boolean) => void;
  onCapture: () => void;
  onRecord: (on: boolean) => void;
  onPause: (on: boolean) => void;
  onClipboard: (on: boolean) => void;
  onMicrophone: (on: boolean) => void;
  onView: (view: 'whole' | 'actual') => void;
  onFullscreen: () => void;
}

export function Toolbar(props: ToolbarProps): JSX.Element {
  const { ready, permissions, recording, recordable, monitors, keys, microphone } = props;
  const controlling = permissions.control === 'granted';
  const recordingNow = recording.status === 'recording' || recording.status === 'paused';
  const row = useNamesThatFit();
  return (
    <div ref={row} className="room-tools" role="group" aria-label={t('Herramientas')}>
      <PermissionTool
        permission={permissions.control}
        icon={MousePointer2}
        label={t('Controlar')}
        onLabel={t('Dejar el control')}
        disabled={!ready}
        kept="first"
        onAsk={() => props.onControl(true)}
        onStop={() => props.onControl(false)}
      />
      {controlling && props.onScreenKeyboard && (
        <Tool icon={Keyboard} label={t('Teclado')} kept="middle" onClick={props.onScreenKeyboard} />
      )}
      {controlling && keys.length > 0 && (
        <Menu
          label={t('Teclas')}
          icon={<Keyboard size={17} aria-hidden />}
          items={keys}
          kept="middle"
        />
      )}
      {monitors.length > 1 &&
        (permissions.display === 'asked' ? (
          <Tool icon={Monitor} label={t('Esperando permiso')} data-asked kept="first" disabled />
        ) : (
          <Menu
            label={t('Monitor')}
            icon={<Monitor size={17} aria-hidden />}
            items={monitors}
            kept="middle"
          />
        ))}
      <PermissionTool
        // Once allowed, it takes another one. There is nothing to leave on or off.
        permission={permissions.capture === 'asked' ? 'asked' : 'none'}
        icon={Camera}
        label={t('Capturar')}
        onLabel={t('Capturar')}
        disabled={!ready}
        kept="last"
        onAsk={props.onCapture}
        onStop={props.onCapture}
      />
      {recordable &&
        (recordingNow ? (
          <>
            <Tool
              icon={Square}
              label={t('Parar {time}', { time: formatClock(recording.seconds) })}
              aria-label={t('Parar la grabación')}
              data-recording={recording.status}
              kept="first"
              onClick={() => props.onRecord(false)}
            />
            <Tool
              icon={recording.status === 'paused' ? Play : Pause}
              label={recording.status === 'paused' ? t('Seguir') : t('Pausar')}
              kept="last"
              onClick={() => props.onPause(recording.status !== 'paused')}
            />
          </>
        ) : (
          <PermissionTool
            permission={permissions.record}
            icon={Circle}
            label={t('Grabar')}
            onLabel={t('Preparando la grabación')}
            disabled={!ready || recording.status === 'saving'}
            kept="middle"
            onAsk={() => props.onRecord(true)}
            onStop={() => props.onRecord(false)}
          />
        ))}
      {props.clipboard && (
        <PermissionTool
          permission={permissions.clipboard}
          icon={Clipboard}
          label={t('Portapapeles')}
          onLabel={t('Portapapeles compartido')}
          disabled={!ready}
          kept="last"
          onAsk={() => props.onClipboard(true)}
          onStop={() => props.onClipboard(false)}
        />
      )}
      {props.talks && (
        <Tool
          icon={microphone === 'on' ? Mic : MicOff}
          label={microphone === 'on' ? t('Silenciar') : t('Hablar')}
          on={microphone === 'on'}
          kept="last"
          disabled={microphone === 'asking'}
          onClick={() => props.onMicrophone(microphone !== 'on')}
        />
      )}
      {ready && (
        <Menu
          label={t('Vista')}
          icon={<ZoomIn size={17} aria-hidden />}
          kept="last"
          items={[
            {
              label: t('Pantalla entera'),
              checked: props.view === 'whole',
              onSelect: () => props.onView('whole'),
            },
            {
              label: t('Tamaño real'),
              checked: props.view === 'actual',
              onSelect: () => props.onView('actual'),
            },
          ]}
        />
      )}
      {props.fullscreen !== null && (
        <Tool
          icon={props.fullscreen ? Minimize : Maximize}
          label={props.fullscreen ? t('Salir de pantalla completa') : t('Pantalla completa')}
          kept="last"
          onClick={props.onFullscreen}
        />
      )}
    </div>
  );
}
