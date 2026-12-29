




<div align="center">

<img src="assets/icon.png" width="128" alt="md-light icon">

# md-light

**Ein schlanker Markdown-Editor für macOS, in dem Schreiben und Lesen eins sind.**

Du tippst Markdown, und es wird sofort formatiert: `### Titel` wird zur Überschrift,
`**fett**` wird **fett**, `$E=mc^2$` wird zur Formel. Gespeichert wird immer
reines Markdown, das Typora, Obsidian und GitHub verstehen.

![macOS 12+](https://img.shields.io/badge/macOS-12%2B-000000?logo=apple&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-blue)

**[Website und Screenshots](https://krth.dev/md-light/)** · **[Download md-light.dmg](https://krth.dev/md-light/)**

</div>

https://github.com/user-attachments/assets/596f1b2d-2b6b-4037-b847-cf5482de21c9

---

## Inhalt

- [Installation](#installation)
- [Schreiben](#schreiben)
- [Tastenkürzel](#tastenkürzel)
- [Oberfläche](#oberfläche)
- [Dateien öffnen und speichern](#dateien-öffnen-und-speichern)
- [Tabellen](#tabellen)
- [Bilder](#bilder)
- [PDF-Export](#pdf-export)
- [Einstellungen](#einstellungen)
- [Quick Look: Vorschau mit der Leertaste](#quick-look-vorschau-mit-der-leertaste)
- [Fehlerbehebung](#fehlerbehebung)
- [Technik und Projektaufbau](#technik-und-projektaufbau)
- [Lizenz](#lizenz)

---

## Installation

**Am schnellsten:** [md-light.dmg herunterladen](https://krth.dev/md-light/),
öffnen und md-light in den Programme-Ordner ziehen. Beim ersten Start einmal
*Systemeinstellungen → Datenschutz & Sicherheit → Trotzdem öffnen* wählen,
weil die App (noch) nicht von Apple notarisiert ist.

### Aus dem Quellcode bauen

```bash
git clone https://github.com/kkphil/md-ligth.git
cd md-ligth
```

| System | Build starten | Ergebnis |
| --- | --- | --- |
| macOS 12+ (Apple Silicon oder Intel) | `bash scripts/build.sh` | `src-tauri/target/release/bundle/macos/md-light.app` mit Quick Look |
| Windows 10/11 (x64 oder ARM64) | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build.ps1` | Setup unter `src-tauri/target/release/bundle/nsis/` |
| Linux (x64 oder ARM64, Debian/Ubuntu, Fedora, Arch) | `bash scripts/build.sh` | `src-tauri/target/release/md-light` |

Der Build richtet fehlendes Node.js, Rust und die nativen Build-Werkzeuge ein.
Für die erste Einrichtung ist Internet erforderlich. Bestätige bei Bedarf den
Systeminstaller oder die `sudo`-Abfrage. Wenn npm bereits verfügbar ist, startet
auch `npm run app:build` denselben Build.

Auf macOS kannst du mit `bash scripts/install-macos.sh` in einem Schritt bauen,
die App in den Programme-Ordner installieren und starten. Falls `/Applications`
Schreibrechte erfordert, verwendet das Skript `~/Applications`.

### md-light als Standard für Markdown-Dateien

1. Im Finder auf eine beliebige `.md`-Datei rechtsklicken → **Informationen**.
2. Unter **Öffnen mit** md-light auswählen.
3. **Alle ändern…** klicken und bestätigen.

Ab dann öffnet ein Doppelklick auf jede Markdown-Datei md-light.

### Aktualisieren

Auf dem Mac sucht md-light beim Start nach Updates, lädt sie im Hintergrund
und prüft ihre SHA-256-Prüfsumme. Du kannst bis zum Beenden mit **⌘Q**
weiterschreiben. Sobald das Update vorbereitet ist, wird es beim Beenden
installiert und ist beim nächsten Start verfügbar. Unter **Settings → Updates**
kannst du **Automatically install updates on quit** ausschalten.

Mit **Check for Updates**, **Download Update** und **Restart and Install**
kannst du ein Update auch manuell installieren. Dafür muss md-light in einem
beschreibbaren Programme-Ordner installiert sein.

Wer Version **0.1.1 oder älter** nutzt, installiert einmalig die aktuelle DMG
über die bestehende App. Danach stehen weitere GitHub-Releases in der App zur
Verfügung. [DMG herunterladen](https://github.com/kkphil/md-ligth/releases/latest/download/md-light.dmg)

Quellcode-Installationen kannst du auf macOS auch im Terminal aktualisieren.

```bash
cd md-ligth
git pull
bash scripts/install-macos.sh
```

Die installierte App wird ersetzt. Einstellungen und die Ordnerliste der
Seitenleiste bleiben erhalten.

### Deinstallieren

```bash
rm -rf /Applications/md-light.app
rm -rf ~/Library/Application\ Support/dev.mdlight.app   # Einstellungen, optional
```

---

## Schreiben

md-light formatiert, während du tippst, ähnlich wie Typora und Notion.

| Du tippst | Ergebnis |
| --- | --- |
| `# ` bis `###### ` | Überschrift H1–H6 |
| `**text**` / `*text*` | **fett** / *kursiv* |
| `` `code` `` / `~~text~~` | Inline-Code / ~~durchgestrichen~~ |
| `==text==` | Hervorhebung |
| `[text](https://…)` | Link |
| `- ` / `* ` / `1. ` | Aufzählung / nummerierte Liste |
| `- [ ] ` | Checkbox (per Klick abhakbar) |
| `> ` | Zitat |
| `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` | Callout-Box im GitHub-Stil |
| ```` ``` ```` + Enter, ```` ```js ```` + Enter | Codeblock, mit Sprache inklusive Syntax-Highlighting |
| ```` ```mermaid ```` | Diagramm mit Live-Vorschau |
| `$E=mc^2$` | LaTeX-Formel im Text |
| `$$` + Enter | LaTeX-Formelblock |
| `\| Name \| Alter \|` + Enter | Tabelle mit diesen Spalten |
| `/table 3:5` | Tabelle mit 3 Spalten und 5 Zeilen |
| `---` | Trennlinie |
| `![alt](bild.png)` | Bild |
| `[TOC]` | Klickbares Inhaltsverzeichnis |
| `---` am Dateianfang | YAML-Front-Matter |
| `Text[^1]` und `[^1]: …` | Fußnote |
| `/` | Befehlsmenü wie in Notion |
| `->`, `=>`, `!=`, `<=` … + Leertaste | →, ⇒, ≠, ≤ … (Zeichen-Kürzel, einstellbar) |

**Das `/`-Menü:** Tippe `/` am Zeilenanfang und wähle aus Überschriften,
Listen, To-dos, Zitat, Callout, Codeblock, Formel, Tabelle, Bild, Trennlinie,
Inhaltsverzeichnis, Diagramm und Front Matter. Die Suche versteht englische
und deutsche Begriffe, etwa `/tabelle` oder `/formel`.

**Listenart ändern.** Setze den Cursor direkt hinter das Listenzeichen und
fahre mit der Maus über den kleinen Schalter. Mit `-`, `1.` oder `☐`
wechselst du zwischen Aufzählung, Nummerierung und Checkliste für alle
Einträge derselben Liste auf dieser Ebene.

**Inline-Formeln.** Das schließende `$` rendert die Formel und setzt den Cursor
hinter ein Leerzeichen. Direkt danach macht **Esc** oder ein Klick auf
**revert changes** die Umwandlung rückgängig. Die Dollarzeichen bleiben auch
nach Speichern und Wiederöffnen als Text erhalten.

**Zeichen-Kürzel:** Tippst du ein Kürzel und danach ein Leerzeichen, wird es
ersetzt: `->` → →, `<-` → ←, `<->` → ↔, `=>` → ⇒, `<=>` → ⇔, `!=` → ≠,
`<=` → ≤, `>=` → ≥, `~=` → ≈, `+-` → ±. Eigene Kürzel legst du in den
[Einstellungen](#einstellungen) an, zum Beispiel `alpha` → α. In Code und
Formeln wird nichts ersetzt, und Backspace direkt danach macht die Ersetzung
rückgängig.

**Details wie in Typora:**

- Steht der Cursor in einer Überschrift, zeigt der linke Rand die `###`-Marker.
- Formeln zeigen ihren LaTeX-Quelltext mit Live-Vorschau, solange der Cursor
  darin steht, und sonst die fertige Formel.
- Backspace am Anfang einer Überschrift macht sie wieder zu normalem Text.
- Beim Einfügen von Fließtext werden typische PDF-Zeilenumbrüche und getrennte
  Wörter zusammengezogen. **⌥⌘V** fügt die ursprünglichen Umbrüche ein.
- Inline-Formeln zeigen ihren Quelltext auch, solange der Cursor direkt
  daneben steht, damit er nie neben gerenderter Mathematik „hängt“.
- Aus Formel- und Codeblöcken kommst du mit **zweimal Enter** am Ende,
  mit **⌘↩** oder mit **↓** in der letzten Zeile heraus.
- **⌘-Klick** öffnet Web- und Dateilinks. Ein normaler Klick lässt die aktuelle
  Ansicht geöffnet. **⌘K** bearbeitet den Link.
- **⌘/** schaltet jederzeit in den Markdown-Quelltext und zurück.

**HTML in Markdown:** Der Editor und Quick Look zeigen statische HTML-Elemente
wie `<sup>`, Tabellen, `<details>` und Dropdowns mit `<select>` und `<option>`.
Eine kleine Warnung am Inhalt nennt herausgefilterte Tags und Attribute. Im
Quelltext-Modus kannst du das ursprüngliche HTML bearbeiten. HTML-Links
unterstützen HTTPS. HTML-Bilder können eingebettete Rasterdaten oder relative
Pfade wie `assets/bild.png` verwenden. Größenangaben in `width` und `height`
sowie `style="zoom: 50%;"` werden unterstützt. Eingezäunte HTML-Codeblöcke bleiben
Codebeispiele.

---

## Tastenkürzel

| Kürzel | Aktion |
| --- | --- |
| ⇧⌘P | Befehlspalette: alle Befehle und Dateien durchsuchen |
| ⌘N / ⌘O | Neues Fenster / Datei öffnen |
| ⌥⌘P | Dateien aus Recent und angehefteten Ordnern schnell öffnen |
| ⌘T | Heutige Vorlesung öffnen oder anlegen |
| ⌘S / ⇧⌘S | Speichern / Speichern unter |
| ⌘F | Im Dokument suchen und ersetzen, ↩ / ⇧↩ zum nächsten / vorherigen Treffer |
| ⌥⌘V | Text mit seinen ursprünglichen Zeilenumbrüchen einfügen |
| ⇧⌘E | Als PDF exportieren |
| ⇧⌘O | Ordner öffnen (in der Seitenleiste anheften) |
| ⌘W / ⌘Q | Fenster schließen / md-light beenden |
| ⌘/ | Quelltext-Modus umschalten |
| ⌘1 … ⌘6, ⌘0 | Überschrift 1–6, normaler Absatz |
| ⌘B / ⌘I / ⌘E | Fett / Kursiv / Inline-Code |
| ⇧⌘X / ⇧⌘H | Durchgestrichen / Hervorheben |
| ⌘K | Link |
| ⌥⌘Q / ⌥⌘O / ⌥⌘U / ⌥⌘X | Zitat / nummerierte Liste / Aufzählung / Aufgabenliste |
| ⌥⌘C / ⌥⌘T | Codeblock / Tabelle |
| ⌥⌘B / ⌃M | Formelblock / Inline-Formel |
| ⇧⌘I | Bild einfügen… |
| ⇧⌘L / ⇧⌘1 | Seitenleiste / Gliederung |
| ⌥⌘← / ⌥⌘→ | Abschnitt einklappen / ausklappen |
| ⌘+ / ⌘- / ⇧⌘0 | Vergrößern / Verkleinern / Originalgröße |
| ⌘, | Einstellungen |

---

## Oberfläche

### Titelleiste

- **Dateiname in der Mitte**, wie bei Pages oder TextEdit. Ein Klick öffnet ein
  Popover mit **Name** und **Ort**. Damit benennst du die Datei um oder
  verschiebst sie in einen anderen Ordner. Ein neues Dokument speicherst du
  darüber direkt, ohne Dialog. „— Edited“ zeigt ungespeicherte Änderungen.
- **Rechts oben:**
  - „207 Words ⌃⌄“: umschaltbar auf Zeichen, Zeichen ohne Leerzeichen, Absätze oder Lesezeit
  - `</>`: Quelltext-Modus
  - Gliederung und Seitenleiste ein- und ausblenden

### Seitenleiste (⇧⌘L)

Die Seitenleiste hat zwei Bereiche:

- **Recent:** einzeln geöffnete Dateien, die neueste oben. Eine Datei zu
  öffnen fügt *nicht* ihren ganzen Ordner hinzu. **×** nimmt eine Datei aus
  der Liste. Dateien aus einem angehefteten Ordner erscheinen hier nicht:
  Stattdessen klappt ihr Ordner auf, und die Datei ist dort markiert.
- **Folders:** Ordner, die du bewusst öffnest, mit **File → Open Folder…**
  (⇧⌘O) oder dem **+** neben „Folders“. Sie bleiben dauerhaft in der
  Seitenleiste, auch nach dem Beenden der App. Ordner lassen sich aufklappen
  und zeigen Unterordner und Markdown-Dateien.
  - **Kalender-Symbol** am Ordner öffnet die heutige Vorlesung, zum Beispiel
    `VL_26_11_28.md`. Gibt es die Datei noch nicht, wird sie angelegt. Dasselbe
    macht **File → Today’s Lecture** (⌘T) für den Ordner der offenen Datei.
    Unter **Settings → Lectures** kannst du das Dateinamensschema ändern.
  - **+** am Ordner legt dort sofort eine neue Datei an: Name tippen, Enter.
  - **×** entfernt den Ordner aus der Seitenleiste. Auf der Festplatte wird nichts gelöscht.

Ein Klick auf eine Datei öffnet sie im selben Fenster. Die Breite lässt sich
am Rand ziehen. md-light merkt sich Zustand und aufgeklappte Ordner.

### Gliederung (⇧⌘1)

Alle Überschriften des Dokuments. Ein Klick springt an die Stelle.

### Befehlspalette (⇧⌘P)

Ein Suchfeld für alles, ohne Tastenkürzel merken zu müssen: `pdf` tippen,
Enter, und das PDF wird exportiert. Die Palette findet

- **alle Befehle** aus den Menüs, mit ihrem Tastenkürzel daneben,
- **Dateien** aus „Recent“ und aus den angehefteten Ordnern (auch in Unterordnern),
- **„Today’s Lecture“** für jeden angehefteten Ordner,
- mit `#` am Anfang die **Überschriften** des offenen Dokuments.

Die Suche ist unscharf (`expdf` findet „Export as PDF“) und versteht auch
deutsche Begriffe wie `tabelle`, `heute` oder `speichern`. Zuletzt benutzte
Befehle stehen oben.

### Abschnitte einklappen

Fährst du über eine Überschrift, erscheint links ein Pfeil. Ein Klick klappt
alles bis zur nächsten Überschrift gleicher oder höherer Ebene ein. Hinter der
Überschrift zeigt „⋯ 4“, wie viele Blöcke versteckt sind, und ein Klick darauf
klappt wieder auf. Im Menü **View** gibt es außerdem *Fold Section* (⌥⌘←),
*Unfold Section* (⌥⌘→), *Fold All* und *Unfold All*.

Einklappen ändert nur die Ansicht, nicht die Datei. Springst du über die
Gliederung oder die Palette in einen eingeklappten Bereich, klappt er auf.
Im PDF-Export ist immer alles ausgeklappt.

---

## Dateien öffnen und speichern

- **Öffnen:** per Doppelklick im Finder, „Öffnen mit“, ⌘O, Ziehen auf das
  Dock-Icon oder ins Fenster, oder über die Seitenleiste.
- **Dateilinks:** **⌘-Klick** öffnet ein Ziel wie `[Übung 3](./uebung-3.pdf)` in
  der Standard-App des Dateityps. Relative Pfade beziehen sich auf den Ordner
  des Dokuments. Absolute Pfade und lokale `file://`-URLs funktionieren ebenfalls.
- **Fensterfarben:** Das Dateisymbol neben dem Namen öffnet eine Palette mit acht
  Farben für die Titelleiste. Die Farbe bleibt beim erneuten Öffnen erhalten.
  Über das Ordnersymbol in der Seitenleiste lässt sich eine Farbe an alle darin
  liegenden Dokumente vererben. Eine eigene Dateifarbe hat Vorrang, bei mehreren
  gefärbten Ordnern gilt der nächste übergeordnete Ordner. In den Einstellungen
  unter **Appearance → Use folder colors for documents** lässt sich die
  Vererbung ein- und ausschalten.
- **Löschen:** Ein Rechtsklick auf eine Datei in der Seitenleiste öffnet
  **Move to Trash…**. Nach der Bestätigung liegt die Datei im macOS-Papierkorb.
  Ungespeicherte Änderungen bleiben als unbenanntes Dokument geöffnet.
- **Mehrere Dokumente:** Bereits geöffnete Dateien holen ihr Fenster nach
  vorn. Weitere Dateien nutzen ein leeres Fenster oder öffnen ein neues.
  Mit ⌘N öffnest du ein leeres Fenster.
- **Neustart:** Offene gespeicherte Dateien öffnen sich erneut an ihrer letzten
  Scrollposition, auch im Quelltext-Modus.
- **Ungespeicherte Änderungen** werden beim Schließen, beim Beenden und beim
  Wechsel zu einer anderen Datei abgefragt.
- **Auto-Save** lässt sich in den Einstellungen einschalten.
- **Externe Änderungen:** Eine unveränderte Datei lädt sich neu, wenn sie auf
  der Festplatte geändert wird. Bei eigenen Änderungen lässt sich eine Kopie
  speichern oder der Stand von der Festplatte übernehmen.
- Wie andere Mac-Apps läuft md-light weiter, wenn das letzte Fenster
  geschlossen ist. Ein Klick aufs Dock-Icon öffnet ein neues Fenster, **⌘Q**
  beendet die App.

---

## Tabellen

- **Feste Größe:** `/table 3:5` erzeugt eine Tabelle mit **3 Spalten und 5
  Zeilen**. Die Kopfzeile zählt als erste Zeile. `3x5` und `/tabelle 3:5`
  gehen auch.
- **Aus Spaltennamen:** `| Name | Alter |` + Enter.
- **Aus Numbers oder Excel:** Kopierte Zellen werden beim Einfügen zur Tabelle.
  In einer bestehenden Tabelle beginnt der Bereich an der aktuellen Zelle.
- **Größe ändern:** Steht der Cursor in einer Tabelle, erscheint eine Leiste
  in der Nähe der Tabelle:
  - **+ Row / + Column:** Zeile darunter bzw. Spalte rechts einfügen
  - **− Row / − Column:** aktuelle Zeile bzw. Spalte löschen
  - **3 × 5 ▾:** Größe im Raster wählen oder Spalten und Zeilen genau eintippen.
    Vorhandener Inhalt bleibt erhalten.
  - **Delete:** Tabelle entfernen
- **Tab** springt zur nächsten Zelle und fügt in der letzten Zelle eine neue
  Zeile an. **⌘↩** fügt eine Zeile unter dem Cursor ein.

---

## Bilder

Bilder kannst du auf drei Wegen einfügen: Screenshots aus der Zwischenablage
(⌘V), Dateien ins Fenster ziehen oder **⇧⌘I**. Jedes Bild bekommt eine eigene
Zeile, und der Cursor steht danach in der Zeile darunter, sodass du direkt
weiterschreiben kannst. Wohin die Bilder kopiert werden,
legst du in den Einstellungen unter **When Insert…** fest, wie in Typora:

| Option | Ergebnis |
| --- | --- |
| No special operation | Bild bleibt, wo es ist |
| Copy image to current folder | in den Ordner der Markdown-Datei (`./`) |
| Copy image to `./${filename}.assets` | in einen Ordner pro Dokument |
| **Copy image to custom folder** (Standard: `./_assets`) | eigener Ordner: relativ mit `./` oder `../`, oder absolut. `${filename}` steht für den Dateinamen. |

Ziehe ein Bild im formatierten Editor an eine andere Stelle, um es zu
verschieben. Die blaue Markierung zeigt, wo das Bild landet.

Zusätzlich:

- **Apply above rules to local images:** auch Bilder kopieren, die schon auf dem Mac liegen.
- **Apply above rules to online images:** Bilder aus eingefügten Webinhalten herunterladen.
- **Use relative path if possible:** Pfade relativ zur Markdown-Datei speichern.
- Ein Eintrag `typora-copy-images-to: ./pfad` in der Front Matter hat Vorrang vor der Einstellung.
- Ist ein neues Dokument noch nicht gespeichert, fragt md-light zuerst nach dem Speicherort, weil der Bildordner relativ zur Datei liegt.

---

## PDF-Export

**File → Export as PDF…** (⇧⌘E) öffnet den Export mit einer Vorschau aller
Seiten. Die Vorschau zeigt genau das, was im PDF landet: Formeln, Tabellen, Code,
Diagramme und Bilder, immer hell, auch im Dunkelmodus. **Export…** fragt nach
dem Speicherort, danach zeigt „Show in Finder“ die Datei.

| Einstellung | Auswahl |
| --- | --- |
| Paper, Orientation | A4, A5, US Letter oder US Legal, hoch oder quer (Standard ist das Papierformat deines Macs) |
| Margins | Extra narrow (0,7 cm), Narrow (1,27 cm), Normal (2 cm), Wide (3,2 cm) |
| Font size | 6–24 pt |
| Scale | 1–100 %, verkleinert alles auf der Seite, auch Bilder und Abstände |
| Keep tables on one page | Eine Tabelle, die nicht mehr passt, beginnt auf der nächsten Seite. Nur Tabellen, die größer als eine Seite sind, werden geteilt, immer zwischen zwei Zeilen |
| Repeat table headers on every page | Wiederholt die Kopfzeile, wo eine geteilte Tabelle weitergeht |
| Keep code blocks on one page | Dasselbe für Code |
| Allow page breaks inside paragraphs | Aus: Absätze bleiben zusammen. An: Auf jeder Seite stehen mindestens zwei Zeilen eines Absatzes |
| Start a new page at every main heading | Jede Überschrift der Ebene 1 beginnt eine neue Seite |
| Page numbers | „3 / 12“ unten auf jeder Seite |

Überschriften bleiben immer bei dem Text, der darauf folgt. Zu breite Tabellen und
Formeln und zu hohe Bilder werden verkleinert statt abgeschnitten. md-light merkt
sich die Auswahl für den nächsten Export.

Unter Windows und Linux öffnet **Print…** stattdessen den Druckdialog des Systems.

---

## Einstellungen

**md-light → Settings…** oder **⌘,**. Änderungen gelten sofort in allen Fenstern.

| Bereich | Optionen |
| --- | --- |
| Allgemein | Dokumente im aktuellen Editor, separaten Fenstern oder macOS-Tabs öffnen, Sitzungswiederherstellung, Standard-Editoransicht |
| Darstellung | Theme (System, Hell, Dunkel), Schriftgröße, Zeilenabstand, Zeilenbreite |
| Editor | Rechtschreibprüfung, Auto-Save mit Verzögerung, Zeilenumbrüche beim Einfügen bereinigen |
| Zeichen-Kürzel | Tabelle „Type → Replace with“: Einträge hinzufügen, ändern, löschen, *Restore Defaults* |
| Bilder | Regeln für eingefügte Bilder (siehe [Bilder](#bilder)) |
| Vorlesungen | Dateinamensvorlage mit `{YYYY}`, `{YY}`, `{MM}`, `{DD}` und `{course}`, optionaler Regex für vorhandene Notizen |
| Updates (macOS) | Automatische Installation beim Beenden (standardmäßig aktiv), manuell suchen, laden und installieren |

---

## Quick Look: Vorschau mit der Leertaste

md-light bringt eine Quick-Look-Erweiterung mit. Wenn du im Finder eine
Markdown-Datei markierst und die **Leertaste** drückst, erscheint sie
formatiert statt als Rohtext:

- Überschriften, Listen, Checkboxen, Tabellen und Fußnoten
- LaTeX-Formeln und Code mit Syntax-Highlighting
- Callouts, Hervorhebungen und Inhaltsverzeichnis
- Bilder relativ zur Datei, zum Beispiel aus `./_assets`
- Hell- und Dunkelmodus passend zum System

Die Erweiterung wird von `bash scripts/install-macos.sh` automatisch gebaut und angemeldet.

---

## Fehlerbehebung

<details>
<summary><b><code>cargo metadata</code> … No such file or directory</b></summary>

Starte den Build über das [Build-Skript für dein System](#aus-dem-quellcode-bauen).
Es installiert Rust bei Bedarf und macht Cargo für den Build verfügbar.
</details>

<details>
<summary><b>Der Build bricht mit einem Fehler zu <code>cc</code>, <code>linker</code> oder <code>xcrun</code> ab</b></summary>

Bestätige die Installation der Apple Command Line Tools, wenn macOS danach fragt.
Falls die Installation abgebrochen wurde, starte den Build erneut.
</details>

<details>
<summary><b>Die Leertaste zeigt weiterhin Rohtext</b></summary>

1. Öffne **Systemeinstellungen → Allgemein → Anmeldeobjekte & Erweiterungen**,
   klicke bei **Quick Look** auf ⓘ und aktiviere **md-light Preview**.
2. Setze Quick Look im Terminal zurück: `qlmanage -r && qlmanage -r cache`
3. Starte den Finder neu: ⌥ + Rechtsklick auf das Finder-Icon im Dock → **Neu starten**.

</details>

<details>
<summary><b>Doppelklick auf eine <code>.md</code>-Datei öffnet eine andere App</b></summary>

Lege md-light als Standard fest, siehe
[Standard für Markdown-Dateien](#md-light-als-standard-für-markdown-dateien).
</details>

---

## Technik und Projektaufbau

md-light ist eine native Mac-App auf Basis von [Tauri 2](https://tauri.app).
Statt eines mitgelieferten Chromium wie bei Electron nutzt sie das
WebKit des Systems und bleibt dadurch klein. Der Editor basiert auf
[Milkdown](https://milkdown.dev) und ProseMirror, Formeln rendert
[KaTeX](https://katex.org), Diagramme [Mermaid](https://mermaid.js.org).

```
src/                    Oberfläche des Editors (TypeScript)
  main.ts               Dokument-Zustand, Öffnen/Speichern, Menübefehle
  editor.ts             Milkdown-Setup und Typora-Verhalten
  extensions/           LaTeX, Highlight, Callouts, [TOC], Code, /-Menü, Link-Editor,
                        Tabellen, Einklappen, Zeichen-Kürzel
  palette.ts            Befehlspalette (⇧⌘P)
  titlebar.ts           Titelleiste mit Name/Ort-Popover und Wortzahl
  sidebar.ts            Seitenleiste mit Ordnern und Gliederung
  images.ts             Regeln für eingefügte Bilder
  settings*.ts          Einstellungen und Dialog
src-tauri/              Native App (Rust): Fenster, Menüs, Dateien, Bilder, Finder-Integration
quicklook/              Quick-Look-Erweiterung (Swift) und ihr Markdown-Renderer
scripts/install-macos.sh  Build und Installation nach /Applications
website/                Website (Onepager) für den eigenen Server
deploy/                 nginx-Konfiguration und Anleitung zum Hosten der Website
```

### Neue Version veröffentlichen

1. Die Versionsnummer in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`,
   `src-tauri/Cargo.lock`, `package.json` und `package-lock.json` aktualisieren
   und committen.
2. Den Commit und den passenden Versions-Tag pushen.
   ```bash
   git tag v0.2.0
   git push origin main v0.2.0
   ```

Die GitHub-Action *Release* baut daraufhin `md-light.dmg` (Apple Silicon und
Intel, mit Quick-Look-Erweiterung) und das ZIP für den integrierten Updater.
Der Release enthält beide Downloads.

---

## Lizenz

[MIT](LICENSE)
