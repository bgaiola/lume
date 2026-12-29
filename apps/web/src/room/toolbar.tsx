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
import { type ButtonHTMLAttributes } from 'react';

import { type RecordingState } from './recording';

import { Menu, type MenuItem } from '@/components/ui/menu';

interface ToolProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  on?: boolean;
}

export function Tool({ icon: Icon, label, on, ...props }: ToolProps): JSX.Element {
  return (
    <button type="button" className="tool" aria-pressed={on} title={label} {...props}>
      <Icon size={17} aria-hidden />
      <span>{label}</span>
    </button>
  );
}

/** Something the customer has to allow: ask, wait, use, give back. */
function PermissionTool({
  permission,
  icon,
  label,
  onLabel,
  disabled,
  onAsk,
  onStop,
}: {
  permission: Permission;
  icon: LucideIcon;
  label: string;
  onLabel: string;
  disabled: boolean;
  onAsk: () => void;
  onStop: () => void;
}) {
  if (permission === 'asked') {
    return (
      <Tool
        icon={Hand}
        label={t('Esperando permiso')}
        data-asked
        title={t('Pulsa para retirar la petición')}
        onClick={onStop}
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
      onClick={on ? onStop : onAsk}
    />
  );
}

export interface ToolbarProps {
  /** Somebody is there and their screen can be seen. */
  ready: boolean;
  permissions: { control: Permission; capture: Permission; record: Permission; clipboard: Permission; display: Permission };
  recording: RecordingState;
  recordable: boolean;
  monitors: readonly MenuItem[];
  keys: readonly MenuItem[];
  microphone: 'off' | 'asking' | 'on' | 'blocked';
  /** The customer's version can hear and be heard. */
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
  return (
    <div className="room-tools" role="group" aria-label={t('Herramientas')}>
      <PermissionTool
        permission={permissions.control}
        icon={MousePointer2}
        label={t('Controlar')}
        onLabel={t('Dejar el control')}
        disabled={!ready}
        onAsk={() => props.onControl(true)}
        onStop={() => props.onControl(false)}
      />
      {controlling && props.onScreenKeyboard && (
        <Tool icon={Keyboard} label={t('Teclado')} onClick={props.onScreenKeyboard} />
      )}
      {controlling && keys.length > 0 && (
        <Menu label={t('Teclas')} icon={<Keyboard size={17} aria-hidden />} items={keys} />
      )}
      {monitors.length > 1 &&
        (permissions.display === 'asked' ? (
          <Tool icon={Monitor} label={t('Esperando permiso')} data-asked disabled />
        ) : (
          <Menu label={t('Monitor')} icon={<Monitor size={17} aria-hidden />} items={monitors} />
        ))}
      {permissions.capture === 'asked' ? (
        <Tool icon={Hand} label={t('Esperando permiso')} data-asked onClick={props.onCapture} />
      ) : (
        <Tool icon={Camera} label={t('Capturar')} disabled={!ready} onClick={props.onCapture} />
      )}
      {recordable &&
        (recordingNow ? (
          <>
            <Tool
              icon={Square}
              label={t('Parar {time}', { time: formatClock(recording.seconds) })}
              aria-label={t('Parar la grabación')}
              data-recording={recording.status}
              onClick={() => props.onRecord(false)}
            />
            <Tool
              icon={recording.status === 'paused' ? Play : Pause}
              label={recording.status === 'paused' ? t('Seguir') : t('Pausar')}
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
          onAsk={() => props.onClipboard(true)}
          onStop={() => props.onClipboard(false)}
        />
      )}
      {props.talks && (
        <Tool
          icon={microphone === 'on' ? Mic : MicOff}
          label={microphone === 'on' ? t('Silenciar') : t('Hablar')}
          on={microphone === 'on'}
          disabled={microphone === 'asking'}
          onClick={() => props.onMicrophone(microphone !== 'on')}
        />
      )}
      {ready && (
        <Menu
          label={t('Vista')}
          icon={<ZoomIn size={17} aria-hidden />}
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
          onClick={props.onFullscreen}
        />
      )}
    </div>
  );
}
