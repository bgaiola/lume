import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';

export function SessionInvitation({ code, joinUrl }: { code: string; joinUrl: string }) {
  const [notice, setNotice] = useState('');

  async function copy(value: string, success: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(success);
    } catch {
      setNotice('Mantén pulsado el código o el enlace para copiarlo.');
    }
  }

  return (
    <section className="grid gap-4 bg-card p-5 text-foreground sm:grid-cols-[auto_1fr] sm:items-center">
      <QRCodeSVG
        value={joinUrl}
        size={112}
        marginSize={4}
        role="img"
        aria-label="Código QR de la invitación"
      />
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">Esperando al cliente...</h2>
        <p className="text-sm text-ink-secondary">Comparte este código o enlace con tu cliente.</p>
        <p className="my-2 select-all font-mono text-3xl tracking-widest">{code}</p>
        <p className="select-all break-all text-sm">{joinUrl}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="action-secondary"
            onClick={() => void copy(code, 'Código copiado.')}
          >
            Copiar código
          </button>
          <button
            type="button"
            className="action-secondary"
            onClick={() => void copy(joinUrl, 'Enlace copiado.')}
          >
            Copiar enlace
          </button>
        </div>
        {notice && (
          <p role="status" className="mt-2 text-sm">
            {notice}
          </p>
        )}
      </div>
    </section>
  );
}
