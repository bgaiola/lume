import {
  macosArm64ReleaseVersion,
  windowsX64ReleaseVersion,
  type DesktopPlatform,
  type DesktopVersionsResponse,
} from '@lume/protocol';
import { Wordmark } from '@lume/ui';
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
    name: 'Tu pantalla',
    detail: 'Eliges qué enseñas: un monitor, una ventana o lo que ve la cámara de tu móvil.',
  },
  {
    icon: MousePointer2,
    name: 'Tu ratón y tu teclado',
    detail: 'Solo si lo permites, y se lo quitas cuando quieras.',
  },
  {
    icon: Camera,
    name: 'Capturas y grabación',
    detail: 'Te lo preguntan antes. Si dices que no, te ayudan igual.',
  },
  {
    icon: LogOut,
    name: 'Salir',
    detail: 'Un botón lo corta todo en el acto. Sin ti delante no entra nadie.',
  },
];

/** Only what the product does today. Whatever is announced here can be demanded. */
const abilities: readonly (readonly [string, string])[] = [
  [
    'Sin instalar nada para ver su pantalla',
    'Tu cliente abre un enlace en su navegador. La aplicación solo hace falta para dejarte el ratón y el teclado.',
  ],
  [
    'También con la cámara del móvil',
    'Para ver una máquina, una pieza o un equipo sin internet. Tocas la imagen y tu cliente ve dónde señalas.',
  ],
  [
    'Vuelve sola si se corta',
    'Si a uno de los dos le falla la conexión, la sesión espera y sigue donde estaba, con el mismo código.',
  ],
  ['Chat y voz', 'Os escribís o habláis dentro de la sesión, sin otra llamada.'],
  [
    'Archivos y portapapeles',
    'Archivos en los dos sentidos, hasta 1 GB cada uno. Con la aplicación, copias en un equipo y pegas en el otro.',
  ],
  ['Varios monitores', 'Con la aplicación cambias de uno a otro sin empezar de nuevo.'],
  [
    'Capturas y grabación en vídeo',
    'Con el permiso de tu cliente. Se guardan en tu ordenador, no en el nuestro.',
  ],
  [
    'Historial de lo que se permitió',
    'Quién atendió, cuánto duró, qué permisos hubo y cómo quedó. Con un informe para enviar.',
  ],
  ['Para todo el equipo', 'Invitas a tus compañeros y decides qué puede hacer cada persona.'],
  [
    'Dentro de tu programa',
    'Abre la sesión desde una incidencia y recibe el resultado. Con claves para conectar otros programas.',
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
    needs: 'Windows 10 u 11 de 64 bits',
    version: windowsX64ReleaseVersion,
  },
  {
    platform: 'macos-arm64',
    name: 'Mac',
    needs: 'macOS 13 o posterior, con procesador Apple',
    version: macosArm64ReleaseVersion.replace(/-r\d+$/, ''),
  },
  { platform: 'linux-x64', name: 'Linux', needs: 'Ubuntu o Debian, con sesión X11' },
];

const questions: readonly (readonly [string, string])[] = [
  [
    '¿Tengo que instalar algo para que me ayuden?',
    'Para enseñar tu pantalla, no: basta el navegador del ordenador. Si el técnico tiene que usar tu ratón y tu teclado, hace falta la aplicación. Con el móvil no se puede enseñar la pantalla, pero sí lo que tienes delante, con la cámara.',
  ],
  [
    '¿Puede entrar el técnico cuando no estoy?',
    'No. Tienes que estar delante y aceptar. El código caduca a los 15 minutos si nadie entra, y al terminar la sesión deja de servir.',
  ],
  [
    '¿Cómo sé que es mi técnico?',
    'Antes de entrar ves su nombre y su empresa, pero eso lo escribe quien atiende. Entra solo si has pedido tú la ayuda. Si dudas, cuelga y llama al teléfono de siempre.',
  ],
  [
    '¿Qué queda guardado de la sesión?',
    'Quién te atendió, cuándo, desde qué tipo de equipo, qué permitiste y las notas de tu técnico. Lo que se ve en la pantalla, los mensajes y los archivos van cifrados de un equipo al otro, y Lume no los guarda.',
  ],
  [
    '¿Dónde están las capturas y las grabaciones?',
    'En el ordenador de tu técnico, y solo si las permitiste. Pídeselas a su empresa si quieres una copia o que las borre.',
  ],
];

