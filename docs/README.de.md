# <img src="../icons/icon48.png" alt="Technitium Adblock Control" width="28" /> Technitium Adblock Control

Zur englischen README: [../README.md](../README.md)

> Eine leistungsstarke Browser-Extension für Chrome & Vivaldi zur Steuerung der Block-Funktion des [Technitium DNS Servers](https://technitium.com/dns/).

![Version](https://img.shields.io/badge/version-0.5.0-blue.svg) ![Manifest](https://img.shields.io/badge/manifest-V3-success.svg) ![License](https://img.shields.io/badge/License-GPLv3-blue.svg)

**Technitium Adblock Control (TAC)** verbindet deinen Browser live mit deinem Technitium DNS-Server. Du kannst DNS-Blocking global steuern, Query-Logs in Echtzeit einsehen und geblockte Domains kontextbezogen zur aktuell geöffneten Webseite freigeben (oder Freigaben wieder entfernen).

---

## ✨ Features

* **⚡ Live-Status & Steuerung:** DNS-Blocking mit einem Klick an/aus.
* **⏱️ Temporär deaktivieren:** Blocking für X Minuten pausieren (Timer).
* **🎯 Kontext-Awareness:** Zeigt, welche geblockten Domains zur *aktuell geöffneten* Seite gehören (Abgleich Browser-Ressourcen-Hosts ↔ Technitium Query Logs).
* **🏷️ Ressourcen-Typ Badges:** Zusätzliche Tags wie **IMG / JS / CSS / XHR / FONT / FRAME / MEDIA** zeigen, wofür eine Domain genutzt wird (abgeleitet aus `performance.getEntriesByType('resource')`).
* **🔓 Granulare Freigaben:**
  * **Allow:** Domain dauerhaft erlauben.
  * **Temp Allow:** Domain nur für eine definierte Zeit erlauben (z. B. 30 Minuten).
* **🕵️‍♂️ Automatische Client-Erkennung:** Ermittelt deine Client-IP per DNS-Log-Trick (funktioniert auch bei dynamischen IPs).
* **🌍 Mehrsprachige Oberfläche:** Nutzt standardmäßig die System-/Browsersprache (Deutsch/Englisch). In den Optionen kannst du die Sprache manuell umstellen.
* **🎨 Themes:** Standardmäßig folgt die Extension dem System-Theme. In den Optionen kannst du **Hell / Grau / Dunkel** erzwingen.

## 📸 Screenshots

| Popup Übersicht | Einstellungen |
|:---:|:---:|
| ![Popup](popup_screenshot.png) | ![Options](options_screenshot.png) |

---

## 🛠️ Installation (Entwicklermodus)

Zuerst, installiere Query Logs (Sqlite) aus dem Technitium Appstore. Klick auf Apps > Appstore und suche anch Query Logs (Sqlite). Klick install.

1. Klone dieses Repository oder lade es als ZIP herunter und entpacke es.
2. Öffne deinen Browser (Chrome, Vivaldi, Edge, Brave).
3. Gehe zu `chrome://extensions`.
4. Aktiviere oben rechts den **Entwicklermodus**.
5. Klicke auf **"Entpackte Erweiterung laden"**.
6. Wähle den Ordner aus, in dem die `manifest.json` liegt.

### Firefox (experimentell, ab Version 140)

1. Erzeuge die Firefox-Version mit `npm run build:firefox` (benötigt Node.js). Sie liegt danach in `dist/firefox`.
2. Öffne `about:debugging#/runtime/this-firefox` und klicke auf **Temporäres Add-on laden…**.
3. Wähle `dist/firefox/manifest.json` aus.

Firefox entfernt temporäre Add-ons und ihre Einstellungen beim Beenden. Noch laufende temporäre Freigaben bleiben dann auf dem Server bestehen, entferne sie also vorher. Für eine dauerhafte Installation ist eine von Mozilla signierte Version nötig, die es noch nicht gibt.

## ⚙️ Konfiguration

Nach der Installation muss die Extension mit deinem Technitium Server verbunden werden:

1. Rechtsklick auf das Extension-Icon → **Optionen**.
2. **Basis-URL:** URL deines Technitium Web-Panels (z. B. `http://192.168.1.10:5380`).
3. **API Token:**
   * Im Technitium Web-Panel: `Username` → `Create API Token`.
   * Token/User mit ausreichenden Rechten für Settings, Logs und Allowlist erstellen.
4. **Mehrere Server im selben Netzwerk?** Klicke für jeden auf **Server hinzufügen**. Die Extension behandelt sie wie einen: Sie fasst ihre Query Logs zusammen und wendet jede Änderung auf allen an. Ist ein Server nicht erreichbar, funktionieren die übrigen weiter und das Popup weist darauf hin.
   * **Cluster:** Ein Server genügt, die übrigen werden automatisch gefunden. Ein zweiter dient als Reserve, falls der erste ausfällt. Freigaben benötigen den Primary; die übrigen Server übernehmen sie in etwa 10 Sekunden.
5. **Verbindung testen** prüft das API-Token, seine Rechte und ob dein Browser diese Server wirklich für DNS nutzt.
6. Speichern.

---

## ✅ Voraussetzungen / Hinweise

* **Änderungen gelten für das ganze Netzwerk:** Das Abschalten des Blockings und Freigaben wirken auf alle Geräte, die den DNS-Server nutzen. Nur die Liste der geblockten Domains beschränkt sich auf dein Gerät.
* **Query Logging muss aktiv sein** (Query Logger DNS App / SQLite Query Logs).
* Dein Client muss **Technitium als DNS** nutzen, sonst erscheinen keine passenden Log-Einträge.
* **DNS-Cache** kann „frische“ Log-Treffer reduzieren. Wenn das Popup leer wirkt, hilft oft ein Hard-Reload der Seite.

---

## 🧠 Wie es funktioniert (Technical Deep Dive)

### 1) Der „Magic IP“-Trick

Browser-Extensions wissen nicht immer, unter welcher Client-IP sie beim DNS-Server auftauchen (VPN/NAT/etc.).

* Die Extension triggert eine DNS-Auflösung für einen eindeutigen Hostnamen (z. B. `tac-probe-<random>.home.arpa`). `home.arpa` ist für Heimnetze reserviert und wird von Technitium seit Version 15.3 standardmäßig selbst beantwortet, die Anfrage bleibt also in deinem Netzwerk. Ältere Versionen leiten sie wie jede andere DNS-Anfrage weiter.
* Anschließend sucht sie in den Technitium Query Logs nach genau diesem Eintrag.
* Die gefundenen Adressen (`clientIpAddress`, ggf. IPv4 und IPv6) werden 5 Minuten gecacht und dienen als Filter für **deine** Log-Einträge.

### 2) Resource Matching

Um „Geblockt auf dieser Seite“ zu bestimmen, liest TAC die Hostnames der geladenen Ressourcen über:

* `performance.getEntriesByType('resource')`

Diese Hostnames werden dann mit Domains aus den Technitium-Logeinträgen gematcht (exakt oder als Subdomain).

Einträge, die Technitium nicht selbst geblockt hat, sind gekennzeichnet:

* **Upstream:** von einem Upstream-DNS-Server geblockt.
* **nicht gefunden:** Die Domain existiert nicht, z. B. ein Tippfehler. Manche Upstream-Server blocken auch auf diese Weise, was sich nicht unterscheiden lässt.

Allow hat in Technitium für diese Domains keine Wirkung, daher fehlt dort der **Allow**-Button.

### 3) Ressourcen-Typ Badges

Jeder `PerformanceResourceTiming`-Eintrag enthält einen `initiatorType` (z. B. `img`, `script`, `css`, `xmlhttprequest`). TAC aggregiert diese pro Domain und zeigt kompakte Tags wie `IMG`, `JS`, `CSS`.

> Hinweis: Wenn eine Ressource so früh geblockt wird, dass der Browser keinen Timing-Eintrag erzeugt, kann für diese Domain ggf. kein Typ-Badge erscheinen.

## 🔒 Datenschutz & Sicherheit

**Welche Daten verarbeitet die Extension?**

- Die Extension liest im aktiven Tab nur **Hostnames von Netzwerk-Ressourcen** über die Web-Performance-API (`performance.getEntriesByType('resource')`).
- Inhalt der Webseite (DOM-Text, Formulare, Cookies etc.) wird **nicht** ausgelesen.
- Zusätzlich werden über die Technitium DNS HTTP API **Query-Logs** deines eigenen Technitium-Servers abgefragt, um geblockte Domains anzuzeigen.

**Wo werden Daten gespeichert?**

- Die Konfiguration (Namen, URLs und API-Token deiner Server, UI-Einstellungen, Temp-Allow-Regeln, erkannte Client-IP-Adressen) wird ausschließlich lokal in `chrome.storage.local` des Browsers gespeichert.
- Es werden **keine Daten** an Dritte oder fremde Server übertragen - nur an den von dir konfigurierten Technitium-DNS-Server. Die Anfrage zur Erkennung der Client-IP geht wie jede andere DNS-Anfrage an deinen DNS-Server.

**Berechtigungen & Zugriff auf Websites**

- Die Extension **benötigt Zugriff auf alle Websites, um die Hostnames geladener Ressourcen zu lesen und sie mit den DNS-Blocklogs deines Technitium-Servers abzugleichen. Es werden keine Seiteninhalte gelesen.**
- Der Zugriff wird ausschließlich dafür verwendet, um:
  - die aktuell geladenen Domains/Ressourcen mit den Technitium-Query-Logs abzugleichen („Geblockt auf dieser Seite“),
  - den Status von geblockten/erlaubten Domains im Kontext der geöffneten Seite anzuzeigen.

**Umgang mit API-Token**

- Der API-Token für den Technitium-Server wird nur lokal im Browser gespeichert und ausschließlich für Aufrufe zur Technitium DNS HTTP API verwendet.
- Er wird im `Authorization`-Header gesendet. Technitium-Versionen vor 15 akzeptieren ihn nur in der URL, wo er in Logs landen kann.
- Bei einer `http://`-Basis-URL wird der Token unverschlüsselt übertragen. Nutze `https://`, wenn du dem Netzwerk dazwischen nicht vertraust.
- Empfohlen wird die Verwendung eines **dedizierten API-Tokens** mit auf das Nötigste beschränkten Rechten statt eines allgemeinen Admin-Tokens.

**Empfohlene Technitium-API-Berechtigungen**

| Bereich | Lesen / View | Schreiben / Modify | Löschen / Delete | Verwendet für |
|---|---:|---:|---:|---|
| **Settings** | Ja | Ja | Nein | Blocking-Status lesen, Blocking ein-/ausschalten, temporär deaktivieren |
| **Logs** | Ja | Nein | Nein | Geblockte Domains und Query-Logs lesen |
| **Apps** | Ja | Nein | Nein | Query Logs / Query Logger App über `/api/apps/list` erkennen |
| **Allowed** | Für Temp Allow | Ja | Ja | Allow-Status prüfen, Allow setzen, Allow entfernen, Temp-Allow aufräumen |
| **Cache** | Nein | Nein | Ja | Cache-Einträge nach Allow/Remove löschen, damit Änderungen sofort greifen |

**Hinweise zum Least-Privilege-Setup**

- **Allowed: Lesen / View** ist für **Temp Allow** erforderlich, damit bestehende dauerhafte Freigaben nie versehentlich entfernt werden. Außerdem werden damit bereits erlaubte Domains erkannt und **Remove Allow** angezeigt.
- Ohne **Allowed: Lesen / View** kannst du Domains weiterhin dauerhaft erlauben.
- Rechte wie **Dashboard**, **Zones**, **Blocked**, **DnsClient**, **DhcpServer** oder **Administration** werden für diese Extension nicht benötigt.

---

## 🏗️ Tech Stack

* **Manifest V3** Service Worker Architektur
* **Vanilla JS**
* **Technitium DNS HTTP API**
* **Chrome Scripting & Storage API**

## 📝 Lizenz

Dieses Projekt ist unter der **GNU General Public License v3.0 (GPLv3)** lizenziert. Siehe `LICENSE` Datei für Details.

---

**Disclaimer:** Dies ist ein inoffizielles Projekt und steht in keiner Verbindung zu Technitium.
