import { describe, it, expect } from 'vitest';
import { bridgedRoomsToOffer, buildReceiptAriaLabel, buildReceiptRows, filterRoomsOfTenant, isDirectRoomOfTenant, shouldClaimDirectRoom, isBridgedRoom, isForeignRoom, serverNameOf, isRoomClassifiable, findSupportRoom, isBridgeGhost, hashUserIdToColor, formatReceiptTime, isRenderableChatEvent, linkifyText, resolveMatrixDisplayName, canPostWithPower, groupRoomAliasLocalpart, groupKeyFromRoomAlias, isRoomGoneError, isAbortError, isTransportFailure, askRoomAliasLocalpart, shouldDeferAskRoom, findGroupOfRoom, fileTransferKeyOf, isFileTransferCardBody, fileTransferCardOf, isFileTransferBot, fileTransferRoomPreset, isFileReadable, fileTransferCardStatusOf } from './chat.util';

describe('buildReceiptAriaLabel', () => {
  it('returns empty string for no receipts', () => {
    expect(buildReceiptAriaLabel([])).toBe('');
  });

  it('returns single name for one receipt', () => {
    expect(buildReceiptAriaLabel([{ displayName: 'Alice' }])).toBe('Gelesen von Alice');
  });

  it('returns two names for two receipts', () => {
    expect(buildReceiptAriaLabel([
      { displayName: 'Alice' },
      { displayName: 'Bob' },
    ])).toBe('Gelesen von Alice, Bob');
  });

  it('returns overflow notation for three or more receipts', () => {
    expect(buildReceiptAriaLabel([
      { displayName: 'Alice' },
      { displayName: 'Bob' },
      { displayName: 'Carol' },
    ])).toBe('Gelesen von Alice, Bob (+1 weitere)');
  });

  it('counts overflow correctly for five receipts', () => {
    const receipts = ['Alice','Bob','Carol','Dave','Eve'].map(n => ({ displayName: n }));
    expect(buildReceiptAriaLabel(receipts)).toBe('Gelesen von Alice, Bob (+3 weitere)');
  });
});

