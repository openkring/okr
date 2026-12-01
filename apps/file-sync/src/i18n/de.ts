// apps/file-sync/src/i18n/de.ts
//
// Every user-visible text of the file sync. German, per du, friendly and plain (CLAUDE.md
// «Schreibstil»). The program runs outside the Angular apps, so it does not use Transloco.

export const DE = {
  usage: [
    'Kring Dateisync – hält die Dateien deiner Gruppen auf diesem Mac aktuell, in beide Richtungen.',
    '',
    'Verwendung: file-sync <Befehl>',
    '',
    'Befehle:',
    '  login <Mandant> <E-Mail>   Einmal anmelden. Dein Passwort wird nicht gespeichert.',
    '  add-tenant <Mandant>       Einen weiteren Mandanten abgleichen.',
    '  status                     Zeigt, was gerade abgeglichen wird.',
    '  pause <Mandant>            Hält den Abgleich für einen Mandanten an.',
    '  --help                     Zeigt diese Hilfe.',
    '',
    'Die Einstellungen liegen in ~/Library/Application Support/Kring/file-sync.json.',
  ].join('\n'),
  unknownCommand: (command: string) => `Den Befehl «${command}» gibt es (noch) nicht. Mit «file-sync --help» siehst du alle Befehle.`,

  config: {
    notAConfig: 'Die Einstellungsdatei hat nicht die erwartete Form: Es braucht «root» und eine Liste «tenants».',
    unreadable: (file: string, reason: string) => `Die Einstellungsdatei ${file} lässt sich nicht lesen (${reason}).`,
    missingField: (field: string) => `In den Einstellungen fehlt «${field}».`,
    relativeRoot: (root: string) => `Der Ordner «${root}» muss ein vollständiger Pfad sein, zum Beispiel ~/Kring.`,
    rootInsideTenantFolder: (root: string, tenantFolder: string) =>
      `Der Ordner ${root} liegt in ${tenantFolder}, einem Ordner, der schon abgeglichen wird. Wähle einen Ordner ausserhalb davon.`,
    badTenantId: (tenantId: string) => `«${tenantId}» ist kein gültiger Mandant.`,
    duplicateTenant: (tenantId: string) => `Der Mandant «${tenantId}» steht zweimal in den Einstellungen. Jeder Mandant darf nur einmal vorkommen.`,
  },

  keychain: {
    unavailable: 'Der Schlüsselbund ist gesperrt oder nicht erreichbar. Entsperre ihn und versuche es noch einmal.',
  },

  remote: {
    refused: 'Das darfst du hier nicht ändern.',
    unavailable: 'Kring ist gerade nicht erreichbar. Der Abgleich versucht es später noch einmal.',
    notSignedIn: (tenantId: string) => `Du bist für «${tenantId}» nicht angemeldet. Melde dich mit «file-sync login» an.`,
    noUser: (tenantId: string) => `Zu deiner Anmeldung für «${tenantId}» gibt es kein Benutzerkonto.`,
    appCheckFailed: (status: string) => `Die Verbindung zu Kring konnte nicht bestätigt werden (${status}).`,
    missingDocumentKey: 'Das Dokument hat keinen Schlüssel.',
    folderNotFound: (okey: string) => `Den Ordner ${okey} gibt es nicht mehr.`,
  },

  sync: {
    title: (tenantId: string) => `Kring Dateisync (${tenantId})`,
    notUploaded: (file: string) =>
      `«${file}» durftest du hier nicht ändern. Deine Fassung liegt daneben als «(nicht hochgeladen)», die Datei selbst ist wieder wie in Kring.`,
    alreadyExists: (file: string) =>
      `«${file}» hat denselben Inhalt wie eine andere Datei in Kring und wurde deshalb nicht als neue Fassung hochgeladen. Deine Fassung liegt daneben als «(nicht hochgeladen)».`,
    alreadyInFolder: (file: string) => `«${file}» liegt mit genau diesem Inhalt schon in diesem Ordner. Die Kopie bleibt nur auf deinem Mac.`,
    outsideGroups: (file: string) => `«${file}» liegt ausserhalb deiner Gruppenordner und wird nicht abgeglichen. Leg es in einen Gruppenordner.`,
    deleteRolledBack: (file: string) => `«${file}» darfst du nicht löschen. Die Datei ist wieder da.`,
    moveRolledBack: (file: string) => `«${file}» darfst du nicht verschieben oder umbenennen. Es liegt wieder am alten Ort.`,
    folderRefused: (folder: string) => `Den Ordner «${folder}» konntest du in Kring nicht anlegen. Er bleibt nur auf deinem Mac.`,
    groupFolderRestored: (folder: string) =>
      `Den Ordner «${folder}» teilst du mit deiner Gruppe. Er wird nicht gelöscht, sondern wieder auf deinen Mac geholt.`,
    leftGroup: (group: string) => `Du bist nicht mehr in der Gruppe «${group}». Ihr Ordner liegt jetzt im Papierkorb deines Macs.`,
    conflict: (file: string) => `Bei «${file}» ist auf beiden Seiten etwas anderes: hier eine Datei, dort ein Ordner. Bitte räum das von Hand auf.`,
    unsafeName: (file: string) => `«${file}» hat einen Namen, den der Abgleich nicht verwenden kann. Benenn es bitte um.`,
    downloadFailed: (file: string) => `«${file}» konnte nicht vollständig heruntergeladen werden. Der Abgleich versucht es später noch einmal.`,
    downloadBlocked: (file: string) => `An der Stelle von «${file}» liegt schon eine andere Datei. Sie bleibt unverändert, bis du sie umbenennst.`,
    trashKept: (folder: string) =>
      `Der Ordner «${folder}» wurde in Kring gelöscht, enthält auf deinem Mac aber etwas Neues oder Unlesbares. Er bleibt deshalb liegen.`,
    deletePartial: (file: string) =>
      `«${file}» wurde nur teilweise gelöscht, weil Kring nicht erreichbar war. Eine ältere Fassung kann wieder auftauchen; lösch sie dann noch einmal.`,
    trashFailed: (file: string) => `«${file}» konnte nicht in den Papierkorb gelegt werden. Der Abgleich versucht es später noch einmal.`,
    brake: 'Der Abgleich würde auf einmal sehr viele Dateien löschen und ist deshalb angehalten. Prüfe deinen Ordner und starte ihn dann mit «file-sync resume» wieder.',
    rootMissing: (folder: string) => `Der Ordner ${folder} fehlt. Der Abgleich wartet, bis er wieder da ist, und löscht in der Zwischenzeit nichts.`,
    diskFull: 'Auf deinem Mac ist nicht genug Platz für alle Dateien. Mach etwas Platz frei, dann geht es von selbst weiter.',
    stateCorrupt: 'Die gespeicherte Übersicht des Abgleichs lässt sich nicht mehr lesen. Der Abgleich ist angehalten, damit nichts verloren geht.',
  },
} as const;
