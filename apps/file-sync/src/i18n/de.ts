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
    '  login <Mandant> --code <Code>   Einmal anmelden. Den Code holst du in der App unter Profil › Mac verbinden.',
    '  add-tenant <Mandant> --code <Code>  Einen weiteren Mandanten abgleichen (meldet dich dort an).',
    '  logout <Mandant>           Meldet dich ab und löscht die gespeicherte Anmeldung.',
    '  status                     Zeigt, was gerade abgeglichen wird und wo es hakt.',
    '  pause <Mandant>            Hält den Abgleich für einen Mandanten an.',
    '  resume <Mandant>           Setzt den Abgleich fort, auch nach einer Sicherheitsbremse.',
    '  repair <Mandant>           Legt eine beschädigte Übersicht beiseite. Der nächste Lauf gleicht nur ab und löscht nichts.',
    '  install                    Startet den Abgleich bei jeder Anmeldung am Mac automatisch.',
    '  uninstall                  Beendet den automatischen Start wieder.',
    '  run                        Führt den Abgleich im Vordergrund aus. «install» richtet das für dich dauerhaft ein.',
    '  --help                     Zeigt diese Hilfe.',
    '',
    'Die Verbindungsdaten sind eingebaut. Nur für die Emulatoren gibst du andere an, als Datei',
    '(--firebase <Datei.json>) oder einzeln (--api-key, --auth-domain, --project-id, --storage-bucket, --app-id).',
    'Mit --root <Ordner> legst du fest, wo die Dateien liegen (Voreinstellung: ~/Kring).',
    '',
    'Die Einstellungen liegen in ~/Library/Application Support/Kring/file-sync.json,',
    'das Protokoll in ~/Library/Logs/Kring/file-sync.log.',
  ].join('\n'),
  unknownCommand: (command: string) => `Den Befehl «${command}» gibt es nicht. Mit «file-sync --help» siehst du alle Befehle.`,

  cli: {
    missingArgs: (usage: string) => `Es fehlt etwas. So geht es: ${usage}`,
    unknownFlag: (flag: string) => `Die Angabe «${flag}» kennt dieser Befehl nicht.`,
    flagNeedsValue: (flag: string) => `Bei «${flag}» fehlt der Wert.`,
    noConfig: 'Es gibt noch keine Einstellungen. Richte zuerst mit «file-sync login <Mandant> --code <Code>» einen Mandanten ein.',
    unknownTenant: (tenantId: string) => `Den Mandanten «${tenantId}» gibt es hier nicht. Mit «file-sync status» siehst du, welche eingerichtet sind.`,
    tenantExists: (tenantId: string) => `Der Mandant «${tenantId}» ist schon eingerichtet. Mit «file-sync login» meldest du dich dort neu an.`,
    needFirebase: (tenantId: string) =>
      `Für «${tenantId}» fehlen die Verbindungsdaten. Gib sie mit --firebase <Datei.json> oder mit --api-key, --auth-domain, --project-id, --storage-bucket und --app-id an.`,
    firebaseFileUnreadable: (file: string) => `Die Datei ${file} lässt sich nicht lesen oder hat nicht die erwartete Form.`,
    passwordPrompt: (email: string) => `Passwort für ${email}: `,
    passwordEmpty: 'Ohne Passwort kann ich dich nicht anmelden.',
    loginWrongCredentials: 'E-Mail oder Passwort stimmen nicht.',
    loginUnreachable: 'Kring ist gerade nicht erreichbar. Prüfe deine Verbindung und versuche es noch einmal.',
    loginFailed: (code: string) => `Die Anmeldung hat nicht geklappt (${code}).`,
    codeUnknown: 'Diesen Code kenne ich nicht, oder er wurde schon benutzt. Hol dir in der App unter Profil › Mac verbinden einen neuen.',
    codeExpired: 'Der Code ist abgelaufen (er gilt 10 Minuten). Hol dir in der App unter Profil › Mac verbinden einen neuen.',
    codeNotAllowed: 'Mit diesem Konto kannst du diesen Mandanten nicht abgleichen.',
    codeServerError: 'Kring konnte die Anmeldung gerade nicht abschliessen. Hol dir in der App unter Profil › Mac verbinden einen neuen Code und versuche es gleich noch einmal.',
    codeThrottled: 'Gerade wurden zu viele falsche Codes eingegeben, darum ist die Anmeldung kurz pausiert. Dein Code wurde nicht verbraucht. Versuche es in einer Viertelstunde noch einmal; ist er bis dann abgelaufen, hol dir in der App unter Profil › Mac verbinden einen neuen.',
    codeNoEmail: 'Dein Konto hat keine E-Mail-Adresse. Der Abgleich braucht eine. Wende dich an deine Administration.',
    loginNeedsCode: 'Mit dem Passwort geht die Anmeldung hier nicht. Hol dir in der App unter Profil › Mac verbinden einen Code und melde dich mit «file-sync login <Mandant> --code <Code>» an.',
    loggedIn: (tenantId: string, folder: string) => `Angemeldet. Die Dateien von «${tenantId}» liegen in ${folder}.`,
    nextStepInstall: 'Mit «file-sync install» startet der Abgleich ab jetzt bei jeder Anmeldung am Mac von selbst.',
    loggedOut: (tenantId: string) => `Du bist von «${tenantId}» abgemeldet. Die Dateien auf deinem Mac bleiben, wo sie sind.`,
    paused: (tenantId: string) => `Der Abgleich für «${tenantId}» ist angehalten. Mit «file-sync resume ${tenantId}» geht es weiter.`,
    resumed: (tenantId: string) => `Der Abgleich für «${tenantId}» läuft weiter.`,
    repaired: (tenantId: string, moved: boolean) =>
      moved
        ? `Die beschädigte Übersicht von «${tenantId}» liegt jetzt beiseite. Der nächste Start gleicht nur ab: Er lädt und lädt hoch, löscht aber nichts.`
        : `Für «${tenantId}» gab es keine Übersicht. Der nächste Lauf gleicht nur ab und löscht nichts.`,
    repairNoRoot: (folder: string) => `Der Ordner ${folder} fehlt. Leg ihn wieder an oder stell ihn wieder her, bevor du etwas reparierst.`,
    installed: (file: string) => `Der Abgleich startet jetzt bei jeder Anmeldung am Mac. Eingerichtet in ${file}.`,
    uninstalled: 'Der automatische Start ist beendet. Dein Ordner und deine Einstellungen bleiben unverändert.',
    launchctlFailed: 'Der automatische Start liess sich nicht einrichten. Melde dich direkt an diesem Mac an (nicht aus der Ferne) und versuche es noch einmal.',
    noTenants: 'Es ist noch kein Mandant eingerichtet. Richte einen mit «file-sync login <Mandant> --code <Code>» ein.',
    alreadyRunning: (lockFile: string) =>
      `Der Abgleich läuft schon. Auf diesem Mac darf er nur einmal laufen. Bist du sicher, dass gerade kein Abgleich läuft, lösch die Datei ${lockFile} und versuche es noch einmal.`,
    repairDaemonRunning: () =>
      'Die Synchronisierung läuft noch. Beende sie zuerst: Läuft sie in einem Fenster, beende dort «file-sync run»; startet sie automatisch, beende sie mit «file-sync uninstall». Dann versuche es noch einmal.',
    installFailed: (reason: string) => `Der automatische Start konnte nicht eingerichtet werden: ${reason}`,
    unexpected: (reason: string) => `Das hat nicht geklappt: ${reason}`,
    running: (tenantId: string) => `Der Abgleich für «${tenantId}» läuft.`,
  },

  status: {
    daemonDown: 'Der Abgleich läuft gerade nicht. Mit «file-sync install» startet er automatisch, mit «file-sync run» einmalig von Hand.',
    tenant: (tenantId: string, email: string, state: string) => `${tenantId} (${email}): ${state}`,
    running: 'läuft',
    pausedByYou: 'von dir angehalten (weiter mit «file-sync resume»)',
    notSignedIn: 'nicht angemeldet (melde dich mit «file-sync login» an)',
    keychainLocked: 'Schlüsselbund gesperrt (entsperre ihn)',
    notRunning: 'läuft gerade nicht',
    unknown: (reason: string) => `unbekannt (${reason})`,
    paused: {
      brake: 'angehalten: Sicherheitsbremse, es wären sehr viele Dateien gelöscht worden (prüfe den Ordner, dann «file-sync resume»)',
      'root-missing': 'angehalten: der Ordner fehlt',
      'disk-full': 'angehalten: auf dem Mac ist nicht genug Platz',
      'state-corrupt': 'angehalten: die gespeicherte Übersicht ist beschädigt (mit «file-sync repair» legst du sie beiseite)',
    },
    problem: (text: string) => `Hinweis: ${text}`,
    lastRun: (when: string) => `Letzter Abgleich: ${when}`,
    conflicts: 'Bitte von Hand aufräumen (Datei hier, Ordner dort):',
    rejected: 'Namen, die der Abgleich nicht verwenden kann:',
    refused: 'Nur auf deinem Mac, Kring hat sie nicht angenommen:',
    path: (p: string) => `  ${p}`,
  },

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
    tooLarge: 'Die Anmeldung ist zu gross für den Schlüsselbund und wurde nicht gespeichert. Melde dich noch einmal an.',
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
    albumName: (folder: string) =>
      `Den Ordner «${folder}» kannst du so nicht ins Album legen: dort sind nur Buchstaben a–z, Ziffern und Bindestriche erlaubt, weil der Name zur Adresse auf der Website wird. Benenn ihn um, zum Beispiel mit «-» statt «_».`,
    folderRefused: (folder: string) => `Den Ordner «${folder}» konntest du in Kring nicht anlegen. Er bleibt nur auf deinem Mac.`,
    groupFolderRestored: (folder: string) =>
      `Den Ordner «${folder}» teilst du mit deiner Gruppe. Er wird nicht gelöscht, sondern wieder auf deinen Mac geholt.`,
    leftGroup: (group: string) => `Du bist nicht mehr in der Gruppe «${group}». Ihr Ordner liegt jetzt im Papierkorb deines Macs.`,
    conflict: (file: string) => `Bei «${file}» ist auf beiden Seiten etwas anderes: hier eine Datei, dort ein Ordner. Bitte räum das von Hand auf.`,
    unsafeName: (file: string) => `«${file}» hat einen Namen, den der Abgleich nicht verwenden kann. Benenn es bitte um.`,
    downloadFailed: (file: string) => `«${file}» konnte nicht vollständig heruntergeladen werden. Der Abgleich versucht es später noch einmal.`,
    downloadRefused: (file: string) => `«${file}» darfst du nicht herunterladen. Der Abgleich lässt die Datei aus und macht mit den anderen weiter.`,
    tooLarge: (file: string) =>
      `«${file}» ist zu gross, höchstens 100 MB gehen nach Kring. Die Datei liegt daneben als «(nicht hochgeladen)» und bleibt nur auf deinem Mac.`,
    localWriteFailed: (file: string) =>
      `«${file}» konnte auf deinem Mac nicht angelegt werden (der Name ist zu lang, oder der Ordner lässt es nicht zu). Der Abgleich versucht es später noch einmal.`,
    packageSkipped: (file: string) =>
      `«${file}» ist ein Paket (zum Beispiel ein Pages-Dokument oder eine App) und wird nicht abgeglichen. Pack es in ein ZIP-Archiv, wenn du es teilen möchtest.`,
    downloadBlocked: (file: string) => `An der Stelle von «${file}» liegt schon eine andere Datei. Sie bleibt unverändert, bis du sie umbenennst.`,
    trashKept: (folder: string) =>
      `Der Ordner «${folder}» wurde in Kring gelöscht, enthält auf deinem Mac aber etwas Neues oder Unlesbares. Er bleibt deshalb liegen.`,
    deletePartial: (file: string) =>
      `«${file}» wurde nur teilweise gelöscht, weil Kring nicht erreichbar war. Eine ältere Fassung kann wieder auftauchen; lösch sie dann noch einmal.`,
    olderVersionKept: (file: string) =>
      `«${file}» ist gelöscht. Eine ältere Fassung liegt noch in einem anderen Ordner und taucht deshalb hier wieder auf; lösch sie, wenn du sie auch hier nicht mehr brauchst.`,
    trashFailed: (file: string) => `«${file}» konnte nicht in den Papierkorb gelegt werden. Der Abgleich versucht es später noch einmal.`,
    brake: 'Der Abgleich würde auf einmal sehr viele Dateien löschen und ist deshalb angehalten. Prüfe deinen Ordner und starte ihn dann mit «file-sync resume» wieder.',
    rootMissing: (folder: string) => `Der Ordner ${folder} fehlt. Der Abgleich wartet, bis er wieder da ist, und löscht in der Zwischenzeit nichts.`,
    diskFull: 'Auf deinem Mac ist nicht genug Platz für alle Dateien. Mach etwas Platz frei, dann geht es von selbst weiter.',
    stateCorrupt: 'Die gespeicherte Übersicht des Abgleichs lässt sich nicht mehr lesen. Der Abgleich ist angehalten, damit nichts verloren geht.',
  },
} as const;