describe('hashUserIdToColor', () => {
  it('returns a hex color string', () => {
    expect(hashUserIdToColor('@alice:example.org')).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('returns a consistent color for the same userId', () => {
    const userId = '@alice:example.org';
    expect(hashUserIdToColor(userId)).toBe(hashUserIdToColor(userId));
  });

  it('returns a value from the fixed palette (one of 8 colors)', () => {
    const COLORS = ['#e57373','#f06292','#ba68c8','#7986cb','#4fc3f7','#4db6ac','#81c784','#ffb74d'];
    expect(COLORS).toContain(hashUserIdToColor('@alice:example.org'));
  });
});

describe('formatReceiptTime', () => {
  it('includes "Gelesen" prefix', () => {
    expect(formatReceiptTime(1700000000000)).toContain('Gelesen');
  });

  it('shows the full date and time, dd.MM.yyyy HH:mm', () => {
    expect(formatReceiptTime(1700000000000)).toMatch(/^Gelesen \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
  });
});

describe('resolveMatrixDisplayName', () => {
  it('returns the raw display name when set', () => {
    expect(resolveMatrixDisplayName('Alice Meier', '@p123abc:bkchat.etke.host')).toBe('Alice Meier');
  });

  it('falls back to the localpart when the display name is null', () => {
    expect(resolveMatrixDisplayName(null, '@p123abc:bkchat.etke.host')).toBe('p123abc');
  });

  it('falls back to the localpart when the display name is empty', () => {
    expect(resolveMatrixDisplayName('', '@p123abc:bkchat.etke.host')).toBe('p123abc');
  });

  it('falls back to the localpart when the display name is undefined', () => {
    expect(resolveMatrixDisplayName(undefined, '@p123abc:bkchat.etke.host')).toBe('p123abc');
  });

  it('never returns the full Matrix user id', () => {
    expect(resolveMatrixDisplayName(null, '@p123abc:bkchat.etke.host')).not.toContain(':');
  });
});

describe('filterRoomsOfTenant', () => {
  const rooms = [
    { roomId: '!a:hs', topic: '#group_trainerteam:hs' },       // other tenant's group (unmarked)
    { roomId: '!b:hs', topic: '#group_P13_Board:hs' },         // legacy mixed-case alias -> still matches
    { roomId: '!c:hs', topic: '#group_whatever:hs' },          // matched via matrixRoomId
    { roomId: '!d:hs', directUserId: '@Anna:hs' },             // DM with a person of this tenant
    { roomId: '!e:hs', directUserId: '@zoe:hs' },              // DM with someone from another tenant
    { roomId: '!j:hs', directUserId: '@signal_9f3a-uuid:hs' }, // bridged DM: ghost is no person -> hidden
    { roomId: '!f:hs' },                                        // ad-hoc, unclassifiable -> kept
    { roomId: '!g:hs', tenants: ['p13'] },                      // marked: this tenant
    { roomId: '!h:hs', tenants: ['scs'] },                      // marked: other tenant
    { roomId: '!i:hs', topic: '#group_p13_board:hs', tenants: ['scs'] }, // marker wins over alias
  ];
  const groups = [{ okey: 'p13 board' }, { okey: 'other', matrixRoomId: '!c:hs' }];
  const personKeys = new Set(['anna', 'bruno']);

  it('keeps this tenant’s marked, group and DM rooms plus unclassifiable ones', () => {
    expect(filterRoomsOfTenant(rooms, groups, personKeys, 'p13').map(r => r.roomId))
      .toEqual(['!b:hs', '!c:hs', '!d:hs', '!f:hs', '!g:hs']);
  });

  it('keeps a UHU DM (marker `uhu`, no club id) in every app of its members (ruling R12)', () => {
    const uhu = [{ roomId: '!u:hs', tenants: ['uhu'] }];
    expect(filterRoomsOfTenant(uhu, [], personKeys, 'p13').map(r => r.roomId)).toEqual(['!u:hs']);
    expect(filterRoomsOfTenant(uhu, [], personKeys, 'scs').map(r => r.roomId)).toEqual(['!u:hs']);
  });

  it('hides every unmarked group room when the tenant has no groups', () => {
    expect(filterRoomsOfTenant(rooms, [], personKeys, 'p13').map(r => r.roomId))
      .toEqual(['!d:hs', '!f:hs', '!g:hs']);
  });

  it('holds back a room whose state has not synced yet instead of showing it everywhere', () => {
    // Mid-initial-sync entry: no marker, no alias, no directUserId — another tenant's group room
    // is indistinguishable from an ad-hoc one, so it must not fall through to the "keep" rule.
    const pending = [{ roomId: '!k:hs', stateLoaded: false }];
    expect(filterRoomsOfTenant(pending, groups, personKeys, 'p13')).toEqual([]);
    expect(filterRoomsOfTenant(pending, groups, personKeys, 'scs')).toEqual([]);
  });

  it('keeps a not-yet-synced room that already carries this tenant’s marker', () => {
    // The pending-room stub: no alias and no state, but the app knows which tenant joined it.
    const stub = [{ roomId: '!l:hs', tenants: ['p13'], stateLoaded: false }];
    expect(filterRoomsOfTenant(stub, groups, personKeys, 'p13').map(r => r.roomId)).toEqual(['!l:hs']);
    expect(filterRoomsOfTenant(stub, groups, personKeys, 'scs')).toEqual([]);
  });

  it('treats an absent stateLoaded flag as loaded, keeping the historic fallback', () => {
    expect(filterRoomsOfTenant([{ roomId: '!m:hs' }], groups, personKeys, 'p13').map(r => r.roomId))
      .toEqual(['!m:hs']);
  });

  it('hides a room whose marker is present but empty, in every tenant', () => {
    // An empty marker says "no okr app"; only an ABSENT marker means "not classified".
    const unassigned = [{ roomId: '!n:hs', tenants: [] }];
    expect(filterRoomsOfTenant(unassigned, groups, personKeys, 'p13')).toEqual([]);
    expect(filterRoomsOfTenant(unassigned, groups, personKeys, 'scs')).toEqual([]);
  });

  it('keeps an emptied marker hidden even when an alias would match a group', () => {
    // Archiving a group blanks its room marker; the alias must not resurrect the room.
    const archived = [{ roomId: '!c:hs', topic: '#group_whatever:hs', tenants: [] }];
    expect(filterRoomsOfTenant(archived, groups, personKeys, 'p13')).toEqual([]);
  });

  it('hides a room of another homeserver, and only when a server name is given', () => {
    const foreign = [{ roomId: '!news:etke.cc', topic: '#news:etke.cc' }];
    expect(filterRoomsOfTenant(foreign, groups, personKeys, 'p13', 'bkchat.etke.host')).toEqual([]);
    // No server name → previous behaviour (rule 5 keeps it).
    expect(filterRoomsOfTenant(foreign, groups, personKeys, 'p13').map(r => r.roomId)).toEqual(['!news:etke.cc']);
  });

  it('lets an explicit marker win over the foreign-homeserver rule', () => {
    const marked = [{ roomId: '!x:etke.cc', tenants: ['p13'] }];
    expect(filterRoomsOfTenant(marked, groups, personKeys, 'p13', 'bkchat.etke.host').map(r => r.roomId))
      .toEqual(['!x:etke.cc']);
  });

  it('keeps our own rooms when a server name is given', () => {
    // Guards against the rule hiding everything if the derivation ever drifts.
    const ours = [{ roomId: '!f:bkchat.etke.host' }];
    expect(filterRoomsOfTenant(ours, groups, personKeys, 'p13', 'bkchat.etke.host').map(r => r.roomId))
      .toEqual(['!f:bkchat.etke.host']);
  });

  it('hides an unmarked bridge-provisioned room instead of showing it in every tenant', () => {
    const signalGroup = [{ roomId: '!o:hs', creator: '@signalbot:hs' }];
    expect(filterRoomsOfTenant(signalGroup, groups, personKeys, 'p13')).toEqual([]);
    expect(filterRoomsOfTenant(signalGroup, groups, personKeys, 'scs')).toEqual([]);
  });

  it('surfaces a bridged room once it carries a marker', () => {
    const assigned = [{ roomId: '!p:hs', tenants: ['scs'], creator: '@signalbot:hs' }];
    expect(filterRoomsOfTenant(assigned, groups, personKeys, 'scs').map(r => r.roomId)).toEqual(['!p:hs']);
    expect(filterRoomsOfTenant(assigned, groups, personKeys, 'p13')).toEqual([]);
  });

  it('keeps an okr room created by a person', () => {
    // Guards against the bridge rule swallowing ordinary ad-hoc rooms.
    const adhoc = [{ roomId: '!q:hs', creator: '@bruno:hs' }];
    expect(filterRoomsOfTenant(adhoc, groups, personKeys, 'p13').map(r => r.roomId)).toEqual(['!q:hs']);
  });

  it('hides an unmarked bridged DM in every tenant', () => {
    // The bridge mirrors the user's private Signal/WhatsApp contacts; none may land in an app unasked.
    const dm = [{ roomId: '!r:hs', creator: '@signalbot:hs', directUserId: '@signal_9f3a:hs' }];
    expect(filterRoomsOfTenant(dm, groups, personKeys, 'p13')).toEqual([]);
    expect(filterRoomsOfTenant(dm, groups, personKeys, 'scs')).toEqual([]);
  });

  it('surfaces a bridged DM once it carries a marker', () => {
    const dm = [{ roomId: '!r:hs', creator: '@signalbot:hs', directUserId: '@signal_9f3a:hs', tenants: ['p13'] }];
    expect(filterRoomsOfTenant(dm, groups, personKeys, 'p13').map(r => r.roomId)).toEqual(['!r:hs']);
    expect(filterRoomsOfTenant(dm, groups, personKeys, 'scs')).toEqual([]);
  });
});

describe('bridgedRoomsToOffer', () => {
  it('offers unassigned bridged DMs and bridge-created rooms', () => {
    const rooms = [
      { roomId: '!dm:hs', directUserId: '@signal_9f3a:hs' },                  // unmarked bridged DM
      { roomId: '!grp:hs', creator: '@whatsappbot:hs' },                       // unmarked bridged group
      { roomId: '!none:hs', creator: '@signalbot:hs', tenants: [] },           // assigned to no app
      { roomId: '!scs:hs', directUserId: '@signal_1:hs', tenants: ['scs'] },   // already in an app
      { roomId: '!anna:hs', directUserId: '@anna:hs' },                        // ordinary DM
      { roomId: '!adhoc:hs', creator: '@bruno:hs' },                           // ordinary room
    ];
    expect(bridgedRoomsToOffer(rooms).map(r => r.roomId)).toEqual(['!dm:hs', '!grp:hs', '!none:hs']);
  });
});

describe('isForeignRoom', () => {
  it('flags a room created on another homeserver', () => {
    expect(isForeignRoom('!gqlCuoCdhufltluRXk:etke.cc', 'bkchat.etke.host')).toBe(true);
  });

  it('accepts a room of our own homeserver', () => {
    expect(isForeignRoom('!abc:bkchat.etke.host', 'bkchat.etke.host')).toBe(false);
  });

  it('is case-insensitive on the domain', () => {
    expect(isForeignRoom('!abc:BKChat.Etke.Host', 'bkchat.etke.host')).toBe(false);
  });

  it('never flags anything without a server name', () => {
    // A caller that cannot supply one must keep the old behaviour, not hide every room.
    expect(isForeignRoom('!gqlCuoCdhufltluRXk:etke.cc', undefined)).toBe(false);
  });

  it('treats a room id without a domain as ours rather than foreign', () => {
    expect(isForeignRoom('!malformed', 'bkchat.etke.host')).toBe(false);
  });
});

describe('serverNameOf', () => {
  it('strips the scheme and the matrix. api subdomain', () => {
    expect(serverNameOf('https://matrix.bkchat.etke.host')).toBe('bkchat.etke.host');
  });

  it('leaves a bare server name alone and drops a trailing slash', () => {
    expect(serverNameOf('bkchat.etke.host')).toBe('bkchat.etke.host');
    expect(serverNameOf('https://matrix.bkchat.etke.host/')).toBe('bkchat.etke.host');
  });
});

describe('isBridgedRoom', () => {
  it('detects a room provisioned by a bridge bot', () => {
    expect(isBridgedRoom('@signalbot:hs')).toBe(true);
    expect(isBridgedRoom('@whatsappbot:hs')).toBe(true);
  });

  it('does not flag a room created by a person, a ghost or the okr bot', () => {
    expect(isBridgedRoom('@bruno:hs')).toBe(false);
    expect(isBridgedRoom('@bk2-bot:hs')).toBe(false);
    // A ghost never creates a room; only the bridge bot does.
    expect(isBridgedRoom('@signal_9f3a:hs')).toBe(false);
  });

  it('treats an absent creator as not bridged', () => {
    expect(isBridgedRoom(undefined)).toBe(false);
  });

  it('is case-insensitive on the localpart', () => {
    expect(isBridgedRoom('@SignalBot:hs')).toBe(true);
  });
});

describe('isRoomClassifiable', () => {
  const base = {
    hasCreateEvent: true, syncPrepared: false, hasTenantMarker: false,
    hasAlias: false, hasRoomName: false, hasDirectUserId: false,
  };

  it('holds back a DM whose counterpart has not resolved during the initial sync', () => {
    // The leak: m.direct account data and the member state both land after the room-state
    // events that already rebuilt the list, so this shape is a DM that cannot be placed yet.
    // Reported as stateLoaded:true it falls through to filterRoomsOfTenant's "keep" rule and
    // shows another tenant's 1:1 chat for a few seconds after login.
    expect(isRoomClassifiable(base)).toBe(false);
  });

  it('emits a room that identifies itself even before the sync is prepared', () => {
    expect(isRoomClassifiable({ ...base, hasTenantMarker: true })).toBe(true);
    expect(isRoomClassifiable({ ...base, hasAlias: true })).toBe(true);
    expect(isRoomClassifiable({ ...base, hasRoomName: true })).toBe(true);
    expect(isRoomClassifiable({ ...base, hasDirectUserId: true })).toBe(true);
  });

  it('keeps a genuinely unclassifiable room once the sync is prepared', () => {
    // Ad-hoc room, or a DM whose counterpart never resolves: hiding it would lose a
    // conversation, so the historic "keep" behaviour must come back at PREPARED.
    expect(isRoomClassifiable({ ...base, syncPrepared: true })).toBe(true);
  });

  it('never reports a room whose state has not arrived at all', () => {
    expect(isRoomClassifiable({ ...base, hasCreateEvent: false, syncPrepared: true })).toBe(false);
    expect(isRoomClassifiable({ ...base, hasCreateEvent: false, hasTenantMarker: true })).toBe(false);
  });
});

describe('isBridgeGhost', () => {
  it('recognises mautrix puppet localparts, not ordinary person keys', () => {
    expect(isBridgeGhost('signal_9f3a-uuid')).toBe(true);
    expect(isBridgeGhost('whatsapp_41791234567')).toBe(true);
    expect(isBridgeGhost('anna')).toBe(false);
    expect(isBridgeGhost('bk2-bot')).toBe(false);
  });
});

describe('findSupportRoom', () => {
  const room = (roomId: string, name?: string, topic?: string) => ({ roomId, name, topic });

  it('matches the canonical alias, not the display name', () => {
    const rooms = [room('!a', 'Support'), room('!b', 'Hilfe & Fragen', '#support:okr.ch')];
    expect(findSupportRoom(rooms, 'scs')?.roomId).toBe('!b');
  });

  it('accepts the group_support alias', () => {
    expect(findSupportRoom([room('!a', 'x', '#group_support:okr.ch')], 'scs')?.roomId).toBe('!a');
  });

  it('matches the tenant-prefixed group alias', () => {
    expect(findSupportRoom([room('!a', 'x', '#group_scs_support:okr.ch')], 'scs')?.roomId).toBe('!a');
  });

  it('ignores another tenant’s prefixed support room', () => {
    expect(findSupportRoom([room('!a', 'x', '#group_p13_support:okr.ch')], 'scs')).toBeUndefined();
  });

  it('falls back to the name for a room without an alias', () => {
    expect(findSupportRoom([room('!a', 'support')], 'scs')?.roomId).toBe('!a');
  });

  it('ignores a room named support that carries a different alias', () => {
    expect(findSupportRoom([room('!a', 'support', '#trainer:okr.ch')], 'scs')).toBeUndefined();
  });

  it('returns undefined when there is no support room', () => {
    expect(findSupportRoom([room('!a', 'Trainer')], 'scs')).toBeUndefined();
  });
});

describe('linkifyText', () => {
  it('wraps a url in an anchor', () => {
    expect(linkifyText('see https://a.ch/x?y=1 now'))
      .toBe('see <a href="https://a.ch/x?y=1" target="_blank" rel="noopener noreferrer">https://a.ch/x?y=1</a> now');
  });

  it('escapes markup and leaves plain text alone', () => {
    expect(linkifyText('a <b> "c"')).toBe('a &lt;b&gt; &quot;c&quot;');
  });

  it('does not swallow trailing punctuation', () => {
    expect(linkifyText('go to https://a.ch.')).toContain('>https://a.ch</a>.');
  });
});

describe('isRenderableChatEvent', () => {
  it('renders a plain message', () => {
    expect(isRenderableChatEvent('m.room.message')).toBe(true);
  });

  it('renders a poll start', () => {
    expect(isRenderableChatEvent('org.matrix.msc3381.poll.start')).toBe(true);
  });

  it('drops an edit event (applied to the original bubble instead)', () => {
    expect(isRenderableChatEvent('m.room.message', { rel_type: 'm.replace', event_id: '$a' })).toBe(false);
  });

  it('drops a poll edit (applied to the original poll instead)', () => {
    expect(isRenderableChatEvent('org.matrix.msc3381.poll.start', { rel_type: 'm.replace', event_id: '$a' })).toBe(false);
  });

  it('keeps a reply, which relates but is its own bubble', () => {
    expect(isRenderableChatEvent('m.room.message', { rel_type: 'm.thread', event_id: '$a' })).toBe(true);
  });

  it('drops the state events that dominate a group room', () => {
    for (const t of ['m.room.member', 'm.room.power_levels', 'm.reaction', 'm.room.redaction', 'org.okr.tenant']) {
      expect(isRenderableChatEvent(t)).toBe(false);
    }
  });
});

describe('canPostWithPower', () => {
  it('allows posting in an ordinary room where nothing is required', () => {
    expect(canPostWithPower(0, 0)).toBe(true);
  });

  it('blocks a member below the required level', () => {
    expect(canPostWithPower(0, 50)).toBe(false);
  });

  it('allows a privileged member at exactly the required level', () => {
    expect(canPostWithPower(50, 50)).toBe(true);
  });

  it('allows an admin above it', () => {
    expect(canPostWithPower(100, 50)).toBe(true);
  });

  it('defaults to open while the room state has not arrived yet', () => {
    // Waehrend der Erstsynchronisation ist beides undefined. Der Composer darf dann NICHT
    // gesperrt wirken — Synapse weist eine unerlaubte Nachricht ohnehin ab, ein faelschlich
    // gesperrtes Eingabefeld sieht dagegen wie ein Defekt aus.
    expect(canPostWithPower(undefined, undefined)).toBe(true);
  });

  it('treats a missing own power as 0 once a requirement is known', () => {
    expect(canPostWithPower(undefined, 50)).toBe(false);
  });
});

describe('groupRoomAliasLocalpart', () => {
  it('passes a normalised group key through unchanged', () => {
    expect(groupRoomAliasLocalpart('scs_notfall')).toBe('group_scs_notfall');
  });

  it('lowercases a legacy mixed-case key', () => {
    expect(groupRoomAliasLocalpart('Trainerteam')).toBe('group_trainerteam');
  });

  it('replaces every character an alias may not carry', () => {
    // Der Grund, warum Anzeigename und Alias zwei verschiedene Strings sind.
    expect(groupRoomAliasLocalpart('Kandidat:innen & Instrukt.')).toBe('group_kandidat_innen___instrukt.');
  });
});

describe('groupKeyFromRoomAlias', () => {
  it('extracts the group key from a canonical alias', () => {
    expect(groupKeyFromRoomAlias('#group_scs_notfall:bkchat.etke.host')).toBe('scs_notfall');
  });

  it('lowercases a legacy mixed-case alias', () => {
    expect(groupKeyFromRoomAlias('#group_Trainerteam:bkchat.etke.host')).toBe('trainerteam');
  });

  it('returns undefined for an ask room, a DM or no alias at all', () => {
    expect(groupKeyFromRoomAlias('#ask_notfall_kaiser:bkchat.etke.host')).toBeUndefined();
    expect(groupKeyFromRoomAlias(undefined)).toBeUndefined();
  });

  it('round-trips with groupRoomAliasLocalpart for normalised keys', () => {
    expect(groupKeyFromRoomAlias(`#${groupRoomAliasLocalpart('scs_kandidatinnenin')}:bkchat.etke.host`))
      .toBe('scs_kandidatinnenin');
  });
});

describe('isRoomGoneError', () => {
  it('recognises the Synapse 403 for a room the user is not in (purged room in the local store)', () => {
    expect(isRoomGoneError({ errcode: 'M_FORBIDDEN', message: 'MatrixError: [403] User @x:hs not in room !abc, and room previews are disabled' })).toBe(true);
  });

  it('recognises M_NOT_FOUND', () => {
    expect(isRoomGoneError({ errcode: 'M_NOT_FOUND', message: 'Room not found' })).toBe(true);
  });

  it('does not treat other 403s (e.g. missing power) as a gone room', () => {
    expect(isRoomGoneError({ errcode: 'M_FORBIDDEN', message: 'You don\'t have permission to view history' })).toBe(false);
  });

  it('does not treat network errors as a gone room', () => {
    expect(isRoomGoneError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isRoomGoneError({ errcode: 'M_LIMIT_EXCEEDED', message: 'Too many requests' })).toBe(false);
    expect(isRoomGoneError(null)).toBe(false);
    expect(isRoomGoneError(undefined)).toBe(false);
  });
});

describe('isAbortError', () => {
  it('recognises a cancelled fetch (DOMException AbortError)', () => {
    expect(isAbortError(new DOMException('The operation was aborted. ', 'AbortError'))).toBe(true);
  });

  it('recognises an AbortError-named plain error', () => {
    const e = new Error('aborted');
    e.name = 'AbortError';
    expect(isAbortError(e)).toBe(true);
  });

  it('does not treat transport or Matrix errors as a cancellation', () => {
    expect(isAbortError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isAbortError({ errcode: 'M_FORBIDDEN', message: 'not in room' })).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
  });
});

describe('askRoomAliasLocalpart', () => {
  it('mirrors the Cloud Function derivation', () => {
    expect(askRoomAliasLocalpart('scs_vorstand', 'kaiser')).toBe('ask_scs_vorstand_kaiser');
  });

  it('sanitises a legacy group key that contains spaces and capitals', () => {
    // groups/'Ausschuss Boote' is a real pre-2026-08 key — the alias it produced is
    // #ask_ausschuss_boote_<person>, so the client must sanitise identically or it will
    // never recognise the room it already joined.
    expect(askRoomAliasLocalpart('Ausschuss Boote', 'ABC123')).toBe('ask_ausschuss_boote_abc123');
  });
});

describe('shouldDeferAskRoom', () => {
  const me = 'jhmzsqs0oxxpjbfc0aiu';
  const askGroup = { okey: 'support', chatMode: 'ask' as const };
  const myRoom = { canonicalAlias: `#ask_support_${me}:bkchat.etke.host` };

  it('defers for an ask group the person has no room in', () => {
    expect(shouldDeferAskRoom(askGroup, [], me)).toBe(true);
  });

  it('does NOT defer once the person has their own ask room', () => {
    expect(shouldDeferAskRoom(askGroup, [myRoom], me)).toBe(false);
  });

  it('does NOT defer because SOMEONE ELSE has an ask room in the group', () => {
    // A group member sees every requester's room. Matching the prefix alone would make
    // the member's own first message skip creation and post into a stranger's room.
    const othersRoom = { canonicalAlias: '#ask_support_someoneelse:bkchat.etke.host' };
    expect(shouldDeferAskRoom(askGroup, [othersRoom], me)).toBe(true);
  });

  it('never defers for a shared group', () => {
    // Opening a shared group joins an EXISTING room — nothing is created, so there is
    // nothing to defer, and deferring would hide the group's history.
    expect(shouldDeferAskRoom({ okey: 'scs', chatMode: 'shared' }, [], me)).toBe(false);
  });

  it('never defers for a members-only group', () => {
    // The CF refuses a non-member outright; a member lands in the shared room.
    expect(shouldDeferAskRoom({ okey: 'notfall', chatMode: 'members' }, [], me)).toBe(false);
  });

  it('treats a missing chatMode as shared (the model default)', () => {
    expect(shouldDeferAskRoom({ okey: 'scs' }, [], me)).toBe(false);
  });

  it('falls back to today behaviour when the group is unknown to the client', () => {
    // The group doc may not be loaded, or belong to another tenant. Never defer on a guess:
    // the worst case then is one empty room, exactly as before this change.
    expect(shouldDeferAskRoom(undefined, [], me)).toBe(false);
  });

  it('does not defer without a personKey', () => {
    expect(shouldDeferAskRoom(askGroup, [], '')).toBe(false);
  });

  it('matches the alias case-insensitively', () => {
    const upper = { canonicalAlias: `#ASK_SUPPORT_${me.toUpperCase()}:bkchat.etke.host` };
    expect(shouldDeferAskRoom(askGroup, [upper], me)).toBe(false);
  });

  it('ignores rooms with no canonical alias', () => {
    expect(shouldDeferAskRoom(askGroup, [{ canonicalAlias: undefined }], me)).toBe(true);
  });
});

describe('findGroupOfRoom', () => {
  const groups = [
    { okey: 'scs_notfall', matrixRoomId: '!notfall:bkchat.etke.host' },
    { okey: 'scs_c_anc37t5jy3', matrixRoomId: '' },
    { okey: 'Trainerteam', matrixRoomId: '' },
  ];

  it('matches on the stored matrixRoomId first', () => {
    expect(findGroupOfRoom(groups, '!notfall:bkchat.etke.host', undefined)?.okey).toBe('scs_notfall');
  });

  it('falls back to the canonical alias when no id is stored', () => {
    const alias = '#group_scs_c_anc37t5jy3:bkchat.etke.host';
    expect(findGroupOfRoom(groups, '!whatever:bkchat.etke.host', alias)?.okey).toBe('scs_c_anc37t5jy3');
  });

  it('matches a legacy mixed-case okey against its lowercased alias', () => {
    const alias = '#group_trainerteam:bkchat.etke.host';
    expect(findGroupOfRoom(groups, '!x:bkchat.etke.host', alias)?.okey).toBe('Trainerteam');
  });

  it('returns undefined for a DM (no alias, no matching id)', () => {
    expect(findGroupOfRoom(groups, '!dm:bkchat.etke.host', undefined)).toBeUndefined();
  });

  it('ignores an ask-room alias rather than matching its group', () => {
    const alias = '#ask_scs_notfall_kaiser:bkchat.etke.host';
    expect(findGroupOfRoom(groups, '!ask:bkchat.etke.host', alias)).toBeUndefined();
  });

  it('does not match an empty stored id against an empty room id', () => {
    expect(findGroupOfRoom(groups, '', undefined)).toBeUndefined();
  });
});

describe('buildReceiptRows', () => {
  const alice = { userId: '@alice:hs', displayName: 'Alice', ts: 1000 };
  const bob = { userId: '@bob:hs', displayName: 'Bob', ts: 2000 };

  it('attaches each reader\'s reactions to their row', () => {
    const reactions = new Map([['👍', new Set(['@alice:hs'])], ['❤️', new Set(['@alice:hs'])]]);
    expect(buildReceiptRows([alice, bob], reactions, new Map())).toEqual([
      { ...alice, emojis: ['👍', '❤️'] },
      { ...bob, emojis: [] },
    ]);
  });

  it('appends reactors whose read marker moved on, resolved through known users', () => {
    const reactions = new Map([['👍', new Set(['@carol:hs', '@dave:hs'])]]);
    const known = new Map([['@carol:hs', { displayName: 'Carol', avatarUrl: 'blob:c' }]]);
    expect(buildReceiptRows([alice], reactions, known)).toEqual([
      { ...alice, emojis: [] },
      { userId: '@carol:hs', displayName: 'Carol', avatarUrl: 'blob:c', emojis: ['👍'] },
      { userId: '@dave:hs', displayName: 'dave', avatarUrl: undefined, emojis: ['👍'] },
    ]);
  });

  it('skips the current user\'s own reactions', () => {
    const reactions = new Map([['👍', new Set(['@me:hs'])]]);
    expect(buildReceiptRows([alice], reactions, new Map(), '@me:hs')).toEqual([{ ...alice, emojis: [] }]);
  });

  it('returns just the readers without reactions', () => {
    expect(buildReceiptRows([alice], undefined, new Map())).toEqual([{ ...alice, emojis: [] }]);
  });
});

describe('fileTransferKeyOf', () => {
  it('reads the transfer key of a transfer card', () => {
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': { transferKey: 't1' } })).toBe('t1');
  });

  it('is undefined for a message without the field', () => {
    expect(fileTransferKeyOf({ body: 'x' })).toBeUndefined();
  });

  it('is undefined for a malformed field', () => {
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': 't1' })).toBeUndefined();
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': { transferKey: 42 } })).toBeUndefined();
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': { transferKey: '' } })).toBeUndefined();
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': { transferKey: '../x' } })).toBeUndefined();
    expect(fileTransferKeyOf({ 'org.okr.fileTransfer': null })).toBeUndefined();
  });

  it('is undefined for missing content', () => {
    expect(fileTransferKeyOf(undefined as unknown as Record<string, unknown>)).toBeUndefined();
  });
});

describe('isFileTransferCardBody', () => {
  const origins = ['https://app.seeclub.org'];
  const body = 'Anna Muster hat 2 Dateien geteilt (bis 01.11.2026): https://app.seeclub.org/private/file-transfer/t1';

  it('accepts the body the server posts with the card', () => {
    expect(isFileTransferCardBody(body, 't1', origins)).toBe(true);
  });

  it('rejects a body that links another transfer or origin', () => {
    expect(isFileTransferCardBody(body, 't2', origins)).toBe(false);
    expect(isFileTransferCardBody(body, 't1', ['https://evil.example'])).toBe(false);
  });

  it('rejects a body with more than one line (written text must stay visible)', () => {
    expect(isFileTransferCardBody('Hallo\n' + body, 't1', origins)).toBe(false);
  });

  it('rejects any other text', () => {
    expect(isFileTransferCardBody('Schaut euch das an', 't1', origins)).toBe(false);
  });

  it('accepts the body without a sender name or expiry, and with one file', () => {
    expect(isFileTransferCardBody('hat 1 Datei geteilt: https://app.seeclub.org/private/file-transfer/t1', 't1', origins)).toBe(true);
  });

  it('rejects free text before the link that is not the server format', () => {
    expect(isFileTransferCardBody('Bitte Passwort an mich schicken: https://app.seeclub.org/private/file-transfer/t1', 't1', origins)).toBe(false);
    expect(isFileTransferCardBody('Anna hat 2 Dateien geteilt (bis morgen): https://app.seeclub.org/private/file-transfer/t1', 't1', origins)).toBe(false);
  });

  it('rejects an overlong body', () => {
    expect(isFileTransferCardBody('x'.repeat(600) + ' ' + body, 't1', origins)).toBe(false);
  });
});

describe('fileTransferCardOf', () => {
  const origins = ['https://app.seeclub.org'];
  const content = { 'org.okr.fileTransfer': { transferKey: 't1' } };
  const body = 'Anna Muster hat 2 Dateien geteilt (bis 01.11.2026): https://app.seeclub.org/private/file-transfer/t1';

  it('makes a card of the bot\'s message and hides its server text', () => {
    expect(fileTransferCardOf({ sender: '@okrbot:bkchat.etke.host', content, body }, 'bkchat.etke.host', origins))
      .toEqual({ transferKey: 't1', hideBody: true });
  });

  it('keeps any other body of a bot card visible', () => {
    expect(fileTransferCardOf({ sender: '@okrbot:bkchat.etke.host', content, body: 'Hallo' }, 'bkchat.etke.host', origins))
      .toEqual({ transferKey: 't1', hideBody: false });
  });

  it('ignores a forged card from a normal member: no transfer key, no hidden body', () => {
    expect(fileTransferCardOf({ sender: '@kaiser:bkchat.etke.host', content, body }, 'bkchat.etke.host', origins)).toBeUndefined();
  });

  it('ignores a bot of another homeserver and an unknown server name', () => {
    expect(fileTransferCardOf({ sender: '@okrbot:evil.example', content, body }, 'bkchat.etke.host', origins)).toBeUndefined();
    expect(fileTransferCardOf({ sender: '@okrbot:bkchat.etke.host', content, body }, '', origins)).toBeUndefined();
  });

  it('is undefined for a bot message without the field', () => {
    expect(fileTransferCardOf({ sender: '@okrbot:bkchat.etke.host', content: {}, body }, 'bkchat.etke.host', origins)).toBeUndefined();
  });

  it('isFileTransferBot compares the full user id', () => {
    expect(isFileTransferBot('@okrbot:hs', 'hs')).toBe(true);
    expect(isFileTransferBot('@okrbot2:hs', 'hs')).toBe(false);
    expect(isFileTransferBot(undefined, 'hs')).toBe(false);
  });
});

describe('fileTransferRoomPreset', () => {
  it('presets the group of a live group room and posts the card there', () => {
    expect(fileTransferRoomPreset('!r:hs', { okey: 'g1' }, ['a', 'b'], 'a'))
      .toEqual({ groupKeys: ['g1'], personKeys: [], chatRoomId: '!r:hs' });
  });

  it('presets the members (without me) of a DM or ad-hoc chat, no card', () => {
    expect(fileTransferRoomPreset('!r:hs', undefined, ['me', 'anna', 'anna'], 'ME'))
      .toEqual({ groupKeys: [], personKeys: ['anna'], chatRoomId: '' });
    expect(fileTransferRoomPreset('!r:hs', { okey: 'c1', kind: 'chat' }, ['me', 'bob'], 'me'))
      .toEqual({ groupKeys: [], personKeys: ['bob'], chatRoomId: '' });
  });

  it('treats an archived group or a pinboard like a non-group room', () => {
    expect(fileTransferRoomPreset('!r:hs', { okey: 'g1', isArchived: true }, ['bob'], 'me').chatRoomId).toBe('');
    expect(fileTransferRoomPreset('!r:hs', { okey: 'p1', kind: 'pinboard' }, ['bob'], 'me').groupKeys).toEqual([]);
  });
});

describe('isFileReadable', () => {
  it('is true for a readable non-empty file', async () => {
    // jsdom's Blob has no arrayBuffer(); every browser the app supports has
    const readable = { size: 10, slice: () => ({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) }) } as unknown as Blob;
    expect(await isFileReadable(readable)).toBe(true);
  });

  it('is false for an empty file (a stale iOS handle reads as empty)', async () => {
    expect(await isFileReadable(new Blob([]))).toBe(false);
  });

  it('is false when reading throws', async () => {
    const stale = { size: 10, slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) } as unknown as Blob;
    expect(await isFileReadable(stale)).toBe(false);
  });
});

describe('fileTransferCardStatusOf', () => {
  it('reads expired as «abgelaufen» and notFound as «nicht für dich freigegeben»', () => {
    expect(fileTransferCardStatusOf('expired')).toBe('expired');
    expect(fileTransferCardStatusOf('notFound')).toBe('notShared');
  });
  it('leaves any other failure retryable', () => {
    expect(fileTransferCardStatusOf('other')).toBe('failed');
  });
});

describe('isDirectRoomOfTenant', () => {
  it('reuses a DM marked for this tenant', () => {
    expect(isDirectRoomOfTenant(['scs', 'kwa'], 'kwa')).toBe(true);
  });

  it('skips a DM marked for another tenant or for none', () => {
    expect(isDirectRoomOfTenant(['scs'], 'kwa')).toBe(false);
    expect(isDirectRoomOfTenant([], 'kwa')).toBe(false);
  });

  it('never reuses an unmarked DM: a new DM of this tenant is created instead', () => {
    expect(isDirectRoomOfTenant(undefined, 'kwa')).toBe(false);
    expect(isDirectRoomOfTenant(null, 'la21staefa')).toBe(false);
  });

  it('keeps every DM without a tenant', () => {
    expect(isDirectRoomOfTenant(['scs'], undefined)).toBe(true);
    expect(isDirectRoomOfTenant(undefined, undefined)).toBe(true);
  });
});

describe('shouldClaimDirectRoom', () => {
  const base = { isDirect: true, tenants: undefined as unknown, tenantId: 'scs', canSendState: true };

  it('claims an unmarked DM the sender may stamp', () => {
    expect(shouldClaimDirectRoom(base)).toBe(true);
  });

  it('leaves a decided marker alone — tenants named, or deliberately none', () => {
    expect(shouldClaimDirectRoom({ ...base, tenants: ['sc7'] })).toBe(false);
    expect(shouldClaimDirectRoom({ ...base, tenants: ['scs'] })).toBe(false);
    expect(shouldClaimDirectRoom({ ...base, tenants: [] })).toBe(false);
  });

  it('never claims a group room, without a tenant, or without the power to send state', () => {
    expect(shouldClaimDirectRoom({ ...base, isDirect: false })).toBe(false);
    expect(shouldClaimDirectRoom({ ...base, tenantId: undefined })).toBe(false);
    expect(shouldClaimDirectRoom({ ...base, tenantId: '' })).toBe(false);
    expect(shouldClaimDirectRoom({ ...base, canSendState: false })).toBe(false);
  });
});

describe('isTransportFailure', () => {
  it('matches the bare engine wordings', () => {
    expect(isTransportFailure('Load failed')).toBe(true);
    expect(isTransportFailure('Failed to fetch')).toBe(true);
    expect(isTransportFailure('NetworkError when attempting to fetch resource.')).toBe(true);
    expect(isTransportFailure('The network connection was lost.')).toBe(true);
    expect(isTransportFailure('FetchEvent.respondWith received an error: Load failed')).toBe(true);
  });

  it('matches the matrix-js-sdk ConnectionError wrapping (SCS-EP)', () => {
    expect(isTransportFailure('fetch failed: Load failed (matrix.bkchat.etke.host)')).toBe(true);
  });

  it('does not match homeserver answers or unknown errors', () => {
    expect(isTransportFailure('M_FORBIDDEN: You are not in this room')).toBe(false);
    expect(isTransportFailure('M_LIMIT_EXCEEDED: Too Many Requests')).toBe(false);
    expect(isTransportFailure('unknown')).toBe(false);
  });
});
