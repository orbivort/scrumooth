# Scrumooth — der Scrum Guide, durchgesetzt.

**Beurteilen Sie ein Scrum-Werkzeug nach den Regeln, die es einhält — nicht nach den Boards, die es zeichnet.**

**Scrumooth** ist eine selbst gehostete Open-Source-Webanwendung für Teams, die Scrum praktizieren. Sie verwandelt die Regeln des **Scrum Guide 2020** in Gates, die das Backend überall dort durchsetzt, wo ein Werkzeug es kann — und benennt die Stellen, an denen es dies bewusst nicht tut.

Es ist **kein** Ersatz für Ihren Issue-Tracker. Als die Durchsetzungsschicht für den Scrum Guide, die Ihr Tracker nicht hat, besitzt es den Sprint-Lebenszyklus, die Rollen und die Gates, und es lässt keinen Prozessverstoß stillschweigend durchgehen; Ihr Tracker führt Ihre Aufzeichnung, dies hier hält Ihre Regeln. Jede Regel, die es durchsetzt, ist unter [Was Scrumooth durchsetzt](#what-scrumooth-enforces) zusammengefasst und in der [Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections) Code für Code katalogisiert — und keine Regel außerhalb dieses Verzeichnisses wird beansprucht.

Ein zweites Werkzeug zu betreiben, ist ein echter Aufwand — etwas, das zusätzlich bereitgestellt, abgesichert, gesichert und gepflegt werden muss. Scrumooth ist bewusst das kleinste System, das das tragen kann: ein einziger Compose-Stack — Reverse-Proxy, Backend, Frontend, PostgreSQL und geplante Backups — und eine Datenbank, um die man sich kümmern muss.

> **Sprachen:** [English](README.md) | [Deutsch](README.de.md) | [Español](README.es.md) | [Français](README.fr.md) | [Italiano](README.it.md)

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![CI](https://github.com/orbivort/scrumooth/actions/workflows/ci.yml/badge.svg)](https://github.com/orbivort/scrumooth/actions/workflows/ci.yml)
[![codecov](https://codecov.io/github/orbivort/scrumooth/graph/badge.svg)](https://codecov.io/github/orbivort/scrumooth)
[![GitHub release](https://img.shields.io/github/v/release/orbivort/scrumooth?include_prereleases)](https://github.com/orbivort/scrumooth/releases)
[![GitHub issues](https://img.shields.io/github/issues/orbivort/scrumooth)](https://github.com/orbivort/scrumooth/issues)

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-24+-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-18+-336791.svg)](https://www.postgresql.org/)

<p align="center">
  <img src="docs/screenshots/scrumooth_de.png" alt="Scrumooth" width="800" />
</p>

<a id="live-demo"></a>

## 🖥️ Live-Demo

Testen Sie Scrumooth sofort im Browser — keine Installation erforderlich. Die Demo läuft mit Mock-Daten (kein Backend nötig), sodass Sie den gesamten Scrum-Lebenszyklus sofort erkunden können.

<p align="center">
  <a href="https://demo.scrumooth.orbivort.com/" target="_blank" rel="noopener noreferrer">
    <strong>👉 Live-Demo starten</strong>
  </a>
</p>

> **Hinweis:** Die Demo läuft vollständig in Ihrem Browser in einem fiktiven Universum aus erfundenen Personen, Teams und Produkten, wobei Anfragen von einem Mock-Backend beantwortet werden — alles, was Sie ändern, bleibt für Ihre Sitzung bestehen und wird beim Neuladen zurückgesetzt. Für persistente Daten und Multi-User-Kollaboration folgen Sie der [Installationsanleitung](#installation), um Ihre eigene Instanz selbst zu hosten.

---

## Inhaltsverzeichnis

**Scrumooth verstehen**

- [Live-Demo](#live-demo)
- [Das Manifest](#the-manifesto)
- [Was Scrumooth durchsetzt](#what-scrumooth-enforces)
- [Für wen es ist](#who-its-for)
- [Warum Sie ihm vertrauen können](#why-you-can-trust-it)
- [Funktionen](#features)

**Selbst hosten & entwickeln**

- [Tech-Stack](#tech-stack)
- [Projektstruktur](#project-structure)
- [Schnellstart](#quick-start)
- [Voraussetzungen](#prerequisites)
- [Installation](#installation)
- [Häufige Entwicklungsbefehle](#development-commands)
- [Testen](#testing)
- [Lasttests (k6)](#load-testing-k6)
- [Codequalität](#code-quality)
- [Datenbankverwaltung](#database-management)
- [Docker-Unterstützung](#docker-support)
- [Deployment](#deployment)
- [Fehlerbehebung](#troubleshooting)

**Projekt**

- [Dokumentation](#documentation)
- [Roadmap](#roadmap)
- [Mitwirken](#contributing)
- [Lizenz](#license)

---

<a id="the-manifesto"></a>

## 📜 Das Manifest — warum es Scrumooth gibt

> Die meisten Projektmanagement-Werkzeuge sind darauf gebaut, **festzuhalten**, was passiert ist — Boards, Protokolle, Diagramme, die nach dem Sprint präzise gezeichnet werden. Aufzeichnen ist wirklich nützlich. Aber eine Aufzeichnung ist eine Beschreibung, keine Entscheidung. Der Scrum Guide 2020 ist voller Regeln, an die ein Werkzeug Sie erinnern könnte — ein Sprint wird erst nach seinem Review und seiner Retrospective geschlossen, nur die Developers schätzen die Arbeit, ein Product Owner besitzt das Product Backlog, „Done" bedeutet, dass die Definition of Done erfüllt wurde. In den meisten Werkzeugen sind diese Regeln beratend: ein gemeinsames Verständnis, an dessen Einhaltung das Team vertrauensvoll erinnern soll, und das Ausrutschen bleibt meist unsichtbar, bis der Sprint vorbei ist.
>
> **Scrumooth behandelt sie als Regeln.** Disziplin ist nicht die fehlende Zutat — wäre sie für sich genommen ausreichend, hätte kein Team jemals einen Sprint ohne eine Retrospective abgeschlossen. Deshalb betten wir den **Scrum Guide 2020** als ausführbaren Code ein und **setzen ihn** serverseitig **durch**, wo weder die Oberfläche noch ein direkter API-Aufruf ihn umgehen kann. Wir sind ein **Gatekeeper, kein Protokollführer**. Weniger Prozessdiskussionen. Mehr Zeit für funktionierende Software.

<a id="what-scrumooth-enforces"></a>

## 🔒 Was Scrumooth durchsetzt

Dies sind Gates, keine Warnungen oder Hinweise. In jedem der folgenden Fälle lautet die Antwort nein — und jede Antwort gilt in der Backend-Service-Schicht, sodass ein Frontend-Shortcut sie nicht umgehen kann.

Jede davon ist eine eigenständige Verweigerung, die das Backend zurückgeben kann, und der Vertrag umfasst **68** davon: 39 Guide-Gates, 5 Gates für ergänzende Praktiken und 24 Prozessintegritäts-Gates — gezählt an diesem einen Vertrag und in CI verifiziert, sodass die Summen hier nicht vom abweichen können, was der Code durchsetzt. Der **vollständige, Code-für-Code-Katalog** — jeder `GATE_*`-Verweigerungscode mit dem HTTP-Status, mit dem er zurückgegeben wird — ist die [Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections), die einzige Quelle der Wahrheit. Die folgenden Tabellen sind ein geführter Rundgang durch diesen Katalog, kein Ersatz für ihn.

| Eine Regel des Scrum Guide 2020, als Frage gestellt                                                             | Antwort von Scrumooth                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kann ein Sprint vor seinem Review und seiner Retrospective geschlossen werden?                                  | Der Abschluss des Sprints wird verweigert, bis beide Events erfasst sind ([Sprints-API](docs/api/sprints.md)).                                                                                                                                                                                                       |
| Kann ein Item Done genannt werden, ohne seine Definition of Done?                                               | Der Abschluss eines Sprints markiert nie Items als Done — jedes Item muss seine Definition-of-Done-Checkliste bestehen ([Definition of Done API](docs/api/definition-of-done.md)).                                                                                                                                   |
| Kann ein Team mehr als einen Product Owner oder Scrum Master haben?                                             | Das Hinzufügen eines zweiten Inhabers einer dieser Rollen wird verweigert ([Teams-API](docs/api/teams.md)).                                                                                                                                                                                                          |
| Kann ein Team über die Scrum-Team-Größe hinauswachsen?                                                          | Die Teamgröße ist begrenzt — `TEAM_MAX_SIZE`, Standardwert `10` ([Teams-API](docs/api/teams.md)).                                                                                                                                                                                                                    |
| Können zwei Teams an einem Produkt zwei Definitionen of Done haben?                                             | Nein: Eine Teamgruppe besitzt eine Definition of Done, die ihre Teams lesen; ein gruppiertes Team kann seine eigene nicht bearbeiten, und der Beitritt erfasst die übernommene Version ([Team Groups API](docs/api/team-groups.md)).                                                                                 |
| Kann jemand anderes als die Developers die Arbeit schätzen?                                                     | Nur Developers können Product-Backlog-Items schätzen — jede andere Rolle erhält `403 Forbidden` ([Product Backlog API](docs/api/product-backlog.md)).                                                                                                                                                                |
| Können Product Owner oder Scrum Master das Daily Scrum verfassen?                                               | Nur Developers können den Tagesbericht verfassen oder ihm beitreten; Product Owner und Scrum Master beobachten ([Daily Scrum API](docs/api/daily-scrum.md)).                                                                                                                                                         |
| Kann ein Sprint von jemand anderem als dem Product Owner abgebrochen werden?                                    | Der Abbruch ist dem Product Owner vorbehalten und nur möglich, während der Sprint `ACTIVE` ist ([Sprints-API](docs/api/sprints.md)).                                                                                                                                                                                 |
| Kann ein ausgeliefertes Increment umgeschrieben werden?                                                         | Ausgelieferte und archivierte Increments sind terminal — keines kann umgeschrieben, erneut ausgeliefert oder wiederbelebt werden ([Increments-API](docs/api/increments.md)).                                                                                                                                         |
| Kann die Definition of Done geleert werden?                                                                     | Eine Definition of Done muss mindestens ein aktives Item behalten; ein Sprint Backlog kann nicht committet und ein Sprint nicht gestartet werden, solange ein Team keine hat; und Arbeit kann nicht als Done markiert werden, solange ein Team keine hat ([Definition of Done API](docs/api/definition-of-done.md)). |
| Kann ein Increment als nutzbar markiert oder ausgeliefert werden, ohne Nachweis?                                | Ein Increment muss schriftlich als nutzbar attestiert sein — mit Attestierendem und Zeitpunkt — bevor es verifiziert oder ausgeliefert werden kann ([Increments-API](docs/api/increments.md)).                                                                                                                       |
| Kann jemand außerhalb des Teams ein Increment lesen oder ausliefern?                                            | Ein Increment gehört zu seinem Scrum Team: Lesen, Verifizieren oder Ausliefern erfordert Mitgliedschaft ([Increments-API](docs/api/increments.md)).                                                                                                                                                                  |
| Kann ein Increment stillschweigend Arbeit auslassen, die Done erreicht hat?                                     | Die Zusammensetzung berichtet ihr Ergebnis (zusammengesetzt, mit Begründung übersprungen oder fehlgeschlagen), und das Increment eines Sprints kann aus seinen Done-Items abgeglichen werden ([Increments-API](docs/api/increments.md)).                                                                             |
| Kann ein Sprint geschlossen werden, während er noch ungelöste Impediments hat?                                  | Nein: Ein Sprint kann nicht abgeschlossen werden, solange ein Impediment noch `OPEN` oder `IN_PROGRESS` ist, und beide terminalen Impediment-Zustände erfordern eine schriftliche Lösung ([Impediments-API](docs/api/impediments.md), [Sprints-API](docs/api/sprints.md)).                                           |
| Kann das Sprint Review oder die Retrospective in falscher Reihenfolge oder vor dem Enddatum des Sprints laufen? | Nein: Die Retrospective kann nicht vor ihrem Review abschließen, und keines der beiden Events kann vor dem Tag abschließen, den das Enddatum des Sprints nennt ([Sprint-Reviews-API](docs/api/sprint-reviews.md), [Retrospectives-API](docs/api/retrospectives.md)).                                                 |
| Kann sich das Sprint Goal ändern oder das Sprint Backlog gegen es bewegen, sobald der Sprint läuft?             | Nein: Das Goal ist gesperrt, sobald der Sprint läuft, und eine das Goal gefährdende Änderung bleibt ausstehend, bis der Product Owner sie bestätigt ([Sprints-API](docs/api/sprints.md)).                                                                                                                            |
| Kann der Daily-Scrum-Bericht auslassen, was angepasst wurde?                                                    | Nein: Ein Bericht muss mindestens eine Sprint-Backlog-Anpassung deklarieren oder ausdrücklich bestätigen, dass keine nötig war ([Daily Scrum API](docs/api/daily-scrum.md)).                                                                                                                                         |
| Kann ein Sprint länger als einen Monat laufen, einen anderen Sprint überlappen oder nach einer Lücke starten?   | Nein: Ein Sprint darf höchstens `SPRINT_MAX_DURATION_DAYS` umfassen, ein Team führt jederzeit genau einen Sprint, und ein neuer Sprint beginnt unmittelbar nach dem vorherigen ([Sprints-API](docs/api/sprints.md)).                                                                                                 |
| Kann das Sprint Backlog ohne das gesamte Scrum Team erstellt werden?                                            | Nein: Ein Sprint kann nicht starten, es sei denn, die Planning-Anwesenheit ist erfasst und umfasst den Product Owner und mindestens einen Developer, und der Plan passt zur erfassten Kapazität ([Sprints-API](docs/api/sprints.md)).                                                                                |
| Kann jemand anderes als der Product Owner das Product Backlog ordnen?                                           | Nein: Die Backlog-Reihenfolge und das MoSCoW-Band sind allein die Entscheidung des Product Owner ([Product Backlog API](docs/api/product-backlog.md)).                                                                                                                                                               |
| Kann ein Team mehr als ein Product Goal verfolgen oder Backlog-Arbeit davon abdriften lassen?                   | Nein: ein `ACTIVE` Product Goal zur gleichen Zeit; Items sind daran verankert; das Goal ist dem Product Owner vorbehalten und kann ohne erfassten Nachweis nicht abgeschlossen werden ([Product Goals API](docs/api/product-goals.md)).                                                                              |
| Kann ein Sprint ohne ein Product Goal starten?                                                                  | Nein: Ein Sprint kann nicht starten, bevor er mit einem Product Goal verknüpft ist ([Sprints-API](docs/api/sprints.md)).                                                                                                                                                                                             |
| Kann ein Increment verifiziert werden, bevor es mit früheren Increments integriert wird?                        | Nein: „additiv zu allen früheren Increments und gründlich verifiziert" wird geprüft, bevor ein Increment `VERIFIED` sein oder ausgeliefert werden kann ([Increments-API](docs/api/increments.md)).                                                                                                                   |
| Kann ein Increment durch eine bloße Statusänderung ausgeliefert werden?                                         | Nein: `DELIVERED` ist nur über die Deliver-Aktion erreichbar, die erfasst, wie der Wert die Nutzer erreicht hat ([Increments-API](docs/api/increments.md)).                                                                                                                                                          |
| Kann eine Retrospective-Verbesserung stillschweigend entkoppelt werden?                                         | Nein: Sobald eine Verbesserung ein Product-Backlog-Item hervorgebracht hat oder mit einem verknüpft wurde, ist diese Verknüpfung der Nachweis, dass sie behandelt wurde, und kann nicht gelöscht werden ([Retrospectives-API](docs/api/retrospectives.md)).                                                          |
| Kann ein Sprint Review ohne Bewertung des Sprint Goal abschließen?                                              | Nein: Ein Review eines Sprints mit einem Goal kann ohne die erfasste Bewertung des Teams nicht abschließen, und ein Sprint ohne Goal kann überhaupt keines tragen ([Sprint-Reviews-API](docs/api/sprint-reviews.md)).                                                                                                |

### Ergänzende Praktiken, die Scrumooth ebenfalls durchsetzt

Dies sind **keine Regeln des Scrum Guide 2020** — die drei Artefakte des Guide sind das Product Backlog, das Sprint Backlog und das Increment, und die Definition of Ready ist keines davon. Es sind eigene Ergänzungen des Produkts, in der Oberfläche entsprechend gekennzeichnet und hier separat aufgeführt, damit die obige Tabelle exakt das bedeutet, was sie sagt.

| Eine von Scrumooth durchgesetzte Praxis, als Frage gestellt                                            | Antwort von Scrumooth                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kann ein Team vereinbaren, was „ready" bedeutet, und dann trotzdem planen?                             | Nein: Die Definition of Ready des Teams wird an der Sprint-Grenze angewendet. Das Committen eines Sprint Backlog oder das Starten eines Sprints wird verweigert, solange ein ausgewähltes Item noch ein unverifiziertes aktives Bereitschaftskriterium hat — die Verweigerung nennt die Items — und solange das Team überhaupt kein aktives Kriterium hat ([Definition of Ready API](docs/api/definition-of-ready.md)). |
| Kann das Sprint Backlog ein Item enthalten, das nicht zu „ready" verfeinert wurde?                     | Nein: Ein Item muss zu `READY` verfeinert sein, bevor es in einen Sprint gelangen kann — beim Planning genauso wie beim Hinzufügen während des Sprints ([Product Backlog API](docs/api/product-backlog.md)).                                                                                                                                                                                                            |
| Wer pflegt die Bereitschaftsvereinbarung?                                                              | Allein der Scrum Master des Teams. Die Bereitschaftsvereinbarung ist die deklarierte Praxis einer Rolle statt das gemeinsame Commitment des Scrum Teams, daher ist es Sache des Scrum Master, sie zu gestalten oder zurückzuziehen ([Definition of Ready API](docs/api/definition-of-ready.md)).                                                                                                                        |
| Kann jemand außerhalb des Teams die Bereitschaftsvereinbarung lesen oder eine Bewertung dazu erfassen? | Nein: Das Lesen oder das Erfassen einer Bereitschaftsverifizierung erfordert Mitgliedschaft in dem Team, dem sie gehört ([Definition of Ready API](docs/api/definition-of-ready.md)).                                                                                                                                                                                                                                   |

Zwei Konsequenzen sind es wert, klar benannt zu werden. Ein Team, das keine Definition of Ready möchte, erfüllt sie trotzdem: Scrumooth erzeugt beim ersten Lesen der Vereinbarung sechs sinnvolle Standardkriterien, und der Scrum Master des Teams kann sie gestalten oder zurückziehen. Und weil die Verweigerung eines Sprints wegen eines Nicht-Guide-Artefakts ein echter Kompromiss ist, sagt die Checkliste in eigenen Worten, was sie ist — eine ergänzende Praxis, kein Guide-Artefakt — statt sich die Autorität des Guide zu borgen.

### Prozessintegritäts- und Transparenz-Gates

Eine dritte Klasse ist weder ein Guide-Gate noch eine ergänzende Praxis, sondern die Lesart des Produkts von Transparenz und Self-Management des Guide: die Arbeit eines Scrum Teams gehört diesem Team, und offenes Material gehört der Rolle, die dafür verantwortlich ist.

| Eine von Scrumooth durchgesetzte Grenze, als Frage gestellt                                   | Antwort von Scrumooth                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kann jemand außerhalb des Teams die Artefakte eines Teams lesen oder ändern?                  | Nein: Ein Sprint, ein Impediment, eine Definition of Done, ein Increment, ein Review, eine Retrospective, ein Scrum-Values-Healthcheck, eine organisatorische Barriere, ein Bericht und die Working Agreements des Teams sind jeweils auf das Team beschränkt, dem sie gehören — Lesen oder Schreiben erfordert Mitgliedschaft in diesem Team ([Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections)). |
| Kann jemand außer dem Scrum Master das eigene Material des Scrum Master lesen oder schreiben? | Nein: Die Notizen des Scrum Master zu einem Sprint, einem Review und einer Retrospective, das Coaching-Log, die Cross-Functionality-Einschätzung, die Ergebnisse eines Values-Healthchecks und die Bereitschaftsvereinbarung sind allein ihm vorbehalten ([Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections)).                                                                                      |
| Kann ein Impediment zweimal in eine Barriere eskaliert werden oder durch ein anderes Team?    | Nein: eine Barriere pro Impediment, erhoben nur durch das Team, das das Impediment gemeldet hat, und nur der Scrum Master des Teams darf sie erheben, ändern, lösen oder schließen — ein terminaler Zustand erfordert eine schriftliche Lösung ([Organizational Barriers API](docs/api/organizational-barriers.md)).                                                                                               |
| Kann ein Team ändern, welche gemeinsame Definition of Done es bindet, ohne seine Führung?     | Nein: Der Beitritt zu einer Gruppe oder das Verlassen einer Gruppe entscheidet über das Commitment, an das das Team gebunden ist, daher ist es die Entscheidung des Product Owner oder Scrum Master des Teams; ein Team gehört höchstens einer Gruppe an, und eine Gruppe mit Teams kann nicht ihnen unter den Füßen weggezogen werden ([Team Groups API](docs/api/team-groups.md)).                               |

**Wo Scrumooth bewusst nichts durchsetzt:** die Retrospective Prime Directive ist dem Facilitator überlassen, und Event-Timeboxes werden über einen gemeinsamen Team-Timer sichtbar gemacht, statt ein Event zwangsweise zu beenden. Der Guide verlangt an genau diesen Stellen Self-Management, daher entscheidet Scrumooth dort nicht für das Team.

**Wie ein Gate in der Praxis aussieht.** Es ist Freitag, der Sprint geht zu Ende, das Increment ist deployed — und die Retrospective wurde nie terminiert. Ein Aufzeichnungswerkzeug schließt den Sprint, und die Retrospective rutscht auf nächste Woche; Scrumooth verweigert den Abschluss, bis beide Events erfasst sind. Das Team führt dann die Retrospective durch oder stoppt und bespricht, warum nicht — die Version dieser Entscheidung, die der Guide erwartet, dass ein Team sie bewusst trifft. Ein Gate, das Sie abschalten können, ist eine Einstellung, keine Regel — Konfigurierbarkeit ist das Verkaufsargument anderer Werkzeuge statt deren Aufsicht. Wenn eine Regel nicht in der [Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections) durchgesetzt wird, setzt Scrumooth sie nicht durch — und weil eine Konfiguration, die den Guide bricht, nie angeboten wird, **ist die Verweigerung das Produkt.**

<a id="who-its-for"></a>

## 🎯 Für wen es ist

**Scrumooth ist für eine Situation im Besonderen gebaut:** technologiegeführte Organisationen, die nachweisen können müssen, wie ein Sprint tatsächlich gelaufen ist, und für die Prozessdaten nicht ihre eigene Infrastruktur verlassen dürfen — regulierte Branchen, ihre Zulieferer und Teams der öffentlichen Hand.

**Scrumooth ist für Sie, wenn…**

- Sie **Scrum Master oder Product Owner** sind und Ihrem Team der Scrum Guide 2020 schwerfällt, und Sie möchten, dass das Werkzeug der Drift eine Absage erteilt, statt sie stillschweigend zuzulassen.
- Sie ein **Entwicklungsteam** leiten, das seine Prozessdaten aus Datenschutz-, Compliance- oder Datensouveränitätsgründen selbst hosten möchte.
- Sie einen **nachvollziehbaren, auditierbaren Datensatz** darüber brauchen, wie jeder Sprint tatsächlich gelaufen ist — wer was wann unter welcher Rolle geändert hat.
- Sie die Grenzen des Scrum Guide einmal kodiert haben möchten, damit neue Teammitglieder den Prozess durch die Nutzung lernen.

**Scrumooth ist nicht für Sie, wenn…**

- Sie einen universellen Issue-Tracker, Roadmap-Planer oder ein Kanban-Board für Nicht-Scrum-Arbeit suchen. Scrumooth verweigert sich dem.
- Sie möchten, dass jede Regel konfigurierbar ist. Scrumooth verweigert Konfigurationen, die den Scrum Guide brechen.
- Sie eine vollständig verwaltete SaaS suchen. Scrumooth ist von Design her selbst gehostet.
- Sie tiefes Portfoliomanagement, Ressourcenplanung oder Finanzverfolgung über viele unabhängige Projekte brauchen.
- Sie ein skaliertes Framework folgen, das den Guide für eine breitere Organisation anpasst, oder Scrum ist noch nicht die Art, wie Ihr Team arbeitet. Scrumooth setzt den Scrum Guide 2020 wortwörtlich durch, für ein einzelnes Scrum Team.

<a id="why-you-can-trust-it"></a>

## 🛡 Warum Sie ihm vertrauen können

**Warum kein gehosteter Dienst**

- **Von Design her selbst gehostet.** Ihre Prozessdaten verlassen nie Ihre Infrastruktur.
- **Datensouveränität eingebaut.** DSGVO-Datenexport, eine 14-tägige Löschfrist und Consent-Tracking sind Teil des Produkts.
- **Auditierbar.** Jede Rollenänderung und jeder Zustandswechsel wird in ein dediziertes, compliance-getrenntes Audit-Log geschrieben.
- **Begrenzter Zugriff.** Gleichzeitige Sitzungen sind begrenzt, und die ältesten Sitzungen werden automatisch widerrufen.

**Warum kein weiteres selbst gehostetes Werkzeug**

- **Offen und inspizierbar.** Apache-2.0, öffentliche CI, veröffentlichte Coverage — eine **80-%-Schwelle für Zeilen/Branches/Funktionen/Statements** wird in der Pipeline durchgesetzt.
- **Unter Last getestet, nicht nur in Unit-Tests.** 10 vorgefertigte k6-Szenarien, darunter ein Sprint-Planning-Spitzenlast. Siehe [Lasttests](#load-testing-k6).
- **Strict by Construction.** TypeScript strict mode durchgängig in Backend, Frontend und Shared-Paketen.
- **Lokalisiert, wo es zählt.** Die Oberfläche kommt auf Englisch, Deutsch, Spanisch, Französisch und Italienisch, mit Scrum-Terminologie aus dem offiziellen Scrum Guide.

Für alle, die es intern freigeben müssen: [Deployment](#deployment), [`docs/architecture/security-architecture.md`](docs/architecture/security-architecture.md) und [`SECURITY.md`](SECURITY.md).

<a id="features"></a>

## ✨ Funktionen

Das Gate, das an jedem Teil des Workflows hängt, ist unter [Was Scrumooth durchsetzt](#what-scrumooth-enforces) aufgeführt; der vollständige Katalog ist die [Gate-Verweigerungs-Referenz](docs/api/README.md#gate-rejections).

### Der Scrum-Workflow

Alles, was nötig ist, um den Sprint zu führen — die fünf Events, drei Artefakte und drei Commitments des Guide:

- **Product Goal** - Strategische Ausrichtung und Zielverfolgung; das Commitment, dem das Backlog dient
- **Product Backlog** - MoSCoW-Priorisierung (Must, Should, Could, Won't)
- **Sprint Planning** - Konfigurierbare Sprint-Dauern und Kapazitätsplanung
- **Sprint Execution** - Interaktives Kanban-Board mit Drag-and-Drop
- **Daily Scrum** - Gemeinsamer Tagesbericht, mit Sichtbarmachung von Impediments
- **Impediment** - Blocker-Identifikation und Lösungsverfolgung mit Impact-Priorisierung (Critical/High/Medium/Low) und Zieldaten
- **Increment** - Product-Increment-Verwaltung; **in dem Moment, in dem ein Product-Backlog-Item die Definition of Done erfüllt, wird ein Increment geboren**
- **Sprint Review** - Review-Verwaltung, Stakeholder-Feedback und Backlog-Anpassung
- **Sprint Retrospective** - Team-Reflexion und verfolgte Verbesserung

### Governance und Betrieb

- **Workflow-Engine** - Rollenbasierte Berechtigungen und gegate Zustandsübergänge, **serverseitig durchgesetzt**
- **Definition of Done/Ready** - Anpassbare Checklisten; **nichts ist Done, bevor seine Checkliste besteht**
- **Increment-Integrität** - **Ausgelieferte Arbeit kann nicht stillschweigend umgeschrieben werden**

### Team und Organisation

- **Team-Zusammensetzung** - Ein Product Owner und ein Scrum Master; **Teamgröße begrenzt** (`TEAM_MAX_SIZE`, Standardwert `10`)
- **Team Groups** - Mehrere Scrum Teams an einem Produkt teilen sich eine Definition of Done
- **Audit Logging** - Dediziertes, compliance-getrenntes Log; **jede Rollenänderung und jeder Zustandswechsel erfasst**
- **Dashboard & Reporting** - Echtzeit-Metriken und Visualisierungen; **jeder Bericht ist auf das Team beschränkt, dessen Geschichte er beschreibt**
- **Team-Kommunikation** - Eingebaute Benachrichtigungen und Messaging
- **Team Health Check** - Periodischer Check-in an den fünf Scrum Values; **Ergebnisse sind nur für den Scrum Master des Teams lesbar**
- **Organizational Barriers** - Das Register dessen, was ein Team von außen blockiert, und der Maßnahmen zu seiner Beseitigung
- **Facilitation** - Das Coaching-Log des Scrum Master, die Working Agreements des Teams und die Cross-Functionality-Einschätzung
- **Gemeinsame Event-Timeboxes** - Eine Uhr für alle Beteiligten; **Timeboxes werden sichtbar gemacht, nie zwangsweise geschlossen**
- **Privacy-Kontrollen** - Datenexport und Löschrechte, plus Consent-Tracking

<a id="tech-stack"></a>

## 🛠 Tech-Stack

### Backend

- **Laufzeit:** Node.js 24+ · **Framework:** Express.js 5 · **Sprache:** TypeScript (strict mode)
- **Datenbank:** PostgreSQL 18+ mit Prisma ORM 7 · **Authentifizierung:** JWT mit bcrypt · **Validierung:** Zod
- **Geplante Jobs:** node-cron · **E-Mail:** Nodemailer (SMTP, SendGrid, AWS SES) · **Logging:** Winston mit rotierenden File-Transports

### Frontend

- **Framework:** React 19 mit Vite · **Sprache:** TypeScript (strict mode) · **Routing:** React Router 8
- **State Management:** TanStack Query (React Query) + Zustand · **Visualisierung:** Chart.js
- **Styling:** CSS Modules mit Design Tokens · **Error Tracking:** Sentry (optional, via `VITE_SENTRY_DSN`)

### Shared

- TypeScript-Typen, Interfaces, Konstanten, Aufzählungen und Utility-Funktionen

### Testen & Qualität

- **Unit-/Integration:** Vitest · **End-to-End:** Playwright (Frontend) + Vitest (Backend) · **Lasttests:** k6 (10 vorgefertigte Szenarien)
- **Linting:** ESLint + Stylelint · **Formatierung:** Prettier

<a id="project-structure"></a>

## 📁 Projektstruktur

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

## ⚡ Schnellstart

Der schnellste Weg, eine lokale Instanz zu betreiben, ist Docker Compose. Für ein vollständiges manuelles Setup (ohne Docker) siehe [Installation](#installation).

```bash
git clone https://github.com/orbivort/scrumooth.git
cd scrumooth
cp .env.example .env
# Edit .env: set DB_USER, DB_PASSWORD, DB_NAME (use a strong URL-safe DB_PASSWORD)
cp apps/api/.env.production.example apps/api/.env.production
# Edit apps/api/.env.production with your production settings
docker compose up -d
```

Dies startet den Caddy-Reverse-Proxy, das Backend, das Frontend und PostgreSQL. Sobald alles läuft, öffnen Sie <http://localhost>. Für ein öffentliches Deployment setzen Sie `DOMAIN` in `.env` auf Ihren Hostnamen (zum Beispiel `DOMAIN=scrumooth.example.com`); Caddy beschafft und erneuert HTTPS-Zertifikate automatisch.

> **Hinweis:** Der Production-Compose-Stack benötigt eine Root-`.env` (aus `.env.example`, mit den Datenbankanmeldeinformationen, die in Compose interpoliert werden) und `apps/api/.env.production`. Für Docker-Entwicklung mit Hot Reload siehe [Docker-Unterstützung](#docker-support).

<a id="prerequisites"></a>

## 📋 Voraussetzungen

- **Node.js** v24.24.0 oder höher
- **pnpm** v11.29.2 oder höher
- **PostgreSQL** v18 oder höher (optional, wenn Sie die Datenbank in Docker betreiben)
- **Docker** & **Docker Compose** (erforderlich für die Datenbank in Docker und den containerisierten Stack)

<a id="installation"></a>

## 🚀 Installation

### 1. Repository klonen

```bash
git clone https://github.com/orbivort/scrumooth.git
cd scrumooth
```

### 2. Abhängigkeiten installieren

Dieses Projekt verwendet pnpm als Paketmanager. Das Projekt erzwingt pnpm über Preinstall-Skripte.

```bash
pnpm install
```

<a id="3-environment-configuration"></a>

### 3. Umgebungskonfiguration

Kopieren Sie die Beispiel-Umgebungsdateien und konfigurieren Sie Ihre Einstellungen:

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

Diese Dateien werden bewusst getrennt gehalten: `apps/web/.env*` enthält nur öffentliche `VITE_*`-Build-Time-Werte, während `apps/api/.env*` Runtime-Geheimnisse wie `DATABASE_URL` und `JWT_SECRET` enthält. Die Root-`.env` wird nur für die Compose-Interpolation (`DB_*`, `DB_PORT`, `DOMAIN`) verwendet und darf die app-eigenen Dateien nicht ersetzen. Details finden Sie in der [Deployment-Architektur](./docs/architecture/deployment-architecture.md#environment-configuration).

Beide Beispieldateien sind durch ihre eigenen Kommentare vollständig dokumentiert. Ein lokaler Backend-Lauf braucht nur drei Werte:

| Variable       | Zweck                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL` | PostgreSQL-Verbindungsstring; muss Ihren lokalen PostgreSQL-Benutzer, Ihr Passwort, Host, Port und Datenbanknamen verwenden |
| `JWT_SECRET`   | Signaturschlüssel, mindestens 64 Zeichen (`openssl rand -hex 64`)                                                           |
| `CORS_ORIGIN`  | Der Frontend-Origin, z. B. `http://localhost:5173`                                                                          |

Das Frontend benötigt für die lokale Entwicklung keine Konfiguration: `VITE_API_URL` wird über den Dev-Proxy aufgelöst. Um ganz ohne Backend zu entwickeln, setzen Sie `VITE_USE_MOCK_API=true` und führen `pnpm run dev:web` aus — siehe [Entwicklung ohne Backend](./CONTRIBUTING.md#developing-without-a-backend) und die [Mock-Architektur](./docs/architecture/frontend-mock-architecture.md). Jede übrige Variable ist in [`apps/api/.env.example`](apps/api/.env.example) und [`apps/web/.env.example`](apps/web/.env.example) aufgelistet.

### 4. Datenbank einrichten

#### Option A: PostgreSQL in Docker betreiben (empfohlen)

Starten Sie den Entwicklungs-Datenbankcontainer und richten Sie das auf dem Host laufende Backend auf seinen veröffentlichten Port. Verwenden Sie dieselben `DB_USER`-, `DB_PASSWORD`- und `DB_NAME`-Werte in der Root-`.env` und im `DATABASE_URL` von `apps/api/.env`:

```bash
# Start only the PostgreSQL service from the development Compose stack
docker compose -f docker-compose.dev.yml up -d postgres

# Verify it is healthy (uses DB_USER/DB_NAME from root .env)
docker compose -f docker-compose.dev.yml ps postgres

# Example apps/api/.env value for the container started above
# DATABASE_URL=postgresql://<DB_USER>:<DB_PASSWORD>@localhost:${DB_PORT:-5432}/<DB_NAME>
```

Dann generieren Sie den Prisma-Client und erzeugen das Schema:

```bash
# Generate Prisma client (always required)
pnpm run db:generate

# Option A1: Push schema directly (fast iteration, no migration files)
pnpm run db:push

# Option A2: Create and apply a migration (recommended for tracked changes)
pnpm run db:migrate
```

#### Option B: Vorhandenes Host-PostgreSQL verwenden

Setzen Sie `DATABASE_URL` in `apps/api/.env` auf die Anmeldeinformationen Ihres Host-PostgreSQL und führen Sie dann `pnpm run db:generate` gefolgt von `pnpm run db:push` oder `pnpm run db:migrate` aus.

#### Option C: Den gesamten Stack (App + Datenbank) in Docker betreiben

Um API, Web-App und PostgreSQL konsistent zu containerisieren und gemeinsam zu starten, verwenden Sie den Entwicklungs-Compose-Stack, nachdem Sie die Env-Dateien aus Schritt 3 vorbereitet haben:

```bash
docker compose -f docker-compose.dev.yml up
```

Dies startet PostgreSQL, die API (die beim Start Prisma-Migrationen ausführt) und den Vite-Dev-Server gemeinsam. Die Container bauen `packages/shared` bei Änderung neu; öffnen Sie <http://localhost:5173>. Stoppen Sie den Stack mit `docker compose -f docker-compose.dev.yml down` (mit `-v` wird zusätzlich das Entwicklungs-Datenbank-Volume entfernt).

Für Production-Deployments verwenden Sie `pnpm run db:migrate:prod`, um bestehende Migrationen ohne Nachfrage anzuwenden.

### 5. Entwicklungsserver starten

Wenn Sie Option A oder B verwendet haben, starten Sie die Entwicklungsserver auf dem Host:

```bash
pnpm run dev
```

Dies startet Backend- und Frontend-Server gleichzeitig. Um sie unabhängig voneinander zu betreiben:

```bash
pnpm run dev:api    # Backend only (http://localhost:5001)
pnpm run dev:web   # Frontend only (http://localhost:5173)
```

Wenn Sie Option C verwendet haben, läuft der Stack bereits; ein separates `pnpm run dev` ist nicht nötig.

<a id="development-commands"></a>

## 🛠 Häufige Entwicklungsbefehle

Für Entwickler lautet die nächste Analogie ein Linter für Ihren Scrum-Prozess — mit dem entscheidenden Unterschied eingebaut: Ein Linter meldet einen Verstoß, ein Gate verweigert ihn.

| Aufgabe                                | Befehl               |
| -------------------------------------- | -------------------- |
| Backend + Frontend starten             | `pnpm run dev`       |
| Shared + Backend + Frontend überwachen | `pnpm run dev:watch` |
| Nur Backend starten                    | `pnpm run dev:api`   |
| Nur Frontend starten                   | `pnpm run dev:web`   |
| Alle Pakete bauen                      | `pnpm run build`     |

<a id="testing"></a>

## 🧪 Testen

```bash
pnpm run test              # All tests
pnpm run test:coverage     # With coverage report
pnpm run test:unit         # Unit tests only
pnpm run test:integration  # Backend integration tests
pnpm run test:e2e          # End-to-end (backend Vitest + frontend Playwright)
pnpm run test:watch        # Watch mode
```

Erzwungene Coverage-Schwellen: **80 % Zeilen, Funktionen, Statements, Branches**.

<a id="load-testing-k6"></a>

### Lasttests (k6)

Fertige Lasttestszenarien liegen unter [`k6/scripts/scenarios/`](k6/scripts/scenarios). Kopieren Sie [`k6/.env.k6.example`](k6/.env.k6.example) nach `k6/.env.k6`, konfigurieren Sie Ihr Ziel und führen Sie dann ein Szenario aus, zum Beispiel:

```bash
pnpm run loadtest:normal    # Realistic everyday load
pnpm run loadtest:peak      # Sprint planning rush (worst-case concurrency)
pnpm run loadtest:stress    # Push the system until it breaks
```

> **Voraussetzung:** Installieren Sie [k6](https://k6.io/docs/get-started/installation/) und stellen Sie sicher, dass Ihr Ziel-Backend läuft. Zehn Szenarien liegen in [`k6/scripts/scenarios/`](k6/scripts/scenarios); die `loadtest:*`-Skripte in [`package.json`](package.json) legen acht davon offen, darunter Endurance, Multi-Team, Daily Scrum, Auth und Datenbank-Stress.

<a id="code-quality"></a>

## 🔍 Codequalität

| Aufgabe                | Befehl               |
| ---------------------- | -------------------- |
| Lint (ESLint)          | `pnpm run lint`      |
| Lint & Auto-Fix        | `pnpm run lint:fix`  |
| CSS linten (Stylelint) | `pnpm run lint:css`  |
| Formatieren (Prettier) | `pnpm run format`    |
| Typcheck               | `pnpm run typecheck` |
| Sicherheitsaudit       | `pnpm run audit`     |

Siehe [`CONTRIBUTING.md`](CONTRIBUTING.md) für den vollständigen Entwicklungsworkflow und die Qualitäts-Gates.

<a id="database-management"></a>

## 🗄 Datenbankverwaltung

```bash
pnpm run db:generate     # Generate Prisma client (after schema changes)
pnpm run db:migrate      # Create and apply a migration (development)
pnpm run db:migrate:prod # Apply migrations in production (non-interactive)
pnpm run db:studio       # Open Prisma Studio (database GUI)
```

Weitere Datenbankbefehle (`db:push`, `db:reset`, `db:validate`, `db:migrate:test`) sind in [`CONTRIBUTING.md`](CONTRIBUTING.md) dokumentiert.

<a id="docker-support"></a>

## 🐳 Docker-Unterstützung

### Docker Compose verwenden

Bereiten Sie zuerst die Env-Dateien vor, wie in [Installationsschritt 3](#3-environment-configuration) beschrieben (die Runtime-`.env`-Dateien sind gitignored und in einem sauberen Checkout nicht enthalten). Dann starten Sie den Stack:

```bash
# Development environment (with hot reload)
docker compose -f docker-compose.dev.yml up

# Production environment (detached)
docker compose up -d

# Tear down
docker compose down
```

Die Dev-Container bauen `packages/shared` bei Änderung neben den API- und Vite-Dev-Servern neu.

### Docker-Images manuell bauen

> **Hinweis:** Alle Dockerfiles referenzieren Pfade relativ zum Repository-Root (Monorepo-Workspace-Dateien wie `package.json`, `pnpm-lock.yaml`, `packages/shared/` und `packages/config-typescript/`). Jede App hält ihre eigenen Dockerfiles (`apps/api/Dockerfile*`, `apps/web/Dockerfile*`); es gibt kein zentrales `docker/`-Verzeichnis. Sie müssen sie aus dem **Repository-Root** bauen und mit `-f` auf das Dockerfile zeigen — das Paketverzeichnis als Build-Kontext zu übergeben schlägt fehl.

```bash
# Development images (with dev dependencies and watch mode)
docker build -t scrumooth-backend:dev -f apps/api/Dockerfile.dev .
docker build -t scrumooth-frontend:dev -f apps/web/Dockerfile.dev .

# Production images (build from the repo root)
docker build -t scrumooth-backend -f apps/api/Dockerfile .
docker build -t scrumooth-frontend -f apps/web/Dockerfile .
```

<details>
<summary>Registry-/apt-Spiegel verwenden</summary>

Hinter einem Netzwerk, das eine npm-Registry oder einen apt-Spiegel verlangt, können Sie beide als Build-Argumente oder Umgebungsvariablen setzen:

```bash
# Docker Compose
$env:NPM_REGISTRY="https://your_mirror_url"
$env:APT_MIRROR="your_mirror_url"

# Manual build
docker build --build-arg NPM_REGISTRY=https://your_mirror_url --build-arg APT_MIRROR=your_mirror_url .
```

</details>

<a id="deployment"></a>

## ☁️ Deployment

### Selbst gehostete Produktion

Siehe [`docs/deployment/DEPLOYMENT.md`](docs/deployment/DEPLOYMENT.md) für eine vollständige Anleitung zum Production-Deployment mit Umgebungskonfiguration, Datenbankmigration, Reverse-Proxy-Setup und operativen Best Practices.

### Demo-Deployment auf Pages

Der `main`-Branch wird automatisch über den [`Deploy to Pages`](.github/workflows/deploy-pages.yml)-Workflow auf Pages (`demo.scrumooth.orbivort.com`) deployed, mit einer In-Memory-**Mock-API** (kein Backend und keine Datenbank erforderlich). Probieren Sie es über die [Live-Demo](#live-demo) oben aus.

<a id="documentation"></a>

## 📚 Dokumentation

| Bereich                   | Ort                                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Benutzerhandbuch**      | [`docs/user-guide/`](docs/user-guide) — Einstieg, Kernfunktionen, Scrum-Workflows                                |
| **REST-API-Referenz**     | [`docs/api/`](docs/api) — Endpoint-Gruppen für Authentifizierung, Sprints, Backlog, Berichte und mehr            |
| **Systemarchitektur**     | [`docs/architecture/`](docs/architecture) — Systemdesign, Datenmodell, Komponentendesign, Sicherheitsarchitektur |
| **Deployment-Anleitung**  | [`docs/deployment/DEPLOYMENT.md`](docs/deployment/DEPLOYMENT.md)                                                 |
| **Sicherheitsrichtlinie** | [`SECURITY.md`](SECURITY.md) — Verfahren zur Meldung von Schwachstellen                                          |
| **Mitwirken**             | [`CONTRIBUTING.md`](CONTRIBUTING.md) — Richtlinien und Entwicklungsworkflow                                      |
| **Verhaltenskodex**       | [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — Community-Standards                                                 |
| **Release-Historie**      | [`CHANGELOG.md`](CHANGELOG.md)                                                                                   |
| **Third-Party-Hinweise**  | [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)                                                               |

<a id="troubleshooting"></a>

## 🛟 Fehlerbehebung

### `Cannot find module @scrumooth/shared`

Das Shared-Paket muss gebaut sein, bevor Backend/Frontend Imports auflösen können.

```bash
pnpm --filter=@scrumooth/shared run build
```

Das erledigen normalerweise automatisch `pnpm install` und die Dev-Skripte, erforderlich ist es jedoch nach einem manuellen `pnpm run clean`.

### `pnpm install` schlägt mit „Use pnpm instead" fehl

Das Repository erzwingt pnpm über ein `preinstall`-Skript. Installieren Sie pnpm global:

```bash
npm install -g pnpm@11.29.2
```

### Datenbankverbindungsfehler beim Start

Prüfen Sie, dass Ihre `DATABASE_URL` in `apps/api/.env` auf eine laufende PostgreSQL-18+-Instanz zeigt und dass die Datenbank existiert. Führen Sie `pnpm run db:validate` aus, um das Prisma-Schema gegen die Verbindung zu prüfen.

### Port bereits belegt (5001 oder 5173)

Standard-Ports lassen sich über Umgebungsvariablen überschreiben:

- Backend: `PORT` in `apps/api/.env`
- Frontend: `VITE_DEV_PORT` in `apps/web/.env`

### Frontend erreicht das Backend nicht

Prüfen Sie, dass `VITE_API_URL` in `apps/web/.env` der tatsächlichen Backend-Adresse entspricht und dass `CORS_ORIGIN` in `apps/api/.env` den Frontend-Origin zulässt.

### Ohne Backend entwickeln?

Setzen Sie `VITE_USE_MOCK_API=true` in `apps/web/.env`, um dieselbe Mock-API zu verwenden, die auch die Live-Demo antreibt.

<a id="roadmap"></a>

## 🗺 Roadmap

Scrumooth ist in aktiver Entwicklung. Die folgenden Prioritäten vertiefen, was Scrumooth durchsetzt, statt es zu einem universellen Tracker zu verbreitern:

- [ ] **Scrum-Guide-Konformitätsbericht** — eine Sprint-für-Sprint-Aussage darüber, welche Regeln galten und wie jede erfüllt wurde
- [ ] **Exportierbares Sprint-Evidenzpaket** — ein teilbarer Datensatz für Audits und Compliance-Reviews
- [ ] **Mehr durchsetzbare Regeln** — Erweiterung der abgedeckten Fläche der Sprint-Lebenszyklus-, Product-Goal-, Team-Group-, Healthcheck- und Organizational-Barrier-Gates
- [ ] **Tiefere Automatisierung von Definition of Done / Definition of Ready**
- [ ] **Reporting, das Prozessdrift sichtbar macht**, nicht nur Liefermetriken
- [ ] **Integrationen und Webhooks**, damit Scrumooth neben den Werkzeugen sitzen kann, die Sie bereits nutzen
- [ ] Performance- und Skalierbarkeits-Härtung

Der Projektstatus und die letzten Änderungen werden im [CHANGELOG](CHANGELOG.md) verfolgt. Feedback und Feature-Wünsche sind über [GitHub Issues](https://github.com/orbivort/scrumooth/issues) willkommen.

<a id="contributing"></a>

## 🤝 Mitwirken

Beiträge sind willkommen! Bitte lesen Sie [`CONTRIBUTING.md`](CONTRIBUTING.md) für Entwicklungsworkflow, Code-Standards und den Pull-Request-Prozess, und sehen Sie sich den [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) an, bevor Sie sich beteiligen.

<a id="license"></a>

## 📝 Lizenz

Dieses Projekt ist unter der [Apache License 2.0](LICENSE) lizenziert.

---

_Beurteilen Sie ein Scrum-Werkzeug nach den Regeln, die es einhält — nicht nach den Boards, die es zeichnet._
