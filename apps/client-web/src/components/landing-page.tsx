import {
  macosArm64ReleaseVersion,
  windowsX64ReleaseVersion,
  type DesktopPlatform,
  type DesktopVersionsResponse,
} from '@lume/protocol';
import { later, t, Wordmark } from '@lume/ui';
import { ArrowRight, Camera, Download, LogOut, Monitor, MousePointer2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { CodeEntry } from './code-entry';
import { SiteFooter } from './site-footer';

import room from '@/assets/sala.webp';
import { API_BASE, fetchVersions } from '@/lib/api';
import { COMPANY } from '@/lib/company';
import { plans } from '@/lib/plans';

const panelUrl = 'https://app.lumeapp.es/login';

const permissions = [
  {
    icon: Monitor,
    name: later('Tu pantalla'),
    detail: later('Eliges qué enseñas: un monitor, una ventana o lo que ve la cámara de tu móvil.'),
  },
  {
    icon: MousePointer2,
    name: later('Tu ratón y tu teclado'),
    detail: later('Solo si lo permites, y se lo quitas cuando quieras.'),
  },
  {
    icon: Camera,
    name: later('Capturas y grabación'),
    detail: later('Te lo preguntan antes. Si dices que no, te ayudan igual.'),
  },
  {
    icon: LogOut,
    name: later('Salir'),
    detail: later('Un botón lo corta todo en el acto. Sin ti delante no entra nadie.'),
  },
];

/** Only what the product does today. Whatever is announced here can be demanded. */
const abilities: readonly (readonly [string, string])[] = [
  [
    later('Sin instalar nada para ver su pantalla'),
    later(
      'Tu cliente abre un enlace en su navegador. La aplicación solo hace falta para dejarte el ratón y el teclado.',
    ),
  ],
  [
    later('También con la cámara del móvil'),
    later(
      'Para ver una máquina, una pieza o un equipo sin internet. Tocas la imagen y tu cliente ve dónde señalas.',
    ),
  ],
  [
    later('Vuelve sola si se corta'),
    later(
      'Si a uno de los dos le falla la conexión, la sesión espera y sigue donde estaba, con el mismo código.',
    ),
  ],
  [later('Chat y voz'), later('Os escribís o habláis dentro de la sesión, sin otra llamada.')],
  [
    later('Archivos y portapapeles'),
    later(
      'Archivos en los dos sentidos, hasta 1 GB cada uno. Con la aplicación, copias en un equipo y pegas en el otro.',
    ),
  ],
  [
    later('Varios monitores'),
    later('Con la aplicación cambias de uno a otro sin empezar de nuevo.'),
  ],
  [
    later('Capturas y grabación en vídeo'),
    later('Con el permiso de tu cliente. Se guardan en tu ordenador, no en el nuestro.'),
  ],
  [
    later('Historial de lo que se permitió'),
    later(
      'Quién atendió, cuánto duró, qué permisos hubo y cómo quedó. Con un informe para enviar.',
    ),
  ],
  [
    later('Para todo el equipo'),
    later('Invitas a tus compañeros y decides qué puede hacer cada persona.'),
  ],
  [
    later('Dentro de tu programa'),
    later(
      'Abre la sesión desde una incidencia y recibe el resultado. Con claves para conectar otros programas.',
    ),
  ],
];

const installers: readonly {
  platform: DesktopPlatform;
  name: string;
  needs: string;
  version?: string;
}[] = [
  {
    platform: 'windows-x64',
    name: 'Windows',
    needs: later('Windows 10 u 11 de 64 bits'),
    version: windowsX64ReleaseVersion,
  },
  {
    platform: 'macos-arm64',
    name: 'Mac',
    needs: later('macOS 13 o posterior, con procesador Apple'),
    version: macosArm64ReleaseVersion.replace(/-r\d+$/, ''),
  },
  { platform: 'linux-x64', name: 'Linux', needs: later('Ubuntu o Debian, con sesión X11') },
];

const questions: readonly (readonly [string, string])[] = [
  [
    later('¿Tengo que instalar algo para que me ayuden?'),
    later(
      'Para enseñar tu pantalla, no: basta el navegador del ordenador. Si el técnico tiene que usar tu ratón y tu teclado, hace falta la aplicación. Con el móvil no se puede enseñar la pantalla, pero sí lo que tienes delante, con la cámara.',
    ),
  ],
  [
    later('¿Puede entrar el técnico cuando no estoy?'),
    later(
      'No. Tienes que estar delante y aceptar. El código caduca a los 15 minutos si nadie entra, y al terminar la sesión deja de servir.',
    ),
  ],
  [
    later('¿Cómo sé que es mi técnico?'),
    later(
      'Antes de entrar ves su nombre y su empresa, pero eso lo escribe quien atiende. Entra solo si has pedido tú la ayuda. Si dudas, cuelga y llama al teléfono de siempre.',
    ),
  ],
  [
    later('¿Qué queda guardado de la sesión?'),
    later(
      'Quién te atendió, cuándo, desde qué tipo de equipo, qué permitiste y las notas de tu técnico. Lo que se ve en la pantalla, los mensajes y los archivos van cifrados de un equipo al otro, y Lume no los guarda.',
    ),
  ],
  [
    later('¿Dónde están las capturas y las grabaciones?'),
    later(
      'En el ordenador de tu técnico, y solo si las permitiste. Pídeselas a su empresa si quieres una copia o que las borre.',
    ),
  ],
];

const contact = (subject: string) =>
  `mailto:${COMPANY.supportEmail}?subject=${encodeURIComponent(subject)}`;

export function LandingPage(): JSX.Element {
  useEffect(() => {
    document.title = `Lume · ${t('Asistencia remota')}`;
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute(
        'content',
        t(
          'Recibe ayuda en tu ordenador o tu móvil con un código. Tú decides qué se ve y qué se toca. Y si das soporte, atiende a tus clientes desde el navegador.',
        ),
      );
  }, []);
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a href="/" aria-label={t('Lume, inicio')}>
            <Wordmark />
          </a>
          <nav className="site-nav" aria-label="Lume">
            <a href="#soporte">{t('Dar soporte')}</a>
            <a href="#precios">{t('Precios')}</a>
            <a href="#descargas">{t('Descargas')}</a>
            <a className="action-secondary" href={panelUrl}>
              {t('Entrar en el panel')}
            </a>
          </nav>
        </div>
      </header>
      <main>
        <section className="entry-band" aria-labelledby="entry-title">
          <div className="frame entry-layout">
            <div>
              <h1 id="entry-title" className="entry-title">
                {t('Recibir asistencia')}
              </h1>
              <p className="entry-description">
                {t('Escribe el código que te ha dado tu técnico para abrir la sesión.')}
              </p>
              <CodeEntry />
              <p className="entry-warning">
                <strong>{t('¿Te ha llamado alguien que no esperabas? Cuelga.')}</strong>{' '}
                {t(
                  'Ningún banco, ni la policía, ni una empresa de informática te llama para entrar en tu equipo.',
                )}
              </p>
            </div>
            <section className="permission-guide" aria-labelledby="permissions-heading">
              <h2 id="permissions-heading" className="section-title">
                {t('Tú das permiso')}
              </h2>
              <ul>
                {permissions.map(({ icon: Icon, name, detail }) => (
                  <li key={name}>
                    <Icon aria-hidden size={21} />
                    <div>
                      <h3>{t(name)}</h3>
                      <p>{t(detail)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </section>

        <section id="soporte" className="frame site-section" aria-labelledby="support-title">
          <div className="site-section-head">
            <h2 id="support-title" className="site-title">
              {t('Atiende a tus clientes sin moverte')}
            </h2>
            <p>
              {t(
                'Trabajas desde el navegador. Mandas un enlace, tu cliente lo abre y lo resolvéis juntos.',
              )}
            </p>
            <a className="action-primary" href={panelUrl}>
              {t('Empezar gratis')} <ArrowRight size={17} aria-hidden />
            </a>
          </div>
          <img
            className="site-picture"
            src={room}
            width={1920}
            height={1101}
            loading="lazy"
            alt={t(
              'La sala de una sesión: a la izquierda la pantalla del cliente con un presupuesto, arriba las herramientas para controlar, capturar y grabar, y a la derecha el chat.',
            )}
          />
          <dl className="abilities">
            {abilities.map(([name, detail]) => (
              <div key={name}>
                <dt>{t(name)}</dt>
                <dd>{t(detail)}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="precios" className="site-band" aria-labelledby="prices-title">
          <div className="frame site-section">
            <div className="site-section-head">
              <h2 id="prices-title" className="site-title">
                {t('Precios')}
              </h2>
              <p>
                {t(
                  'Para empresas y profesionales. IVA no incluido. Quien recibe la ayuda no paga nada.',
                )}
              </p>
            </div>
            <div className="plans">
              {plans.map(({ name, price, unit, includes }) => (
                <section key={name} aria-label={t('Plan {name}', { name })}>
                  <h3>{name}</h3>
                  <p className="plan-price">
                    <strong>{price}</strong> {t(unit)}
                  </p>
                  <ul>
                    {includes.map((item) => (
                      <li key={item}>{t(item)}</li>
                    ))}
                  </ul>
                  <a
                    className="action-secondary"
                    href={
                      name === 'Free' ? panelUrl : contact(t('Contratar Lume {name}', { name }))
                    }
                  >
                    {name === 'Free' ? t('Empezar gratis') : t('Escríbenos para contratar')}
                  </a>
                </section>
              ))}
            </div>
          </div>
        </section>

        <Installers />

        <section id="preguntas" className="site-band" aria-labelledby="questions-title">
          <div className="frame site-section">
            <h2 id="questions-title" className="site-title">
              {t('Preguntas de quien recibe la ayuda')}
            </h2>
            <div className="questions">
              {questions.map(([question, answer]) => (
                <details key={question}>
                  <summary>{t(question)}</summary>
                  <p>{t(answer)}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

function Installers() {
  const [versions, setVersions] = useState<DesktopVersionsResponse['versions']>({});
  useEffect(() => {
    // Without an answer, what this page knew when it was published is shown.
    void fetchVersions()
      .then((answer) => setVersions(answer.versions))
      .catch(() => undefined);
  }, []);
  return (
    <section id="descargas" className="frame site-section" aria-labelledby="downloads-title">
      <div className="site-section-head">
        <h2 id="downloads-title" className="site-title">
          {t('Aplicación para el ordenador')}
        </h2>
        <p>
          {t(
            'La instala quien recibe la ayuda, cuando el técnico tiene que usar su ratón y su teclado.',
          )}
        </p>
      </div>
      <ul className="installers">
        {installers.map(({ platform, name, needs, version }) => {
          const current = versions[platform] ?? version;
          return (
            <li key={platform}>
              <a href={`${API_BASE}/downloads/desktop/${platform}`}>
                <span>
                  <strong>{name}</strong>
                  <small>{t(needs)}</small>
                </span>
                <span className="installer-get">
                  {current && <small>{t('Versión {version}', { version: current })}</small>}
                  <Download size={19} aria-hidden />
                  <span className="sr-only">{t('Descargar')}</span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <p className="text-ink-secondary">
        {t(
          '¿Un Mac con procesador Intel, o Linux con Wayland? Entra con el código desde el navegador: podrás enseñar la pantalla.',
        )}
      </p>
    </section>
  );
}
