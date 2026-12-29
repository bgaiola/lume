/** The documents, in the order in which every page lists them. Each one is at its name. */
export const legalSlugs = [
  'aviso-legal',
  'privacidad',
  'cookies',
  'condiciones',
  'encargado-tratamiento',
  'cambiar-de-proveedor',
  'seguridad',
] as const;

export type LegalSlug = (typeof legalSlugs)[number];

/** Before an address is taken for the code of a session. */
export function legalSlug(pathname: string): LegalSlug | null {
  const asked = pathname.split('/').find(Boolean)?.toLowerCase();
  return legalSlugs.find((slug) => slug === asked) ?? null;
}