const contact = (subject: string) =>
  `mailto:${COMPANY.supportEmail}?subject=${encodeURIComponent(subject)}`;

export function LandingPage(): JSX.Element {
  return (
    <>
      <header className="masthead">
        <div className="frame masthead-inner">
          <a href="/" aria-label="Lume, inicio">
            <Wordmark />
          </a>
          <nav className="site-nav" aria-label="Lume">
            <a href="#soporte">Dar soporte</a>
            <a href="#precios">Precios</a>
            <a href="#descargas">Descargas</a>
            <a className="action-secondary" href={panelUrl}>
              Entrar en el panel
            </a>
          </nav>
        </div>
      </header>
      <main>
        <section className="entry-band" aria-labelledby="entry-title">
          <div className="frame entry-layout">
            <div>
              <h1 id="entry-title" className="entry-title">
                Recibir asistencia
              </h1>
              <p className="entry-description">
                Escribe el código que te ha dado tu técnico para abrir la sesión.
              </p>
              <CodeEntry />
              <p className="entry-warning">
                <strong>¿Te ha llamado alguien que no esperabas? Cuelga.</strong> Ningún banco, ni la
                policía, ni una empresa de informática te llama para entrar en tu equipo.
              </p>
            </div>
            <section className="permission-guide" aria-labelledby="permissions-heading">
              <h2 id="permissions-heading" className="section-title">
                Tú das permiso
              </h2>
              <ul>
                {permissions.map(({ icon: Icon, name, detail }) => (
                  <li key={name}>
                    <Icon aria-hidden size={21} />
                    <div>
                      <h3>{name}</h3>
                      <p>{detail}</p>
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
              Atiende a tus clientes sin moverte
            </h2>
            <p>
              Trabajas desde el navegador. Mandas un enlace, tu cliente lo abre y lo resolvéis juntos.
            </p>
            <a className="action-primary" href={panelUrl}>
              Empezar gratis <ArrowRight size={17} aria-hidden />
            </a>
          </div>
          <img
            className="site-picture"
            src={room}
            width={1920}
            height={1101}
            loading="lazy"
            alt="La sala de una sesión: a la izquierda la pantalla del cliente con un presupuesto, arriba las herramientas para controlar, capturar y grabar, y a la derecha el chat."
          />
          <dl className="abilities">
            {abilities.map(([name, detail]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="precios" className="site-band" aria-labelledby="prices-title">
          <div className="frame site-section">
            <div className="site-section-head">
              <h2 id="prices-title" className="site-title">
                Precios
              </h2>
              <p>Para empresas y profesionales. IVA no incluido. Quien recibe la ayuda no paga nada.</p>
            </div>
            <div className="plans">
              {plans.map(({ name, price, unit, includes }) => (
                <section key={name} aria-label={`Plan ${name}`}>
                  <h3>{name}</h3>
                  <p className="plan-price">
                    <strong>{price}</strong> {unit}
                  </p>
                  <ul>
                    {includes.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  <a
                    className="action-secondary"
                    href={name === 'Free' ? panelUrl : contact(`Contratar Lume ${name}`)}
                  >
                    {name === 'Free' ? 'Empezar gratis' : 'Escríbenos para contratar'}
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
              Preguntas de quien recibe la ayuda
            </h2>
            <div className="questions">
              {questions.map(([question, answer]) => (
                <details key={question}>
                  <summary>{question}</summary>
                  <p>{answer}</p>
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
          Aplicación para el ordenador
        </h2>
        <p>
          La instala quien recibe la ayuda, cuando el técnico tiene que usar su ratón y su teclado.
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
                  <small>{needs}</small>
                </span>
                <span className="installer-get">
                  {current && <small>Versión {current}</small>}
                  <Download size={19} aria-hidden />
                  <span className="sr-only">Descargar</span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <p className="text-ink-secondary">
        ¿Un Mac con procesador Intel, o Linux con Wayland? Entra con el código desde el navegador:
        podrás enseñar la pantalla.
      </p>
    </section>
  );
}
