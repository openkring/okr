# Kring Dateisync (`apps/file-sync`)

Hält die Dateien deiner Gruppen als Ordner auf dem Mac aktuell, in beide Richtungen (Spec 1.190).
Ein Ordner pro Mandant unter `~/Kring/<Mandant>/`, eine Anmeldung pro Mandant.

## Installieren

Voraussetzung: Node 22 oder neuer.

```sh
pnpm nx build file-sync --configuration production
node dist/apps/file-sync/main.js --help
```

Damit der Abgleich bei jeder Anmeldung am Mac von selbst startet:

```sh
node dist/apps/file-sync/main.js install      # schreibt ~/Library/LaunchAgents/ch.kring.file-sync.plist
```

`install` trägt den Pfad zu `node` und zu `main.js` fest in die Datei ein. Führe `install` noch einmal aus,
wenn du `dist/` verschiebst oder die Node-Version wechselst (Update, nvm). Sonst findet der Dienst sein
Programm nicht mehr.

## Aufrufen

Die Befehle unten heißen kurz `file-sync …`. Auf deinem Mac rufst du sie so auf:

```sh
node /voller/Pfad/zu/dist/apps/file-sync/main.js status
```

oder du legst einmal einen Alias an (in `~/.zshrc`):

```sh
alias file-sync='node /voller/Pfad/zu/dist/apps/file-sync/main.js'
```

Der Abgleich läuft pro Mac-Benutzer nur einmal (Sperrdatei `file-sync.lock` neben den Einstellungen). Ein zweites
`file-sync run` wird abgelehnt. Meldet `file-sync run` «Der Abgleich läuft schon», obwohl sicher kein Abgleich läuft
(weder im Terminal noch automatisch gestartet), lösch die Sperrdatei
`~/Library/Application Support/Kring/file-sync.lock` und starte noch einmal.

## Anmelden

Den Mac verbindest du mit einem Code aus der App:

1. In der App: Profil › **Mac verbinden** › «Code erzeugen». Der Code gilt 10 Minuten und nur einmal.
2. Auf dem Mac:

```sh
file-sync login <Mandant> --code <Code> --firebase <Datei.json> [--root ~/Kring]
```

Ein Passwort gibst du auf dem Mac nie ein. Gemerkt wird nur die Anmeldung selbst, im Schlüsselbund (Eintrag
«kring-file-sync»). Sie bleibt gültig, bis du dein Passwort änderst, das Konto gesperrt wird oder du
`file-sync logout <Mandant>` aufrufst. Dann zeigt `file-sync status` «nicht angemeldet», und du holst dir einen
neuen Code.

Die Verbindungsdaten (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `appId`) sind die der
Web-App «file-sync». Sie sind kein Geheimnis. Du gibst sie beim ersten `login` einer Datei
(`--firebase`) oder einzeln an (`--api-key`, `--auth-domain`, `--project-id`, `--storage-bucket`, `--app-id`).
Bei weiteren `login`s desselben Mandanten merkt sich das Programm sie. Gelesen werden nur diese Angaben:
`.env`-Dateien öffnet das Programm nie.

Weitere Mandanten kommen mit `file-sync add-tenant <Mandant> --code <Code>` dazu.

Nur gegen die Emulatoren (sie prüfen kein App Check) geht auch `file-sync login <Mandant> <E-Mail>` mit Passwort.

## Wo was liegt

| Was | Wo |
| --- | --- |
| Einstellungen | `~/Library/Application Support/Kring/file-sync.json` |
| Protokoll (eine Zeile pro Aktion, ab 5 MB `file-sync.log.1`) | `~/Library/Logs/Kring/file-sync.log` |
| Ausgabe des Hintergrunddienstes | `~/Library/Logs/Kring/file-sync.out.log`, `file-sync.err.log` |
| Dateien | `<root>/<Mandant>/` |
| Sperrdatei (ein Abgleich pro Benutzer) | `~/Library/Application Support/Kring/file-sync.lock` |
| Übersicht des Abgleichs | `<root>/<Mandant>/.file-sync/` (nicht anfassen) |

Im Protokoll stehen Pfade und Aktionen, nie Dateiinhalte, Anmeldungen oder Passwörter.

## Befehle im Alltag

```sh
file-sync status            # pro Mandant: läuft / angehalten (Grund) / nicht angemeldet / Schlüsselbund gesperrt, dazu Konflikte und abgelehnte Dateien
file-sync pause <Mandant>   # hält einen Mandanten an
file-sync resume <Mandant>  # setzt ihn fort, hebt auch die Sicherheitsbremse auf
file-sync repair <Mandant>  # legt eine beschädigte Übersicht beiseite (state.json.broken-<Zeit>)
file-sync logout <Mandant>  # löscht die gespeicherte Anmeldung
```

