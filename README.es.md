# Scrumooth — la Scrum Guide, aplicada.

**Juzgue una herramienta Scrum por las reglas que respeta, no por los tableros que dibuja.**

**Scrumooth** es una aplicación web autohospedada y de código abierto para equipos que trabajan con Scrum. Convierte las reglas de la **Scrum Guide 2020** en barreras que el backend aplica siempre que una herramienta puede hacerlo — y declara los puntos en los que deliberadamente no lo hace.

**No** es un sustituto de su gestor de incidencias. Como la capa de aplicación de la Scrum Guide que su gestor no tiene, es propietario del ciclo de vida del Sprint, de los roles y de las barreras, y se niega a que una violación del proceso pase en silencio; su gestor conserva su registro, esto conserva sus reglas. Todas las reglas que aplica se resumen en [Qué aplica Scrumooth](#what-scrumooth-enforces) y se catalogan código por código en el [catálogo de rechazos de barreras](docs/api/README.md#gate-rejections) — y no se reivindica ninguna regla fuera de ese catálogo.

Ejecutar una segunda herramienta tiene un coste real — algo más que desplegar, proteger, respaldar y mantener. Scrumooth es deliberadamente el sistema más pequeño capaz de asumirlo: un único stack de Compose —proxy inverso, backend, frontend, PostgreSQL y copias de seguridad programadas— y una sola base de datos de la que ocuparse.

> **Idiomas:** [English](README.md) | [Deutsch](README.de.md) | [Español](README.es.md) | [Français](README.fr.md) | [Italiano](README.it.md)

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![CI](https://github.com/orbivort/scrumooth/actions/workflows/ci.yml/badge.svg)](https://github.com/orbivort/scrumooth/actions/workflows/ci.yml)
[![codecov](https://codecov.io/github/orbivort/scrumooth/graph/badge.svg)](https://codecov.io/github/orbivort/scrumooth)
[![GitHub release](https://img.shields.io/github/v/release/orbivort/scrumooth?include_prereleases)](https://github.com/orbivort/scrumooth/releases)
[![GitHub issues](https://img.shields.io/github/issues/orbivort/scrumooth)](https://github.com/orbivort/scrumooth/issues)

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-24+-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18+-336791.svg)](https://www.postgresql.org/)

<p align="center">
  <img src="docs/screenshots/scrumooth_es.png" alt="Scrumooth" width="800" />
</p>

<a id="live-demo"></a>

## 🖥️ Demo en vivo

Pruébese Scrumooth al instante en su navegador — sin instalación. La demo funciona con datos simulados (sin backend necesario) para que pueda explorar de inmediato todo el ciclo de vida Scrum.

<p align="center">
  <a href="https://demo.scrumooth.orbivort.com/" target="_blank" rel="noopener noreferrer">
    <strong>👉 Abrir la demo en vivo</strong>
  </a>
</p>

> **Nota:** La demo se ejecuta por completo en su navegador sobre un universo ficticio de personas, equipos y productos inventados, con las peticiones respondidas por un backend simulado — todo lo que cambie dura lo que dure su sesión y se restablece al recargar. Para datos persistentes y colaboración multiusuario, siga la guía de [Instalación](#installation) para autohospedar su propia instancia.

---

## Índice

**Entender Scrumooth**

- [Demo en vivo](#live-demo)
- [El Manifiesto](#the-manifesto)
- [Qué aplica Scrumooth](#what-scrumooth-enforces)
- [Para quién es](#who-its-for)
- [Por qué puede confiar en él](#why-you-can-trust-it)
- [Características](#features)

**Autohospedar y desarrollar**

- [Stack tecnológico](#tech-stack)
- [Estructura del proyecto](#project-structure)
- [Inicio rápido](#quick-start)
- [Requisitos previos](#prerequisites)
- [Instalación](#installation)
- [Comandos habituales de desarrollo](#development-commands)
- [Pruebas](#testing)
- [Pruebas de carga (k6)](#load-testing-k6)
- [Calidad del código](#code-quality)
- [Gestión de la base de datos](#database-management)
- [Soporte de Docker](#docker-support)
- [Despliegue](#deployment)
- [Solución de problemas](#troubleshooting)

**Proyecto**

- [Documentación](#documentation)
- [Hoja de ruta](#roadmap)
- [Contribuir](#contributing)
- [Licencia](#license)

---

<a id="the-manifesto"></a>

## 📜 El Manifiesto — Por qué existe Scrumooth

> La mayoría de las herramientas de gestión de proyectos están hechas para **registrar** lo que ocurrió — tableros, registros y gráficos trazados con precisión una vez terminado el Sprint. Registrar es genuinamente útil. Pero un registro es una descripción, no una decisión. La Scrum Guide 2020 está llena de reglas que una herramienta podría exigirle cumplir — un Sprint se cierra solo después de su Sprint Review y su Sprint Retrospective, solo los Developers estiman el trabajo, un solo Product Owner es propietario del Product Backlog, "Done" significa que se ha cumplido la Definition of Done. En la mayoría de las herramientas esas reglas son consultivas: un entendimiento compartido que se confía en que el equipo recuerde, y el desliz suele ser invisible hasta que el Sprint ha terminado.
>
> **Scrumooth las trata como reglas.** La disciplina no es el ingrediente que falta — si bastara por sí sola, ningún equipo habría cerrado nunca un Sprint sin una Sprint Retrospective. Por eso incrustamos la **Scrum Guide 2020** como código ejecutable y la **aplicamos** en el servidor, donde ni la interfaz ni una llamada directa a la API pueden saltársela. Somos un **guardián, no un tomador de notas**. Menos debates sobre el proceso. Más tiempo entregando software funcional.

<a id="what-scrumooth-enforces"></a>

## 🔒 Qué aplica Scrumooth

Estas son barreras, no advertencias ni sugerencias. En todos los casos siguientes la respuesta es no — y cada respuesta se sostiene en la capa de servicio del backend, de modo que un atajo en el frontend no puede sortearla.

Cada una es un rechazo distinto que el backend puede devolver, y el contrato contiene **68** de ellos: 39 barreras de la Guide, 5 barreras de prácticas complementarias y 24 barreras de integridad del proceso — contadas a partir de ese único contrato y verificadas en CI, de modo que los totales de aquí no pueden desviarse de lo que aplica el código. El **catálogo completo, código por código** — cada código de rechazo `GATE_*` con el estado HTTP con el que se devuelve — es el [catálogo de rechazos de barreras](docs/api/README.md#gate-rejections), la única fuente de verdad. Las tablas siguientes son un recorrido guiado por ese catálogo, no un sustituto de él.

| Una regla de la Scrum Guide 2020, planteada como pregunta                                                            | La respuesta de Scrumooth                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ¿Puede cerrarse un Sprint antes de su Sprint Review y su Sprint Retrospective?                                       | Se rechaza completar el Sprint hasta que ambos eventos estén registrados ([API de sprints](docs/api/sprints.md)).                                                                                                                                                                                                |
| ¿Puede llamarse Done un elemento sin su Definition of Done?                                                          | Completar un Sprint nunca marca elementos como Done — cada elemento debe superar su lista de verificación de la Definition of Done ([API de Definition of Done](docs/api/definition-of-done.md)).                                                                                                                |
| ¿Puede un equipo tener más de un Product Owner o Scrum Master?                                                       | Se rechaza añadir un segundo titular de cualquiera de los dos roles ([API de teams](docs/api/teams.md)).                                                                                                                                                                                                         |
| ¿Puede un equipo superar el tamaño de un Scrum Team?                                                                 | El tamaño del equipo está limitado — `TEAM_MAX_SIZE`, por defecto `10` ([API de teams](docs/api/teams.md)).                                                                                                                                                                                                      |
| ¿Pueden dos equipos de un producto tener dos Definitions of Done?                                                    | No: un team group posee una única Definition of Done que sus equipos leen, un equipo agrupado no puede editar la suya propia y al unirse se registra la versión adoptada ([API de Team Groups](docs/api/team-groups.md)).                                                                                        |
| ¿Puede alguien que no sea Developer estimar el trabajo?                                                              | Solo los Developers pueden estimar los elementos del Product Backlog — cualquier otro rol recibe `403 Forbidden` ([API del Product Backlog](docs/api/product-backlog.md)).                                                                                                                                       |
| ¿Puede el Product Owner o el Scrum Master redactar el Daily Scrum?                                                   | Solo los Developers pueden redactar o unirse al registro diario; el Product Owner y el Scrum Master observan ([API del Daily Scrum](docs/api/daily-scrum.md)).                                                                                                                                                   |
| ¿Puede cancelarse un Sprint por alguien que no sea el Product Owner?                                                 | La cancelación es exclusiva del Product Owner y solo mientras el Sprint está `ACTIVE` ([API de sprints](docs/api/sprints.md)).                                                                                                                                                                                   |
| ¿Puede reescribirse un Increment ya entregado?                                                                       | Los Increments entregados y archivados son terminales — ninguno puede reescribirse, reentregarse ni revivirse ([API de increments](docs/api/increments.md)).                                                                                                                                                     |
| ¿Puede vaciarse la Definition of Done?                                                                               | Una Definition of Done debe conservar al menos un elemento activo; un Sprint Backlog no puede comprometerse, ni un Sprint iniciar, mientras un equipo no tenga ninguna; y no puede marcarse trabajo como Done mientras un equipo no tenga ninguna ([API de Definition of Done](docs/api/definition-of-done.md)). |
| ¿Puede marcarse un Increment como utilizable, o entregarse, sin evidencia?                                           | Un Increment debe acreditarse como utilizable por escrito — con quién lo acreditó y cuándo — antes de poder verificarse o entregarse ([API de increments](docs/api/increments.md)).                                                                                                                              |
| ¿Puede alguien fuera del equipo leer o entregar un Increment?                                                        | Un Increment pertenece a su Scrum Team: leerlo, verificarlo o entregarlo requiere ser miembro ([API de increments](docs/api/increments.md)).                                                                                                                                                                     |
| ¿Puede un Increment omitir en silencio trabajo que llegó a Done?                                                     | La composición informa de su resultado (compuesto, omitido con un motivo, o fallido), y el Increment de un Sprint puede reconciliarse a partir de sus elementos Done ([API de increments](docs/api/increments.md)).                                                                                              |
| ¿Puede cerrarse un Sprint mientras aún tiene impedimentos sin resolver?                                              | No: un Sprint no puede completarse mientras quede algún Impediment en `OPEN` o `IN_PROGRESS`, y ambos estados terminales del Impediment exigen una resolución por escrito ([API de impediments](docs/api/impediments.md), [API de sprints](docs/api/sprints.md)).                                                |
| ¿Pueden la Sprint Review o la Sprint Retrospective ejecutarse fuera de orden, o antes de la fecha de fin del Sprint? | No: la Sprint Retrospective no puede completarse antes de su Sprint Review, y ninguno de los dos eventos puede completarse antes del día que nombra la fecha de fin del Sprint ([API de sprint reviews](docs/api/sprint-reviews.md), [API de retrospectives](docs/api/retrospectives.md)).                       |
| ¿Puede cambiar el Sprint Goal, o mover el Sprint Backlog en contra de él, una vez el Sprint está en marcha?          | No: el Sprint Goal queda bloqueado una vez el Sprint está en marcha, y un cambio que lo ponga en peligro queda pendiente hasta que el Product Owner lo reconozca ([API de sprints](docs/api/sprints.md)).                                                                                                        |
| ¿Puede el registro del Daily Scrum omitir lo que adaptó?                                                             | No: un registro debe declarar al menos un ajuste del Sprint Backlog, o reconocer explícitamente que no hizo falta ninguno ([API del daily scrum](docs/api/daily-scrum.md)).                                                                                                                                      |
| ¿Puede un Sprint durar más de un mes, solaparse con otro Sprint o comenzar tras un hueco?                            | No: un Sprint puede abarcar como máximo `SPRINT_MAX_DURATION_DAYS`, un equipo ejecuta un Sprint a la vez, y un nuevo Sprint comienza inmediatamente después del anterior ([API de sprints](docs/api/sprints.md)).                                                                                                |
| ¿Puede crearse el Sprint Backlog sin todo el Scrum Team?                                                             | No: un Sprint no puede iniciar a menos que se registre la asistencia a la planificación e incluya al Product Owner y al menos un Developer, y a menos que el plan quepa en la capacidad registrada ([API de sprints](docs/api/sprints.md)).                                                                      |
| ¿Puede alguien que no sea el Product Owner ordenar el Product Backlog?                                               | No: el orden del backlog y la banda MoSCoW son decisión exclusiva del Product Owner ([API del Product Backlog](docs/api/product-backlog.md)).                                                                                                                                                                    |
| ¿Puede un equipo perseguir más de un Product Goal, o dejar que el trabajo del backlog se desvíe de él?               | No: un único Product Goal `ACTIVE` a la vez; los elementos quedan anclados a él; el Goal es exclusivo del Product Owner y no puede completarse sin evidencia registrada ([API de Product Goals](docs/api/product-goals.md)).                                                                                     |
| ¿Puede iniciar un Sprint sin un Product Goal?                                                                        | No: un Sprint no puede iniciar hasta estar vinculado a un Product Goal ([API de sprints](docs/api/sprints.md)).                                                                                                                                                                                                  |
| ¿Puede verificarse un Increment antes de integrarse con los Increments anteriores?                                   | No: "aditivo a todos los Increments anteriores y verificado a fondo" se comprueba antes de que un Increment pueda estar `VERIFIED` o entregarse ([API de increments](docs/api/increments.md)).                                                                                                                   |
| ¿Puede entregarse un Increment mediante una escritura directa de estado?                                             | No: `DELIVERED` solo se alcanza mediante la acción de entrega, que registra cómo llegó el valor a los usuarios ([API de increments](docs/api/increments.md)).                                                                                                                                                    |
| ¿Puede desvincularse en silencio una mejora de una Sprint Retrospective?                                             | No: una vez que una mejora ha producido, o se ha vinculado a, un elemento del Product Backlog, ese vínculo es la evidencia de que se atendió y no puede eliminarse ([API de retrospectives](docs/api/retrospectives.md)).                                                                                        |
| ¿Puede completarse una Sprint Review sin valorar el Sprint Goal?                                                     | No: una Sprint Review de un Sprint con Goal no puede completarse sin el veredicto registrado del equipo, y un Sprint sin Goal no puede llevar uno en absoluto ([API de sprint reviews](docs/api/sprint-reviews.md)).                                                                                             |

### Prácticas complementarias que Scrumooth también aplica

Estas **no son reglas de la Scrum Guide 2020** — los tres artefactos de la Guide son el Product Backlog, el Sprint Backlog y el Increment, y la Definition of Ready no es ninguno de ellos. Son añadidos propios del producto, etiquetados como tales en la interfaz, y se enumeran aquí por separado para que la tabla anterior siga significando exactamente lo que dice.

| Una práctica que Scrumooth aplica, planteada como pregunta                                         | La respuesta de Scrumooth                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ¿Puede un equipo acordar qué significa "ready" y planificar de todos modos?                        | No: la Definition of Ready del equipo se aplica en el límite del Sprint. Comprometer un Sprint Backlog o iniciar un Sprint se rechaza mientras un elemento seleccionado conserve un criterio de preparación activo sin verificar — el rechazo nombra los elementos — y se rechaza mientras el equipo no tenga ningún criterio activo ([API de Definition of Ready](docs/api/definition-of-ready.md)). |
| ¿Puede el Sprint Backlog incluir un elemento que no se haya refinado hasta "ready"?                | No: un elemento debe refinarse hasta `READY` antes de poder entrar en un Sprint — en el momento de la planificación exactamente igual que cuando se añade a mitad de Sprint ([API del Product Backlog](docs/api/product-backlog.md)).                                                                                                                                                                 |
| ¿Quién mantiene el acuerdo de preparación?                                                         | El Scrum Master del equipo, y solo él. El acuerdo de preparación es una práctica declarada de un solo rol, no el compromiso compartido del Scrum Team, así que darle forma o retirarlo es cosa del Scrum Master ([API de Definition of Ready](docs/api/definition-of-ready.md)).                                                                                                                      |
| ¿Puede alguien fuera del equipo leer el acuerdo de preparación, o registrar un veredicto sobre él? | No: leerlo o registrar una verificación de preparación requiere ser miembro del equipo que lo posee ([API de Definition of Ready](docs/api/definition-of-ready.md)).                                                                                                                                                                                                                                  |

Merecen exponerse sin rodeos dos consecuencias. Un equipo que no quiere una Definition of Ready igual la cumple: Scrumooth crea seis criterios predeterminados sensatos la primera vez que se lee el acuerdo, y el Scrum Master del equipo puede darles forma o retirarlos. Y como rechazar un Sprint por un artefacto ajeno a la Guide es un compromiso real, la lista de verificación dice lo que es con sus propias palabras — una práctica complementaria, no un artefacto de la Guide — en lugar de tomar prestada la autoridad de la Guide.

### Barreras de integridad del proceso y transparencia

Una tercera clase no es ni una barrera de la Guide ni una práctica complementaria, sino la lectura que el producto hace de la transparencia y la autogestión de la Guide: el trabajo de un Scrum Team pertenece a ese equipo, y el material franco pertenece al rol responsable de él.

| Un límite que Scrumooth aplica, planteado como pregunta                                        | La respuesta de Scrumooth                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ¿Puede alguien fuera del equipo leer o cambiar los artefactos de un equipo?                    | No: un Sprint, un Impediment, una Definition of Done, un Increment, una Sprint Review, una Sprint Retrospective, una comprobación de salud de los Scrum Values, una barrera organizativa, un informe y los acuerdos de trabajo del equipo están cada uno acotados al equipo que los posee — leer o escribir uno requiere ser miembro de ese equipo ([catálogo de rechazos de barreras](docs/api/README.md#gate-rejections)). |
| ¿Puede alguien que no sea el Scrum Master leer o escribir el material propio del Scrum Master? | No: las notas del Scrum Master sobre un Sprint, una Sprint Review y una Sprint Retrospective, el registro de coaching, la evaluación de polivalencia, los resultados de una comprobación de salud de valores y el acuerdo de preparación son solo suyos ([catálogo de rechazos de barreras](docs/api/README.md#gate-rejections)).                                                                                            |
| ¿Puede un Impediment escalar en una barrera dos veces, o por otro equipo?                      | No: una barrera por Impediment, elevada solo por el equipo que planteó el Impediment, y solo el Scrum Master del equipo puede elevarla, modificarla, resolverla o cerrarla — un estado terminal exige una resolución por escrito ([API de Organizational Barriers](docs/api/organizational-barriers.md)).                                                                                                                    |
| ¿Puede un equipo cambiar qué Definition of Done compartida lo gobierna sin su liderazgo?       | No: unirse o abandonar un grupo decide el compromiso al que se sujeta al equipo, así que es decisión del Product Owner o del Scrum Master del equipo; un equipo pertenece como máximo a un grupo, y un grupo que aún tenga equipos no puede eliminarse por debajo de ellos ([API de Team Groups](docs/api/team-groups.md)).                                                                                                  |

**Donde Scrumooth deliberadamente no aplica nada:** la Prime Directive de la Sprint Retrospective queda en manos de quien facilita, y las timeboxes de los eventos se muestran mediante un temporizador compartido del equipo en lugar de dar por terminado un evento por la fuerza. La Guide pide autogestión exactamente en esos puntos, así que Scrumooth no decide por el equipo.

**Cómo se ve una barrera en la práctica.** Es viernes, el Sprint debe terminar, el Increment está desplegado — y la Sprint Retrospective nunca se programó. Una herramienta de registro cierra el Sprint y la Sprint Retrospective se pospone a la semana siguiente; Scrumooth rechaza el cierre hasta que ambos eventos queden registrados. El equipo celebra entonces la Sprint Retrospective, o se detiene y debate por qué no — la versión de esa decisión que la Guide espera que un equipo tome de forma consciente. Una barrera que se puede desactivar es una configuración, no una regla — la configurabilidad es el argumento de venta de otras herramientas, no su descuido. Si una regla no se aplica en el [catálogo de rechazos de barreras](docs/api/README.md#gate-rejections), Scrumooth no la aplica — y, dado que nunca se ofrece una configuración que rompa la Guide, **la negativa es el producto.**

<a id="who-its-for"></a>

## 🎯 Para quién es

**Scrumooth está construido para una situación en particular:** organizaciones lideradas por ingeniería que tienen que poder mostrar cómo se ejecutó realmente un Sprint, y para las que los datos del proceso no pueden salir de su propia infraestructura — industrias reguladas, sus proveedores y equipos del sector público.

**Scrumooth es para usted si…**

- Es **Scrum Master o Product Owner** de un equipo al que le cuesta atenerse a la Scrum Guide 2020, y quiere que la herramienta rechace la deriva en lugar de tolerarla en silencio.
- Lidera un **equipo de ingeniería** que quiere autohospedar sus datos de proceso por motivos de privacidad, compliance o soberanía de datos.
- Necesita un **registro defendible y auditable** de cómo se ejecutó realmente cada Sprint — quién cambió qué, cuándo y bajo qué rol.
- Quiere que los límites de la Scrum Guide queden codificados una sola vez, para que los nuevos miembros del equipo aprendan el proceso usándolo.

**Scrumooth no es para usted si…**

- Quiere un gestor de incidencias, un planificador de roadmap o un tablero Kanban de propósito general para trabajo no Scrum. Scrumooth se niega a serlo.
- Quiere que todas las reglas sean configurables. Scrumooth rechaza las configuraciones que rompen la Scrum Guide.
- Quiere un SaaS totalmente gestionado. Scrumooth es autohospedado por diseño.
- Necesita gestión profunda de portafolios, planificación de recursos o seguimiento financiero de muchos proyectos no relacionados.
- Sigue un framework escalado que adapta la Guide a una organización más amplia, o Scrum todavía no es la forma en que trabaja su equipo. Scrumooth aplica la Scrum Guide 2020 tal como está escrita, para un único Scrum Team.

<a id="why-you-can-trust-it"></a>

## 🛡 Por qué puede confiar en él

**Por qué no un servicio alojado**

- **Autohospedado por diseño.** Sus datos de proceso nunca salen de su infraestructura.
- **Soberanía de datos integrada.** La exportación de datos GDPR, un periodo de gracia de borrado de 14 días y el seguimiento del consentimiento vienen de fábrica con el producto.
- **Auditable.** Cada cambio de rol y transición de estado se escribe en un registro de auditoría dedicado y separado por compliance.
- **Acceso acotado.** Las sesiones concurrentes están limitadas y las más antiguas se revocan automáticamente.

**Por qué no otra herramienta autohospedada**

- **Abierto e inspeccionable.** Apache-2.0, CI público, cobertura publicada — se aplica una **barrera del 80 % en líneas, ramas, funciones y sentencias** en el pipeline.
- **Probado bajo carga, no solo bajo pruebas unitarias.** 10 escenarios k6 preconstruidos, incluido un pico de planificación de Sprint. Vea [Pruebas de carga](#load-testing-k6).
- **Estricto por construcción.** Modo estricto de TypeScript en backend, frontend y paquetes compartidos.
- **Localizado donde importa.** La interfaz se ofrece en inglés, alemán, español, francés e italiano, con terminología Scrum tomada de la Scrum Guide oficial.

Para quienes tienen que aprobarlo internamente: [Despliegue](#deployment), [`docs/architecture/security-architecture.md`](docs/architecture/security-architecture.md) y [`SECURITY.md`](SECURITY.md).

<a id="features"></a>

## ✨ Características

La barrera asociada a cada parte del flujo de trabajo aparece en [Qué aplica Scrumooth](#what-scrumooth-enforces); el catálogo completo es el [catálogo de rechazos de barreras](docs/api/README.md#gate-rejections).

### El flujo de trabajo Scrum

Todo lo necesario para ejecutar el Sprint — los cinco eventos, tres artefactos y tres compromisos de la Guide:

- **Product Goal** - Alineación estratégica y seguimiento de objetivos; el compromiso al que sirve el backlog
- **Product Backlog** - Priorización MoSCoW (Must, Should, Could, Won't)
- **Sprint Planning** - Duraciones de Sprint configurables y planificación de la capacidad
- **Sprint Execution** - Tablero Kanban interactivo con arrastrar y soltar
- **Daily Scrum** - Registro diario compartido, con afloramiento de Impediments
- **Impediment** - Identificación de bloqueos y seguimiento de su resolución con priorización por impacto (Critical/High/Medium/Low) y fechas objetivo
- **Increment** - Gestión del Increment de producto; **en el momento en que un elemento del Product Backlog cumple la Definition of Done, nace un Increment**
- **Sprint Review** - Gestión de la revisión, comentarios de las partes interesadas y ajuste del backlog
- **Sprint Retrospective** - Reflexión del equipo y mejora con seguimiento

### Gobernanza y operación

- **Motor de flujo de trabajo** - Permisos basados en roles y transiciones de estado controladas, **aplicadas en el servidor**
- **Definition of Done/Ready** - Listas de verificación personalizables; **nada está Done hasta que se supera su lista de verificación**
- **Integridad de los Increments** - **El trabajo entregado no puede reescribirse en silencio**

### Equipo y organización

- **Composición del equipo** - Un Product Owner y un Scrum Master; **tamaño del equipo limitado** (`TEAM_MAX_SIZE`, por defecto `10`)
- **Team Groups** - Varios Scrum Teams sobre un mismo producto comparten una única Definition of Done
- **Registro de auditoría** - Registro dedicado y separado por compliance; **cada cambio de rol y transición de estado queda registrado**
- **Panel e informes** - Métricas y visualizaciones en tiempo real; **cada informe está acotado al equipo cuya historia describe**
- **Comunicación del equipo** - Notificaciones y mensajería integradas
- **Team Health Check** - Comprobación periódica frente a los cinco valores de Scrum; **los resultados solo puede leerlos el Scrum Master del equipo**
- **Barreras organizativas** - El registro de lo que bloquea a un equipo desde fuera y de las acciones emprendidas para eliminarlo
- **Facilitación** - El registro de coaching del Scrum Master, los acuerdos de trabajo del equipo y la evaluación de polivalencia
- **Timeboxes de eventos compartidas** - Un reloj para todos los participantes; **las timeboxes se muestran, nunca se cierran a la fuerza**
- **Controles de privacidad** - Derechos de exportación y borrado de datos, además de seguimiento del consentimiento

<a id="tech-stack"></a>

## 🛠 Stack tecnológico

### Backend

- **Runtime:** Node.js 24+ · **Framework:** Express.js 5 · **Lenguaje:** TypeScript (modo estricto)
- **Base de datos:** PostgreSQL 18+ con Prisma ORM 7 · **Autenticación:** JWT con bcrypt · **Validación:** Zod
- **Trabajos programados:** node-cron · **Correo electrónico:** Nodemailer (SMTP, SendGrid, AWS SES) · **Registro:** Winston con transports de archivos rotativos

### Frontend

- **Framework:** React 19 con Vite · **Lenguaje:** TypeScript (modo estricto) · **Enrutamiento:** React Router 8
- **Gestión de estado:** TanStack Query (React Query) + Zustand · **Visualización:** Chart.js
- **Estilos:** CSS Modules con Design Tokens · **Seguimiento de errores:** Sentry (opcional, vía `VITE_SENTRY_DSN`)

### Compartido

- Tipos, interfaces, constantes, enumeraciones y funciones de utilidad de TypeScript

### Pruebas y calidad

- **Unitarias / Integración:** Vitest · **End-to-End:** Playwright (frontend) + Vitest (backend) · **Pruebas de carga:** k6 (10 escenarios preconstruidos)
- **Linting:** ESLint + Stylelint · **Formato:** Prettier

<a id="project-structure"></a>

## 📁 Estructura del proyecto

```
scrumooth/
├── apps/
│   ├── api/                  # Express.js REST API
│   │   ├── src/
│   │   │   ├── controllers/  # API route handlers
│   │   │   ├── services/     # Business logic layer
│   │   │   ├── middleware/   # Express middleware
│   │   │   ├── routes/       # API route definitions
│   │   │   ├── utils/        # Utility functions
│   │   │   └── __tests__/    # Unit, integration, and e2e tests
│   │   ├── prisma/           # Database schema and migrations
│   │   ├── Dockerfile        # Production image
│   │   └── Dockerfile.dev    # Development image
│   └── web/                  # React + Vite frontend
│       ├── src/
│       │   ├── components/   # React components
│       │   ├── pages/        # Route-level pages
│       │   ├── hooks/        # Custom React hooks
│       │   ├── services/     # API client services
│       │   ├── stores/       # Zustand stores
│       │   └── styles/       # CSS and design tokens
│       ├── e2e/              # Playwright end-to-end tests
│       ├── Dockerfile        # Production image
│       └── Dockerfile.dev    # Development image
├── packages/
│   ├── config-typescript/    # Shared TypeScript presets
│   └── shared/               # Shared types, constants, utilities
├── docs/
│   ├── api/                  # REST API reference
│   ├── architecture/         # System design, data model, security
│   ├── deployment/           # Deployment guides
│   └── user-guide/           # User documentation and guides
├── k6/                       # Load testing scenarios (k6)
│   └── scripts/scenarios/    # pre-built load test scenarios
├── scripts/                  # Build and utility scripts
├── .github/workflows/        # CI, Release, and Pages deployment
├── docker-compose.yml        # Production Docker Compose
├── docker-compose.dev.yml    # Development Docker Compose
├── CHANGELOG.md              # Version history
├── SECURITY.md               # Security policy and reporting
├── CONTRIBUTING.md           # Contributing guidelines
├── CODE_OF_CONDUCT.md        # Community code of conduct
└── THIRD-PARTY-NOTICES.md    # Third-party License attributions
```

<a id="quick-start"></a>

## ⚡ Inicio rápido

La forma más rápida de ejecutar una instancia local es con Docker Compose. Para una configuración manual completa (sin Docker), vea [Instalación](#installation).

```bash
git clone https://github.com/orbivort/scrumooth.git
cd scrumooth
cp .env.example .env
# Edit .env: set DB_USER, DB_PASSWORD, DB_NAME (use a strong URL-safe DB_PASSWORD)
cp apps/api/.env.production.example apps/api/.env.production
# Edit apps/api/.env.production with your production settings
docker compose up -d
```

Esto inicia el proxy inverso Caddy, el backend, el frontend y PostgreSQL. Una vez en ejecución, abra <http://localhost>. Para un despliegue público, establezca `DOMAIN` en `.env` con su nombre de host (por ejemplo `DOMAIN=scrumooth.example.com`); Caddy aprovisiona y renueva los certificados HTTPS automáticamente.

> **Nota:** El stack de Compose de producción requiere un `.env` en la raíz (desde `.env.example`, con las credenciales de base de datos interpoladas en Compose) y `apps/api/.env.production`. Para desarrollo con Docker y recarga en caliente, consulte [Soporte de Docker](#docker-support).

<a id="prerequisites"></a>

## 📋 Requisitos previos

- **Node.js** v24.24.0 o superior
- **pnpm** v11.29.2 o superior
- **PostgreSQL** v18 o superior (opcional si ejecuta la base de datos en Docker)
- **Docker** y **Docker Compose** (necesarios para la base de datos Dockerizada y el stack contenedorizado)

<a id="installation"></a>

## 🚀 Instalación

### 1. Clonar el repositorio

```bash
git clone https://github.com/orbivort/scrumooth.git
cd scrumooth
```

### 2. Instalar dependencias

Este proyecto usa pnpm como gestor de paquetes. El proyecto exige pnpm mediante scripts de preinstall.

```bash
pnpm install
```

<a id="3-environment-configuration"></a>

### 3. Configuración del entorno

Copie los archivos de entorno de ejemplo y configure sus ajustes:

```bash
# Backend configuration
cp apps/api/.env.example apps/api/.env
# Edit apps/api/.env and replace the placeholder DATABASE_URL password
# (postgres:your_password) with your local or Dockerized PostgreSQL credentials

# Frontend configuration
cp apps/web/.env.example apps/web/.env

# Compose interpolation values (required for the Dockerized database / stack)
cp .env.example .env
# Edit .env: set DB_USER, DB_PASSWORD, DB_NAME (and DB_PORT if 5432 is taken)
```

Estos archivos se mantienen separados de forma intencionada: `apps/web/.env*` contiene solo valores públicos de build `VITE_*`, mientras que `apps/api/.env*` contiene secretos de ejecución como `DATABASE_URL` y `JWT_SECRET`. El `.env` de la raíz se usa solo para la interpolación de Compose (`DB_*`, `DB_PORT`, `DOMAIN`) y no debe sustituir a los archivos propios de cada aplicación. Consulte la [arquitectura de despliegue](./docs/architecture/deployment-architecture.md#environment-configuration) para más detalles.

Ambos archivos de ejemplo están documentados por completo en sus propios comentarios. Una ejecución local del backend solo necesita tres valores:

| Variable       | Propósito                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | Cadena de conexión de PostgreSQL; debe usar su usuario, contraseña, host, puerto y nombre de base de datos locales de PostgreSQL |
| `JWT_SECRET`   | Clave de firma, de al menos 64 caracteres (`openssl rand -hex 64`)                                                               |
| `CORS_ORIGIN`  | El origen del frontend, p. ej. `http://localhost:5173`                                                                           |

El frontend no necesita configuración para el desarrollo local: `VITE_API_URL` se resuelve al proxy de desarrollo. Para desarrollar sin backend alguno, establezca `VITE_USE_MOCK_API=true` y ejecute `pnpm run dev:web` — vea [Desarrollo sin backend](./CONTRIBUTING.md#developing-without-a-backend) y la [arquitectura de mock](./docs/architecture/frontend-mock-architecture.md). El resto de variables está listado en [`apps/api/.env.example`](apps/api/.env.example) y [`apps/web/.env.example`](apps/web/.env.example).

### 4. Configuración de la base de datos

#### Opción A: Ejecutar PostgreSQL en Docker (recomendado)

Inicie el contenedor de la base de datos de desarrollo y apunte el backend ejecutado en el host a su puerto publicado. Use los mismos valores de `DB_USER`, `DB_PASSWORD` y `DB_NAME` en el `.env` de la raíz y en el `DATABASE_URL` de `apps/api/.env`:

```bash
# Start only the PostgreSQL service from the development Compose stack
docker compose -f docker-compose.dev.yml up -d postgres

# Verify it is healthy (uses DB_USER/DB_NAME from root .env)
docker compose -f docker-compose.dev.yml ps postgres

# Example apps/api/.env value for the container started above
# DATABASE_URL=postgresql://<DB_USER>:<DB_PASSWORD>@localhost:${DB_PORT:-5432}/<DB_NAME>
```

Luego genere el cliente de Prisma y cree el esquema:

```bash
# Generate Prisma client (always required)
pnpm run db:generate

# Option A1: Push schema directly (fast iteration, no migration files)
pnpm run db:push

# Option A2: Create and apply a migration (recommended for tracked changes)
pnpm run db:migrate
```

#### Opción B: Usar un PostgreSQL existente en el host

Establezca `DATABASE_URL` en `apps/api/.env` con sus credenciales de PostgreSQL del host y, a continuación, ejecute `pnpm run db:generate` seguido de `pnpm run db:push` o `pnpm run db:migrate`.

#### Opción C: Ejecutar todo el stack (aplicación + base de datos) en Docker

Para mantener la API, la aplicación web y PostgreSQL contenedorizados de forma consistente e iniciarlos juntos, use el stack de Compose de desarrollo tras preparar los archivos de entorno del Paso 3:

```bash
docker compose -f docker-compose.dev.yml up
```

Esto inicia PostgreSQL, la API (que ejecuta las migraciones de Prisma al arrancar) y el servidor de desarrollo de Vite juntos. Los contenedores recompilan `packages/shared` ante cambios; abra <http://localhost:5173>. Detenga el stack con `docker compose -f docker-compose.dev.yml down` (añada `-v` para eliminar también el volumen de la base de datos de desarrollo).

Para despliegues en producción use `pnpm run db:migrate:prod` para aplicar las migraciones existentes sin solicitudes interactivas.

### 5. Iniciar el servidor de desarrollo

Si usó la Opción A o B, inicie los servidores de desarrollo en el host:

```bash
pnpm run dev
```

Esto iniciará los servidores de backend y frontend de forma simultánea. Para ejecutarlos de forma independiente:

```bash
pnpm run dev:api    # Backend only (http://localhost:5001)
pnpm run dev:web   # Frontend only (http://localhost:5173)
```

Si usó la Opción C, el stack ya está en ejecución; no hace falta un `pnpm run dev` aparte.

<a id="development-commands"></a>

## 🛠 Comandos habituales de desarrollo

Para quienes desarrollan, la analogía más cercana es un linter para su proceso Scrum — con la diferencia que importa integrada de serie: un linter informa de una infracción, una barrera la rechaza.

| Tarea                               | Comando              |
| ----------------------------------- | -------------------- |
| Iniciar backend + frontend          | `pnpm run dev`       |
| Vigilar shared + backend + frontend | `pnpm run dev:watch` |
| Iniciar solo backend                | `pnpm run dev:api`   |
| Iniciar solo frontend               | `pnpm run dev:web`   |
| Construir todos los paquetes        | `pnpm run build`     |

<a id="testing"></a>

## 🧪 Pruebas

```bash
pnpm run test              # All tests
pnpm run test:coverage     # With coverage report
pnpm run test:unit         # Unit tests only
pnpm run test:integration  # Backend integration tests
pnpm run test:e2e          # End-to-end (backend Vitest + frontend Playwright)
pnpm run test:watch        # Watch mode
```

Umbrales de cobertura aplicados: **80 % de líneas, funciones, sentencias y ramas**.

<a id="load-testing-k6"></a>

### Pruebas de carga (k6)

Los escenarios de prueba de carga preconstruidos viven en [`k6/scripts/scenarios/`](k6/scripts/scenarios). Copie [`k6/.env.k6.example`](k6/.env.k6.example) a `k6/.env.k6`, configure su objetivo y ejecute un escenario como:

```bash
pnpm run loadtest:normal    # Realistic everyday load
pnpm run loadtest:peak      # Sprint planning rush (worst-case concurrency)
pnpm run loadtest:stress    # Push the system until it breaks
```

> **Requisito previo:** Instale [k6](https://k6.io/docs/get-started/installation/) y asegúrese de que su backend objetivo está en ejecución. Diez escenarios viven en [`k6/scripts/scenarios/`](k6/scripts/scenarios); los scripts `loadtest:*` de [`package.json`](package.json) exponen ocho de ellos, incluidos endurance, multi-team, daily-scrum, auth y database stress.

<a id="code-quality"></a>

## 🔍 Calidad del código

| Tarea                  | Comando              |
| ---------------------- | -------------------- |
| Lint (ESLint)          | `pnpm run lint`      |
| Lint y autofix         | `pnpm run lint:fix`  |
| Lint CSS (Stylelint)   | `pnpm run lint:css`  |
| Formato (Prettier)     | `pnpm run format`    |
| Comprobación de tipos  | `pnpm run typecheck` |
| Auditoría de seguridad | `pnpm run audit`     |

Consulte [`CONTRIBUTING.md`](CONTRIBUTING.md) para conocer el flujo de trabajo de desarrollo completo y las barreras de calidad.

<a id="database-management"></a>

## 🗄 Gestión de la base de datos

```bash
pnpm run db:generate     # Generate Prisma client (after schema changes)
pnpm run db:migrate      # Create and apply a migration (development)
pnpm run db:migrate:prod # Apply migrations in production (non-interactive)
pnpm run db:studio       # Open Prisma Studio (database GUI)
```

Comandos de base de datos adicionales (`db:push`, `db:reset`, `db:validate`, `db:migrate:test`) están documentados en [`CONTRIBUTING.md`](CONTRIBUTING.md).

<a id="docker-support"></a>

## 🐳 Soporte de Docker

### Usar Docker Compose

Prepare primero los archivos de entorno, tal como se describe en el [paso 3 de Instalación](#3-environment-configuration) (los archivos `.env` de ejecución están en .gitignore y no figuran en una copia limpia del repositorio). A continuación, inicie el stack:

```bash
# Development environment (with hot reload)
docker compose -f docker-compose.dev.yml up

# Production environment (detached)
docker compose up -d

# Tear down
docker compose down
```

Los contenedores de desarrollo recompilan `packages/shared` ante cambios junto con la API y el servidor de desarrollo de Vite.

### Construir imágenes Docker manualmente

> **Nota:** Todos los Dockerfiles referencian rutas relativas a la raíz del repositorio (archivos del workspace del monorepo como `package.json`, `pnpm-lock.yaml`, `packages/shared/` y `packages/config-typescript/`). Cada aplicación conserva sus propios Dockerfiles (`apps/api/Dockerfile*`, `apps/web/Dockerfile*`); no hay un directorio `docker/` central. Debe construirlos desde la **raíz del repositorio** y usar `-f` para apuntar al Dockerfile — pasar el directorio del paquete como contexto de build fallará.

```bash
# Development images (with dev dependencies and watch mode)
docker build -t scrumooth-backend:dev -f apps/api/Dockerfile.dev .
docker build -t scrumooth-frontend:dev -f apps/web/Dockerfile.dev .

# Production images (build from the repo root)
docker build -t scrumooth-backend -f apps/api/Dockerfile .
docker build -t scrumooth-frontend -f apps/web/Dockerfile .
```

<details>
<summary>Usar un mirror de registry/apt</summary>

Si está detrás de una red que exige un mirror del registry de npm o de apt, puede establecerlos como argumentos de build o variables de entorno:

```bash
# Docker Compose
$env:NPM_REGISTRY="https://your_mirror_url"
$env:APT_MIRROR="your_mirror_url"

# Manual build
docker build --build-arg NPM_REGISTRY=https://your_mirror_url --build-arg APT_MIRROR=your_mirror_url .
```

</details>

<a id="deployment"></a>

## ☁️ Despliegue

### Producción autohospedada

Consulte [`docs/deployment/DEPLOYMENT.md`](docs/deployment/DEPLOYMENT.md) para la guía completa de despliegue en producción, que cubre la configuración del entorno, la migración de la base de datos, la configuración del proxy inverso y las buenas prácticas operativas.

### Despliegue de la demo en Pages

La rama `main` se despliega automáticamente en Pages (`demo.scrumooth.orbivort.com`) mediante el workflow [`Deploy to Pages`](.github/workflows/deploy-pages.yml), utilizando una **mock API** en memoria (no requiere backend ni base de datos). Vea la [Demo en vivo](#live-demo) más arriba para probarla.

<a id="documentation"></a>

## 📚 Documentación

| Área                          | Ubicación                                                                                                                         |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Guía de usuario**           | [`docs/user-guide/`](docs/user-guide) — primeros pasos, funcionalidades principales, flujos de trabajo Scrum                      |
| **Referencia de la REST API** | [`docs/api/`](docs/api) — grupos de endpoints que cubren autenticación, sprints, backlog, informes y más                          |
| **Arquitectura del sistema**  | [`docs/architecture/`](docs/architecture) — diseño del sistema, modelo de datos, diseño de componentes, arquitectura de seguridad |
| **Guía de despliegue**        | [`docs/deployment/DEPLOYMENT.md`](docs/deployment/DEPLOYMENT.md)                                                                  |
| **Política de seguridad**     | [`SECURITY.md`](SECURITY.md) — procedimiento de notificación de vulnerabilidades                                                  |
| **Contribuir**                | [`CONTRIBUTING.md`](CONTRIBUTING.md) — directrices y flujo de trabajo de desarrollo                                               |
| **Código de conducta**        | [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — estándares de la comunidad                                                           |
| **Historial de versiones**    | [`CHANGELOG.md`](CHANGELOG.md)                                                                                                    |
| **Avisos de terceros**        | [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)                                                                                |

<a id="troubleshooting"></a>

## 🛟 Solución de problemas

### `Cannot find module @scrumooth/shared`

El paquete compartido debe construirse antes de que el backend o el frontend puedan resolver sus importaciones.

```bash
pnpm --filter=@scrumooth/shared run build
```

Esto normalmente lo gestionan automáticamente `pnpm install` y los scripts de desarrollo, pero es necesario tras un `pnpm run clean` manual.

### `pnpm install` falla con "Use pnpm instead"

El repositorio exige pnpm mediante un script de `preinstall`. Instale pnpm globalmente:

```bash
npm install -g pnpm@11.29.2
```

### Errores de conexión a la base de datos al arrancar

Verifique que su `DATABASE_URL` en `apps/api/.env` apunta a una instancia de PostgreSQL 18+ en ejecución y que la base de datos existe. Ejecute `pnpm run db:validate` para validar el esquema de Prisma contra la conexión.

### Puerto ya en uso (5001 o 5173)

Los puertos predeterminados pueden sobrescribirse mediante variables de entorno:

- Backend: `PORT` en `apps/api/.env`
- Frontend: `VITE_DEV_PORT` en `apps/web/.env`

### El frontend no puede alcanzar el backend

Compruebe que `VITE_API_URL` en `apps/web/.env` coincide con la dirección real del backend y que `CORS_ORIGIN` en `apps/api/.env` permite el origen del frontend.

### ¿Quiere desarrollar sin backend?

Establezca `VITE_USE_MOCK_API=true` en `apps/web/.env` para usar la misma mock API que impulsa la demo en vivo.

<a id="roadmap"></a>

## 🗺 Hoja de ruta

Scrumooth está en desarrollo activo. Las prioridades siguientes profundizan en lo que Scrumooth aplica en lugar de ensancharlo hacia un gestor de propósito general:

- [ ] **Informe de conformidad con la Scrum Guide** — una declaración por Sprint de qué reglas se aplicaron y cómo se cumplió cada una
- [ ] **Paquete de evidencias del Sprint exportable** — un registro compartible para auditorías y revisiones de cumplimiento
- [ ] **Más reglas aplicables** — ampliación de la superficie cubierta de las barreras del ciclo de vida del Sprint, del Product Goal, de los Team Groups, de las comprobaciones de salud y de las barreras organizativas
- [ ] **Mayor automatización de la Definition of Done / Definition of Ready**
- [ ] **Informes que afloren la deriva del proceso**, no solo métricas de entrega
- [ ] **Integraciones y webhooks**, para que Scrumooth conviva con las herramientas que ya utiliza
- [ ] Refuerzo del rendimiento y la escalabilidad

El estado del proyecto y los últimos cambios se registran en el [CHANGELOG](CHANGELOG.md). Los comentarios y las solicitudes de funciones son bienvenidos a través de [GitHub Issues](https://github.com/orbivort/scrumooth/issues).

<a id="contributing"></a>

## 🤝 Contribuir

Las contribuciones son bienvenidas. Lea [`CONTRIBUTING.md`](CONTRIBUTING.md) para conocer el flujo de trabajo de desarrollo, los estándares de código y el proceso de pull requests, y revise el [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) antes de participar.

<a id="license"></a>

## 📝 Licencia

Este proyecto está licenciado bajo la [Apache License 2.0](LICENSE).

---

_Juzgue una herramienta Scrum por las reglas que respeta, no por los tableros que dibuja._
