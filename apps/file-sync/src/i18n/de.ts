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
} as const;
