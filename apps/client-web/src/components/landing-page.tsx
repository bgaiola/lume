import { macosArm64ReleaseVersion } from '@lume/protocol';
import { ArrowRight, Camera, Download, Monitor, MousePointer2 } from 'lucide-react';

import { CodeEntry } from './code-entry';
import { LEGAL_LINKS } from './legal';
import { LumeMark } from './lume-mark';

import { COMPANY, formattedAddress } from '@/lib/company';
import { env } from '@/lib/env';

const panelUrl = 'https://app.lumeapp.es/login';
interface PricingPlan {
  name: string;
  price: string;
  priceSuffix?: string;
  cta: string;
  features: { label: string; included: boolean; soon?: boolean }[];
}

/**
 * Plans as advertised.
 *
 * Anything not built yet carries `soon`. Selling recording, file transfer,
 * multi-monitor, annotations or a trial that does not exist is misleading
 * advertising under Ley 3/1991 and the TRLGDCU, and the seller on the hook is
 * Ardis Software, S.L. Nothing here loses its `soon` flag until the feature
 * actually ships.
 */
const PLANS: PricingPlan[] = [
  {
    name: 'Free',
    price: '0€',
    priceSuffix: 'siempre',
    cta: 'Empezar gratis',
    features: [
      { label: '1 técnico', included: true },
      { label: '5 sesiones / mes', included: true },
      { label: 'Sin instalación para tu cliente', included: true },
      { label: 'Apps de escritorio Mac, Windows, Linux', included: true },
      { label: 'Cifrado WebRTC + TURN', included: true },
      { label: 'Grabación de sesiones', included: false },
      { label: 'Copilot IA', included: false, soon: true },
    ],
  },
  {
    name: 'Pro',
    price: '9€',
    priceSuffix: '/usuario/mes',
    cta: 'Apúntate a la lista',
    features: [
      { label: 'Sesiones ilimitadas', included: true },
      { label: 'Historial de sesiones', included: true },
      { label: 'Soporte prioritario por email', included: true },
      { label: 'Control del teclado y el ratón', included: true, soon: true },
      { label: 'Multimonitor', included: true, soon: true },
      { label: 'Transferencia de archivos', included: true, soon: true },
      { label: 'Grabación de sesiones', included: true, soon: true },
      { label: 'Anotaciones sobre la pantalla', included: true, soon: true },
    ],
  },
  {
    name: 'Team',
    price: '19€',
    priceSuffix: '/usuario/mes',
    cta: 'Hablar con ventas',
    features: [
      { label: 'Todo lo de Pro', included: true },
      { label: 'Copilot IA durante la sesión', included: true, soon: true },
      { label: 'Marketplace de automatizaciones', included: true, soon: true },
      { label: 'Roles y permisos por equipo', included: true, soon: true },
      { label: 'SSO (Google, Microsoft)', included: true, soon: true },
      { label: 'SLA 99.9% + soporte 24/7', included: true, soon: true },
    ],
  },
];

const downloads = [
  { platform: 'macos-arm64', name: 'macOS', detail: `Apple Silicon · DMG · ${macosArm64ReleaseVersion}` },
  { platform: 'windows-x64', name: 'Windows', detail: '10 y 11 de 64 bits · MSI' },
  { platform: 'linux-x64', name: 'Linux', detail: 'Debian y Ubuntu con X11 · DEB' },
];

const permissions = [
  { icon: Monitor, name: 'Compartir pantalla', detail: 'Elige qué verá tu técnico.' },
  {
    icon: MousePointer2,
    name: 'Ratón y teclado',
    detail: 'Permite el control de una ventana en la app.',
  },
  { icon: Camera, name: 'Capturas y grabación', detail: 'Tú decides cada permiso por separado.' },
];

