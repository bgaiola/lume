/** The documents, in the order in which every page lists them. The address of each is its slug. */
export const LEGAL_LINKS = [
  { slug: 'aviso-legal', label: 'Aviso legal' },
  { slug: 'privacidad', label: 'Privacidad' },
  { slug: 'cookies', label: 'Cookies' },
  { slug: 'condiciones', label: 'Condiciones de contratación' },
  { slug: 'encargado-tratamiento', label: 'Encargo del tratamiento' },
  { slug: 'cambiar-de-proveedor', label: 'Cambiar de proveedor' },
  { slug: 'seguridad', label: 'Seguridad y abusos' },
] as const;

export type LegalSlug = (typeof LEGAL_LINKS)[number]['slug'];

/** Before an address is taken for the code of a session. */
export function legalSlug(pathname: string): LegalSlug | null {
  const asked = pathname.split('/').find(Boolean)?.toLowerCase();
  return LEGAL_LINKS.find(({ slug }) => slug === asked)?.slug ?? null;
}
