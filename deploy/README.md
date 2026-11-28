# md-light-Website auf dem eigenen Server

Die Website besteht nur aus statischen Dateien im Ordner `website/`. Sie braucht
kein PHP, keine Datenbank und lädt nichts von fremden Servern, also auch keine
Google Fonts, keine Cookies und kein Tracking.
Die DMG selbst bleibt auf **GitHub Releases**: GitHub baut sie automatisch, hostet
sie kostenlos und zählt jeden Download.

```
website/              alles, was auf den Server kommt
  index.html          die Seite
  404.html            Seite für falsche Links
  stats.html          Download-Statistik (nicht in Google, nirgends verlinkt)
  robots.txt          sagt Suchmaschinen, was sie lesen dürfen
  sitemap.xml         Liste der Seiten für Suchmaschinen
  .htaccess           Einstellungen für Apache-Webhosting (nginx ignoriert sie)
deploy/
  nginx.conf          fertige Konfiguration für nginx (eigener Server)
  set-domain.sh       trägt deine Domain überall ein
```

---

## 1. Domain eintragen

Überall steht noch der Platzhalter `https://md-light.example.com`. Ersetze ihn mit
einem Befehl durch deine Adresse:

```bash
bash deploy/set-domain.sh https://md-light.deine-domain.de
```

Das Skript ändert alle HTML-Dateien, `robots.txt`, `sitemap.xml`, `.htaccess` und
`nginx.conf`. Es funktioniert auch für einen Unterordner wie
`https://krth.dev/md-light`, und du kannst es jederzeit mit einer anderen Adresse
erneut ausführen.

**Empfehlung:** eine eigene Subdomain wie `md-light.krth.dev`. Dann hat die Seite
eine kurze, eindeutige Adresse, und `robots.txt` und die 404-Seite funktionieren
ohne Sonderregeln.

Danach im DNS deiner Domain einen Eintrag anlegen, der auf deinen Server zeigt:

| Typ    | Name       | Wert                    |
|--------|------------|-------------------------|
| `A`    | `md-light` | IPv4 deines Servers     |
| `AAAA` | `md-light` | IPv6 deines Servers (falls vorhanden) |

Bis der Eintrag weltweit sichtbar ist, dauert es meist ein paar Minuten, selten
einige Stunden. Prüfen mit `dig +short md-light.deine-domain.de`.

---

## 2. Die erste DMG veröffentlichen

Der Download-Knopf zeigt auf
`https://github.com/kkphil/md-ligth/releases/latest/download/md-light.dmg`.
Diese Adresse funktioniert erst, wenn es ein Release gibt. Auf dem Mac:

```bash
cd md-ligth
git pull
git tag v0.1.0
git push origin v0.1.0
```

Die GitHub-Action *Release* baut die DMG in etwa 10 bis 15 Minuten. Zu sehen unter
**GitHub → Actions → Release**, danach unter **Releases**.

---

## 3a. Eigener Server mit nginx (Ubuntu / Debian)

Alle Befehle mit `ssh dein-user@dein-server` auf dem Server ausführen.

**Pakete installieren:**

```bash
sudo apt update
sudo apt install -y nginx certbot goaccess apache2-utils
```

**Ordner für die Website anlegen:**

```bash
sudo mkdir -p /var/www/md-light
sudo chown -R $USER:$USER /var/www/md-light
```

**Website hochladen.** Auf deinem Mac im Ordner `md-ligth`:

```bash
rsync -avz --delete --exclude report/ website/ dein-user@dein-server:/var/www/md-light/
```

`--delete` entfernt Dateien, die du lokal gelöscht hast. `--exclude report/` schützt
den Besucherbericht aus Schritt 5. Diesen Befehl führst du nach jeder Änderung an
der Website wieder aus.