export function LandingPage(): JSX.Element {
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a className="wordmark" href="/" aria-label="Lume, inicio">
            <LumeMark />
            Lume
          </a>
          <nav className="flex items-center gap-6 text-sm" aria-label="Producto">
            <a className="hidden hover:underline md:inline" href="#precios">
              Precios
            </a>
            <a className="hidden hover:underline sm:inline" href="#descargas">
              Descargas
            </a>
            <a className="action-secondary" href={panelUrl}>
              Panel del técnico <ArrowRight size={16} aria-hidden />
            </a>
          </nav>
        </div>
      </header>
      <main>
        <section className="entry-band" aria-labelledby="entry-title">
          <div className="frame entry-layout">
            <div>
              <h1 id="entry-title" className="entry-title">
                Recibir
                <br />
                asistencia.
              </h1>
              <p className="entry-description">
                Introduce el código que te ha dado tu técnico para abrir la sesión.
              </p>
              <CodeEntry />
            </div>
            <aside id="features" className="permission-guide" aria-labelledby="permissions-heading">
              <h2 id="permissions-heading" className="section-title">
                Tú das permiso
              </h2>
              <ul className="mt-4 divide-y divide-line">
                {permissions.map(({ icon: Icon, name, detail }) => (
                  <li key={name} className="flex items-start gap-4 py-4">
                    <Icon aria-hidden size={21} className="mt-0.5 shrink-0" />
                    <div>
                      <h3 className="font-semibold">{name}</h3>
                      <p className="mt-1 text-sm text-ink-secondary">{detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <a className="text-link mt-1 text-sm" href="#faq">
                Preguntas frecuentes <ArrowRight size={15} aria-hidden />
              </a>
            </aside>
          </div>
        </section>
        <section id="descargas" className="frame product-section" aria-labelledby="download-title">
          <div>
            <h2 id="download-title" className="section-title">
              Aplicación de escritorio
            </h2>
            <p className="mt-3 max-w-sm text-ink-secondary">
              Para compartir una ventana y permitir que el técnico use el ratón y el teclado.
            </p>
          </div>
          <div className="divide-y divide-line border-y border-line">
            {downloads.map((d) => (
              <a
                key={d.platform}
                download
                href={`${env.apiUrl.replace(/\/$/, '')}/v1/downloads/desktop/${d.platform}`}
                className="download-row"
              >
                <span>
                  <strong>{d.name}</strong>
                  <small>{d.detail}</small>
                </span>
                <Download size={19} aria-hidden />
              </a>
            ))}
          </div>
        </section>
        <section id="precios" className="border-y border-line bg-card">
          <div className="frame py-12 md:py-16">
            <h2 className="section-title">Planes para técnicos</h2>
            <p className="mt-2 text-sm text-ink-secondary">
              Precios por usuario y mes, IVA no incluido.
            </p>
            <div className="mt-7 grid gap-x-8 gap-y-7 sm:grid-cols-3">
              {PLANS.map((plan) => (
                <div key={plan.name} className="border-t border-line pt-4">
                  <h3 className="text-lg font-semibold">{plan.name}</h3>
                  <p className="my-2">
                    <strong className="text-3xl tracking-tight">{plan.price}</strong>{' '}
                    <span className="text-sm text-ink-secondary">{plan.priceSuffix}</span>
                  </p>
                  <details className="my-3">
                    <summary className="cursor-pointer py-2 text-sm">Ver prestaciones</summary>
                    <ul className="space-y-2 pb-3 text-sm text-ink-secondary">
                      {plan.features.map((f) => (
                        <li key={f.label}>
                          {f.label}
                          {f.soon ? ' (previsto)' : !f.included ? ' (no incluido)' : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                  <a
                    className="text-link text-sm font-semibold"
                    href={
                      plan.name === 'Free'
                        ? panelUrl
                        : `mailto:${COMPANY.supportEmail}?subject=Lume%20${plan.name}`
                    }
                  >
                    {plan.cta}
                    <ArrowRight size={15} aria-hidden />
                  </a>
                </div>
              ))}
            </div>
            <p className="mt-8 text-sm text-ink-secondary">
              Consulta las{' '}
              <a className="underline" href="/condiciones">
                condiciones de contratación
              </a>
              , la{' '}
              <a className="underline" href="/privacidad">
                política de privacidad
              </a>{' '}
              y el{' '}
              <a className="underline" href="/encargado-tratamiento">
                contrato de tratamiento de datos
              </a>
              .
            </p>
          </div>
        </section>
        <section id="faq" className="frame product-section">
          <h2 className="section-title">Preguntas frecuentes</h2>
          <div className="divide-y divide-line border-y border-line">
            {[
              [
                '¿Tengo que instalar la aplicación?',
                'En un navegador de ordenador puedes compartir la pantalla. Para dar control de una ventana al técnico necesitas la aplicación compatible.',
              ],
              [
                '¿Cómo detengo una sesión?',
                'Pulsa «Finalizar compartición» cuando quieras. También puedes retirar el control o detener una grabación por separado.',
              ],
              [
                '¿Dónde quedan las capturas y grabaciones?',
                'Se guardan en el equipo del técnico tras tu autorización.',
              ],
              [
                '¿Para qué sirve la IA?',
                'Ayuda al técnico a resumir sus notas en el equipo. Si el navegador carece del modelo, puede extraer las frases clave.',
              ],
            ].map(([q, answer]) => (
              <details key={q} className="py-1">
                <summary className="cursor-pointer py-3 font-medium">{q}</summary>
                <p className="pb-4 text-ink-secondary">{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer className="border-t border-line bg-card">
        <div className="frame grid gap-6 py-9 text-sm sm:grid-cols-2">
          <div>
            <span className="wordmark">
              <LumeMark size={25} />
              Lume
            </span>
            <p className="mt-3 text-ink-secondary">
              {COMPANY.productName} es un servicio de{' '}
              <a href={COMPANY.website} className="underline">
                {COMPANY.legalName}
              </a>{' '}
              ({COMPANY.tradeName}), NIF {COMPANY.taxId}.<br />
              {formattedAddress()}.<br />
              <a className="underline" href={`mailto:${COMPANY.email}`}>
                {COMPANY.email}
              </a>
            </p>
          </div>
          <nav
            className="flex flex-wrap content-start gap-x-5 gap-y-3 sm:justify-end"
            aria-label="Legal y soporte"
          >
            {LEGAL_LINKS.map((l) => (
              <a key={l.slug} className="text-link" href={`/${l.slug}`}>
                {l.label}
              </a>
            ))}
            <a className="text-link" href={`mailto:${COMPANY.supportEmail}`}>
              Contacto y soporte
            </a>
            <a className="text-link" href="https://github.com/bgaiola/lume">
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </>
  );
}
