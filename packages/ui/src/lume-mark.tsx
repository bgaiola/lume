/** `import.meta.env` belongs to Vite. Both applications serve the icon next to their page. */
const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';

export function LumeMark({ size = 28 }: { size?: number }): JSX.Element {
  return <img src={`${base}favicon.svg`} alt="" width={size} height={size} />;
}

export function Wordmark(): JSX.Element {
  return (
    <span className="wordmark">
      <LumeMark />
      <span>Lume</span>
    </span>
  );
}