**HTTPS-Zertifikat holen** (Let's Encrypt, kostenlos, verlängert sich von selbst):

```bash
sudo certbot certonly --standalone -d md-light.deine-domain.de \
  --pre-hook "systemctl stop nginx" --post-hook "systemctl start nginx"
```

Certbot hält nginx dafür ein paar Sekunden an und merkt sich das auch für die
automatische Verlängerung alle 60 Tage.

**nginx einrichten.** `deploy/nginx.conf` (mit deiner Domain aus Schritt 1) auf den
Server kopieren:

```bash
scp deploy/nginx.conf dein-user@dein-server:/tmp/md-light.conf
```

Dann auf dem Server:

```bash
sudo mv /tmp/md-light.conf /etc/nginx/sites-available/md-light
sudo ln -s /etc/nginx/sites-available/md-light /etc/nginx/sites-enabled/
sudo htpasswd -c /etc/nginx/md-light.htpasswd phil   # Passwort für den Besucherbericht
sudo nginx -t && sudo systemctl reload nginx
```

`nginx -t` prüft die Konfiguration, bevor sie aktiv wird. Die Datei ist mit nginx
1.24 getestet und richtet ein:

- Weiterleitung von `http://` auf `https://`
- Sicherheits-Header: HSTS, Content-Security-Policy, nosniff, Referrer-Policy
- gzip-Kompression und Caching: Seiten werden immer frisch geprüft, CSS und JS
  einen Tag, Bilder 30 Tage zwischengespeichert
- die eigene 404-Seite
- den Kurzlink `https://md-light.deine-domain.de/download` direkt zur neuesten DMG,
  praktisch zum Teilen
- den passwortgeschützten Ordner `/report/` für den Besucherbericht
- Schutz versteckter Dateien wie `.htaccess`

**Firewall**, falls `ufw` aktiv ist: `sudo ufw allow 'Nginx Full'`.

---

## 3b. Alternative: normales Webhosting (Apache)

Bei Hostern wie Strato, IONOS, all-inkl. oder Netcup-Webhosting:

1. Im Kundenmenü die Subdomain anlegen und **SSL / Let's Encrypt** einschalten.
2. Den **Inhalt** von `website/` per SFTP (zum Beispiel mit Cyberduck oder FileZilla)
   in den Ordner der Subdomain laden, **einschließlich `.htaccess`**. Die Datei ist
   versteckt: In Cyberduck unter *Darstellung → Versteckte Dateien anzeigen*
   einblenden.

Die `.htaccess` richtet dasselbe ein wie die nginx-Konfiguration, außer dem
Besucherbericht. Liegt die Seite in einem Unterordner, in der `.htaccess` die Zeile
`ErrorDocument 404 /404.html` um den Ordner ergänzen, zum Beispiel
`/md-light/404.html`.

---

## 4. Wie viele Leute md-light herunterladen

**Download-Statistik:** `https://md-light.deine-domain.de/stats.html`

Die Seite fragt bei jedem Öffnen die Download-Zähler von GitHub ab und zeigt:

- Downloads insgesamt
- Downloads der neuesten Version
- Downloads pro Tag seit dem ersten Release
- eine Liste aller Versionen mit Balken

Gezählt wird jeder Download der DMG, egal ob über die Website, die README oder
einen direkt geteilten Link. Die Seite ist nirgends verlinkt und für Suchmaschinen
gesperrt. Die Zahlen sind aber nicht geheim, GitHub zeigt sie jedem über seine API.

Ohne Browser geht es im Terminal:

```bash
gh api repos/kkphil/md-ligth/releases --jq '[.[].assets[].download_count] | add'
```

---

## 5. Besucherzahlen der Website (nur nginx)

GoAccess liest das Zugriffsprotokoll von nginx und erzeugt daraus einen Bericht:
Besucher pro Tag, meistbesuchte Seiten, Herkunft (zum Beispiel Google oder Reddit),
Länder, Browser und Betriebssysteme. Ohne Cookies, ohne Tracking-Skript und ohne
Cookie-Banner. Die IP-Adressen werden dabei gekürzt.

Einmal auf dem Server ausführen:

```bash
sudo mkdir -p /var/www/md-light/report
sudo tee /etc/cron.hourly/md-light-report >/dev/null <<'EOF'
#!/bin/sh
zcat -f /var/log/nginx/md-light.access.log* | goaccess - --log-format=COMBINED \
  --anonymize-ip --ignore-crawlers -o /var/www/md-light/report/index.html
EOF
sudo chmod +x /etc/cron.hourly/md-light-report
sudo /etc/cron.hourly/md-light-report
```

Der Bericht liegt dann unter `https://md-light.deine-domain.de/report/` (Login mit
dem Passwort aus Schritt 3a) und wird stündlich aktualisiert.

Wer den Kurzlink `/download` teilt, sieht dessen Klicks so:

```bash
sudo zcat -f /var/log/nginx/md-light.access.log* | grep -c '"GET /download '
```

---

## 6. Bei Google und Bing gefunden werden

Die Seite ist dafür vorbereitet: Titel und Beschreibung enthalten die Suchbegriffe
(*Markdown reader & writer for Mac*, *Quick Look*, *Typora*), Google erkennt sie
über strukturierte Daten als kostenlose Mac-App mit FAQ, und für geteilte Links
gibt es ein Vorschaubild.

**Google Search Console** (wichtigster Schritt, kostenlos):

1. https://search.google.com/search-console öffnen und eine **Domain-Property** für
   `deine-domain.de` anlegen.
2. Den angezeigten `TXT`-Eintrag im DNS eintragen und bestätigen.
3. Unter **Sitemaps** `https://md-light.deine-domain.de/sitemap.xml` einreichen.
4. Oben in die Suchleiste die Adresse der Seite eingeben und **Indexierung
   beantragen**.

Ohne diese Schritte kann es Wochen dauern, bis Google die Seite überhaupt findet.

**Bing Webmaster Tools:** https://www.bing.com/webmasters öffnen und die Website
über **Import from Google Search Console** übernehmen. Bing beliefert auch
DuckDuckGo, Ecosia und Yahoo.

**Links auf die Seite** sind für das Ranking entscheidend, wichtiger als jede
Einstellung:

- Im GitHub-Repo unter **About** (Zahnrad) die Website eintragen und Themen setzen:
  `markdown-editor`, `markdown`, `macos`, `quicklook`, `typora-alternative`,
  `tauri`.
- Die Website oben in die README verlinken.
- Die App vorstellen: Reddit (r/macapps, r/Markdown, r/ObsidianMD), Hacker News
  („Show HN: …“), Product Hunt, und bei alternativeto.net als Alternative zu Typora
  eintragen.

---

## 7. Prüfen, ob alles stimmt

| Was                      | Wo                                              | Ziel |
|--------------------------|-------------------------------------------------|------|
| HTTPS-Zertifikat         | https://www.ssllabs.com/ssltest/                | A oder A+ |
| Sicherheits-Header       | https://securityheaders.com                     | A |
| Ladezeit                 | https://pagespeed.web.dev                       | alles grün |
| Strukturierte Daten      | https://search.google.com/test/rich-results     | App und FAQ erkannt |
| Vorschau geteilter Links | https://www.opengraph.xyz                       | Bild und Titel sichtbar |

---

## 8. Rechtliches (Deutschland)

- **Impressum:** Für eine Website, die eine Software anbietet, verlangt das
  Digitale-Dienste-Gesetz (§ 5 DDG) meist ein Impressum mit Name und ladungsfähiger
  Anschrift.
- **Datenschutzerklärung:** Der Server speichert IP-Adressen in seinem Protokoll,
  der Download kommt von GitHub, und `stats.html` fragt die GitHub-API ab. Das
  gehört in die Datenschutzerklärung.

Beides musst du selbst verfassen oder mit einem Generator wie
https://www.e-recht24.de erstellen. Wenn die Texte fertig sind, lege ich
`imprint.html` und `privacy.html` im Stil der Website an und verlinke sie im Footer.

---

## 9. Neue Version veröffentlichen

1. Versionsnummer in `src-tauri/tauri.conf.json` erhöhen und einen Tag pushen
   (siehe Haupt-README). Der Download-Knopf zeigt danach von selbst auf die neue DMG.
2. In `website/index.html` die Versionsnummer anpassen. Sie steht zweimal drin:
   unter den Download-Knöpfen oben (`v0.1.0 · macOS 12+ …`) und bei
   `"softwareVersion"`.
3. In `website/sitemap.xml` das Datum bei `<lastmod>` aktualisieren und die Website
   mit dem `rsync`-Befehl aus Schritt 3a hochladen.