`repair` verweigert die Arbeit, solange der Abgleich läuft. Halte ihn zuerst an (`file-sync uninstall` oder Ctrl-C in
`file-sync run`). `repair` startet den nächsten Lauf mit einer leeren Übersicht, die nur hinzufügt: Es lädt herunter und lädt hoch,
löscht und archiviert aber nichts. Nutze es, wenn `status` «Übersicht beschädigt» meldet.

## Anhalten und beenden

- Einen Mandanten anhalten: `file-sync pause <Mandant>`.
- Alles beenden und den automatischen Start entfernen: `file-sync uninstall`. Dein Ordner und die Einstellungen
  bleiben unverändert.
- Von Hand im Vordergrund: `file-sync run` (mit Ctrl-C beenden). Läuft schon der Hintergrunddienst, starte nicht
  zusätzlich `run`.

Eine Entwicklerin kann den Dienst auch mit `launchctl bootout gui/$(id -u)/ch.kring.file-sync` stoppen.

## Was nicht abgeglichen wird

- Dateien ab 25 MB: Kring nimmt sie nicht an. Sie bleiben als «(nicht hochgeladen)» nur auf dem Mac, mit einer Mitteilung.
- Pakete wie `.rtfd`, `.pages`, `.key`, `.numbers`, `.app`, `.bundle`, `.photoslibrary`, `.fcpbundle`, `.logicx`:
  Der Finder zeigt sie als ein Dokument, darin liegen aber viele Dateien. Sie bleiben, wie sie sind (nie gelöscht,
  nie hochgeladen), mit einer Mitteilung. Wer so etwas teilen will, packt es in ein ZIP-Archiv.
- Verknüpfungen (Symlinks) und Einträge, die der Abgleich nicht lesen darf: Sie bleiben unangetastet.
- Ein Löschen, Verschieben oder Umbenennen wird erst übernommen, wenn sich im Ordner 5 Sekunden lang nichts
  mehr getan hat (Word und Excel benennen beim Speichern das Original kurz um).

## Erster echter Test (gegen `scs`, durch die Eigentümerin)

Voraussetzung: `firestore.rules`, `storage.rules` und die Funktion `mintFileSyncAppCheckToken` sind
deployt (Reihenfolge: `firebase-deploy`-Skill), und die Web-App «file-sync» ist registriert. Ein Testmitglied
ist in genau einer Gruppe, ein Testadmin sieht alles. Pro Schritt das Ergebnis notieren.

1. In der App als Testmitglied Profil › Mac verbinden, dann `file-sync login scs --code <Code> --firebase <web-config.json>`, dann `file-sync run`. Erwartet: Die
   Ordner der Gruppe erscheinen unter `~/Kring/scs/`, jede Datei ist heruntergeladen. `file-sync status`
   zeigt «läuft».
2. Eine Datei in Word öffnen, ändern, speichern. Erwartet: in der App genau **eine** neue Version.
3. Eine Datei löschen. Erwartet: in der App archiviert, über die Versionsliste wiederherstellbar.
4. In der App eine Datei oder einen Ordner umbenennen. Erwartet: derselbe Name auf dem Mac.
5. Als Mitglied in einem Ordner, in den es nichts hochladen darf, eine Datei ändern. Erwartet: die Datei ist
   wieder wie in der App, die eigene Fassung liegt daneben als «(nicht hochgeladen)», eine Mitteilung erscheint.
6. WLAN aus, dieselbe Datei auf dem Mac und in der App ändern, WLAN an. Erwartet: ein Konfliktexemplar,
   nichts geht verloren.
7. Etwa 25 Dateien in einem Ordner löschen. Erwartet: «angehalten: Sicherheitsbremse» in `file-sync status`,
   in der App nichts archiviert; nach dem Prüfen `file-sync resume scs`.
8. `file-sync install`, neu am Mac anmelden. Erwartet: der Dienst läuft von selbst (`file-sync status`).
9. Mit dem Testadmin wiederholen: `file-sync logout scs`, dann mit einem Code des Testadmins `file-sync login scs --code <Code>`. Erwartet: der
   Admin bekommt den ganzen Mandanten.

Der Test gegen die Emulatoren (ohne Konto in der echten Umgebung) steht im Bericht zu Aufgabe 9.
