/** What a message says, once. Both of its versions are written from here. */
export interface Message {
  subject: string;
  title: string;
  paragraphs: string[];
  /** Something to copy by hand, shown large. */
  code?: string;
  button: { label: string; url: string };
  /** Small print. */
  note: string;
}

const font = 'font-family: Arial, Helvetica, sans-serif; color: #1a1c1b;';
const table = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

/**
 * The one look of every message we send. Tables and inline styles, because
 * Outlook draws with Word and understands little else.
 */
export function renderHtml({ title, paragraphs, code, button, note }: Message): string {
  const row = (style: string, content: string): string =>
    `<tr><td style="${font} ${style}">${content}</td></tr>`;
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width">
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin: 0; padding: 0; background-color: #f6f5f3;">
    <table ${table} width="100%" bgcolor="#f6f5f3">
      <tr><td align="center" style="padding: 32px 16px;">
        <table ${table} width="100%" style="max-width: 480px;">
          ${row('padding: 0 0 16px; font-size: 20px; font-weight: bold;', 'Lume')}
          <tr><td bgcolor="#ffffff" style="padding: 32px; border: 1px solid #d9d7d2;">
            <table ${table} width="100%">
              ${row('padding: 0 0 16px; font-size: 22px; line-height: 28px; font-weight: bold;', escapeHtml(title))}
              ${paragraphs
                .map((text) =>
                  row('padding: 0 0 16px; font-size: 16px; line-height: 24px;', escapeHtml(text)),
                )
                .join('\n              ')}
              ${code ? row('padding: 8px 0 24px; font-size: 32px; line-height: 40px; font-weight: bold; letter-spacing: 6px;', escapeHtml(code)) : ''}
              <tr><td style="padding: 8px 0 0;">
                <table ${table}>
                  <tr><td bgcolor="#b9ff66" style="padding: 14px 24px;">
                    <a href="${escapeHtml(button.url)}" style="${font} font-size: 16px; font-weight: bold; text-decoration: none;">${escapeHtml(button.label)}</a>
                  </td></tr>
                </table>
              </td></tr>
            </table>
          </td></tr>
          ${row('padding: 16px 0 0; font-size: 13px; line-height: 20px;', escapeHtml(note))}
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

/** For those who read their mail as plain text, and for spam filters. */
export function renderText({ title, paragraphs, button, note }: Message): string {
  return [title, ...paragraphs, `${button.label}:\n${button.url}`, note].join('\n\n');
}

/** Names come from people, and from anybody who opens an account. */
function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}
