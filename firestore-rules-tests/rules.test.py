#!/usr/bin/env python3
"""
Firestore security-rules tests for bk2.

Runs against the Firestore emulator and exercises the rules in firestore.rules
across anonymous, tenant-A user, tenant-B admin, ownership, and list-query
scenarios. The emulator does NOT verify JWT signatures, so authenticated callers
are simulated with unsigned tokens.

Run:
    ./firestore-rules-tests/run.sh
  or:
    node scripts/build-rules.mjs && firebase emulators:exec --only firestore --project bkaiser-org \
        "python3 firestore-rules-tests/rules.test.py"

Exits non-zero if any case fails. See firestore-rules-tests/README.md.
"""
import os, json, base64, datetime, urllib.request, urllib.error

HOST = os.environ.get("FIRESTORE_EMULATOR_HOST")
if not HOST:
    raise SystemExit("FIRESTORE_EMULATOR_HOST not set — run via firebase emulators:exec (see README).")
PROJ = os.environ.get("RULES_TEST_PROJECT", "bkaiser-org")
BASE = f"http://{HOST}/v1/projects/{PROJ}/databases/(default)/documents"
OWNER = "owner"   # emulator super-user: bypasses rules, used only for seeding


# ---------------------------------------------------------------- helpers ----
def _b64u(d):
    return base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()

def jwt(uid, email="u@test.ch", claims=None):
    """Unsigned token accepted by the emulator (signature is ignored)."""
    header = _b64u({"alg": "none", "typ": "JWT"})
    payload = _b64u({
        "iss": f"https://securetoken.google.com/{PROJ}", "aud": PROJ,
        "sub": uid, "user_id": uid, "email": email,
        "auth_time": 1700000000, "iat": 1700000000, "exp": 4100000000,
        "firebase": {"identities": {}, "sign_in_provider": "password"},
        **(claims or {}),
    })
    return f"{header}.{payload}.fakesig"

def _val(v):
    if v is None:            return {"nullValue": None}
    if isinstance(v, bool):  return {"booleanValue": v}
    # bool is a subclass of int — this branch must stay BELOW the bool one.
    if isinstance(v, int):   return {"integerValue": str(v)}
    if isinstance(v, float): return {"doubleValue": v}
    if isinstance(v, str):   return {"stringValue": v}
    if isinstance(v, list):  return {"arrayValue": {"values": [_val(x) for x in v]}}
    if isinstance(v, dict):  return {"mapValue": {"fields": {k: _val(x) for k, x in v.items()}}}
    if isinstance(v, datetime.datetime):
        return {"timestampValue": v.strftime("%Y-%m-%dT%H:%M:%SZ")}  # v in UTC
    raise ValueError(v)

def body(d):
    return {"fields": {k: _val(v) for k, v in d.items()}}

def req(method, path, token=None, data=None, mask=None):
    url = f"{BASE}/{path}"
    if mask:
        url += "?" + "&".join(f"updateMask.fieldPaths={m}" for m in mask)
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"
    payload = json.dumps(data).encode() if data is not None else None
    r = urllib.request.Request(url, data=payload, headers=hdr, method=method)
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

def seed(path, d):
    coll, _, docid = path.rpartition("/")
    code = req("POST", f"{coll}?documentId={docid}", token=OWNER, data=body(d))
    assert code in (200, 201), f"seed {path} failed: {code}"

def parent_query(parentKey, token=None, tenant=None):
    """Addresses query by parentKey. The owner needs no tenant filter (ownsParent is
    provable from the parentKey constraint alone); privileged readers query with the
    tenant filter like getSystemQuery does (tenantRead must be provable)."""
    filters = [{"fieldFilter": {"field": {"fieldPath": "parentKey"},
                                "op": "EQUAL", "value": {"stringValue": parentKey}}}]
    if tenant is not None:
        filters.append({"fieldFilter": {"field": {"fieldPath": "tenants"},
                                        "op": "ARRAY_CONTAINS", "value": {"stringValue": tenant}}})
    where = filters[0] if len(filters) == 1 else {"compositeFilter": {"op": "AND", "filters": filters}}
    sq = {"from": [{"collectionId": "addresses"}], "where": where}
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(f"{BASE}:runQuery",
                               data=json.dumps({"structuredQuery": sq}).encode(),
                               headers=hdr, method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

def field_query(coll, filters, token=None, order_by=None):
    """Query with arbitrary (fieldPath, op, value) filters AND-combined (+ optional orderBy ASC)."""
    fl = [{"fieldFilter": {"field": {"fieldPath": f}, "op": op, "value": _val(v)}} for f, op, v in filters]
    where = fl[0] if len(fl) == 1 else {"compositeFilter": {"op": "AND", "filters": fl}}
    sq = {"from": [{"collectionId": coll}], "where": where}
    if order_by:
        sq["orderBy"] = [{"field": {"fieldPath": order_by}, "direction": "ASCENDING"}]
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(f"{BASE}:runQuery",
                               data=json.dumps({"structuredQuery": sq}).encode(),
                               headers=hdr, method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

def list_query(coll, tenant=None, token=None, with_shared=False):
    """Mirrors getSystemQuery(tenant): isArchived==false [+ tenants array-contains tenant].
    with_shared mirrors the AvatarService stream, which also pulls the shared defaults:
    tenants array-contains-any [tenant, 'system']."""
    filters = [{"fieldFilter": {"field": {"fieldPath": "isArchived"},
                                "op": "EQUAL", "value": {"booleanValue": False}}}]
    if tenant is not None and with_shared:
        filters.append({"fieldFilter": {"field": {"fieldPath": "tenants"}, "op": "ARRAY_CONTAINS_ANY",
                                        "value": {"arrayValue": {"values": [{"stringValue": tenant},
                                                                            {"stringValue": "system"}]}}}})
    elif tenant is not None:
        filters.append({"fieldFilter": {"field": {"fieldPath": "tenants"},
                                        "op": "ARRAY_CONTAINS", "value": {"stringValue": tenant}}})
    where = filters[0] if len(filters) == 1 else {"compositeFilter": {"op": "AND", "filters": filters}}
    sq = {"from": [{"collectionId": coll}], "where": where}
    hdr = {"Content-Type": "application/json"}
    if token:
        hdr["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(f"{BASE}:runQuery",
                               data=json.dumps({"structuredQuery": sq}).encode(),
                               headers=hdr, method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code


# ------------------------------------------------------------------- seed ----
seed("users/uidA", {"tenants": ["t1"], "roles": {}, "firstName": "A", "personKey": "pA"})
seed("users/uidB", {"tenants": ["t2"], "roles": {"admin": True}, "firstName": "B", "personKey": "pB"})
seed("users/uidC", {"tenants": ["t1"], "roles": {"contentAdmin": True}, "firstName": "C", "personKey": "pC"})
seed("users/uidD", {"tenants": ["t1"], "roles": {"admin": True}, "firstName": "D", "personKey": "pD"})
# privacy 1.19 Phase 4 (addresses lock): plain member E, memberAdmin M, privileged P
seed("users/uidE", {"tenants": ["t1"], "roles": {}, "firstName": "E", "personKey": "pE"})
seed("users/uidM", {"tenants": ["t1"], "roles": {"memberAdmin": True}, "firstName": "M", "personKey": "pM"})
seed("users/uidP", {"tenants": ["t1"], "roles": {"privileged": True}, "firstName": "P"})

# energy-figures (spec 1.136): municipal aggregates, tenantRead, CF-write-only
seed("energy-figures/158", {"tenants": ["t1"], "isArchived": False, "bfsNr": 158, "municipality": "Stäfa"})
seed("persons/pA", {"tenants": ["t1"], "isArchived": False, "lastName": "AA"})
seed("persons/pB", {"tenants": ["t2"], "isArchived": False, "lastName": "BB"})
seed("memberships/mA", {"tenants": ["t1"], "isArchived": False, "x": "1"})
seed("sessions/sX", {"isActive": True, "userKey": "", "tenants": ["t1"]})
seed("invoices/iA", {"tenants": ["t1"], "isArchived": False, "amount": "100"})
# invoice addressed to userA's person — plain members read only their own (my-invoice).
seed("invoices/iOwnA", {"tenants": ["t1"], "isArchived": False, "amount": "100",
                        "receiver": {"key": "pA", "name": "AA"}})
# M-7: orgs/resources/tags are no longer public — tenant-scoped read.
seed("orgs/oA",      {"tenants": ["t1"], "isArchived": False, "name": "Org A"})
seed("orgs/oB",      {"tenants": ["t2"], "isArchived": False, "name": "Org B"})
seed("resources/rA", {"tenants": ["t1"], "isArchived": False, "name": "Res A"})
seed("tags/tgA",     {"tenants": ["t1"], "isArchived": False, "tagModel": "x"})
# Schadensliste: damage / lock reservations are ended, never deleted; a plain one may go.
seed("reservations/resLock",   {"tenants": ["t1"], "isArchived": False, "reason": "blocked"})
seed("reservations/resDamage", {"tenants": ["t1"], "isArchived": False, "reason": "damage"})
seed("reservations/resCourse", {"tenants": ["t1"], "isArchived": False, "reason": "course"})
# CMS content stays public-readable.
seed("pages/home",   {"tenants": ["t1"], "isArchived": False, "title": "Home"})
seed("sections/secA",{"tenants": ["t1"], "isArchived": False, "type": "article"})
# websites (spec 1.153): the sitemap tree document; tenant read, contentAdmin write, no delete.
seed("websites/wsA", {"tenants": ["t1"], "isArchived": False, "name": "Site A", "nav": [], "hostingSite": "scs-website-54aef", "domain": "https://seeclub.org", "templateVersion": "v1", "lastPublishedVersion": "sites/scs-website-54aef/versions/v1"})
seed("websites/wsA/publishes/pub1", {"tenants": ["t1"], "state": "done", "startedBy": "pC", "startedAt": "2026-11-10T10:00:00.000Z"})
# presentations (spec 2.175): members read published, contentAdmin/admin read + write all.
seed("presentations/pPub", {"tenants": ["t1"], "isArchived": False, "isPublished": True, "name": "Pub"})
seed("presentations/pDraft", {"tenants": ["t1"], "isArchived": False, "isPublished": False, "name": "Draft"})
# fork-on-edit (D-BB-8): shared catalogue-owned menu docs a tenant may detach itself from.
seed("categories/sysCat", {"tenants": ["system"], "isArchived": False, "name": "SysCat"})
seed("menuItems/shared1", {"tenants": ["t1", "t2"], "isArchived": False, "name": "shared1", "label": "L"})
seed("menuItems/shared2", {"tenants": ["t1", "t2"], "isArchived": False, "name": "shared2", "label": "L"})
seed("menuItems/shared3", {"tenants": ["t1", "t2"], "isArchived": False, "name": "shared3", "label": "L"})
# privacy 1.19 Phase 4: address-directory projection — CF-written, tenant-readable.
seed("address-directory/t1_person.pA", {"tenants": ["t1"], "isArchived": False,
                                        "parentKey": "person.pA", "favEmail": "a@t1.ch"})
seed("address-directory/t2_person.pB", {"tenants": ["t2"], "isArchived": False,
                                        "parentKey": "person.pB", "favEmail": "b@t2.ch"})
# privacy 1.19 Phase 4 (the lock): raw addresses — owner pA, other person pO, cross-tenant pX
seed("addresses/adrA_email", {"tenants": ["t1"], "isArchived": False, "isFavorite": True,
                              "parentKey": "person.pA", "addressChannel": "email", "email": "a@t1.ch"})
seed("addresses/adrA_ssn",   {"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                              "parentKey": "person.pA", "addressChannel": "ssn", "ssn": "7561111111111"})
seed("addresses/adrO_email", {"tenants": ["t1"], "isArchived": False, "isFavorite": True,
                              "parentKey": "person.pO", "addressChannel": "email", "email": "o@t1.ch"})
seed("addresses/adrO_ssn",   {"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                              "parentKey": "person.pO", "addressChannel": "ssn", "ssn": "7562222222222"})
seed("addresses/adrO_dod",   {"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                              "parentKey": "person.pO", "addressChannel": "dod", "dod": "20240115"})
seed("addresses/adrX_email", {"tenants": ["t2"], "isArchived": False, "isFavorite": True,
                              "parentKey": "person.pX", "addressChannel": "email", "email": "x@t2.ch"})
# spec 1.193: rows shared with a foreign tenant (t2) after the duplicate merge
seed("addresses/adrS_email",  {"tenants": ["t1", "t2"], "collectedBy": ["t2"], "isArchived": False, "isFavorite": True,
                               "parentKey": "person.pO", "addressChannel": "email", "email": "s@x.ch"})
seed("addresses/adrS2_email", {"tenants": ["t1", "t2"], "collectedBy": ["t2"], "isArchived": False, "isFavorite": True,
                               "parentKey": "person.pO", "addressChannel": "email", "email": "s2@x.ch"})
seed("addresses/adrAS_email", {"tenants": ["t1", "t2"], "isArchived": False, "isFavorite": True,
                               "parentKey": "person.pA", "addressChannel": "email", "email": "as@x.ch"})
# D-P4-3: competition-levels keep full dateOfBirth — privileged-only read
seed("competition-levels/clA", {"tenants": ["t1"], "isArchived": False,
                                "personKey": "pA", "dateOfBirth": "20000101"})
# spec 1.22: event image folders
seed("folders/fOpen",   {"tenants": ["t1"], "isArchived": False, "name": "Event",  "membersMayUpload": True,  "ownerKey": "pC"})
seed("folders/fClosed", {"tenants": ["t1"], "isArchived": False, "name": "Closed", "membersMayUpload": False, "ownerKey": "pC"})
seed("folders/fMine",   {"tenants": ["t1"], "isArchived": False, "name": "Mine",   "membersMayUpload": True,  "ownerKey": "pA"})
seed("docs/dOwnA",   {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fOpen"], "fullPath": "a.jpg"})
seed("docs/dOtherC", {"tenants": ["t1"], "isArchived": False, "authorKey": "pC", "folderKeys": ["fOpen"], "fullPath": "c.jpg"})
seed("docs/dInMine", {"tenants": ["t1"], "isArchived": False, "authorKey": "pC", "folderKeys": ["fMine"], "fullPath": "m.jpg"})
# fix-review: doc owned/authored by neither userC (contentAdmin) nor userD (admin) —
# authorKey pA, folder fMine owned by pA — so the delete-asymmetry test isolates the
# isAdmin()-only bypass (see task-4-report.md fix-report deviation note).
seed("docs/dForD",  {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fMine"], "fullPath": "d.jpg"})
# spec 1.115 §7.2: learningRoom folder (owner pA, members may upload) + docs in it and in a normal folder
seed("folders/fRoom", {"tenants": ["t1"], "isArchived": False, "name": "Room", "membersMayUpload": True, "ownerKey": "pA", "learningRoom": True})
seed("docs/dRoomAuth",  {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fRoom"], "fullPath": "r1"})
seed("docs/dRoomAuth2", {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fRoom"], "fullPath": "r2"})
seed("docs/dRoomOther", {"tenants": ["t1"], "isArchived": False, "authorKey": "pC", "folderKeys": ["fRoom"], "fullPath": "r3"})
seed("docs/dRoomAdm",    {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fRoom"], "fullPath": "r4"})
seed("docs/dRoomPriv",   {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fRoom"], "fullPath": "r5"})
seed("docs/dRoomCADel",  {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fRoom"], "fullPath": "r6"})
seed("docs/dNormA",     {"tenants": ["t1"], "isArchived": False, "authorKey": "pA", "folderKeys": ["fOpen"], "fullPath": "nm"})
seed("folders/fPlain",  {"tenants": ["t1"], "isArchived": False, "name": "Plain", "ownerKey": "pA"})
seed("folders/fRoomDelOwn",  {"tenants": ["t1"], "isArchived": False, "name": "RDO", "ownerKey": "pA", "learningRoom": True})
seed("folders/fRoomDelPriv", {"tenants": ["t1"], "isArchived": False, "name": "RDP", "ownerKey": "pA", "learningRoom": True})
seed("folders/fRoomDelCA",   {"tenants": ["t1"], "isArchived": False, "name": "RDC", "ownerKey": "pA", "learningRoom": True})
seed("folders/fT2", {"tenants": ["t2"], "isArchived": False, "name": "T2", "membersMayUpload": True, "ownerKey": "pB"})
# spec 1.190 §5.5–5.8 (macOS file sync): a member may version, archive, move, add to and restore
# colleagues' files in folders they may upload into. All docs by pC; caller is plain member userA (pA).
seed("users/uidG2", {"tenants": ["t2"], "roles": {}, "firstName": "G2", "personKey": "pG2"})
for _fk, _may in [("fUp", True), ("fUp2", True), ("fUp3", True), ("fUp4", True), ("fNo", False)]:
    seed(f"folders/{_fk}", {"tenants": ["t1"], "isArchived": False, "name": _fk, "membersMayUpload": _may, "ownerKey": "pC"})
for _dk, _fks, _arch in [("dCol", ["fUp"], False), ("dColArc", ["fUp"], False), ("dColMv", ["fUp"], False),
                         ("dColAdd", ["fUp"], False), ("dTwo", ["fUp", "fUp2"], False),
                         ("dTwoRm", ["fUp", "fUp2"], False), ("dThree", ["fUp", "fUp2", "fUp3"], False),
                         ("dNo", ["fNo"], False), ("dAVer", ["fUp"], False),
                         ("dRoomCol", ["fRoom"], False), ("dRoomTwo", ["fRoom", "fUp"], False),
                         ("dRoomGone", ["fRoom"], True),
                         ("dFour", ["fUp", "fUp2", "fUp3", "fUp4"], False), ("dGone", ["fUp"], True),
                         ("dGoneTwo", ["fUp", "fUp2"], True), ("dGoneNo", ["fNo"], True),
                         ("dGoneUp", ["fUp"], True), ("dFolderless", [], False),
                         ("dIdxRm", ["fUp", "fUp2"], False), ("dIdxMv", ["fUp"], False),
                         ("dIdxAdd", ["fUp"], False), ("dIdxGone", ["fUp"], True)]:
    seed(f"docs/{_dk}", {"tenants": ["t1"], "isArchived": _arch, "authorKey": "pA" if _dk == "dAVer" else "pC", "folderKeys": _fks,
                         "fullPath": _dk, "title": _dk, "priorVersionKey": ""})
for _dk in ("dShared", "dSharedDet"):
    seed(f"docs/{_dk}", {"tenants": ["t1", "t2"], "isArchived": False, "authorKey": "pC", "folderKeys": ["fUp"],
                         "fullPath": _dk, "title": _dk, "priorVersionKey": ""})
# final review C1: a folder the caller owns (no member uploads) must not become the first folder of a
# colleague's doc — the folder-owner rows would then hand them its metadata and a hard delete.
seed("folders/fOwnA", {"tenants": ["t1"], "isArchived": False, "name": "fOwnA", "membersMayUpload": False, "ownerKey": "pA"})
seed("folders/fUpT2", {"tenants": ["t2"], "isArchived": False, "name": "fUpT2", "membersMayUpload": True, "ownerKey": "pB"})
for _dk, _fks, _arch, _ak, _ts in [("dTakeMv", ["fUp"], False, "pC", ["t1"]), ("dTakeAdd", ["fUp"], False, "pC", ["t1"]),
                                   ("dTakeRm", ["fUp", "fOwnA"], False, "pC", ["t1"]),
                                   ("dTakeReorder", ["fUp", "fOwnA"], False, "pC", ["t1"]),
                                   ("dTakeGone", ["fUp"], True, "pC", ["t1"]),
                                   ("dMineMv", ["fUp"], False, "pA", ["t1"]),
                                   ("dFirstRm", ["fUp", "fUp2"], False, "pC", ["t1"]),
                                   ("dRoomSecond", ["fUp", "fRoom"], False, "pC", ["t1"]),
                                   ("dT2Only", ["fUpT2"], False, "pC", ["t2"]),
                                   ("dClosedA", ["fClosed"], False, "pA", ["t1"]),
                                   ("dClosedDetA", ["fClosed"], False, "pA", ["t1", "t2"]),
                                   ("dThreeClosedA", ["fUp", "fUp2", "fClosed"], False, "pA", ["t1"]),
                                   ("dThreeClosedDetA", ["fUp", "fUp2", "fClosed"], False, "pA", ["t1", "t2"]),
                                   ("dOwnFolderArc", ["fOwnA", "fUp2", "fNo"], False, "pC", ["t1"]),
                                   ("dOwnFolderDet", ["fOwnA", "fUp2", "fNo"], False, "pC", ["t1", "t2"])]:
    seed(f"docs/{_dk}", {"tenants": _ts, "isArchived": _arch, "authorKey": _ak, "folderKeys": _fks,
                         "fullPath": _dk, "title": _dk, "priorVersionKey": ""})
# privacy 1.19 Phase 5B: erasure-log — CF-written evidence, tenant-admin read only.
seed("erasure-log/elA", {"tenants": ["t1"], "isArchived": False, "tenantId": "t1",
                         "executedAt": "20260729120000", "pseudonym": "Gel\u00f6schtes Mitglied #abc12345",
                         "counts": {"sessions": 3}, "trigger": "self"})
# spec 1.47: tenant-allocation-log \u2014 CF-written evidence, tenant-admin read only.
seed("tenant-allocation-log/taA", {"tenants": ["t1"], "isArchived": False, "tenantId": "t1",
                                   "targetTenantId": "t2", "direction": "grant",
                                   "modelType": "person", "subjectKey": "p1"})
# feature-building-blocks (2026-08-01): feature-rollout is GLOBAL, no tenants[] field \u2014
# operator-owned, CF-only write. featureEvents is its append-only audit trail, same shape.
seed("feature-rollout/blockX", {"availability": "beta", "allowTenants": ["t1"], "denyTenants": [],
                                "reason": "In geschlossener Beta", "updatedAt": "20260801000000", "updatedBy": "op"})
seed("featureEvents/evA", {"tenantId": "t1", "block": "blockX", "op": "enable",
                           "at": "20260801000000", "by": "op"})
# avatars: the AvatarService bulk stream (tenants array-contains) mixes person and
# non-person docs — both must pass the read rule or the whole query is denied and
# every avatar in the app silently falls back to the default icon.
seed("avatars/t1.person.pSeed", {"tenants": ["t1"], "isArchived": False,
                                 "storagePath": "tenant/t1/person/pSeed/avatar/a.jpg"})
seed("avatars/t1.org.oSeed",    {"tenants": ["t1"], "isArchived": False,
                                 "storagePath": "tenant/t1/org/oSeed/avatar/a.jpg"})
# the shared default: a bare doc id every tenant falls back to.
seed("avatars/person.pShared",  {"tenants": ["system"], "isArchived": False,
                                 "storagePath": "tenant/t1/person/pShared/avatar/a.jpg"})
# app-config: enabledFeatures is a BILLING boundary (1.32 §8.5) — the tenant's own admins
# may keep editing everything else in their config, but not the paid-add-on subset.
# C4 / 1.29 — the 3LS escalation queue. Admin-read only, and NOBODY writes it from a client:
# the classification decides free vs. chargeable and is audited (reason + author), which only the
# `classifyTicket` callable can require. Seeded in t1 so the cross-tenant case has something to miss.
seed("tickets/tk1", {"tenants": ["t1"], "isArchived": False, "partnerKey": "p1",
                     "name": "Mitgliederliste laedt nicht", "appVersion": "7.11.0",
                     "status": "submitted", "classification": "unclassified", "classifiedBy": ""})

# External office integration: provider-tokens is server-only; connections/external-docs are
# client-read (owner / tenant admin), never client-written.
seed("provider-tokens/ptA", {"sealed": "x"})
seed("provider-tokens/pending_abc", {"sealed": "y", "tenants": ["t1"]})
seed("provider-connections/pcA", {"tenants": ["t1"], "isArchived": False, "ownerUid": "uidA",
                                  "ownerPersonKey": "pA", "accountEmail": "a@x.ch", "status": "active"})
seed("external-docs/edA", {"tenants": ["t1"], "isArchived": False, "ownerPersonKey": "pA",
                           "connectionKey": "pcA", "fileId": "f1"})

seed("app-config/t1", {"tenantId": "t1", "gitOrg": "openkring",
                       "appDomain": "app.t1.ch", "appTitle": "T1",
                       "enabledFeatures": ["calevent", "task"]})

# app-status/chat (spec 1.107): global chat switch, signed-in read, any admin writes
seed("app-status/chat", {"blocked": False, "message": ""})

# platform-config (spec 1.149): 'billing' readable by any signed-in user, 'billing-private' (excludedUids) by nobody
seed("platform-config/billing", {"operatorTenantId": "bka", "accountingTenantId": "bka"})
seed("platform-config/billing-private", {"excludedUids": ["uidA"]})

# emailEvents (1.101 phase 5): webhook-written telemetry, operator-only read
seed("emailEvents/ev1", {"event": "delivery", "email": "x@example.org", "expiresAt": "20261101"})
# gemini cost counting (spec 1.231): plain documents, no tenants field
seed("gemini-usage/2026-12", {"month": "2026-12", "costUsd": 1})
seed("gemini-control/state", {"budgetChf": 20})
seed("gemini-index-queue/q1", {"storagePath": "x", "tenantId": "t1"})

# webhook-events (spec 1.142): Admin-SDK only, no client may read or write
seed("webhook-events/we1", {"clientId": "fake", "type": "fake", "tenants": ["t1"], "state": "received"})

# alias (spec 2026-08-22): `aliases` ist CF-write-only, und der Grund ist NICHT die Rolle.
# Die Document-ID ist deterministisch (<tenant>__<space>__<alias>), also wuerde ein
# Client-setDoc einen bestehenden — womoeglich GEDRUCKTEN — Alias still ueberschreiben
# statt zu kollidieren. Nur .create() des Admin SDK wirft. Deshalb pruefen die Faelle
# unten ausdruecklich auch den ADMIN, nicht nur das einfache Mitglied.
# aliasSpaces ist Konfiguration (admin, nie loeschbar), aliasEvents traegt Klickdaten.
seed("aliasSpaces/as1", {"tenants": ["t1"], "isArchived": False, "name": "qr",
                         "kind": "redirect", "isEnabled": True, "roleNeeded": "privileged"})
seed("aliasSpaces/as2", {"tenants": ["t2"], "isArchived": False, "name": "qr",
                         "kind": "redirect", "isEnabled": True, "roleNeeded": "privileged"})
seed("aliases/t1__qr__ab3x4y", {"tenants": ["t1"], "isArchived": False, "space": "qr",
                                "alias": "Ab3x4y", "targetType": "url",
                                "targetUrl": "https://seeclub.org", "createdBy": "person.pA",
                                "isEnabled": True, "useCount": 0})
seed("aliases/t2__qr__zz9k1m", {"tenants": ["t2"], "isArchived": False, "space": "qr",
                                "alias": "Zz9k1m", "targetType": "url",
                                "targetUrl": "https://example.org", "createdBy": "person.pB",
                                "isEnabled": True, "useCount": 0})
seed("aliasStats/t1__qr__ab3x4y__2026-08-22", {"tenants": ["t1"], "isArchived": False,
                                               "aliasKey": "t1__qr__ab3x4y", "count": 3})
seed("aliasEvents/ev1", {"tenants": ["t1"], "isArchived": False,
                         "aliasKey": "t1__qr__ab3x4y", "ipHash": "deadbeef", "uid": "uidA"})
# diary-import feature (2026-08): authorKey is the AUTH UID (not personKey, unlike docs.authorKey)
# — a private diary/import run is readable and writable only by its own author, admin included.
seed("diaries/diA", {"tenants": ["t1"], "authorKey": "uidA", "date": "20260101"})
# spec 1.114 §3: diary READ is owner-only without a tenant clause, so the owner's entry in another
# tenant is still readable to them (the client drops it in memory). diaryAlbums use the same rule.
seed("diaries/diA_t2", {"tenants": ["t2"], "authorKey": "uidA", "date": "20260105"})
seed("diaryAlbums/t1__uidA__event__anrudern", {"tenants": ["t1"], "authorKey": "uidA", "kind": "event",
     "slug": "anrudern", "title": "Anrudern", "isArchived": False})
seed("diaryAlbums/t1__uidA__event__alt", {"tenants": ["t1"], "authorKey": "uidA", "kind": "event",
     "slug": "alt", "title": "Alt", "isArchived": True})
seed("diaryImports/impA", {"tenants": ["t1"], "authorKey": "uidA", "phase": "done"})

# bank import (spec 1.60): treasurer config + client-written staging rows
seed("users/uidT", {"tenants": ["t1"], "roles": {"treasurer": True}, "firstName": "T", "personKey": "pT"})
seed("bank-import-rows/rowOpen",   {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "importKey": "rowOpen", "status": "mapped", "bookingKey": ""})
seed("bank-import-rows/rowPosted", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "importKey": "rowPosted", "status": "posted", "bookingKey": "bank-rowPosted"})
seed("bank-rules/ruleA",           {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "term": "google", "active": True})
# Umlagen (spec 1.65 D24): treasurer/admin only, archived never deleted
seed("cost-allocations/allocA", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "fiscalYear": 2026, "title": "Umlage Clubhaus"})
seed("cost-centers/ccA", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "name": "Clubhaus", "id": "4"})

# Trainer-Abrechnung (spec 1.167 §6): rates and amounts are salary-like personal data — the trainer
# (own), treasurer, admin and privileged of the tenant read; only the trainer writes open entries.
# Trainer Tr (pTr, no role) has agreement taA (books t1); Tr2 (pTr2) has no profile yet.
seed("users/uidTr",  {"tenants": ["t1"], "roles": {}, "firstName": "Tr", "personKey": "pTr"})
seed("users/uidTr2", {"tenants": ["t1"], "roles": {}, "firstName": "Tr2", "personKey": "pTr2"})
def tr_service(key, archived=False):
    return {"key": key, "name": key.capitalize(), "unit": "hour", "accountKey": "", "costCenterKey": "",
            "vatCodeKey": "", "isArchived": archived,
            "rates": [{"validFrom": "20260101", "amount": {"amount": 6000, "currency": "CHF", "periodicity": "one-time"}}]}
def tr_agreement(person="pTr", **extra):
    d = {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "personKey": person,
         "validFrom": "20260101", "validTo": "", "selfEmployedConfirmed": True, "payablesNote": "",
         # index 2 proves the service lookup is not limited to the first entry
         "services": [tr_service("training"), tr_service("old", archived=True), tr_service("regatta")]}
    d.update(extra)
    return d
seed("persons/pTr", {"tenants": ["t1"], "isArchived": False, "lastName": "Tr"})
seed("trainer-agreements/taA",        tr_agreement())
seed("trainer-agreements/taEnded",    tr_agreement(validTo="20260331"))
seed("trainer-agreements/taInactive", tr_agreement(selfEmployedConfirmed=False))
seed("trainer-agreements/taArchived", tr_agreement(isArchived=True))
seed("trainer-agreements/taOther",    tr_agreement(person="pA"))
seed("trainer-agreements/taA2",       tr_agreement())  # a second valid agreement of pTr
def work_entry(**extra):
    d = {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "personKey": "pTr",
         "agreementKey": "taA", "date": "20260615", "calEventKey": "", "label": "Bootshaus",
         "serviceKey": "training", "quantity": 1.5, "state": "open", "invoiceKey": ""}
    d.update(extra)
    return d
seed("work-entries/weOpen", work_entry())
seed("work-entries/weEdit", work_entry())
seed("work-entries/weKeep", work_entry())
seed("work-entries/weInv",  work_entry(state="invoiced", invoiceKey="tiA"))
seed("trainer-profiles/pTr", {"tenants": ["t1"], "isArchived": False, "companyName": "Jucker Sport",
                              "contactName": "Tr", "numberTemplate": "{yy}{mm}", "nextNumber": 3,
                              "paymentTermDays": 30, "showQrSlip": True})
# a profile the server has not yet attached to any tenant
seed("trainer-profiles/pTrNew", {"tenants": [], "isArchived": False, "companyName": "", "nextNumber": 1})
# trainer invoices under the trainerInvoiceKey format (<agreementKey>_<YYYYMM>): July sent, August rejected
seed("trainer-invoices/taA_202607", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1",
                                     "personKey": "pTr", "agreementKey": "taA", "month": "2026-07",
                                     "invoiceNo": "2607", "total": 9000, "state": "sent"})
seed("trainer-invoices/taA_202608", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1",
                                     "personKey": "pTr", "agreementKey": "taA", "month": "2026-08",
                                     "invoiceNo": "2608", "total": 9000, "state": "rejected"})
seed("trainer-invoices/tiA", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1",
                              "personKey": "pTr", "agreementKey": "taA", "month": "2026-05",
                              "invoiceNo": "2605", "total": 9000, "state": "sent"})

# login-id (spec 1.71): a same-tenant user WITH a Benutzername already set, so an admin
# editing something else on the doc can be checked for leaving loginId untouched.
seed("users/uidL", {"tenants": ["t1"], "roles": {}, "firstName": "L", "personKey": "pL", "loginId": "max_mueller"})

# tasks (spec 1.72): author pE, assignee pA; only privileged may change the author, and a
# restore reopens a completed task (isArchived + state + completionDate in one write).
seed("tasks/tkA",    {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "Task A",
                      "author": {"key": "pE", "name1": "E"}, "assignee": {"key": "pA", "name1": "A"},
                      "state": "planned", "completionDate": ""})
# «Aufgabe delegieren»: delegator must be the caller, with an assignee change in the same write
seed("tasks/tkDel",  {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "Task Del",
                      "author": {"key": "pE", "name1": "E"}, "assignee": {"key": "pA", "name1": "A"},
                      "state": "planned", "completionDate": ""})
seed("tasks/tkArch", {"tenants": ["t1"], "isArchived": True, "shareKey": "", "name": "Done",
                      "author": {"key": "pE", "name1": "E"}, "state": "done", "completionDate": "20260801"})
# closed-group tasks (spec 1.75): gClosed is chatMode 'members', gOpen is not.
seed("groups/gOpen",   {"tenants": ["t1"], "chatMode": "ask"})
seed("groups/gClosed", {"tenants": ["t1"], "chatMode": "members"})
# group writes (spec 1.115 §7.2): adminKeys is the server-maintained mirror of admins[].key.
# pE is admin of gAdm/gShared by adminKeys; gBlank carries an empty key; uidN/uidN2 have no personKey.
seed("groups/gAdm",    {"tenants": ["t1"], "name": "Adm", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
seed("groups/gShared", {"tenants": ["t1", "t2"], "name": "Shared", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
seed("groups/gBlank",  {"tenants": ["t1"], "name": "Blank", "admins": [{"key": ""}], "adminKeys": [""]})
seed("users/uidN",  {"tenants": ["t1"], "roles": {}, "firstName": "N"})
seed("users/uidN2", {"tenants": ["t1"], "roles": {}, "firstName": "N2", "personKey": ""})
# list section (spec 1.195 §5): memberKeys is the server-maintained mirror of the active memberships.
# pA is a member of gList, pE its admin (not a member); pM (memberAdmin, not privileged) is neither.
# liDelA / liDelC are separate docs so the two DELETE cases do not depend on each other.
seed("groups/gList", {"tenants": ["t1"], "name": "Liste", "memberKeys": ["pA"], "adminKeys": ["pE"]})
def list_item(name, list_key="sL", group_key="gList", tenants=("t1",), creator="pA"):
    return {"tenants": list(tenants), "isArchived": False, "name": name, "index": "", "listKey": list_key,
            "groupKey": group_key, "completedAt": "", "createdBy": {"key": creator, "name1": creator}}
seed("listItems/liA",    list_item("Milch"))
seed("listItems/liDelA", list_item("Brot"))
seed("listItems/liDelC", list_item("Eier"))
seed("listItems/liOpen", list_item("Offen", list_key="sOpen", group_key=""))
seed("listItems/liT2",   list_item("Fremd", list_key="sT2", group_key="", tenants=("t2",)))
# groupKey naming a group that does not exist, and a t2-only group whose memberKeys lists pA (a t1 user)
# group memberships feed memberKeys (spec 1.195 §5): only memberAdmin / privileged / group admin write them
def group_membership(member="pA", org="gList", org_type="group"):
    return {"tenants": ["t1"], "isArchived": False, "memberKey": member, "memberModelType": "person",
            "orgKey": org, "orgModelType": org_type, "memberName2": "x"}
seed("memberships/mgA", group_membership())
seed("memberships/moA", group_membership(org="o1", org_type="org"))
seed("groups/gListT2", {"tenants": ["t2"], "name": "Liste t2", "memberKeys": ["pA"], "adminKeys": []})
seed("listItems/liGone", list_item("Weg", list_key="sGone", group_key="gMissing"))
seed("listItems/liFgn",  list_item("Fremdgruppe", list_key="sFgn", group_key="gListT2"))
# training courses (spec 1.132 §6.1): pE is admin of the course group gCourse; pT2 trains c1, pR is
# responsible for c1. trainerKeys/responsibleKeys are the server-maintained mirrors (Task 8 trigger).
# uidCT, not uidT2: that uid is the tracker-trip user further down.
seed("users/uidCT", {"tenants": ["t1"], "roles": {}, "firstName": "CT", "personKey": "pT2"})
seed("users/uidR",  {"tenants": ["t1"], "roles": {}, "firstName": "R", "personKey": "pR"})
seed("users/uidEA", {"tenants": ["t1"], "roles": {"eventAdmin": True}, "firstName": "EA", "personKey": "pEA"})
seed("groups/gCourse", {"tenants": ["t1"], "name": "Kursgruppe", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
def course(locked=False, group="gCourse", trainers=("pT2",), responsibles=("pR",)):
    return {"tenants": ["t1"], "isArchived": False, "name": "Kurs", "groupKey": group,
            "trainerKeys": list(trainers), "responsibleKeys": list(responsibles), "isLocked": locked}
seed("courses/c1",      course())
seed("courses/cLocked", course(locked=True))
seed("courses/c2",      course(group="gNone", trainers=("pX2",), responsibles=("pR2",)))  # foreign course, missing group
seed("courses/cMut",    course())  # the course the ALLOW-ing course writes mutate
seed("courses/c1/finance/settings", {"accountingTenantId": "t1", "accountKey": "", "eligible": []})
seed("calevents/evC",      {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "attendees": []})
seed("calevents/evC2",     {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "attendees": []})
seed("calevents/evC3",     {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "attendees": []})
seed("calevents/evL",      {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "cLocked", "attendees": []})
seed("calevents/evFree",   {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evFree2",  {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evFree3",  {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evFree4",  {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evLegacy", {"tenants": ["t1"], "isArchived": False, "name": "Alt"})  # pre-1.132: no courseKey field
seed("calevents/evT2",     {"tenants": ["t2"], "isArchived": False, "name": "Fremd", "courseKey": ""})
# fix round 1: uidGA (t1, person pGA) admins gOther (t1) and gT2Only — a group that exists ONLY in t2.
seed("users/uidGA", {"tenants": ["t1"], "roles": {}, "firstName": "GA", "personKey": "pGA"})
seed("groups/gOther",  {"tenants": ["t1"], "name": "Andere", "admins": [{"key": "pGA"}], "adminKeys": ["pGA"]})
seed("groups/gT2Only", {"tenants": ["t2"], "name": "Nur t2", "admins": [{"key": "pGA"}], "adminKeys": ["pGA"]})
seed("groups/gCourse2", {"tenants": ["t1"], "name": "Kursgruppe 2", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
seed("courses/cCross", course(group="gT2Only", trainers=(), responsibles=()))  # t1 course on a t2-only group
seed("courses/cCross/finance/settings", {"accountingTenantId": "t1", "accountKey": "", "eligible": []})
seed("courses/c3",     course(group="gCourse2", trainers=(), responsibles=()))  # another course pE admins
seed("courses/cMove",  course())  # the course the group-move ALLOW mutates
seed("calevents/evC4",       {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1"})
seed("calevents/evC4Org",    {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1",
                              "calendars": ["gCourse"], "responsiblePersons": [{"key": "pA"}]})
seed("calevents/evC4Cal",    {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1",
                              "calendars": ["gCourse"], "responsiblePersons": [{"key": "pA"}]})
seed("calevents/evCross",    {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "cCross"})
seed("calevents/evDel1",     {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1"})
seed("calevents/evDel2",     {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1"})
seed("calevents/evArch1",    {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1"})
seed("calevents/evArch2",    {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1"})
seed("calevents/evFreeDel",  {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evFreeArch", {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": ""})
seed("calevents/evLegacyArch", {"tenants": ["t1"], "isArchived": False, "name": "Alt"})
seed("calevents/evLegacyDel",  {"tenants": ["t1"], "isArchived": False, "name": "Alt"})
# final fix wave (spec 1.132): cancelling a course event is like archiving it
seed("calevents/evCancel1",   {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "state": "definitive"})
seed("calevents/evCancel2",   {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "state": "definitive"})
seed("calevents/evCancelOff", {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "c1", "state": "cancelled"})
seed("calevents/evCancelL",   {"tenants": ["t1"], "isArchived": False, "name": "Training", "courseKey": "cLocked", "state": "definitive"})
seed("calevents/evCancelFree", {"tenants": ["t1"], "isArchived": False, "name": "Frei", "courseKey": "", "state": "definitive"})
# function-written course tasks (spec 1.132 §7.5): the responsible pR is the assignee; tkCourseNull carries the
# author shape the first implementation wrote (null), tkCourseSys the system avatar of the other function tasks.
seed("tasks/tkCourseNull", {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "Kurs abschliessen",
                            "author": None, "assignee": {"key": "pR", "name1": "R"},
                            "state": "initial", "completionDate": ""})
seed("tasks/tkCourseSys",  {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "Kurs abschliessen",
                            "author": {"key": "", "name1": "System", "label": "System", "modelType": "user"},
                            "assignee": {"key": "pR", "name1": "R"}, "state": "initial", "completionDate": ""})
for i in range(12):
    seed(f"calevents/evBatch{i:02d}", {"tenants": ["t1"], "isArchived": False, "name": "Serie", "courseKey": ""})
for key, okey in [("gOpen", "tkOpen"), ("gClosed", "tkClosed"), ("meeting.m1", "tkMeet"), ("gNone", "tkNone")]:
    seed(f"tasks/{okey}", {"tenants": ["t1"], "isArchived": False, "shareKey": key, "name": okey,
                           "author": {"key": "pE", "name1": "E"}, "assignee": {"key": "pZ", "name1": "Z"},
                           "state": "planned", "completionDate": ""})
# function-written OCR review task (createReviewTask): assignee is the treasurer pT (not privileged).
# tkOcrNull carries the author shape written until 2026-11-02 (null), tkOcrSys the system avatar now written.
seed("tasks/tkOcrNull", {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "OCR: Beleg prüfen",
                         "author": None, "assignee": {"key": "pT", "name1": "T", "modelType": "person"},
                         "state": "initial", "completionDate": ""})
seed("tasks/tkOcrSys",  {"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "OCR: Beleg prüfen",
                         "author": {"key": "", "name1": "System", "name2": "", "label": "System", "modelType": "user"},
                         "assignee": {"key": "pT", "name1": "T", "modelType": "person"},
                         "state": "initial", "completionDate": ""})

# expenses: carry the payee's IBAN — treasurer/admin, author (userId) and payee (payeeKey) only.
seed("expenses/exOwnA",    {"tenants": ["t1"], "isArchived": False, "userId": "uidA", "payeeKey": "", "iban": "CH00"})
seed("expenses/exForE",    {"tenants": ["t1"], "isArchived": False, "userId": "uidT", "payeeKey": "pE",
                            "transferTo": "member", "iban": "CH11"})
seed("expenses/exForeign", {"tenants": ["t1"], "isArchived": False, "userId": "uidC", "payeeKey": "", "iban": "CH22"})

A, B, C, D = jwt("uidA"), jwt("uidB"), jwt("uidC"), jwt("uidD")
E, M, P = jwt("uidE"), jwt("uidM"), jwt("uidP")
T = jwt("uidT")
TR, TR2 = jwt("uidTr"), jwt("uidTr2")  # trainers pTr / pTr2 (spec 1.167)
seed("users/uidW", {"tenants": ["t1", "t2"], "roles": {}, "firstName": "W", "personKey": "pW"})
seed("users/uidX", {"tenants": ["t1", "t2"], "roles": {"admin": True}, "firstName": "X", "personKey": "pX"})
X = jwt("uidX")
seed("users/uidU", {"tenants": ["t1"], "roles": {"auditor": True}, "firstName": "U", "personKey": "pU"})
seed("contracts/cLoanA", {"tenants": ["t1"], "isArchived": False, "name": "Darlehen A",
     "partyPersonKeys": ["pA"], "isStrictlyConfidential": False, "confidentiality": "confidential"})
seed("contracts/cStrict", {"tenants": ["t1"], "isArchived": False, "name": "Streng",
     "partyPersonKeys": [], "isStrictlyConfidential": True, "confidentiality": "strictlyConfidential"})
seed("contracts/cRemoved", {"tenants": ["t1"], "isArchived": False, "name": "Entfernt",
     "partyPersonKeys": [], "isStrictlyConfidential": False, "confidentiality": "confidential"})
seed("contracts/cSystem", {"tenants": ["system"], "isArchived": False, "name": "Shared",
     "partyPersonKeys": [], "isStrictlyConfidential": False, "confidentiality": "confidential"})
seed("contracts/cDocs", {"tenants": ["t1"], "isArchived": False, "name": "Mit Dateien",
     "partyPersonKeys": [], "isStrictlyConfidential": False, "confidentiality": "internal",
     "documents": [{"docKey": "dA", "role": "contract", "title": "V", "docState": "signed"}],
     "remindersSent": ["end:20300101:30"]})
seed("contract-documents/dA", {"tenants": ["t1"], "isArchived": False, "contractKey": "cLoanA",
     "partyPersonKeys": ["pA"], "isStrictlyConfidential": False})
U = jwt("uidU")
seed("users/uidO", {"tenants": ["bka"], "roles": {"admin": True}, "firstName": "O", "personKey": "pO"})
seed("users/uidO2", {"tenants": ["bka"], "roles": {}, "firstName": "O2", "personKey": "pO2"})
seed("users/uidO3", {"tenants": ["bka", "t1"], "roles": {"admin": True}, "firstName": "O3", "personKey": "pO3"})
O, O2, O3 = jwt("uidO"), jwt("uidO2"), jwt("uidO3")
NODOC = jwt("uidNoDoc")  # signed in, but no users/{uid} doc
N, N2 = jwt("uidN"), jwt("uidN2")  # no personKey / empty personKey, no role
T2, R, EA = jwt("uidCT"), jwt("uidR"), jwt("uidEA")  # course trainer pT2, course responsible pR, eventAdmin
GA = jwt("uidGA")  # admin of gOther (t1) and of gT2Only (exists only in t2)
GET, PATCH, POST, DELETE = "GET", "PATCH", "POST", "DELETE"


# ------------------------------------------------------------------ cases ----
# (label, expect_allow, method, path, token, data, mask)
single_cases = [
    # C-2: persons no longer public
    ("anon GET persons/pA -> DENY", False, GET, "persons/pA", None, None, None),
    ("anon GET pages/none -> ALLOW(404)", True, GET, "pages/none", None, None, None),
    # M-8: session userKey can't be forged anonymously; heartbeat still works
    ("anon PATCH sessions forge userKey -> DENY", False, PATCH, "sessions/sX", None,
     body({"isActive": True, "userKey": "forged", "tenants": ["t1"]}), ["userKey"]),
    ("anon PATCH sessions heartbeat -> ALLOW", True, PATCH, "sessions/sX", None,
     body({"isActive": True, "userKey": "", "tenants": ["t1"]}), ["isActive"]),
    # privacy §7.1: sessions carry userEmail — read is admin-only, tenant-scoped
    ("anon GET sessions/sX -> DENY", False, GET, "sessions/sX", None, None, None),
    ("userA(no role) GET sessions/sX -> DENY (was signedIn)", False, GET, "sessions/sX", A, None, None),
    ("userB(admin t2) GET sessions/sX (t1) -> DENY (cross-tenant)", False, GET, "sessions/sX", B, None, None),
    ("userD(admin t1) GET sessions/sX -> ALLOW", True, GET, "sessions/sX", D, None, None),
    # 1.107: app-status/chat is global (no tenants[]): signed-in read, operator (bka) writes
    ("anon GET app-status/chat -> DENY", False, GET, "app-status/chat", None, None, None),
    ("userA(member t1) GET app-status/chat -> ALLOW", True, GET, "app-status/chat", A, None, None),
    ("userA(member t1) PATCH app-status/chat blocked -> DENY", False, PATCH, "app-status/chat", A,
     body({"blocked": True}), ["blocked"]),
    ("userD(admin t1) PATCH app-status/chat blocked -> DENY (operator only)", False, PATCH, "app-status/chat", D,
     body({"blocked": True}), ["blocked"]),
    ("userB(admin t2) PATCH app-status/chat message -> DENY (operator only)", False, PATCH,
     "app-status/chat", B, body({"message": "Wartung"}), ["message"]),
    ("userA(member t1) GET platform-config/billing -> ALLOW", True, GET, "platform-config/billing", A, None, None),
    ("userA(member t1) GET platform-config/billing-private -> DENY", False, GET, "platform-config/billing-private", A, None, None),
    ("userO(admin bka) GET platform-config/billing-private -> DENY (functions only)", False, GET,
     "platform-config/billing-private", O, None, None),
    ("userO(admin bka) PATCH platform-config/billing-private -> DENY", False, PATCH, "platform-config/billing-private", O,
     body({"excludedUids": []}), ["excludedUids"]),
    ("userO(admin bka) PATCH app-status/chat blocked -> ALLOW (operator)", True, PATCH, "app-status/chat", O,
     body({"blocked": True}), ["blocked"]),
    ("userO2(non-admin bka) PATCH app-status/chat -> DENY", False, PATCH, "app-status/chat", O2,
     body({"blocked": True}), ["blocked"]),
    ("userO3(admin bka+t1) PATCH app-status/chat -> DENY (tenants must be exactly bka)", False, PATCH,
     "app-status/chat", O3, body({"blocked": True}), ["blocked"]),
    ("signed-in caller without users doc PATCH app-status/chat -> DENY", False, PATCH, "app-status/chat", NODOC,
     body({"blocked": True}), ["blocked"]),
    ("userD(admin t1) GET app-status/chat -> ALLOW (read unchanged)", True, GET, "app-status/chat", D, None, None),
    ("userD(admin t1) PATCH app-status/other -> DENY (only the chat doc)", False, PATCH,
     "app-status/other", D, body({"blocked": True}), ["blocked"]),
    # 1.101 phase 5: emailEvents is cross-tenant telemetry, operator (bka) reads, nobody writes
    ("userO(admin bka) GET emailEvents/ev1 -> ALLOW (operator)", True, GET, "emailEvents/ev1", O, None, None),
    ("userD(admin t1) GET emailEvents/ev1 -> DENY (operator only)", False, GET, "emailEvents/ev1", D, None, None),
    ("userB(admin t2) GET emailEvents/ev1 -> DENY (operator only)", False, GET, "emailEvents/ev1", B, None, None),
    ("userO2(non-admin bka) GET emailEvents/ev1 -> DENY", False, GET, "emailEvents/ev1", O2, None, None),
    ("userO3(admin bka+t1) GET emailEvents/ev1 -> DENY", False, GET, "emailEvents/ev1", O3, None, None),
    ("signed-in caller without users doc GET emailEvents/ev1 -> DENY", False, GET, "emailEvents/ev1", NODOC, None, None),
    ("anon GET emailEvents/ev1 -> DENY", False, GET, "emailEvents/ev1", None, None, None),
    ("userO(admin bka) GET gemini-usage/2026-12 -> ALLOW (operator)", True, GET, "gemini-usage/2026-12", O, None, None),
    ("userD(admin t1) GET gemini-usage/2026-12 -> DENY", False, GET, "gemini-usage/2026-12", D, None, None),
    ("userA(plain t1) GET gemini-usage/2026-12 -> DENY", False, GET, "gemini-usage/2026-12", A, None, None),
    ("anon GET gemini-usage/2026-12 -> DENY", False, GET, "gemini-usage/2026-12", None, None, None),
    ("userO2(non-admin bka) GET gemini-usage/2026-12 -> DENY", False, GET, "gemini-usage/2026-12", O2, None, None),
    ("userO3(admin bka+t1) GET gemini-usage/2026-12 -> DENY (operator is exactly bka)", False, GET, "gemini-usage/2026-12", O3, None, None),
    ("userO(admin bka) PATCH gemini-usage/2026-12 -> DENY (write:false)", False, PATCH, "gemini-usage/2026-12", O, body({"costUsd": 0}), ["costUsd"]),
    ("userD(admin t1) PATCH gemini-usage/2026-12 -> DENY", False, PATCH, "gemini-usage/2026-12", D, body({"costUsd": 0}), ["costUsd"]),
    ("userO(admin bka) DELETE gemini-usage/2026-12 -> DENY", False, DELETE, "gemini-usage/2026-12", O, None, None),
    ("userO(admin bka) POST gemini-usage -> DENY (create)", False, POST, "gemini-usage?documentId=new1", O, body({"costUsd": 0}), None),
    ("userO(admin bka) GET gemini-control/state -> ALLOW (operator)", True, GET, "gemini-control/state", O, None, None),
    ("userD(admin t1) GET gemini-control/state -> DENY", False, GET, "gemini-control/state", D, None, None),
    ("userA(plain t1) GET gemini-control/state -> DENY", False, GET, "gemini-control/state", A, None, None),
    ("anon GET gemini-control/state -> DENY", False, GET, "gemini-control/state", None, None, None),
    ("userO2(non-admin bka) GET gemini-control/state -> DENY", False, GET, "gemini-control/state", O2, None, None),
    ("userO3(admin bka+t1) GET gemini-control/state -> DENY (operator is exactly bka)", False, GET, "gemini-control/state", O3, None, None),
    ("userO(admin bka) PATCH gemini-control/state -> DENY (write:false)", False, PATCH, "gemini-control/state", O, body({"costUsd": 0}), ["costUsd"]),
    ("userD(admin t1) PATCH gemini-control/state -> DENY", False, PATCH, "gemini-control/state", D, body({"costUsd": 0}), ["costUsd"]),
    ("userO(admin bka) DELETE gemini-control/state -> DENY", False, DELETE, "gemini-control/state", O, None, None),
    ("userO(admin bka) POST gemini-control -> DENY (create)", False, POST, "gemini-control?documentId=new1", O, body({"costUsd": 0}), None),
    ("userO(admin bka) GET gemini-index-queue/q1 -> DENY (server only)", False, GET, "gemini-index-queue/q1", O, None, None),
    ("userD(admin t1) GET gemini-index-queue/q1 -> DENY", False, GET, "gemini-index-queue/q1", D, None, None),
    ("anon GET gemini-index-queue/q1 -> DENY", False, GET, "gemini-index-queue/q1", None, None, None),
    ("userO(admin bka) PATCH gemini-index-queue/q1 -> DENY (write:false)", False, PATCH, "gemini-index-queue/q1", O, body({"costUsd": 0}), ["costUsd"]),
    ("userD(admin t1) PATCH gemini-index-queue/q1 -> DENY", False, PATCH, "gemini-index-queue/q1", D, body({"costUsd": 0}), ["costUsd"]),
    ("userO(admin bka) DELETE gemini-index-queue/q1 -> DENY", False, DELETE, "gemini-index-queue/q1", O, None, None),
    ("userO(admin bka) POST gemini-index-queue -> DENY (create)", False, POST, "gemini-index-queue?documentId=new1", O, body({"costUsd": 0}), None),
    ("userO(admin bka) PATCH emailEvents/ev1 -> DENY (write:false)", False, PATCH, "emailEvents/ev1", O,
     body({"event": "x"}), ["event"]),
    ("userO(admin bka) POST emailEvents -> DENY (write:false)", False, POST, "emailEvents?documentId=evNew", O,
     body({"event": "x"}), None),
    ("userO(admin bka) DELETE emailEvents/ev1 -> DENY (write:false)", False, DELETE, "emailEvents/ev1", O, None, None),
    ("userD(admin t1) GET webhook-events/we1 -> DENY (Admin SDK only)", False, GET, "webhook-events/we1", D, None, None),
    # 1.32 §8.5: enabledFeatures is a billing boundary. Everything else in app-config
    # stays tenant-admin territory; only the paid-add-on subset is server-side.
    ("userD(admin t1) PATCH app-config/t1 gitOrg -> DENY (operator only)", False, PATCH, "app-config/t1", D,
     body({"gitOrg": "bkaiser-org"}), ["gitOrg"]),
    ("userD(admin t1) PATCH app-config/t1 appTitle -> ALLOW", True, PATCH, "app-config/t1", D, body({"appTitle": "Neu"}), ["appTitle"]),
    ("userD(admin t1) PATCH app-config/t1 modelFields -> ALLOW", True, PATCH, "app-config/t1", D, body({"modelFields": {"person": {"title": True}}}), ["modelFields"]),
    ("userD(admin t1) PATCH app-config/t1 hiddenWidgets -> ALLOW", True, PATCH, "app-config/t1", D, body({"hiddenWidgets": ["d-news"]}), ["hiddenWidgets"]),
    ("userP(privileged t1) PATCH app-config/t1 appTitle -> DENY (admin only)", False, PATCH, "app-config/t1", P, body({"appTitle": "x"}), ["appTitle"]),
    ("userO(operator) PATCH app-config/t1 appDomain -> ALLOW", True, PATCH, "app-config/t1", O, body({"appDomain": "app.t1.org"}), ["appDomain"]),
    ("userO(operator) PATCH app-config/t1 enabledFeatures -> DENY (server only)", False, PATCH, "app-config/t1", O, body({"enabledFeatures": ["finance"]}), ["enabledFeatures"]),
    *[(f"userD(admin t1) PATCH app-config/t1 {f} -> DENY (operator only)", False, PATCH, "app-config/t1", D, body({f: v}), [f])
      for f, v in [("appDomain", "evil.ch"), ("emailDomain", "evil.ch"), ("emailProvider", "x"), ("mailtrapPasswordResetTemplate", "x"),
                   ("loginUrl", "/x"), ("passwordResetUrl", "/x"), ("logoUrl", "x"), ("ownerOrgId", "x"), ("ownerUserId", "x"),
                   ("defaultAccountingTenantId", "x"), ("integrations", {"x": True}), ("additionalProcessors", ["x"]),
                   ("personLookupEnabled", True), ("weatherIntervalHours", 1), ("gitRepo", "x"), ("gitOrg", "x"),
                   ("isArchived", True), ("showDebugInfo", True)]],
    ("userD(admin t1) PATCH app-config/t1 enabledFeatures -> DENY (billing boundary)", False,
     PATCH, "app-config/t1", D, body({"enabledFeatures": ["calevent", "task", "finance"]}),
     ["enabledFeatures"]),
    # affectedKeys() reports only CHANGED keys — the AOC editor writing the document back
    # with the same value must keep working, or the whole config screen breaks.
    ("userD(admin t1) PATCH app-config/t1 enabledFeatures unchanged -> ALLOW", True,
     PATCH, "app-config/t1", D, body({"enabledFeatures": ["calevent", "task"]}),
     ["enabledFeatures"]),
    ("userB(admin t2) PATCH app-config/t1 -> DENY (cross-tenant)", False, PATCH,
     "app-config/t1", B, body({"appTitle": "evil"}), ["appTitle"]),
    # External office integration (Drive)
    *[(f"{who} {m} provider-tokens/{d} -> DENY (server-only)", False, m, f"provider-tokens/{d}", t,
       None if m == GET else body({"sealed": "z"}), None if m == GET else ["sealed"])
      for who, t in [("anon", None), ("userA(owner)", A), ("userD(admin t1)", D), ("userE(member)", E)]
      for d in ["ptA", "pending_abc"] for m in [GET, PATCH]],
    ("userA POST provider-tokens new -> DENY", False, POST, "provider-tokens?documentId=ptN", A, body({"sealed": "z"}), None),
    ("anon GET provider-connections/pcA -> DENY", False, GET, "provider-connections/pcA", None, None, None),
    ("userA(owner) GET provider-connections/pcA -> ALLOW", True, GET, "provider-connections/pcA", A, None, None),
    ("userD(admin t1) GET provider-connections/pcA -> ALLOW", True, GET, "provider-connections/pcA", D, None, None),
    ("userE(other member) GET provider-connections/pcA -> DENY", False, GET, "provider-connections/pcA", E, None, None),
    ("userB(admin t2) GET provider-connections/pcA -> DENY (cross-tenant)", False, GET, "provider-connections/pcA", B, None, None),
    ("userA(owner) PATCH provider-connections/pcA -> DENY (functions write)", False, PATCH, "provider-connections/pcA", A, body({"status": "revoked"}), ["status"]),
    ("userD(admin t1) PATCH provider-connections/pcA -> DENY", False, PATCH, "provider-connections/pcA", D, body({"status": "revoked"}), ["status"]),
    ("userA POST provider-connections new -> DENY", False, POST, "provider-connections?documentId=pcN", A,
     body({"tenants": ["t1"], "ownerUid": "uidA"}), None),
    ("userA(owner) DELETE provider-connections/pcA -> DENY", False, DELETE, "provider-connections/pcA", A, None, None),
    ("anon GET external-docs/edA -> DENY", False, GET, "external-docs/edA", None, None, None),
    ("userA(owner person) GET external-docs/edA -> ALLOW", True, GET, "external-docs/edA", A, None, None),
    ("userD(admin t1) GET external-docs/edA -> ALLOW", True, GET, "external-docs/edA", D, None, None),
    ("userE(other member) GET external-docs/edA -> DENY", False, GET, "external-docs/edA", E, None, None),
    ("userN(no personKey) GET external-docs/edA -> DENY", False, GET, "external-docs/edA", N, None, None),
    ("userB(admin t2) GET external-docs/edA -> DENY (cross-tenant)", False, GET, "external-docs/edA", B, None, None),
    ("userA(owner) PATCH external-docs/edA -> DENY (functions write)", False, PATCH, "external-docs/edA", A, body({"autoImport": False}), ["autoImport"]),
    ("userD(admin t1) PATCH external-docs/edA -> DENY", False, PATCH, "external-docs/edA", D, body({"autoImport": False}), ["autoImport"]),
    ("userA POST external-docs new -> DENY", False, POST, "external-docs?documentId=edN", A,
     body({"tenants": ["t1"], "ownerPersonKey": "pA"}), None),
    ("userA(owner) DELETE external-docs/edA -> DENY", False, DELETE, "external-docs/edA", A, None, None),
    # C4 / 1.29: the escalation queue is admin-read, client-write-never
    ("anon GET tickets/tk1 -> DENY", False, GET, "tickets/tk1", None, None, None),
    ("userA(no role) GET tickets/tk1 -> DENY", False, GET, "tickets/tk1", A, None, None),
    ("userP(privileged) GET tickets/tk1 -> DENY (admin only)", False, GET, "tickets/tk1", P, None, None),
    ("userD(admin t1) GET tickets/tk1 -> ALLOW", True, GET, "tickets/tk1", D, None, None),
    ("userB(admin t2) GET tickets/tk1 (t1) -> DENY (cross-tenant)", False, GET, "tickets/tk1", B, None, None),
    # the one that matters: an admin who could write this could bill a partner with no reason
    # on the record, and could hand-edit waitingDays out of the SLA statistics.
    ("userD(admin t1) PATCH tickets/tk1 classification -> DENY (callable only)", False, PATCH,
     "tickets/tk1", D, body({"classification": "misconfiguration"}), ["classification"]),
    # C-1: tenant isolation
    ("userA GET persons/pA (own tenant) -> ALLOW", True, GET, "persons/pA", A, None, None),
    ("userA GET persons/pB (other tenant) -> DENY", False, GET, "persons/pB", A, None, None),
    ("userA GET memberships/mA -> ALLOW", True, GET, "memberships/mA", A, None, None),
    ("userA GET expenses/exOwnA (own) -> ALLOW", True, GET, "expenses/exOwnA", A, None, None),
    ("userA GET expenses/exForeign (another member's) -> DENY", False, GET, "expenses/exForeign", A, None, None),
    ("userE GET expenses/exForE (payee of a member expense) -> ALLOW", True, GET, "expenses/exForE", E, None, None),
    ("userA GET expenses/exForE (neither author nor payee) -> DENY", False, GET, "expenses/exForE", A, None, None),
    ("userP(privileged) GET expenses/exForeign -> DENY", False, GET, "expenses/exForeign", P, None, None),
    ("userT(treasurer) GET expenses/exForeign -> ALLOW", True, GET, "expenses/exForeign", T, None, None),
    ("userD(admin) GET expenses/exForeign -> ALLOW", True, GET, "expenses/exForeign", D, None, None),
    ("userA GET invoices/iA (foreign invoice) -> DENY", False, GET, "invoices/iA", A, None, None),
    ("userA GET invoices/iOwnA (own invoice) -> ALLOW", True, GET, "invoices/iOwnA", A, None, None),
    ("userD(admin t1) GET invoices/iA -> ALLOW", True, GET, "invoices/iA", D, None, None),
    # C-1: self role-escalation blocked
    ("userA PATCH own roles.admin=true -> DENY", False, PATCH, "users/uidA", A,
     body({"roles": {"admin": True}}), ["roles"]),
    ("userA PATCH own firstName -> ALLOW", True, PATCH, "users/uidA", A,
     body({"firstName": "X"}), ["firstName"]),
    ("userA GET userB doc -> DENY", False, GET, "users/uidB", A, None, None),
    # admins are still tenant-scoped
    ("userB(admin t2) GET persons/pB -> ALLOW", True, GET, "persons/pB", B, None, None),
    ("userB(admin t2) GET persons/pA (t1) -> DENY", False, GET, "persons/pA", B, None, None),
    # fcmTokens ownership
    ("userA PUT own fcmToken -> ALLOW", True, PATCH, "users/uidA/fcmTokens/tokA", A,
     body({"token": "x"}), None),
    ("userA PUT userB fcmToken -> DENY", False, PATCH, "users/uidB/fcmTokens/tokB", A,
     body({"token": "x"}), None),
    # create tenant scoping
    ("userA create persons in t1 -> ALLOW", True, POST, "persons?documentId=pNew1", A,
     body({"tenants": ["t1"], "lastName": "N"}), None),
    ("userA create persons in t2 -> DENY", False, POST, "persons?documentId=pNew2", A,
     body({"tenants": ["t2"], "lastName": "N"}), None),
    # CF-only collection: client write denied
    ("userA write invoices -> DENY", False, PATCH, "invoices/iA", A,
     body({"amount": "999"}), ["amount"]),
    # M-7: CMS content writes require the content role (contentAdmin/privileged/admin)
    ("anon GET pages/none (public read) -> ALLOW(404)", True, GET, "pages/none", None, None, None),
    ("userA(no role) create pages -> DENY", False, POST, "pages?documentId=pg1", A,
     body({"tenants": ["t1"], "title": "T"}), None),
    ("userC(contentAdmin) create pages -> ALLOW", True, POST, "pages?documentId=pg2", C,
     body({"tenants": ["t1"], "title": "T"}), None),
    ("userA(no role) create categories -> DENY", False, POST, "categories?documentId=c1", A,
     body({"tenants": ["t1"], "name": "N"}), None),
    ("userC(contentAdmin) create sections -> ALLOW", True, POST, "sections?documentId=s1", C,
     body({"tenants": ["t1"], "type": "article"}), None),
    ("userC(contentAdmin) create pages cross-tenant t2 -> DENY", False, POST, "pages?documentId=pg3", C,
     body({"tenants": ["t2"], "title": "T"}), None),
    # fork-on-edit (D-BB-8): the detach half of the copy-on-write. A contentAdmin may drop
    # its OWN tenant from a shared menu doc — and nothing else, by any other means.
    ("userC(contentAdmin) detach own tenant from shared menu -> ALLOW", True, PATCH,
     "menuItems/shared1", C, body({"tenants": ["t2"]}), ["tenants"]),
    ("userC drops the OTHER tenant instead -> DENY", False, PATCH,
     "menuItems/shared2", C, body({"tenants": ["t1"]}), ["tenants"]),
    ("userC detaches AND edits the label in one write -> DENY", False, PATCH,
     "menuItems/shared3", C, body({"tenants": ["t2"], "label": "Renamed"}), ["tenants", "label"]),
    ("userA(no content role) detaches own tenant -> DENY", False, PATCH,
     "menuItems/shared3", A, body({"tenants": ["t2"]}), ["tenants"]),
    # forkModel for a tenant that reads a category only through `system`: the copy is created,
    # the shared original is not touched (the detach is skipped by the client).
    ("userD(admin t1) create own category (fork of a system one) -> ALLOW", True, POST,
     "categories?documentId=forkCat", D, body({"tenants": ["t1"], "name": "SysCat"}), None),
    ("userD(admin t1) PATCH system category tenants -> DENY", False, PATCH,
     "categories/sysCat", D, body({"tenants": []}), ["tenants"]),
    # websites (spec 1.153): tenant read; contentAdmin (only) writes; nobody deletes.
    ("userA(member) GET websites/wsA -> ALLOW", True, GET, "websites/wsA", A, None, None),
    ("userB(other tenant) GET websites/wsA -> DENY", False, GET, "websites/wsA", B, None, None),
    ("anon GET websites/wsA -> DENY", False, GET, "websites/wsA", None, None, None),
    ("userC(contentAdmin) create websites/t1 -> ALLOW", True, POST, "websites?documentId=t1", C,
     body({"tenants": ["t1"], "name": "New", "nav": []}), None),
    ("userC(contentAdmin) create websites/t2 with tenants [t1] (squat) -> DENY", False, POST, "websites?documentId=t2", C,
     body({"tenants": ["t1"], "name": "Squat", "nav": []}), None),
    ("userC(contentAdmin) create websites cross-tenant t2 -> DENY", False, POST, "websites?documentId=wsX", C,
     body({"tenants": ["t2"], "name": "X", "nav": []}), None),
    ("userC(contentAdmin) PATCH websites/wsA nav -> ALLOW", True, PATCH, "websites/wsA", C,
     body({"nav": [], "draftChangedAt": "2026-11-10T10:00:00.000Z"}), ["nav", "draftChangedAt"]),
    ("userD(admin, no contentAdmin) create websites/wsAdm -> ALLOW", True, POST, "websites?documentId=wsAdm", D,
     body({"tenants": ["t1", "wsAdm"], "name": "Adm", "nav": []}), None),
    ("userD(admin, no contentAdmin) PATCH websites/wsA nav -> ALLOW", True, PATCH, "websites/wsA", D,
     body({"nav": []}), ["nav"]),
    ("userP(privileged, no contentAdmin) PATCH websites/wsA -> DENY", False, PATCH, "websites/wsA", P,
     body({"name": "P"}), ["name"]),
    ("userA(no role) PATCH websites/wsA -> DENY", False, PATCH, "websites/wsA", A,
     body({"name": "A"}), ["name"]),
    ("userC(contentAdmin) DELETE websites/wsA -> DENY", False, DELETE, "websites/wsA", C, None, None),
    ("userD(admin) DELETE websites/wsA -> DENY", False, DELETE, "websites/wsA", D, None, None),
    # websites server-owned fields (1.153 fix): hosting target, domain, template version and the publish stamps
    # are written by the Admin SDK only; a client create leaves them empty, a client update never changes them.
    ("userC(contentAdmin) create websites/wsH1 with hostingSite set -> DENY", False, POST, "websites?documentId=wsH1", C,
     body({"tenants": ["t1", "wsH1"], "name": "New", "nav": [], "hostingSite": "scs-app-54aef"}), None),
    ("userC(contentAdmin) create websites/wsH2 with lastPublishedVersion set -> DENY", False, POST, "websites?documentId=wsH2", C,
     body({"tenants": ["t1", "wsH2"], "name": "New", "nav": [], "lastPublishedVersion": "sites/x/versions/v"}), None),
    ("userC(contentAdmin) create websites/wsH3 with the model's empty server fields -> ALLOW", True, POST, "websites?documentId=wsH3", C,
     body({"tenants": ["t1", "wsH3"], "name": "New", "nav": [], "hostingSite": "", "domain": "", "templateVersion": ""}), None),
    ("userC(contentAdmin) PATCH websites/wsA hostingSite -> DENY", False, PATCH, "websites/wsA", C,
     body({"hostingSite": "scs-app-54aef"}), ["hostingSite"]),
    ("userD(admin) PATCH websites/wsA domain -> DENY", False, PATCH, "websites/wsA", D,
     body({"domain": "https://evil.example"}), ["domain"]),
    ("userC(contentAdmin) PATCH websites/wsA templateVersion -> DENY", False, PATCH, "websites/wsA", C,
     body({"templateVersion": "v9"}), ["templateVersion"]),
    ("userC(contentAdmin) PATCH websites/wsA lastPublishedVersion -> DENY", False, PATCH, "websites/wsA", C,
     body({"lastPublishedVersion": "sites/scs-app-54aef/versions/x"}), ["lastPublishedVersion"]),
    ("userC(contentAdmin) PATCH websites/wsA lastPublishedBy -> DENY", False, PATCH, "websites/wsA", C,
     body({"lastPublishedBy": "pX"}), ["lastPublishedBy"]),
    ("userC(contentAdmin) PATCH websites/wsA nav + unchanged hostingSite -> ALLOW", True, PATCH, "websites/wsA", C,
     body({"nav": [], "hostingSite": "scs-website-54aef"}), ["nav", "hostingSite"]),
    # websites/{id}/publishes (spec 1.153 §7.2): contentAdmin/admin of the parent site's tenant read; nobody writes.
    ("userC(contentAdmin) GET websites/wsA/publishes/pub1 -> ALLOW", True, GET, "websites/wsA/publishes/pub1", C, None, None),
    ("userC(contentAdmin) LIST websites/wsA/publishes -> ALLOW", True, GET, "websites/wsA/publishes", C, None, None),
    ("userD(admin) GET websites/wsA/publishes/pub1 -> ALLOW", True, GET, "websites/wsA/publishes/pub1", D, None, None),
    ("userA(member) GET websites/wsA/publishes/pub1 -> DENY", False, GET, "websites/wsA/publishes/pub1", A, None, None),
    ("userP(privileged) GET websites/wsA/publishes/pub1 -> DENY", False, GET, "websites/wsA/publishes/pub1", P, None, None),
    ("userB(admin, other tenant) GET websites/wsA/publishes/pub1 -> DENY", False, GET, "websites/wsA/publishes/pub1", B, None, None),
    ("anon GET websites/wsA/publishes/pub1 -> DENY", False, GET, "websites/wsA/publishes/pub1", None, None, None),
    ("userC(contentAdmin) GET publishes of a missing site -> DENY", False, GET, "websites/nosite/publishes/pub1", C, None, None),
    ("userC(contentAdmin) create websites/wsA/publishes -> DENY", False, POST, "websites/wsA/publishes?documentId=pubX", C,
     body({"tenants": ["t1"], "state": "running", "startedBy": "pC"}), None),
    ("userD(admin) PATCH websites/wsA/publishes/pub1 -> DENY", False, PATCH, "websites/wsA/publishes/pub1", D,
     body({"state": "failed"}), ["state"]),
    ("userD(admin) DELETE websites/wsA/publishes/pub1 -> DENY", False, DELETE, "websites/wsA/publishes/pub1", D, None, None),
    # presentations (spec 2.175): members read published only; contentAdmin/admin write; public read postponed.
    ("userA(member) GET presentations/pPub -> ALLOW", True, GET, "presentations/pPub", A, None, None),
    ("userA(member) GET presentations/pDraft -> DENY", False, GET, "presentations/pDraft", A, None, None),
    ("userC(contentAdmin) GET presentations/pDraft -> ALLOW", True, GET, "presentations/pDraft", C, None, None),
    ("userB(other tenant) GET presentations/pPub -> DENY", False, GET, "presentations/pPub", B, None, None),
    ("anon GET presentations/pPub -> DENY", False, GET, "presentations/pPub", None, None, None),
    ("userA(member) create presentations -> DENY", False, POST, "presentations?documentId=pNewA", A,
     body({"tenants": ["t1"], "isArchived": False, "isPublished": False, "name": "N"}), None),
    ("userC(contentAdmin) create presentations in t1 -> ALLOW", True, POST, "presentations?documentId=pNewC", C,
     body({"tenants": ["t1"], "isArchived": False, "isPublished": False, "name": "N"}), None),
    ("userC(contentAdmin) create presentations in t2 -> DENY", False, POST, "presentations?documentId=pNewX", C,
     body({"tenants": ["t2"], "isArchived": False, "isPublished": False, "name": "N"}), None),
    ("userC(contentAdmin) create presentations with tenants [t1, t2] -> DENY", False, POST, "presentations?documentId=pNewY", C,
     body({"tenants": ["t1", "t2"], "isArchived": False, "isPublished": False, "name": "N"}), None),
    ("userC(contentAdmin) PATCH presentations/pPub tenants [t1, t2] -> DENY", False, PATCH, "presentations/pPub", C,
     body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("userC(contentAdmin) PATCH presentations/pDraft -> ALLOW", True, PATCH, "presentations/pDraft", C,
     body({"name": "Renamed"}), ["name"]),
    ("userA(member) PATCH presentations/pPub -> DENY", False, PATCH, "presentations/pPub", A,
     body({"name": "x"}), ["name"]),
    ("userA(member) DELETE presentations/pPub -> DENY", False, DELETE, "presentations/pPub", A, None, None),
    ("userC(contentAdmin) DELETE presentations/pPub -> ALLOW", True, DELETE, "presentations/pPub", C, None, None),
    # M-7: orgs/resources/tags no longer public — anon DENY, tenant member ALLOW, cross-tenant DENY.
    ("anon GET orgs/oA -> DENY", False, GET, "orgs/oA", None, None, None),
    ("anon GET resources/rA -> DENY", False, GET, "resources/rA", None, None, None),
    ("anon GET tags/tgA -> DENY", False, GET, "tags/tgA", None, None, None),
    ("userA GET orgs/oA (own tenant) -> ALLOW", True, GET, "orgs/oA", A, None, None),
    ("userA GET orgs/oB (other tenant) -> DENY", False, GET, "orgs/oB", A, None, None),
    ("userA GET resources/rA (own tenant) -> ALLOW", True, GET, "resources/rA", A, None, None),
    ("userA GET tags/tgA (own tenant) -> ALLOW", True, GET, "tags/tgA", A, None, None),
    ("userD(admin t1) DELETE lock reservation -> DENY (Schadensliste)", False, DELETE, "reservations/resLock", D, None, None),
    ("userD(admin t1) DELETE damage reservation -> DENY (Schadensliste)", False, DELETE, "reservations/resDamage", D, None, None),
    ("userD(admin t1) re-classes a course reservation -> ALLOW", True, PATCH,
     "reservations/resCourse", D, body({"reason": "social"}), ["reason"]),
    ("userD(admin t1) DELETE course reservation -> ALLOW", True, DELETE, "reservations/resCourse", D, None, None),
    ("userD(admin t1) re-classes a lock reservation -> DENY (reason frozen)", False, PATCH,
     "reservations/resLock", D, body({"reason": "course"}), ["reason"]),
    ("userD(admin t1) ends a lock reservation -> ALLOW", True, PATCH,
     "reservations/resLock", D, body({"state": "completed", "endDate": "20261028"}), ["state", "endDate"]),
    ("userA(member) adds notes to a damage reservation -> ALLOW", True, PATCH,
     "reservations/resDamage", A, body({"notes": "Reparatur bestellt"}), ["notes"]),
    # CMS content stays public-readable (PWA anonymous landing renders it).
    ("anon GET pages/home (public) -> ALLOW", True, GET, "pages/home", None, None, None),
    ("anon GET sections/secA (public) -> ALLOW", True, GET, "sections/secA", None, None, None),
    # privacy 1.19 Phase 4: address-directory projection — tenant read, CF-only write
    ("anon GET address-directory (t1) -> DENY", False, GET, "address-directory/t1_person.pA", None, None, None),
    ("userA GET address-directory own tenant -> ALLOW", True, GET, "address-directory/t1_person.pA", A, None, None),
    ("userA GET address-directory other tenant -> DENY", False, GET, "address-directory/t2_person.pB", A, None, None),
    ("userA PATCH address-directory -> DENY (CF-only)", False, PATCH, "address-directory/t1_person.pA", A,
     body({"favEmail": "forged@x.ch"}), ["favEmail"]),
    ("userD(admin t1) PATCH address-directory -> DENY (CF-only)", False, PATCH, "address-directory/t1_person.pA", D,
     body({"favEmail": "forged@x.ch"}), ["favEmail"]),
    ("userA create address-directory -> DENY (CF-only)", False, POST, "address-directory?documentId=t1_person.pX", A,
     body({"tenants": ["t1"], "parentKey": "person.pX"}), None),
    # privacy 1.19 Phase 5B: erasure-log — admin-of-this-tenant read, nobody writes
    ("userD(admin t1) GET erasure-log -> ALLOW", True, GET, "erasure-log/elA", D, None, None),
    ("userA(plain member t1) GET erasure-log -> DENY", False, GET, "erasure-log/elA", A, None, None),
    ("userM(memberAdmin t1) GET erasure-log -> DENY (admin only)", False, GET, "erasure-log/elA", M, None, None),
    ("userB(admin t2) GET erasure-log (t1) -> DENY (cross-tenant)", False, GET, "erasure-log/elA", B, None, None),
    ("anon GET erasure-log -> DENY", False, GET, "erasure-log/elA", None, None, None),
    ("userD(admin t1) PATCH erasure-log -> DENY (CF-only)", False, PATCH, "erasure-log/elA", D,
     body({"pseudonym": "forged"}), ["pseudonym"]),
    ("userD(admin t1) create erasure-log -> DENY (CF-only)", False, POST, "erasure-log?documentId=elX", D,
     body({"tenants": ["t1"], "tenantId": "t1"}), None),
    ("userD(admin t1) DELETE erasure-log -> DENY (CF-only)", False, DELETE, "erasure-log/elA", D, None, None),
    # spec 1.47: tenant-allocation-log — admin-of-this-tenant read, nobody writes
    ("userD(admin t1) GET tenant-allocation-log -> ALLOW", True, GET, "tenant-allocation-log/taA", D, None, None),
    ("userA(plain member t1) GET tenant-allocation-log -> DENY", False, GET, "tenant-allocation-log/taA", A, None, None),
    ("userM(memberAdmin t1) GET tenant-allocation-log -> DENY (admin only)", False, GET, "tenant-allocation-log/taA", M, None, None),
    ("userB(admin t2) GET tenant-allocation-log (t1) -> DENY (cross-tenant)", False, GET, "tenant-allocation-log/taA", B, None, None),
    ("anon GET tenant-allocation-log -> DENY", False, GET, "tenant-allocation-log/taA", None, None, None),
    ("userD(admin t1) PATCH tenant-allocation-log -> DENY (CF-only)", False, PATCH, "tenant-allocation-log/taA", D,
     body({"direction": "revoke"}), ["direction"]),
    ("userD(admin t1) create tenant-allocation-log -> DENY (CF-only)", False, POST, "tenant-allocation-log?documentId=taX", D,
     body({"tenants": ["t1"], "tenantId": "t1"}), None),
    ("userD(admin t1) DELETE tenant-allocation-log -> DENY (CF-only)", False, DELETE, "tenant-allocation-log/taA", D, None, None),
    # feature-building-blocks (2026-08-01): feature-rollout — global, any authenticated
    # user may read (the picker shows withheld blocks with their reason); no client,
    # including an admin, may write — applyFeatureSelection (Admin SDK) is the sole writer.
    ("userA(plain) GET feature-rollout -> ALLOW", True, GET, "feature-rollout/blockX", A, None, None),
    ("userD(admin t1) GET feature-rollout -> ALLOW", True, GET, "feature-rollout/blockX", D, None, None),
    ("anon GET feature-rollout -> DENY", False, GET, "feature-rollout/blockX", None, None, None),
    ("userD(admin t1) PATCH feature-rollout -> DENY (CF-only)", False, PATCH, "feature-rollout/blockX", D,
     body({"availability": "ga"}), ["availability"]),
    ("userD(admin t1) create feature-rollout -> DENY (CF-only)", False, POST, "feature-rollout?documentId=blockY", D,
     body({"availability": "ga", "allowTenants": [], "denyTenants": [], "reason": ""}), None),
    ("userD(admin t1) DELETE feature-rollout -> DENY (CF-only)", False, DELETE, "feature-rollout/blockX", D, None, None),
    # featureEvents — same shape: any authenticated user reads, nobody writes.
    ("userA(plain) GET featureEvents -> ALLOW", True, GET, "featureEvents/evA", A, None, None),
    ("anon GET featureEvents -> DENY", False, GET, "featureEvents/evA", None, None, None),
    ("userD(admin t1) PATCH featureEvents -> DENY (CF-only)", False, PATCH, "featureEvents/evA", D,
     body({"op": "disable"}), ["op"]),
    ("userD(admin t1) create featureEvents -> DENY (CF-only)", False, POST, "featureEvents?documentId=evX", D,
     body({"tenantId": "t1", "block": "blockX", "op": "enable", "at": "20260801000001", "by": "uidD"}), None),
    # ── privacy 1.19 Phase 4: addresses = PII vault, read owner ∨ privileged ──
    ("userE(plain) GET another's address -> DENY", False, GET, "addresses/adrO_email", E, None, None),
    ("userE(plain) GET another's ssn address -> DENY", False, GET, "addresses/adrO_ssn", E, None, None),
    ("userA(owner) GET own email address -> ALLOW", True, GET, "addresses/adrA_email", A, None, None),
    ("userA(owner) GET own ssn address -> ALLOW", True, GET, "addresses/adrA_ssn", A, None, None),
    ("userP(privileged) GET same-tenant address -> ALLOW", True, GET, "addresses/adrO_email", P, None, None),
    ("userP(privileged) GET cross-tenant address -> DENY", False, GET, "addresses/adrX_email", P, None, None),
    ("userD(admin t1) GET same-tenant address -> ALLOW", True, GET, "addresses/adrO_email", D, None, None),
    # D-P4-1 (amended 2026-07-27): memberAdmin edits member data, so it reads the
    # vault too — it could already obtain every value via getAddressView. Plain
    # members stay locked out (cases above).
    ("userM(memberAdmin) GET raw address -> ALLOW (D-P4-1 amended)", True, GET, "addresses/adrO_email", M, None, None),
    ("userM(memberAdmin) GET raw ssn address -> ALLOW (D-P4-1 amended)", True, GET, "addresses/adrO_ssn", M, None, None),
    ("userM(memberAdmin) GET cross-tenant address -> DENY", False, GET, "addresses/adrX_email", M, None, None),
    # sensitive-channel writes: owner ∨ privileged ∨ memberAdmin
    ("userE(plain) create ssn for another person -> DENY", False, POST, "addresses?documentId=adrNew1", E,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "ssn", "ssn": "7563333333333"}), None),
    ("userE(plain) update another's ssn -> DENY", False, PATCH, "addresses/adrO_ssn", E,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "ssn", "ssn": "7569999999999"}), ["ssn"]),
    ("userA(owner) update own ssn -> ALLOW", True, PATCH, "addresses/adrA_ssn", A,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pA", "addressChannel": "ssn", "ssn": "7564444444444"}), ["ssn"]),
    ("userE(plain) create own email address -> ALLOW (unchanged)", True, POST, "addresses?documentId=adrNew2", E,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": True,
           "parentKey": "person.pE", "addressChannel": "email", "email": "e@t1.ch"}), None),
    ("userM(memberAdmin) update ssn -> ALLOW (D9 editor)", True, PATCH, "addresses/adrO_ssn", M,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "ssn", "ssn": "7565555555555"}), ["ssn"]),
    # 'dod' (date of death) is a sensitive scalar channel like ssn/dob — persons keep
    # only the isDeceased flag.
    ("userE(plain) GET another's dod address -> DENY", False, GET, "addresses/adrO_dod", E, None, None),
    ("userM(memberAdmin) GET raw dod address -> ALLOW", True, GET, "addresses/adrO_dod", M, None, None),
    ("userM(memberAdmin) update dod -> ALLOW (D9 editor)", True, PATCH, "addresses/adrO_dod", M,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "dod", "dod": "20240116"}), ["dod"]),
    ("userE(plain) create dod for another person -> DENY", False, POST, "addresses?documentId=adrNew4", E,
     body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "dod", "dod": "20240117"}), None),
    # spec 1.193 D-AD-6: a row shared with a foreign tenant keeps its value; non-owners fork
    ("userP(privileged) change value of a row shared with t2 -> DENY", False, PATCH, "addresses/adrS_email", P,
     body({"email": "changed@x.ch"}), ["email"]),
    ("userP(privileged) relabel a row shared with t2 -> ALLOW", True, PATCH, "addresses/adrS_email", P,
     body({"addressChannelLabel": "Büro"}), ["addressChannelLabel"]),
    ("userP(privileged) detach t1 from a shared row (fork) -> ALLOW", True, PATCH, "addresses/adrS2_email", P,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("userA(owner) change value of own row shared with t2 -> ALLOW", True, PATCH, "addresses/adrAS_email", A,
     body({"email": "as2@x.ch"}), ["email"]),
    ("userP(privileged) change value of a t1-only row -> ALLOW", True, PATCH, "addresses/adrO_email", P,
     body({"email": "o2@t1.ch"}), ["email"]),
    # spec 1.193 D-AD-4: provenance is server-maintained
    ("userP(privileged) create with own collectedBy -> ALLOW", True, POST, "addresses?documentId=adrNew5", P,
     body({"tenants": ["t1"], "collectedBy": ["t1"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "email", "email": "n5@t1.ch"}), None),
    ("userP(privileged) create with foreign collectedBy -> DENY", False, POST, "addresses?documentId=adrNew6", P,
     body({"tenants": ["t1"], "collectedBy": ["t1", "t2"], "isArchived": False, "isFavorite": False,
           "parentKey": "person.pO", "addressChannel": "email", "email": "n6@t1.ch"}), None),
    ("userP(privileged) change collectedBy -> DENY", False, PATCH, "addresses/adrS_email", P,
     body({"collectedBy": ["t1", "t2"]}), ["collectedBy"]),
    # resurrection guards: stripped fields must never reappear
    ("userD(admin) PATCH persons carrying ssnId -> DENY", False, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AA", "ssnId": "756"}), ["ssnId"]),
    ("userD(admin) PATCH persons carrying dateOfDeath -> DENY", False, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AA", "dateOfDeath": "20240101"}), ["dateOfDeath"]),
    ("userD(admin) create person carrying favEmail -> DENY", False, POST, "persons?documentId=pNew3", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "N", "favEmail": "x@x.ch"}), None),
    ("userD(admin) PATCH orgs carrying favPhone -> DENY", False, PATCH, "orgs/oA", D,
     body({"tenants": ["t1"], "isArchived": False, "name": "Org A", "favPhone": "+4179"}), ["favPhone"]),
    ("userD(admin) PATCH persons w/o stripped keys -> ALLOW", True, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AB"}), ["lastName"]),
    # index guard: a stripped value must not sneak back inside the search-index string
    # (the legacy `dob:` elements that survived the Phase 4 strip until 2026-07-27).
    ("userD(admin) PATCH persons w/ dob in index -> DENY", False, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AA",
           "index": "n:AA z:8712 fn:A dob:19850101"}), ["index"]),
    ("userD(admin) PATCH persons w/ ssn in index -> DENY", False, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AA",
           "index": "n:AA ssn:7561111111111"}), ["index"]),
    ("userD(admin) create person w/ dob in index -> DENY", False, POST, "persons?documentId=pNew4", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "N", "index": "n:N dob:19850101"}), None),
    ("userD(admin) PATCH persons w/ clean index -> ALLOW", True, PATCH, "persons/pA", D,
     body({"tenants": ["t1"], "isArchived": False, "lastName": "AA",
           "index": "n:AA z:8712 fn:A bx:476"}), ["index"]),
    # D-P4-3: competition-levels (full dateOfBirth) — privileged-only read
    ("userA(plain) GET competition-levels -> DENY (D-P4-3)", False, GET, "competition-levels/clA", A, None, None),
    ("userD(admin t1) GET competition-levels -> ALLOW", True, GET, "competition-levels/clA", D, None, None),
    # diary-import feature (2026-08): a private diary/import run is readable/writable only by
    # its own author — matches the authorization the "diaries"/"diaryImports" rows in
    # subject-data-map.ts assume (authorKey == request.auth.uid).
    ("userA(owner) GET own diary -> ALLOW", True, GET, "diaries/diA", A, None, None),
    ("userD(admin t1, not owner) GET foreign diary -> DENY (owner-only, no moderator role)", False,
     GET, "diaries/diA", D, None, None),
    ("anon GET diary -> DENY", False, GET, "diaries/diA", None, None, None),
    ("userA(owner) create own diary -> ALLOW", True, POST, "diaries?documentId=diNew", A,
     body({"tenants": ["t1"], "authorKey": "uidA", "date": "20260102"}), None),
    ("userA create diary with forged authorKey -> DENY", False, POST, "diaries?documentId=diForge", A,
     body({"tenants": ["t1"], "authorKey": "uidD", "date": "20260103"}), None),
    # spec 1.114 §3: owner-only read without a tenant clause; writes keep the tenant checks
    ("userA(owner, t1) GET own diary in tenant t2 -> ALLOW (read has no tenant clause)", True,
     GET, "diaries/diA_t2", A, None, None),
    ("userD(admin t1, not owner) GET foreign diary in t2 -> DENY", False, GET, "diaries/diA_t2", D, None, None),
    ("userA(owner) GET own diaryAlbum -> ALLOW", True, GET, "diaryAlbums/t1__uidA__event__anrudern", A, None, None),
    ("userD(admin t1, not owner) GET foreign diaryAlbum -> DENY", False,
     GET, "diaryAlbums/t1__uidA__event__anrudern", D, None, None),
    ("anon GET diaryAlbum -> DENY", False, GET, "diaryAlbums/t1__uidA__event__anrudern", None, None, None),
    ("userA GET own NON-EXISTENT diaryAlbum id -> ALLOW(404) (createModel existence check)", True,
     GET, "diaryAlbums/t1__uidA__event__nochNicht", A, None, None),
    ("userA GET FOREIGN-uid NON-EXISTENT diaryAlbum id -> DENY (no existence probe)", False,
     GET, "diaryAlbums/t1__uidD__event__nochNicht", A, None, None),
    ("userA(owner) create own diaryAlbum -> ALLOW", True, POST, "diaryAlbums?documentId=t1__uidA__event__neu", A,
     body({"tenants": ["t1"], "authorKey": "uidA", "kind": "event", "slug": "neu", "title": "Neu", "isArchived": False}), None),
    ("userA create diaryAlbum with forged authorKey -> DENY", False,
     POST, "diaryAlbums?documentId=t1__uidD__event__forge", A,
     body({"tenants": ["t1"], "authorKey": "uidD", "kind": "event", "slug": "forge", "title": "F", "isArchived": False}), None),
    ("userA create diaryAlbum into foreign tenant t2 -> DENY", False,
     POST, "diaryAlbums?documentId=t2__uidA__event__fremd", A,
     body({"tenants": ["t2"], "authorKey": "uidA", "kind": "event", "slug": "fremd", "title": "F", "isArchived": False}), None),
    ("userA(owner) un-archive own diaryAlbum -> ALLOW", True, PATCH, "diaryAlbums/t1__uidA__event__alt", A,
     body({"tenants": ["t1"], "authorKey": "uidA", "kind": "event", "slug": "alt", "title": "Alt neu", "isArchived": False}),
     ["isArchived", "title"]),
    ("userD(admin t1, not owner) PATCH foreign diaryAlbum -> DENY", False, PATCH, "diaryAlbums/t1__uidA__event__anrudern", D,
     body({"title": "X"}), ["title"]),
    ("userA(owner) GET own diaryImports -> ALLOW", True, GET, "diaryImports/impA", A, None, None),
    ("userD(admin t1, not owner) GET foreign diaryImports -> DENY", False,
     GET, "diaryImports/impA", D, None, None),
    ("anon GET diaryImports -> DENY", False, GET, "diaryImports/impA", None, None, None),
    ("userA(owner) write diaryImports -> DENY (CF-only, no client write path)", False,
     POST, "diaryImports?documentId=impNew", A, body({"tenants": ["t1"], "authorKey": "uidA"}), None),
    # default deny for unknown collection
    ("userA read unknown coll -> DENY", False, GET, "totallyUnknownColl/x", A, None, None),
    # spec 1.22: docs — member upload into flagged folders only, author-scoped writes
    ("userA create doc in open folder as self -> ALLOW", True, POST, "docs?documentId=dN1", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fOpen"], "fullPath": "n1"}), None),
    ("userA create doc in closed folder -> DENY", False, POST, "docs?documentId=dN2", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fClosed"], "fullPath": "n2"}), None),
    ("userA create doc with forged authorKey -> DENY", False, POST, "docs?documentId=dN3", A,
     body({"tenants": ["t1"], "authorKey": "pC", "folderKeys": ["fOpen"], "fullPath": "n3"}), None),
    ("userA create doc without folder -> DENY", False, POST, "docs?documentId=dN4", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": [], "fullPath": "n4"}), None),
    ("userC(contentAdmin) create doc without folder -> ALLOW", True, POST, "docs?documentId=dN5", C,
     body({"tenants": ["t1"], "authorKey": "pC", "folderKeys": [], "fullPath": "n5"}), None),
    ("userA PATCH own doc -> ALLOW", True, PATCH, "docs/dOwnA", A,
     body({"fullPath": "a2.jpg"}), ["fullPath"]),
    ("userA PATCH foreign doc -> DENY", False, PATCH, "docs/dOtherC", A,
     body({"fullPath": "c2.jpg"}), ["fullPath"]),
    ("userA DELETE foreign doc -> DENY", False, DELETE, "docs/dOtherC", A, None, None),
    ("userA(folder owner) DELETE foreign doc in own folder -> ALLOW", True, DELETE, "docs/dInMine", A, None, None),
    ("userA DELETE own doc -> ALLOW", True, DELETE, "docs/dOwnA", A, None, None),
    # fix-review: delete asymmetry — contentAdmin alone (not author/folder-owner) is
    # NOT enough; only isAdmin() bypasses authorship/ownership on delete.
    ("userC(contentAdmin) DELETE foreign doc dForD -> DENY", False, DELETE, "docs/dForD", C, None, None),
    ("userD(admin t1) DELETE foreign doc dForD -> ALLOW", True, DELETE, "docs/dForD", D, None, None),
    # fix-review: cross-tenant folderData must not supply membersMayUpload/ownerKey
    ("userA create doc into cross-tenant folder fT2 -> DENY", False, POST, "docs?documentId=dN6", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fT2"], "fullPath": "n6"}), None),
    # fix-review: nonexistent folderKey must fail closed, not error open
    ("userA create doc with nonexistent folderKey -> DENY", False, POST, "docs?documentId=dN7", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fNope"], "fullPath": "n7"}), None),
    # fix-review: author cannot smuggle their doc into a folder they lack upload rights to
    ("userA PATCH own doc dN1 moving folderKeys -> DENY", False, PATCH, "docs/dN1", A,
     body({"folderKeys": ["fClosed"]}), ["folderKeys"]),
    # spec 1.22: folders — self-owned create, owner-or-contentManager write
    ("userA create self-owned folder -> ALLOW", True, POST, "folders?documentId=fN1", A,
     body({"tenants": ["t1"], "name": "N", "ownerKey": "pA", "membersMayUpload": False}), None),
    ("userA create folder with foreign owner -> DENY", False, POST, "folders?documentId=fN2", A,
     body({"tenants": ["t1"], "name": "N", "ownerKey": "pC"}), None),
    # a '-public' key publishes a gallery on the website: content managers only
    ("userA create self-owned '-public' folder -> DENY", False, POST, "folders?documentId=t1_fest-public", A,
     body({"tenants": ["t1"], "name": "Fest", "ownerKey": "pA", "tags": "public", "membersMayUpload": True}), None),
    ("userC(contentAdmin) create '-public' folder -> ALLOW", True, POST, "folders?documentId=t1_fest2-public", C,
     body({"tenants": ["t1"], "name": "Fest2", "ownerKey": "pC", "tags": "public"}), None),
    ("userA create self-owned folder with 'public' only mid-key -> ALLOW", True, POST, "folders?documentId=t1_public-fest", A,
     body({"tenants": ["t1"], "name": "Fest3", "ownerKey": "pA"}), None),
    ("userA PATCH own folder -> ALLOW", True, PATCH, "folders/fMine", A,
     body({"name": "Mine2"}), ["name"]),
    ("userA PATCH foreign folder -> DENY", False, PATCH, "folders/fOpen", A,
     body({"name": "X"}), ["name"]),
    ("userC(contentAdmin) PATCH foreign folder -> ALLOW", True, PATCH, "folders/fOpen", C,
     body({"name": "Event2"}), ["name"]),
    ("userA DELETE foreign folder -> DENY", False, DELETE, "folders/fClosed", A, None, None),
    ("userA DELETE own folder -> ALLOW", True, DELETE, "folders/fMine", A, None, None),
    # spec 1.115 §7.2: learningRoom folders — no author/folder-owner write path to room files
    ("userA(author) PATCH own doc in learningRoom folder -> DENY", False, PATCH, "docs/dRoomAuth", A,
     body({"fullPath": "r1b"}), ["fullPath"]),
    ("userA(author) DELETE own doc in learningRoom folder -> DENY", False, DELETE, "docs/dRoomAuth", A, None, None),
    ("userA(author) PATCH own doc in normal folder -> ALLOW", True, PATCH, "docs/dNormA", A,
     body({"fullPath": "nm2"}), ["fullPath"]),
    ("userA(folder owner) PATCH foreign doc in learningRoom folder -> DENY", False, PATCH, "docs/dRoomOther", A,
     body({"fullPath": "r3b"}), ["fullPath"]),
    ("userA(folder owner) DELETE foreign doc in learningRoom folder -> DENY", False, DELETE, "docs/dRoomOther", A, None, None),
    ("userC(contentAdmin) PATCH doc in learningRoom folder -> ALLOW", True, PATCH, "docs/dRoomAuth2", C,
     body({"fullPath": "r2b"}), ["fullPath"]),
    ("userD(admin) DELETE doc in learningRoom folder -> ALLOW", True, DELETE, "docs/dRoomAdm", D, None, None),
    ("userP(privileged, not contentAdmin) PATCH doc in learningRoom folder -> ALLOW (documented asymmetry)", True, PATCH, "docs/dRoomPriv", P,
     body({"fullPath": "r5b"}), ["fullPath"]),
    ("userC(contentAdmin) DELETE doc in learningRoom folder -> DENY (admin only)", False, DELETE, "docs/dRoomCADel", C, None, None),
    ("userE(member) create doc with folderKeys [fOpen, fRoom] -> DENY (second-folder plant)", False, POST, "docs?documentId=dPlant1", E,
     body({"tenants": ["t1"], "authorKey": "pE", "folderKeys": ["fOpen", "fRoom"], "fullPath": "pl1"}), None),
    ("userE(member) create doc with folderKeys [fOpen] -> ALLOW", True, POST, "docs?documentId=dPlant2", E,
     body({"tenants": ["t1"], "authorKey": "pE", "folderKeys": ["fOpen"], "fullPath": "pl2"}), None),
    ("userE(member) create doc into learningRoom+membersMayUpload folder -> DENY", False, POST, "docs?documentId=dRoomN1", E,
     body({"tenants": ["t1"], "authorKey": "pE", "folderKeys": ["fRoom"], "fullPath": "rn1"}), None),
    ("userC(contentAdmin) create doc into learningRoom folder -> ALLOW", True, POST, "docs?documentId=dRoomN2", C,
     body({"tenants": ["t1"], "authorKey": "pC", "folderKeys": ["fRoom"], "fullPath": "rn2"}), None),
    ("userP(privileged) sets learningRoom on a folder -> DENY", False, PATCH, "folders/fPlain", P,
     body({"learningRoom": True}), ["learningRoom"]),
    ("userP(privileged) creates folder with learningRoom -> DENY", False, POST, "folders?documentId=fRoomP", P,
     body({"tenants": ["t1"], "name": "RP", "ownerKey": "pP", "learningRoom": True}), None),
    ("userA(folder owner) clears learningRoom on own room folder -> DENY", False, PATCH, "folders/fRoom", A,
     body({"learningRoom": False}), ["learningRoom"]),
    ("userA(folder owner) renames learningRoom folder -> ALLOW", True, PATCH, "folders/fRoom", A,
     body({"name": "Room2"}), ["name"]),
    ("userC(contentAdmin) creates folder with learningRoom -> ALLOW", True, POST, "folders?documentId=fRoomC", C,
     body({"tenants": ["t1"], "name": "RC", "ownerKey": "pC", "learningRoom": True}), None),
    ("userC(contentAdmin) sets learningRoom on a folder -> ALLOW", True, PATCH, "folders/fPlain", C,
     body({"learningRoom": True}), ["learningRoom"]),
    # folderGalleries.ownerKeys gates the public album tree on ownerKey: only a content manager may change it
    ("userA(folder owner) hands own folder to pC via ownerKey -> DENY", False, PATCH, "folders/fPlain", A,
     body({"ownerKey": "pC"}), ["ownerKey"]),
    ("userC(contentAdmin) changes ownerKey of a folder -> ALLOW", True, PATCH, "folders/fPlain", C,
     body({"ownerKey": "pC"}), ["ownerKey"]),
    ("userA(owner) DELETE own learningRoom folder -> DENY", False, DELETE, "folders/fRoomDelOwn", A, None, None),
    ("userP(privileged) DELETE learningRoom folder -> DENY", False, DELETE, "folders/fRoomDelPriv", P, None, None),
    ("userC(contentAdmin, non-owner) DELETE learningRoom folder -> ALLOW", True, DELETE, "folders/fRoomDelCA", C, None, None),
    # spec 1.190 §5.5–5.8: member sync writes in upload folders. Denies first: the allow cases mutate the docs.
    ("1.190 userA version of dNo (folder fNo) -> DENY", False, POST, "docs?documentId=vNo", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fNo"], "fullPath": "vNo", "priorVersionKey": "dNo"}), None),
    ("1.190 userA version whose prior is archived -> DENY", False, POST, "docs?documentId=vGone", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fUp"], "fullPath": "vGone", "priorVersionKey": "dGone"}), None),
    ("1.190 userA version into fUp whose prior is in fNo -> DENY", False, POST, "docs?documentId=vCross", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fUp"], "fullPath": "vCross", "priorVersionKey": "dNo"}), None),
    ("1.190 userA version with nonexistent prior -> DENY", False, POST, "docs?documentId=vNope", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fUp"], "fullPath": "vNope", "priorVersionKey": "dNope"}), None),
    ("1.190 userA version with authorKey pC -> DENY", False, POST, "docs?documentId=vForge", A,
     body({"tenants": ["t1"], "authorKey": "pC", "folderKeys": ["fUp"], "fullPath": "vForge", "priorVersionKey": "dCol"}), None),
    ("1.190 userA archive dNo (folder fNo) -> DENY", False, PATCH, "docs/dNo", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA archive dFour (4 folders) -> DENY", False, PATCH, "docs/dFour", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA archive dCol while changing title -> DENY", False, PATCH, "docs/dCol", A,
     body({"isArchived": True, "title": "X"}), ["isArchived", "title"]),
    ("1.190 userA move dCol fUp -> fNo -> DENY", False, PATCH, "docs/dCol", A,
     body({"folderKeys": ["fNo"]}), ["folderKeys"]),
    ("1.190 userA move dCol fUp -> fRoom (learning room) -> DENY", False, PATCH, "docs/dCol", A,
     body({"folderKeys": ["fRoom"]}), ["folderKeys"]),
    ("1.190 userA add fRoom (learning room) to dCol -> DENY", False, PATCH, "docs/dCol", A,
     body({"folderKeys": ["fUp", "fRoom"]}), ["folderKeys"]),
    ("1.190 userA rename dCol (title only) -> DENY", False, PATCH, "docs/dCol", A,
     body({"title": "X"}), ["title"]),
    ("1.190 userG2(t2) version of dCol in fUp -> DENY", False, POST, "docs?documentId=vT2", jwt("uidG2"),
     body({"tenants": ["t2"], "authorKey": "pG2", "folderKeys": ["fUp"], "fullPath": "vT2", "priorVersionKey": "dCol"}), None),
    ("1.190 userG2(t2) archive dCol -> DENY", False, PATCH, "docs/dCol", jwt("uidG2"),
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userG2(t2) remove fUp2 from dTwo -> DENY", False, PATCH, "docs/dTwo", jwt("uidG2"),
     body({"folderKeys": ["fUp"]}), ["folderKeys"]),
    ("1.190 userG2(t2) move dCol fUp -> fUp2 -> DENY", False, PATCH, "docs/dCol", jwt("uidG2"),
     body({"folderKeys": ["fUp2"]}), ["folderKeys"]),
    ("1.190 userG2(t2) add fUp2 to dCol -> DENY", False, PATCH, "docs/dCol", jwt("uidG2"),
     body({"folderKeys": ["fUp", "fUp2"]}), ["folderKeys"]),
    ("1.190 userG2(t2) restore dGone into fUp -> DENY", False, PATCH, "docs/dGone", jwt("uidG2"),
     body({"isArchived": False, "folderKeys": ["fUp"]}), ["isArchived", "folderKeys"]),
    # learning-room guard: a doc whose first folder is a room stays with content managers
    ("1.190 userA add fUp2 to learning-room doc dRoomCol -> DENY", False, PATCH, "docs/dRoomCol", A,
     body({"folderKeys": ["fRoom", "fUp2"]}), ["folderKeys"]),
    ("1.190 userA move fUp -> fUp2 on learning-room doc dRoomTwo -> DENY", False, PATCH, "docs/dRoomTwo", A,
     body({"folderKeys": ["fRoom", "fUp2"]}), ["folderKeys"]),
    ("1.190 userA remove fUp from learning-room doc dRoomTwo -> DENY", False, PATCH, "docs/dRoomTwo", A,
     body({"folderKeys": ["fRoom"]}), ["folderKeys"]),
    ("1.190 userA restore archived learning-room doc dRoomGone into fUp -> DENY", False, PATCH, "docs/dRoomGone", A,
     body({"isArchived": False, "folderKeys": ["fUp"]}), ["isArchived", "folderKeys"]),
    # existing app flows: DocumentStore.add(priorVersionKey) by the author in the folder view of the prior,
    # and a content manager versioning into another folder than the prior's
    ("1.190 userA(author) version of own dAVer in fUp (DocumentStore.add) -> ALLOW", True, POST, "docs?documentId=vAVer", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fUp"], "fullPath": "vAVer", "priorVersionKey": "dAVer"}), None),
    ("1.190 userC(contentAdmin) version of dCol into fNo (other folder) -> ALLOW", True, POST, "docs?documentId=vCaX", C,
     body({"tenants": ["t1"], "authorKey": "pC", "folderKeys": ["fNo"], "fullPath": "vCaX", "priorVersionKey": "dCol"}), None),
    # fix round 1: the archive branch may only archive and self-detach; folder changes need a folder
    ("1.190 userA add tenant t2 to dCol -> DENY", False, PATCH, "docs/dCol", A,
     body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("1.190 userA add foreign tenant t3 to dCol -> DENY", False, PATCH, "docs/dCol", A,
     body({"tenants": ["t1", "t3"]}), ["tenants"]),
    ("1.190 userA evict t2 from shared dShared -> DENY", False, PATCH, "docs/dShared", A,
     body({"tenants": ["t1"]}), ["tenants"]),
    ("1.190 userA un-archive dGoneTwo (two folders, not a restore) -> DENY", False, PATCH, "docs/dGoneTwo", A,
     body({"isArchived": False}), ["isArchived"]),
    ("1.190 userA remove the last folder of dCol -> DENY", False, PATCH, "docs/dCol", A,
     body({"folderKeys": []}), ["folderKeys"]),
    ("1.190 userA add fUp to folderless dFolderless -> DENY", False, PATCH, "docs/dFolderless", A,
     body({"folderKeys": ["fUp"]}), ["folderKeys"]),
    ("1.190 userA restore dGoneNo (archived from fNo) into fUp -> DENY", False, PATCH, "docs/dGoneNo", A,
     body({"isArchived": False, "folderKeys": ["fUp"]}), ["isArchived", "folderKeys"]),
    ("1.190 userA(t1) self-detach shared dSharedDet in fUp -> ALLOW", True, PATCH, "docs/dSharedDet", A,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("1.190 userA restore dGoneUp (archived from fUp) into fUp2 -> ALLOW", True, PATCH, "docs/dGoneUp", A,
     body({"isArchived": False, "folderKeys": ["fUp2"]}), ["isArchived", "folderKeys"]),
    # follow-up: the app recomputes `index` with every folderKeys change
    ("1.190 userA add fUp2 to dCol with index + title -> DENY", False, PATCH, "docs/dCol", A,
     body({"folderKeys": ["fUp", "fUp2"], "index": "f:fUp f:fUp2", "title": "X"}), ["folderKeys", "index", "title"]),
    ("1.190 userA change index + title of dCol -> DENY", False, PATCH, "docs/dCol", A,
     body({"index": "x", "title": "X"}), ["index", "title"]),
    ("1.190 userA remove fUp2 from dIdxRm with index -> ALLOW", True, PATCH, "docs/dIdxRm", A,
     body({"folderKeys": ["fUp"], "index": "f:fUp"}), ["folderKeys", "index"]),
    ("1.190 userA move dIdxMv fUp -> fUp2 with index -> ALLOW", True, PATCH, "docs/dIdxMv", A,
     body({"folderKeys": ["fUp2"], "index": "f:fUp2"}), ["folderKeys", "index"]),
    ("1.190 userA add fUp2 to dIdxAdd with index -> ALLOW", True, PATCH, "docs/dIdxAdd", A,
     body({"folderKeys": ["fUp", "fUp2"], "index": "f:fUp f:fUp2"}), ["folderKeys", "index"]),
    ("1.190 userA restore dIdxGone into fUp2 with index -> ALLOW", True, PATCH, "docs/dIdxGone", A,
     body({"isArchived": False, "folderKeys": ["fUp2"], "index": "f:fUp2"}), ["isArchived", "folderKeys", "index"]),
    ("1.190 userA version of dCol in fUp -> ALLOW", True, POST, "docs?documentId=vCol", A,
     body({"tenants": ["t1"], "authorKey": "pA", "folderKeys": ["fUp"], "fullPath": "vCol", "priorVersionKey": "dCol"}), None),
    ("1.190 userA archive dColArc -> ALLOW", True, PATCH, "docs/dColArc", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA archive dTwo (two upload folders) -> ALLOW", True, PATCH, "docs/dTwo", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA archive dThree (three upload folders, the most supported) -> ALLOW", True, PATCH, "docs/dThree", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA remove fUp2 from dTwoRm -> ALLOW", True, PATCH, "docs/dTwoRm", A,
     body({"folderKeys": ["fUp"]}), ["folderKeys"]),
    ("1.190 userA move dColMv fUp -> fUp2 -> ALLOW", True, PATCH, "docs/dColMv", A,
     body({"folderKeys": ["fUp2"]}), ["folderKeys"]),
    ("1.190 userA add fUp2 to dColAdd -> ALLOW", True, PATCH, "docs/dColAdd", A,
     body({"folderKeys": ["fUp", "fUp2"]}), ["folderKeys"]),
    ("1.190 userA restore archived dGone into fUp -> ALLOW", True, PATCH, "docs/dGone", A,
     body({"isArchived": False, "folderKeys": ["fUp"]}), ["isArchived", "folderKeys"]),
    # final review C1: no takeover of a colleague's doc through a folder the caller owns
    ("1.190 C1 userA move colleague's dTakeMv fUp -> own fOwnA -> DENY", False, PATCH, "docs/dTakeMv", A,
     body({"folderKeys": ["fOwnA"]}), ["folderKeys"]),
    ("1.190 C1 userA add own fOwnA to colleague's dTakeAdd -> DENY", False, PATCH, "docs/dTakeAdd", A,
     body({"folderKeys": ["fUp", "fOwnA"]}), ["folderKeys"]),
    ("1.190 C1 userA remove fUp from colleague's [fUp, fOwnA] (own folder left first) -> DENY", False, PATCH,
     "docs/dTakeRm", A, body({"folderKeys": ["fOwnA"]}), ["folderKeys"]),
    ("1.190 C1 userA move fUp -> fUp2 on [fUp, fOwnA] (own folder moves first) -> DENY", False, PATCH,
     "docs/dTakeReorder", A, body({"folderKeys": ["fOwnA", "fUp2"]}), ["folderKeys"]),
    ("1.190 C1 userA restore colleague's dTakeGone into own fOwnA -> DENY", False, PATCH, "docs/dTakeGone", A,
     body({"isArchived": False, "folderKeys": ["fOwnA"]}), ["isArchived", "folderKeys"]),
    ("1.190 userA remove fUp from [fUp, fRoom] (learning room left first) -> DENY", False, PATCH,
     "docs/dRoomSecond", A, body({"folderKeys": ["fRoom"]}), ["folderKeys"]),
    ("1.190 I3 userW(t1,t2) add t1 folder fUp to t2-only dT2Only -> DENY", False, PATCH, "docs/dT2Only", jwt("uidW"),
     body({"folderKeys": ["fUpT2", "fUp"]}), ["folderKeys"]),
    ("1.190 C1 userA(author) move own dMineMv fUp -> own fOwnA -> ALLOW", True, PATCH, "docs/dMineMv", A,
     body({"folderKeys": ["fOwnA"]}), ["folderKeys"]),
    ("1.190 userA remove first folder fUp from [fUp, fUp2] -> ALLOW", True, PATCH, "docs/dFirstRm", A,
     body({"folderKeys": ["fUp2"]}), ["folderKeys"]),
    # an author's own doc in a folder closed to members: archive (single tenant) and self-detach (shared)
    ("1.190 userA(author) archive own dClosedA in fClosed -> ALLOW", True, PATCH, "docs/dClosedA", A,
     body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA(author) self-detach own shared dClosedDetA in fClosed -> ALLOW", True, PATCH, "docs/dClosedDetA", A,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("1.190 userA(author) archive own dThreeClosedA in [fUp, fUp2, fClosed] -> ALLOW (budget)", True, PATCH,
     "docs/dThreeClosedA", A, body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA(author) self-detach own dThreeClosedDetA in [fUp, fUp2, fClosed] -> ALLOW (budget)", True, PATCH,
     "docs/dThreeClosedDetA", A, body({"tenants": ["t2"]}), ["tenants"]),
    # the folder owner is the last alternative of the docs update, so the most expensive one (spec 1.228 lock)
    ("1.190 userA(folder owner) archive dOwnFolderArc in [fOwnA, fUp2, fNo] -> ALLOW (budget)", True, PATCH,
     "docs/dOwnFolderArc", A, body({"isArchived": True}), ["isArchived"]),
    ("1.190 userA(folder owner) self-detach dOwnFolderDet in [fOwnA, fUp2, fNo] -> ALLOW (budget)", True, PATCH,
     "docs/dOwnFolderDet", A, body({"tenants": ["t2"]}), ["tenants"]),
    # spec 1.115 §7.2: groups — create by privileged/memberAdmin (no adminKeys); update/detach/delete by
    # privileged, memberAdmin or a person in the STORED adminKeys; no client may change adminKeys.
    ("userA(member) PATCH group name -> DENY", False, PATCH, "groups/gAdm", A,
     body({"name": "X"}), ["name"]),
    ("userA(member) self-detach shared group -> DENY", False, PATCH, "groups/gShared", A,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("userA(member) DELETE group -> DENY", False, DELETE, "groups/gAdm", A, None, None),
    ("userA(member) adds self to admins[] -> DENY", False, PATCH, "groups/gAdm", A,
     body({"admins": [{"key": "pE"}, {"key": "pA"}]}), ["admins"]),
    ("userA(member) adds self to admins[] + adminKeys -> DENY", False, PATCH, "groups/gAdm", A,
     body({"admins": [{"key": "pE"}, {"key": "pA"}], "adminKeys": ["pE", "pA"]}), ["admins", "adminKeys"]),
    ("userE(adminKeys) PATCH group name -> ALLOW", True, PATCH, "groups/gAdm", E,
     body({"name": "Adm2"}), ["name"]),
    ("userE(adminKeys) adds admin to admins[] -> ALLOW", True, PATCH, "groups/gAdm", E,
     body({"admins": [{"key": "pE"}, {"key": "pA"}]}), ["admins"]),
    ("userE(adminKeys) changes adminKeys -> DENY", False, PATCH, "groups/gAdm", E,
     body({"adminKeys": ["pE", "pA"]}), ["adminKeys"]),
    ("userM(memberAdmin) changes adminKeys -> DENY", False, PATCH, "groups/gAdm", M,
     body({"adminKeys": ["pM"]}), ["adminKeys"]),
    ("userD(admin) changes adminKeys -> DENY", False, PATCH, "groups/gAdm", D,
     body({"adminKeys": []}), ["adminKeys"]),
    ("userE(adminKeys) self-detach shared group -> ALLOW", True, PATCH, "groups/gShared", E,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("userM(memberAdmin) create group with adminKeys ['x'] -> DENY", False, POST, "groups?documentId=gNew1", M,
     body({"tenants": ["t1"], "name": "New1", "admins": [{"key": "x"}], "adminKeys": ["x"]}), None),
    ("userM(memberAdmin) create group without adminKeys -> ALLOW", True, POST, "groups?documentId=gNew2", M,
     body({"tenants": ["t1"], "name": "New2", "admins": [{"key": "pM"}]}), None),
    ("userP(privileged) create group with adminKeys [] -> ALLOW", True, POST, "groups?documentId=gNew3", P,
     body({"tenants": ["t1"], "name": "New3", "adminKeys": []}), None),
    ("userA(member) create group -> DENY", False, POST, "groups?documentId=gNew4", A,
     body({"tenants": ["t1"], "name": "New4"}), None),
    ("userM(memberAdmin) PATCH foreign group -> ALLOW", True, PATCH, "groups/gAdm", M,
     body({"name": "Adm3"}), ["name"]),
    ("userN(no personKey) PATCH group with adminKeys [''] -> DENY", False, PATCH, "groups/gBlank", N,
     body({"name": "X"}), ["name"]),
    ("userN2(personKey '') PATCH group with adminKeys [''] -> DENY", False, PATCH, "groups/gBlank", N2,
     body({"name": "X"}), ["name"]),
    ("userN2(personKey '') DELETE group with adminKeys [''] -> DENY", False, DELETE, "groups/gBlank", N2, None, None),
    ("userE(adminKeys) removes self from admins[] -> ALLOW (stored adminKeys)", True, PATCH, "groups/gAdm", E,
     body({"admins": [{"key": "pA"}]}), ["admins"]),
    ("userE(adminKeys) DELETE group -> ALLOW", True, DELETE, "groups/gAdm", E, None, None),
    # ── list section (spec 1.195 §5) ──────────────────────────────────────────────
    # memberKeys joins adminKeys as a server-only mirror: no client creates or changes it.
    ("1.195 userE(group admin) PATCH gList memberKeys -> DENY", False, PATCH, "groups/gList", E,
     body({"memberKeys": ["pA", "pE"]}), ["memberKeys"]),
    ("1.195 userM(memberAdmin) PATCH gList memberKeys -> DENY", False, PATCH, "groups/gList", M,
     body({"memberKeys": ["pM"]}), ["memberKeys"]),
    ("1.195 userD(admin) PATCH gList memberKeys -> DENY", False, PATCH, "groups/gList", D,
     body({"memberKeys": []}), ["memberKeys"]),
    ("1.195 userM(memberAdmin) create group with memberKeys ['pX'] -> DENY", False, POST, "groups?documentId=gNewMk", M,
     body({"tenants": ["t1"], "name": "NewMk", "memberKeys": ["pX"]}), None),
    ("1.195 userM(memberAdmin) create group with memberKeys [] -> ALLOW", True, POST, "groups?documentId=gNewMk0", M,
     body({"tenants": ["t1"], "name": "NewMk0", "memberKeys": []}), None),
    ("1.195 userE(group admin) PATCH gList name -> ALLOW (memberKeys untouched)", True, PATCH, "groups/gList", E,
     body({"name": "Liste 2"}), ["name"]),
    # listItems: group member A reads, adds, ticks and deletes
    ("1.195 member A GET liA -> ALLOW", True, GET, "listItems/liA", A, None, None),
    ("1.195 member A CREATE item, name 200 chars -> ALLOW", True, POST, "listItems?documentId=liNewA", A,
     body(list_item("x" * 200)), None),
    ("1.195 member A PATCH liA completedAt (tick) -> ALLOW", True, PATCH, "listItems/liA", A,
     body({"completedAt": "2026-12-04T10:00:00Z", "completedBy": {"key": "pA", "name1": "A"}}),
     ["completedAt", "completedBy"]),
    ("1.195 member A DELETE liDelA -> ALLOW", True, DELETE, "listItems/liDelA", A, None, None),
    ("1.195 member A PATCH liA tenants -> [t1, t2] -> DENY", False, PATCH, "listItems/liA", A,
     body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("1.195 member A PATCH liA createdBy -> other person -> DENY", False, PATCH, "listItems/liA", A,
     body({"createdBy": {"key": "pE", "name1": "E"}}), ["createdBy"]),
    ("1.195 member A PATCH liA completedAt again (createdBy, tenants untouched) -> ALLOW", True, PATCH, "listItems/liA", A,
     body({"completedAt": ""}), ["completedAt"]),
    # createdBy / completedBy must name the caller (no adding or ticking in another person's name)
    ("1.195 member A CREATE item createdBy pE -> DENY", False, POST, "listItems?documentId=liSpoofA", A,
     body(list_item("Spoof", creator="pE")), None),
    ("1.195 member A CREATE item without createdBy -> DENY", False, POST, "listItems?documentId=liNoByA", A,
     body({k: v for k, v in list_item("ohne").items() if k != "createdBy"}), None),
    ("1.195 member A CREATE item completedBy pE -> DENY", False, POST, "listItems?documentId=liSpoofDoneA", A,
     body({**list_item("Spoof"), "completedAt": "2026-12-04T10:00:00Z", "completedBy": {"key": "pE", "name1": "E"}}), None),
    ("1.195 group admin E CREATE item createdBy pE -> ALLOW", True, POST, "listItems?documentId=liNewE", E,
     body(list_item("E", creator="pE")), None),
    ("1.195 member A PATCH liA tick as pE -> DENY", False, PATCH, "listItems/liA", A,
     body({"completedAt": "2026-12-04T10:00:00Z", "completedBy": {"key": "pE", "name1": "E"}}),
     ["completedAt", "completedBy"]),
    ("1.195 group admin E PATCH liA tick as pE -> ALLOW", True, PATCH, "listItems/liA", E,
     body({"completedAt": "2026-12-04T10:05:00Z", "completedBy": {"key": "pE", "name1": "E"}}),
     ["completedAt", "completedBy"]),
    ("1.195 member A PATCH liA untick (completedBy removed) -> ALLOW", True, PATCH, "listItems/liA", A,
     body({"completedAt": ""}), ["completedAt", "completedBy"]),
    ("1.195 member A GET liGone (groupKey names no group) -> DENY", False, GET, "listItems/liGone", A, None, None),
    ("1.195 member A GET liFgn (t2 group lists pA in memberKeys) -> DENY", False, GET, "listItems/liFgn", A, None, None),
    ("1.195 member A GET listItems/none (read-then-create) -> ALLOW(404)", True, GET, "listItems/none", A, None, None),
    # group admin E is not in memberKeys but administers the group
    ("1.195 group admin E GET liA -> ALLOW", True, GET, "listItems/liA", E, None, None),
    ("1.195 group admin E PATCH liA name -> ALLOW", True, PATCH, "listItems/liA", E,
     body({"name": "Milch 2"}), ["name"]),
    # empty personKey, and a tenant member who is not a group member (memberAdmin is not privileged)
    ("1.195 userN2(personKey '') GET liA -> DENY", False, GET, "listItems/liA", N2, None, None),
    ("1.195 userN2(personKey '') PATCH liA -> DENY", False, PATCH, "listItems/liA", N2,
     body({"completedAt": "x"}), ["completedAt"]),
    ("1.195 userM(not member) GET liA -> DENY", False, GET, "listItems/liA", M, None, None),
    ("1.195 userM(not member) PATCH liA -> DENY", False, PATCH, "listItems/liA", M,
     body({"completedAt": "x"}), ["completedAt"]),
    ("1.195 userM(not member) CREATE item in gList -> DENY", False, POST, "listItems?documentId=liNewM", M,
     body(list_item("M", creator="pM")), None),
    ("1.195 userM(not member) DELETE liA -> DENY", False, DELETE, "listItems/liA", M, None, None),
    # validation and immutable keys
    ("1.195 member A CREATE item, name 201 chars -> DENY", False, POST, "listItems?documentId=liLongA", A,
     body(list_item("x" * 201)), None),
    ("1.195 member A CREATE item without listKey -> DENY", False, POST, "listItems?documentId=liNoKeyA", A,
     body({k: v for k, v in list_item("ohne").items() if k != "listKey"}), None),
    ("1.195 member A PATCH liA groupKey -> gOpen -> DENY", False, PATCH, "listItems/liA", A,
     body({"groupKey": "gOpen"}), ["groupKey"]),
    ("1.195 member A PATCH liA groupKey -> '' -> DENY", False, PATCH, "listItems/liA", A,
     body({"groupKey": ""}), ["groupKey"]),
    ("1.195 member A PATCH liA listKey -> DENY", False, PATCH, "listItems/liA", A,
     body({"listKey": "sOther"}), ["listKey"]),
    # content admin: may delete (section delete cascade), may not edit
    ("1.195 contentAdmin C(not member) GET liA -> ALLOW", True, GET, "listItems/liA", C, None, None),
    ("1.195 contentAdmin C DELETE liDelC -> ALLOW", True, DELETE, "listItems/liDelC", C, None, None),
    ("1.195 contentAdmin C PATCH liA -> DENY", False, PATCH, "listItems/liA", C,
     body({"name": "C"}), ["name"]),
    ("1.195 privileged P PATCH liA -> ALLOW", True, PATCH, "listItems/liA", P,
     body({"name": "Milch 3"}), ["name"]),
    # groupKey '' is open to the tenant; tenant isolation holds
    ("1.195 userL(t1, no role) GET liOpen -> ALLOW", True, GET, "listItems/liOpen", jwt("uidL"), None, None),
    ("1.195 userL(t1, no role) CREATE open item -> ALLOW", True, POST, "listItems?documentId=liNewOpen", jwt("uidL"),
     body(list_item("L", list_key="sOpen", group_key="", creator="pL")), None),
    ("1.195 userG2(t2) GET liOpen (t1) -> DENY", False, GET, "listItems/liOpen", jwt("uidG2"), None, None),
    ("1.195 member A(t1) GET liT2 -> DENY", False, GET, "listItems/liT2", A, None, None),
    ("1.195 anon GET liOpen -> DENY", False, GET, "listItems/liOpen", None, None, None),
    # group memberships (memberKeys source): plain members may not join or edit; org memberships need memberAdmin / privileged (spec 2.120)
    ("1.195 member A CREATE own membership in gList -> DENY", False, POST, "memberships?documentId=mgNewA", A,
     body(group_membership("pA")), None),
    ("1.195 userL(no role) CREATE own membership in gList -> DENY", False, POST, "memberships?documentId=mgNewL",
     jwt("uidL"), body(group_membership("pL")), None),
    ("1.195 userL(no role) CREATE membership in a missing group -> DENY", False, POST, "memberships?documentId=mgNewX",
     jwt("uidL"), body(group_membership("pL", org="gMissing")), None),
    ("1.195 group admin E CREATE membership pL in gList -> ALLOW", True, POST, "memberships?documentId=mgNewE", E,
     body(group_membership("pL")), None),
    ("1.195 memberAdmin M CREATE membership pL in gList -> ALLOW", True, POST, "memberships?documentId=mgNewM", M,
     body(group_membership("pL")), None),
    ("1.195 privileged P CREATE membership pL in gList -> ALLOW", True, POST, "memberships?documentId=mgNewP", P,
     body(group_membership("pL")), None),
    ("2.120 member A CREATE org membership -> DENY", False, POST, "memberships?documentId=moNewA", A,
     body(group_membership("pA", org="o1", org_type="org")), None),
    ("2.120 memberAdmin M CREATE org membership -> ALLOW (control)", True, POST, "memberships?documentId=moNewM", M,
     body(group_membership("pA", org="o1", org_type="org")), None),
    ("1.195 member A PATCH mgA memberName2 -> DENY", False, PATCH, "memberships/mgA", A,
     body({"memberName2": "y"}), ["memberName2"]),
    ("1.195 member A PATCH moA (org) -> group gList -> DENY", False, PATCH, "memberships/moA", A,
     body({"orgKey": "gList", "orgModelType": "group"}), ["orgKey", "orgModelType"]),
    ("1.195 group admin E PATCH mgA memberName2 -> ALLOW", True, PATCH, "memberships/mgA", E,
     body({"memberName2": "z"}), ["memberName2"]),
    ("1.195 memberAdmin M PATCH mgA -> org o1 -> ALLOW", True, PATCH, "memberships/mgA", M,
     body({"orgKey": "o1", "orgModelType": "org"}), ["orgKey", "orgModelType"]),
    # ── training courses (spec 1.132 §6.1) ────────────────────────────────────────
    # calevents: attendance / confirmation fields and courseKey are course-editor territory
    # (trainerKeys, responsibleKeys, admin of the course group, eventAdmin, privileged) on a
    # course that is not locked. Everything else on calevents stays tenant-wide, as before.
    ("member PATCH attendees only on course event -> ALLOW", True, PATCH, "calevents/evC", A,
     body({"attendees": [{"person": {"key": "pA"}, "state": "accepted"}]}), ["attendees"]),
    ("member PATCH name of course event -> ALLOW (unchanged behaviour)", True, PATCH, "calevents/evC", A,
     body({"name": "Training 2"}), ["name"]),
    ("member PATCH attendance -> DENY", False, PATCH, "calevents/evC", A,
     body({"attendance": {"pA": {"presence": "present"}}}), ["attendance"]),
    ("member PATCH attendance.pA (field path) -> DENY", False, PATCH, "calevents/evC", A,
     body({"attendance": {"pA": {"presence": "present"}}}), ["attendance.pA"]),
    ("member PATCH attendanceConfirmedBy -> DENY", False, PATCH, "calevents/evC", A,
     body({"attendanceConfirmedBy": {"key": "pA", "name1": "A"}}), ["attendanceConfirmedBy"]),
    ("trainer PATCH attendance -> ALLOW", True, PATCH, "calevents/evC", T2,
     body({"attendance": {"pA": {"presence": "present"}}}), ["attendance"]),
    ("trainer PATCH attendance.pA + confirmation in one update -> ALLOW", True, PATCH, "calevents/evC", T2,
     body({"attendance": {"pA": {"presence": "absent"}}, "attendanceConfirmedBy": {"key": "pT2", "name1": "T2"},
           "attendanceConfirmedAt": "20261101120000"}),
     ["attendance.pA", "attendanceConfirmedBy", "attendanceConfirmedAt"]),
    ("trainer PATCH attendance on event without course -> DENY", False, PATCH, "calevents/evFree", T2,
     body({"attendance": {}}), ["attendance"]),
    ("trainer PATCH attendance on legacy event without courseKey field -> DENY", False, PATCH,
     "calevents/evLegacy", T2, body({"attendance": {"pA": {"presence": "present"}}}), ["attendance"]),
    ("group admin PATCH attendance -> ALLOW", True, PATCH, "calevents/evC", E,
     body({"attendanceConfirmedAt": "20261101120000"}), ["attendanceConfirmedAt"]),
    ("responsible PATCH attendance -> ALLOW", True, PATCH, "calevents/evC", R,
     body({"attendanceConfirmedAt": "20261101130000"}), ["attendanceConfirmedAt"]),
    ("eventAdmin PATCH attendance -> ALLOW", True, PATCH, "calevents/evC", EA,
     body({"attendance": {"pA": {"presence": "excused"}}}), ["attendance.pA"]),
    ("privileged PATCH attendance -> ALLOW", True, PATCH, "calevents/evC", P,
     body({"attendance": {"pA": {"presence": "present"}}}), ["attendance.pA"]),
    ("admin t2 PATCH attendance on t1 course event -> DENY (cross-tenant)", False, PATCH, "calevents/evC", B,
     body({"attendance": {}}), ["attendance"]),
    ("trainer attendance on locked course -> DENY", False, PATCH, "calevents/evL", T2,
     body({"attendance": {}}), ["attendance"]),
    ("privileged attendance on locked course -> DENY (lock is for everyone)", False, PATCH, "calevents/evL", P,
     body({"attendanceConfirmedAt": "20261101120000"}), ["attendanceConfirmedAt"]),
    ("member sets courseKey -> DENY", False, PATCH, "calevents/evFree", A,
     body({"courseKey": "c1"}), ["courseKey"]),
    ("member PATCH courseKey '' on legacy event without the field -> ALLOW (absent == '')", True, PATCH,
     "calevents/evLegacy", A, body({"courseKey": ""}), ["courseKey"]),
    ("member PATCH unchanged courseKey on course event -> ALLOW", True, PATCH, "calevents/evC", A,
     body({"courseKey": "c1", "name": "Training 3"}), ["courseKey", "name"]),
    ("member takes event out of course -> DENY", False, PATCH, "calevents/evC2", A,
     body({"courseKey": ""}), ["courseKey"]),
    ("trainer sets courseKey -> ALLOW", True, PATCH, "calevents/evFree2", T2,
     body({"courseKey": "c1"}), ["courseKey"]),
    ("trainer takes event out of own course -> ALLOW", True, PATCH, "calevents/evC2", T2,
     body({"courseKey": ""}), ["courseKey"]),
    ("trainer of c1 moves event to foreign course c2 -> DENY", False, PATCH, "calevents/evC3", T2,
     body({"courseKey": "c2"}), ["courseKey"]),
    ("trainer sets courseKey of a locked course -> DENY", False, PATCH, "calevents/evFree3", T2,
     body({"courseKey": "cLocked"}), ["courseKey"]),
    ("trainer takes event out of a locked course -> DENY", False, PATCH, "calevents/evL", T2,
     body({"courseKey": ""}), ["courseKey"]),
    ("privileged sets courseKey of a missing course -> DENY", False, PATCH, "calevents/evFree3", P,
     body({"courseKey": "cMissing"}), ["courseKey"]),
    ("eventAdmin sets courseKey -> ALLOW", True, PATCH, "calevents/evFree4", EA,
     body({"courseKey": "c1"}), ["courseKey"]),
    ("admin t2 links a t2 event to a t1 course -> DENY (course tenant)", False, PATCH, "calevents/evT2", B,
     body({"courseKey": "c1"}), ["courseKey"]),
    # calevent create: resetAttendance() sends attendance {} + attendanceConfirmedAt '' — always fine;
    # a non-empty courseKey needs a course editor, a non-empty attendance is never created.
    ("member creates calevent with empty attendance/courseKey -> ALLOW", True, POST, "calevents?documentId=evNew1", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "", "attendees": [],
           "attendance": {}, "attendanceConfirmedAt": ""}), None),
    ("member creates legacy-shaped calevent (no course fields) -> ALLOW", True, POST, "calevents?documentId=evNew2", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu"}), None),
    ("member creates calevent in a course -> DENY", False, POST, "calevents?documentId=evNew3", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "c1", "attendance": {},
           "attendanceConfirmedAt": ""}), None),
    ("trainer creates calevent in own course -> ALLOW", True, POST, "calevents?documentId=evNew4", T2,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "c1", "attendance": {},
           "attendanceConfirmedAt": ""}), None),
    ("trainer creates calevent in a locked course -> DENY", False, POST, "calevents?documentId=evNew5", T2,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "cLocked", "attendance": {},
           "attendanceConfirmedAt": ""}), None),
    ("member creates calevent with attendance -> DENY", False, POST, "calevents?documentId=evNew6", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "",
           "attendance": {"pA": {"presence": "present"}}}), None),
    ("trainer creates course calevent with attendance -> DENY", False, POST, "calevents?documentId=evNew7", T2,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "courseKey": "c1",
           "attendance": {"pA": {"presence": "present"}}}), None),
    ("member creates calevent already confirmed -> DENY", False, POST, "calevents?documentId=evNew8", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "attendance": {},
           "attendanceConfirmedAt": "20261101120000"}), None),
    ("member creates calevent with attendanceConfirmedBy -> DENY", False, POST, "calevents?documentId=evNew9", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu",
           "attendanceConfirmedBy": {"key": "pA", "name1": "A"}}), None),
    # courses: tenant read; written by privileged, stored responsibleKeys or admin of the course group;
    # trainerKeys/responsibleKeys are server-maintained; archive instead of delete.
    ("member GET course -> ALLOW", True, GET, "courses/c1", A, None, None),
    ("admin t2 GET t1 course -> DENY (cross-tenant)", False, GET, "courses/c1", B, None, None),
    ("member PATCH course name -> DENY", False, PATCH, "courses/cMut", A, body({"name": "X"}), ["name"]),
    ("trainer PATCH course name -> DENY", False, PATCH, "courses/cMut", T2, body({"name": "X"}), ["name"]),
    ("eventAdmin PATCH course name -> DENY", False, PATCH, "courses/cMut", EA, body({"name": "X"}), ["name"]),
    ("responsible PATCH course name -> ALLOW", True, PATCH, "courses/cMut", R, body({"name": "K2"}), ["name"]),
    ("group admin locks course -> ALLOW", True, PATCH, "courses/cMut", E, body({"isLocked": True}), ["isLocked"]),
    ("privileged unlocks course -> ALLOW", True, PATCH, "courses/cMut", P, body({"isLocked": False}), ["isLocked"]),
    ("admin t2 PATCH t1 course -> DENY (cross-tenant)", False, PATCH, "courses/cMut", B,
     body({"name": "X"}), ["name"]),
    ("responsible changes trainerKeys -> DENY", False, PATCH, "courses/c1", R,
     body({"trainerKeys": ["pR"]}), ["trainerKeys"]),
    ("privileged changes responsibleKeys -> DENY", False, PATCH, "courses/c1", P,
     body({"responsibleKeys": ["pP"]}), ["responsibleKeys"]),
    ("responsible PATCH unchanged trainerKeys -> ALLOW", True, PATCH, "courses/cMut", R,
     body({"trainerKeys": ["pT2"], "name": "K3"}), ["trainerKeys", "name"]),
    ("responsible moves course to a group they do not admin -> DENY", False, PATCH, "courses/cMut", R,
     body({"groupKey": "gShared"}), ["groupKey"]),
    ("member DELETE course -> DENY", False, DELETE, "courses/c1", A, None, None),
    ("privileged DELETE course -> DENY (archive only)", False, DELETE, "courses/c1", P, None, None),
    ("group admin creates course in own group -> ALLOW", True, POST, "courses?documentId=cNew1", E,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gCourse", "isLocked": False}), None),
    ("privileged creates course with empty key mirrors -> ALLOW", True, POST, "courses?documentId=cNew2", P,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gNone",
           "trainerKeys": [], "responsibleKeys": []}), None),
    ("member creates course -> DENY", False, POST, "courses?documentId=cNew3", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gCourse"}), None),
    ("group admin creates course with trainerKeys -> DENY", False, POST, "courses?documentId=cNew4", E,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gCourse", "trainerKeys": ["pE"]}), None),
    ("privileged creates course with responsibleKeys -> DENY", False, POST, "courses?documentId=cNew5", P,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gCourse",
           "responsibleKeys": ["pP"]}), None),
    ("admin t2 creates course in t1 -> DENY (cross-tenant)", False, POST, "courses?documentId=cNew6", B,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gCourse"}), None),
    # courses/{key}/finance: amounts — responsible, group admin, treasurer, privileged only.
    ("trainer reads finance -> DENY", False, GET, "courses/c1/finance/settings", T2, None, None),
    ("member reads finance -> DENY", False, GET, "courses/c1/finance/settings", A, None, None),
    ("eventAdmin reads finance -> DENY", False, GET, "courses/c1/finance/settings", EA, None, None),
    ("responsible reads finance -> ALLOW", True, GET, "courses/c1/finance/settings", R, None, None),
    ("treasurer reads finance -> ALLOW", True, GET, "courses/c1/finance/settings", T, None, None),
    ("group admin reads finance -> ALLOW", True, GET, "courses/c1/finance/settings", E, None, None),
    ("privileged reads finance -> ALLOW", True, GET, "courses/c1/finance/settings", P, None, None),
    ("admin t2 reads t1 course finance -> DENY (cross-tenant)", False, GET, "courses/c1/finance/settings", B,
     None, None),
    ("responsible writes finance -> ALLOW", True, PATCH, "courses/c1/finance/settings", R,
     body({"accountKey": "6000"}), ["accountKey"]),
    ("trainer writes finance -> DENY", False, PATCH, "courses/c1/finance/settings", T2,
     body({"accountKey": "6001"}), ["accountKey"]),
    ("treasurer creates finance of another course -> DENY (reads rates, does not set them, spec §6)", False, POST,
     "courses/cMut/finance?documentId=settings", T, body({"accountingTenantId": "t1", "accountKey": ""}), None),
    ("treasurer writes finance -> DENY (spec §6)", False, PATCH, "courses/c1/finance/settings", T,
     body({"accountKey": "6002"}), ["accountKey"]),
    ("group admin writes finance -> ALLOW", True, PATCH, "courses/c1/finance/settings", E,
     body({"accountKey": "6003"}), ["accountKey"]),
    ("privileged creates finance of another course -> ALLOW", True, POST, "courses/cMut/finance?documentId=settings", P,
     body({"accountingTenantId": "t1", "accountKey": ""}), None),
    ("privileged reads finance of a missing course -> DENY", False, GET, "courses/cMissing/finance/settings", P,
     None, None),
    # fix round 1 — group admin only for a group of the caller's own tenant (persons span tenants)
    ("t1 user admin of a t2-only group creates course on it -> DENY", False, POST, "courses?documentId=cNew7", GA,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gT2Only"}), None),
    ("t1 user admin of a t2-only group reads that course's finance -> DENY", False, GET,
     "courses/cCross/finance/settings", GA, None, None),
    ("t1 user admin of a t2-only group PATCHes that course -> DENY", False, PATCH, "courses/cCross", GA,
     body({"name": "X"}), ["name"]),
    ("t1 user admin of a t2-only group PATCHes attendance of its event -> DENY", False, PATCH,
     "calevents/evCross", GA, body({"attendanceConfirmedAt": "20261101120000"}), ["attendanceConfirmedAt"]),
    ("t1 user admin of a t2-only group assigns an event to that course -> DENY", False, PATCH,
     "calevents/evFree3", GA, body({"courseKey": "cCross"}), ["courseKey"]),
    ("admin of an unrelated group PATCHes courses/c1 -> DENY", False, PATCH, "courses/c1", GA,
     body({"name": "X"}), ["name"]),
    ("admin of own t1 group creates course on it -> ALLOW", True, POST, "courses?documentId=cNew8", GA,
     body({"tenants": ["t1"], "isArchived": False, "name": "Neu", "groupKey": "gOther"}), None),
    ("group admin moves a course to another group they admin -> ALLOW", True, PATCH, "courses/cMove", E,
     body({"groupKey": "gCourse2"}), ["groupKey"]),
    # fix round 1 — malformed courseKey values never reach get()
    ("trainer sets courseKey 'c1/finance/settings' -> DENY", False, PATCH, "calevents/evFree3", T2,
     body({"courseKey": "c1/finance/settings"}), ["courseKey"]),
    ("privileged sets courseKey null -> DENY (non-string key)", False, PATCH, "calevents/evFree3", P,
     {"fields": {"courseKey": {"nullValue": None}}}, ["courseKey"]),
    ("group admin moves event from c1 to c3 (both groups admined) -> ALLOW", True, PATCH, "calevents/evC4", E,
     body({"courseKey": "c3"}), ["courseKey"]),
    # 1000-expression limit: the same move in one save with new organisers (spec 1.226), the most expensive calevent update
    ("group admin moves event from c1 to c3 and changes the organisers -> ALLOW", True, PATCH, "calevents/evC4Org", E,
     body({"courseKey": "c3", "responsiblePersons": [{"key": "pE"}], "organiserChangedBy": "pE"}),
     ["courseKey", "responsiblePersons", "organiserChangedBy"]),
    ("plain member moves event from c1 to c3 and changes the organisers -> DENY", False, PATCH, "calevents/evC4Cal", A,
     body({"courseKey": "c3", "responsiblePersons": [{"key": "pA"}], "organiserChangedBy": "pA"}),
     ["courseKey", "responsiblePersons", "organiserChangedBy"]),
    # fix round 1 — archive / delete of a course event is assignment: course editor, unlocked course
    ("member DELETE course event -> DENY", False, DELETE, "calevents/evDel1", A, None, None),
    ("trainer DELETE course event -> ALLOW", True, DELETE, "calevents/evDel2", T2, None, None),
    ("member archives course event -> DENY", False, PATCH, "calevents/evArch1", A,
     body({"isArchived": True}), ["isArchived"]),
    ("trainer archives course event -> ALLOW", True, PATCH, "calevents/evArch2", T2,
     body({"isArchived": True}), ["isArchived"]),
    ("trainer archives event of a locked course -> DENY", False, PATCH, "calevents/evL", T2,
     body({"isArchived": True}), ["isArchived"]),
    ("privileged DELETE event of a locked course -> DENY", False, DELETE, "calevents/evL", P, None, None),
    ("member DELETE event without course -> ALLOW (unchanged)", True, DELETE, "calevents/evFreeDel", A, None, None),
    ("member archives event without course -> ALLOW (unchanged)", True, PATCH, "calevents/evFreeArch", A,
     body({"isArchived": True}), ["isArchived"]),
    ("member archives legacy event without courseKey field -> ALLOW (unchanged)", True, PATCH,
     "calevents/evLegacyArch", A, body({"isArchived": True}), ["isArchived"]),
    ("member DELETE legacy event without courseKey field -> ALLOW (unchanged)", True, DELETE,
     "calevents/evLegacyDel", A, None, None),
    # final fix wave — cancelling (state to/from 'cancelled') a course event is an archive change
    ("member cancels course event -> DENY", False, PATCH, "calevents/evCancel1", A,
     body({"state": "cancelled", "cancelMessage": "Regen"}), ["state", "cancelMessage"]),
    ("member takes back the cancellation of a course event -> DENY", False, PATCH, "calevents/evCancelOff", A,
     body({"state": "definitive", "cancelMessage": ""}), ["state", "cancelMessage"]),
    ("member edits cancelMessage of a cancelled course event, state kept -> ALLOW", True, PATCH,
     "calevents/evCancelOff", A, body({"state": "cancelled", "cancelMessage": "Sturm"}), ["state", "cancelMessage"]),
    ("trainer cancels course event (unlocked) -> ALLOW", True, PATCH, "calevents/evCancel2", T2,
     body({"state": "cancelled", "cancelMessage": "Regen"}), ["state", "cancelMessage"]),
    ("trainer cancels event of a locked course -> DENY", False, PATCH, "calevents/evCancelL", T2,
     body({"state": "cancelled", "cancelMessage": "Regen"}), ["state", "cancelMessage"]),
    ("privileged cancels event of a locked course -> DENY (lock is for everyone)", False, PATCH, "calevents/evCancelL", P,
     body({"state": "cancelled", "cancelMessage": "Regen"}), ["state", "cancelMessage"]),
    ("member cancels event without course -> ALLOW (unchanged)", True, PATCH, "calevents/evCancelFree", A,
     body({"state": "cancelled", "cancelMessage": "Regen"}), ["state", "cancelMessage"]),
    # privacy 1.19 D-P4-10: a person's avatar is a picture OF that person — only they,
    # memberAdmin or privileged may write it. Non-person avatars stay tenant content.
    # the doc id is tenant-scoped (`t1.person.pA`); a bare id (`person.pA`) is the shared
    # default the app falls back to. canWriteAvatar accepts both shapes for the subject.
    ("userA create own avatar -> ALLOW", True, POST, "avatars?documentId=t1.person.pA", A,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/person/pA/avatar/a.jpg"}), None),
    # spec 1.212: a shared person portrait carries the person's tenant; `system` is for org/location only.
    ("userA create own SHARED avatar with tenants [system] -> DENY", False, POST, "avatars?documentId=person.pA", A,
     body({"tenants": ["system"], "isArchived": False, "storagePath": "tenant/t1/person/pA/avatar/a.jpg"}), None),
    ("userA create own SHARED default avatar (bare id) -> ALLOW", True, POST, "avatars?documentId=person.pA", A,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/person/pA/avatar/a.jpg"}), None),
    ("userA create foreign person avatar -> DENY", False, POST, "avatars?documentId=t1.person.pC", A,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/person/pC/avatar/a.jpg"}), None),
    ("userA create foreign SHARED default avatar (bare id) -> DENY", False, POST, "avatars?documentId=person.pC", A,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/person/pC/avatar/a.jpg"}), None),
    ("userM(memberAdmin) create foreign person avatar -> ALLOW", True, POST, "avatars?documentId=t1.person.pE", M,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/person/pE/avatar/a.jpg"}), None),
    ("userA create org avatar (not a person) -> ALLOW", True, POST, "avatars?documentId=t1.org.oA", A,
     body({"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/org/oA/avatar/a.jpg"}), None),
    ("userA PATCH own avatar -> ALLOW", True, PATCH, "avatars/t1.person.pA", A,
     body({"storagePath": "tenant/t1/person/pA/avatar/b.jpg"}), ["storagePath"]),
    ("userA PATCH foreign person avatar -> DENY", False, PATCH, "avatars/t1.person.pE", A,
     body({"storagePath": "tenant/t1/person/pE/avatar/b.jpg"}), ["storagePath"]),
    ("userA DELETE foreign person avatar -> DENY", False, DELETE, "avatars/t1.person.pE", A, None, None),
    ("userA DELETE own avatar -> ALLOW", True, DELETE, "avatars/t1.person.pA", A, None, None),

    # ── alias (spec 2026-08-22) ────────────────────────────────────────────────────
    # Lesen darf jeder Tenant-Nutzer: ein lookup-Space loest clientseitig auf (Diary).
    ("userA GET aliases/t1__qr__ab3x4y -> ALLOW", True, GET, "aliases/t1__qr__ab3x4y", A, None, None),
    ("anon GET aliases/t1__qr__ab3x4y -> DENY", False, GET, "aliases/t1__qr__ab3x4y", None, None, None),
    ("userA GET t2's alias -> DENY (cross-tenant)", False, GET, "aliases/t2__qr__zz9k1m", A, None, None),
    # Schreiben darf NIEMAND — auch der Admin nicht. Die Rolle ist nicht der Grund.
    ("userA(plain) CREATE alias -> DENY", False, POST, "aliases?documentId=t1__qr__neu01", A,
     body({"tenants": ["t1"], "isArchived": False, "space": "qr", "alias": "Neu01",
           "targetType": "url", "targetUrl": "https://seeclub.org", "createdBy": "person.pA",
           "isEnabled": True, "useCount": 0}), None),
    ("userD(admin t1) CREATE alias -> DENY (CF-write-only, not a role gate)", False,
     POST, "aliases?documentId=t1__qr__neu02", D,
     body({"tenants": ["t1"], "isArchived": False, "space": "qr", "alias": "Neu02",
           "targetType": "url", "targetUrl": "https://seeclub.org", "createdBy": "person.pD",
           "isEnabled": True, "useCount": 0}), None),
    # DER eigentliche Befund: ein Update wuerde einen gedruckten Alias umbiegen.
    ("userD(admin t1) PATCH existing alias targetUrl -> DENY (printed code hijack)", False,
     PATCH, "aliases/t1__qr__ab3x4y", D, body({"targetUrl": "https://evil.example"}), ["targetUrl"]),
    ("userD(admin t1) DELETE alias -> DENY", False, DELETE, "aliases/t1__qr__ab3x4y", D, None, None),
    # aliasSpaces: Konfiguration. Admin legt an, niemand loescht — ein geloeschter Space
    # macht JEDEN seiner Aliase unaufloesbar, auch die bereits gedruckten.
    ("userD(admin t1) CREATE aliasSpace -> ALLOW", True, POST, "aliasSpaces?documentId=asNew", D,
     body({"tenants": ["t1"], "isArchived": False, "name": "mail", "kind": "redirect",
           "isEnabled": True, "roleNeeded": "privileged"}), None),
    ("userA(plain) CREATE aliasSpace -> DENY", False, POST, "aliasSpaces?documentId=asNope", A,
     body({"tenants": ["t1"], "isArchived": False, "name": "nope", "kind": "redirect",
           "isEnabled": True, "roleNeeded": "privileged"}), None),
    ("userD(admin t1) PATCH aliasSpace label -> ALLOW", True, PATCH, "aliasSpaces/as1", D,
     body({"label": "QR-Codes"}), ["label"]),
    ("userD(admin t1) DELETE aliasSpace -> DENY (orphans printed codes)", False,
     DELETE, "aliasSpaces/as1", D, None, None),
    ("userB(admin t2) PATCH t1's aliasSpace -> DENY (cross-tenant)", False,
     PATCH, "aliasSpaces/as1", B, body({"label": "hijack"}), ["label"]),
    # aliasStats ist ein Aggregat (tenant-lesbar), aliasEvents traegt uid + gehashte IP
    # und ist deshalb privilegiert — der Unterschied ist der ganze Punkt von 'counter'.
    ("userA GET aliasStats -> ALLOW", True, GET, "aliasStats/t1__qr__ab3x4y__2026-08-22", A, None, None),
    ("userA(plain) GET aliasEvents -> DENY (privileged only)", False,
     GET, "aliasEvents/ev1", A, None, None),
    ("userP(privileged t1) GET aliasEvents -> ALLOW", True, GET, "aliasEvents/ev1", P, None, None),
    ("userP(privileged) PATCH aliasStats -> DENY (CF-written)", False,
     PATCH, "aliasStats/t1__qr__ab3x4y__2026-08-22", P, body({"count": 999}), ["count"]),
    # bank import (spec 1.60): treasurer config + client-written staging rows;
    # only the postBankImport callable (admin SDK) may set status 'posted' / bookingKey.
    ("treasurer T CREATE bank-import-rows (mapped, no bookingKey) -> ALLOW", True, POST, "bank-import-rows?documentId=rowNew", T,
     body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "importKey": "rowNew", "status": "mapped", "bookingKey": ""}), None),
    ("treasurer T CREATE bank-import-rows with status posted -> DENY", False, POST, "bank-import-rows?documentId=rowBad", T,
     body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "importKey": "rowBad", "status": "posted", "bookingKey": ""}), None),
    ("treasurer T PATCH rowOpen.bookingKey -> DENY", False, PATCH, "bank-import-rows/rowOpen", T, body({"bookingKey": "bank-x"}), ["bookingKey"]),
    ("treasurer T PATCH rowOpen.status=error -> DENY", False, PATCH, "bank-import-rows/rowOpen", T, body({"status": "error"}), ["status"]),
    ("treasurer T PATCH rowOpen.title -> ALLOW", True, PATCH, "bank-import-rows/rowOpen", T, body({"title": "X"}), ["title"]),
    # Umlagen (spec 1.65 D24)
    ("treasurer T GET cost-allocations/allocA -> ALLOW", True, GET, "cost-allocations/allocA", T, None, None),
    ("member A GET cost-allocations/allocA -> DENY", False, GET, "cost-allocations/allocA", A, None, None),
    ("privileged P GET cost-allocations/allocA -> ALLOW (D26, project page)", True, GET, "cost-allocations/allocA", P, None, None),
    ("privileged P PATCH cost-allocations/allocA -> DENY", False, PATCH, "cost-allocations/allocA", P, body({"title": "Z"}), ["title"]),
    ("privileged P GET cost-centers/ccA -> ALLOW (D26)", True, GET, "cost-centers/ccA", P, None, None),
    ("member A GET cost-centers/ccA -> DENY", False, GET, "cost-centers/ccA", A, None, None),
    ("privileged P PATCH cost-centers/ccA -> DENY", False, PATCH, "cost-centers/ccA", P, body({"name": "X"}), ["name"]),
    # Trainer-Abrechnung (spec 1.167 §6) — agreements: trainer (own), privileged, treasurer, admin read
    ("trainer GET trainer-agreements/taA -> ALLOW", True, GET, "trainer-agreements/taA", TR, None, None),
    ("member A GET trainer-agreements/taA -> DENY", False, GET, "trainer-agreements/taA", A, None, None),
    ("privileged P GET trainer-agreements/taA -> ALLOW", True, GET, "trainer-agreements/taA", P, None, None),
    ("treasurer T GET trainer-agreements/taA -> ALLOW", True, GET, "trainer-agreements/taA", T, None, None),
    ("admin D GET trainer-agreements/taA -> ALLOW", True, GET, "trainer-agreements/taA", D, None, None),
    ("admin B (t2) GET trainer-agreements/taA -> DENY (foreign tenant)", False, GET, "trainer-agreements/taA", B, None, None),
    ("trainer Tr2 GET trainer-agreements/taA -> DENY (not his)", False, GET, "trainer-agreements/taA", TR2, None, None),
    ("trainer PATCH trainer-agreements/taA services -> DENY", False, PATCH, "trainer-agreements/taA", TR, body({"services": []}), ["services"]),
    ("privileged P PATCH trainer-agreements/taA -> DENY", False, PATCH, "trainer-agreements/taA", P, body({"payablesNote": "x"}), ["payablesNote"]),
    ("treasurer T PATCH trainer-agreements/taA -> ALLOW", True, PATCH, "trainer-agreements/taA", T, body({"payablesNote": "Bitte bis zum 5."}), ["payablesNote"]),
    ("trainer CREATE trainer-agreements for himself -> DENY", False, POST, "trainer-agreements?documentId=taNew1", TR, body(tr_agreement()), None),
    ("treasurer T CREATE trainer-agreements -> ALLOW", True, POST, "trainer-agreements?documentId=taNew2", T, body(tr_agreement()), None),
    ("treasurer T CREATE trainer-agreements tenants=[t2] -> DENY", False, POST, "trainer-agreements?documentId=taNew3", T, body(tr_agreement(tenants=["t2"])), None),
    ("treasurer T PATCH trainer-agreements/taA tenants=[t1,t2] -> DENY (foreign tenant added)", False, PATCH, "trainer-agreements/taA", T, body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("treasurer T CREATE trainer-agreements tenants=[t1,t2] -> DENY (foreign tenant)", False, POST, "trainer-agreements?documentId=taNew4", T, body(tr_agreement(tenants=["t1", "t2"])), None),
    ("treasurer T CREATE trainer-agreements for a t2 person -> DENY", False, POST, "trainer-agreements?documentId=taNew5", T, body(tr_agreement(person="pB")), None),
    ("treasurer T CREATE trainer-agreements for a t1 person -> ALLOW", True, POST, "trainer-agreements?documentId=taNew6", T, body(tr_agreement(person="pA")), None),
    ("treasurer T PATCH trainer-agreements/taA personKey to a t2 person -> DENY", False, PATCH, "trainer-agreements/taA", T, body({"personKey": "pB"}), ["personKey"]),
    ("treasurer T DELETE trainer-agreements/taA -> DENY (archive)", False, DELETE, "trainer-agreements/taA", T, None, None),
    # work entries: read like agreements
    ("trainer GET work-entries/weOpen -> ALLOW", True, GET, "work-entries/weOpen", TR, None, None),
    ("member A GET work-entries/weOpen -> DENY", False, GET, "work-entries/weOpen", A, None, None),
    ("treasurer T GET work-entries/weOpen -> ALLOW", True, GET, "work-entries/weOpen", T, None, None),
    ("privileged P GET work-entries/weOpen -> ALLOW", True, GET, "work-entries/weOpen", P, None, None),
    # work entries: create — owner, against an active agreement valid on the date, with a live service
    ("trainer POST work-entries open, valid service -> ALLOW", True, POST, "work-entries?documentId=weN1", TR, body(work_entry()), None),
    ("trainer POST work-entries service at index 2 -> ALLOW", True, POST, "work-entries?documentId=weN2", TR, body(work_entry(serviceKey="regatta")), None),
    ("trainer POST work-entries on validFrom day -> ALLOW", True, POST, "work-entries?documentId=weN3", TR, body(work_entry(date="20260101")), None),
    ("trainer POST work-entries on validTo day -> ALLOW", True, POST, "work-entries?documentId=weN4", TR, body(work_entry(agreementKey="taEnded", date="20260331")), None),
    ("trainer POST work-entries unknown serviceKey -> DENY", False, POST, "work-entries?documentId=weX1", TR, body(work_entry(serviceKey="nope")), None),
    ("trainer POST work-entries archived service -> DENY", False, POST, "work-entries?documentId=weX2", TR, body(work_entry(serviceKey="old")), None),
    ("trainer POST work-entries date before validFrom -> DENY", False, POST, "work-entries?documentId=weX3", TR, body(work_entry(date="20251231")), None),
    ("trainer POST work-entries date after validTo -> DENY", False, POST, "work-entries?documentId=weX4", TR, body(work_entry(agreementKey="taEnded", date="20260401")), None),
    ("trainer POST work-entries agreement not self-employed-confirmed -> DENY", False, POST, "work-entries?documentId=weX5", TR, body(work_entry(agreementKey="taInactive")), None),
    ("trainer POST work-entries archived agreement -> DENY", False, POST, "work-entries?documentId=weX6", TR, body(work_entry(agreementKey="taArchived")), None),
    ("trainer POST work-entries missing agreement -> DENY", False, POST, "work-entries?documentId=weX7", TR, body(work_entry(agreementKey="taNone")), None),
    ("trainer POST work-entries state invoiced -> DENY", False, POST, "work-entries?documentId=weX8", TR, body(work_entry(state="invoiced")), None),
    ("trainer POST work-entries invoiceKey set -> DENY", False, POST, "work-entries?documentId=weX9", TR, body(work_entry(invoiceKey="tiA")), None),
    ("trainer POST work-entries in a sent month -> DENY", False, POST, "work-entries?documentId=weX17", TR, body(work_entry(date="20260710")), None),
    ("trainer POST work-entries in a rejected month -> ALLOW", True, POST, "work-entries?documentId=weN5", TR, body(work_entry(date="20260810")), None),
    ("trainer POST work-entries for pA -> DENY", False, POST, "work-entries?documentId=weX10", TR, body(work_entry(personKey="pA")), None),
    ("trainer POST work-entries on pA's agreement -> DENY", False, POST, "work-entries?documentId=weX11", TR, body(work_entry(agreementKey="taOther")), None),
    ("trainer POST work-entries tenants=[t2] -> DENY (not the agreement's)", False, POST, "work-entries?documentId=weX12", TR, body(work_entry(tenants=["t2"])), None),
    ("trainer POST work-entries other books -> DENY (not the agreement's)", False, POST, "work-entries?documentId=weX13", TR, body(work_entry(accountingTenantId="gss")), None),
    ("trainer POST work-entries extra key amount -> DENY", False, POST, "work-entries?documentId=weX16", TR, body(work_entry(amount=9000)), None),
    ("member A POST work-entries on taA -> DENY", False, POST, "work-entries?documentId=weX14", A, body(work_entry(personKey="pA")), None),
    ("treasurer T POST work-entries for pTr -> DENY", False, POST, "work-entries?documentId=weX15", T, body(work_entry()), None),
    # work entries: update — owner, stored and new state open, same agreement checks
    ("trainer PATCH weEdit quantity -> ALLOW", True, PATCH, "work-entries/weEdit", TR, body({"quantity": 2}), ["quantity"]),
    ("trainer PATCH weEdit state invoiced -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"state": "invoiced"}), ["state"]),
    ("trainer PATCH weEdit invoiceKey -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"invoiceKey": "tiA"}), ["invoiceKey"]),
    ("trainer PATCH weEdit personKey pA -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"personKey": "pA"}), ["personKey"]),
    ("trainer PATCH weEdit date before validFrom -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"date": "20251231"}), ["date"]),
    ("trainer PATCH weEdit date into a sent month -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"date": "20260715"}), ["date"]),
    ("trainer PATCH weEdit unknown serviceKey -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"serviceKey": "nope"}), ["serviceKey"]),
    ("trainer PATCH weEdit tenants=[t2] -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"tenants": ["t2"]}), ["tenants"]),
    ("trainer PATCH weEdit agreementKey taA2 -> DENY (moved to another agreement)", False, PATCH, "work-entries/weEdit", TR, body({"agreementKey": "taA2"}), ["agreementKey"]),
    ("trainer PATCH weEdit extra key amount -> DENY", False, PATCH, "work-entries/weEdit", TR, body({"amount": 9000}), ["amount"]),
    ("member A PATCH weEdit quantity -> DENY", False, PATCH, "work-entries/weEdit", A, body({"quantity": 3}), ["quantity"]),
    ("treasurer T PATCH weEdit quantity -> DENY", False, PATCH, "work-entries/weEdit", T, body({"quantity": 3}), ["quantity"]),
    ("trainer PATCH weInv quantity -> DENY", False, PATCH, "work-entries/weInv", TR, body({"quantity": 9}), ["quantity"]),
    ("trainer PATCH weInv state open -> DENY", False, PATCH, "work-entries/weInv", TR, body({"state": "open"}), ["state"]),
    ("trainer PATCH weInv state open + invoiceKey '' -> DENY (stored state)", False, PATCH, "work-entries/weInv", TR, body({"state": "open", "invoiceKey": ""}), ["state", "invoiceKey"]),
    # work entries: delete — owner, stored state open
    ("trainer DELETE weInv -> DENY", False, DELETE, "work-entries/weInv", TR, None, None),
    ("member A DELETE weKeep -> DENY", False, DELETE, "work-entries/weKeep", A, None, None),
    ("treasurer T DELETE weKeep -> DENY", False, DELETE, "work-entries/weKeep", T, None, None),
    ("trainer DELETE weOpen -> ALLOW", True, DELETE, "work-entries/weOpen", TR, None, None),
    # profiles: doc id = personKey; the trainer writes everything but nextNumber and tenants
    ("trainer GET trainer-profiles/pTr -> ALLOW", True, GET, "trainer-profiles/pTr", TR, None, None),
    ("member A GET trainer-profiles/pTr -> DENY", False, GET, "trainer-profiles/pTr", A, None, None),
    ("treasurer T GET trainer-profiles/pTr -> ALLOW", True, GET, "trainer-profiles/pTr", T, None, None),
    ("privileged P GET trainer-profiles/pTr -> ALLOW", True, GET, "trainer-profiles/pTr", P, None, None),
    ("treasurer T GET trainer-profiles/pTrNew (tenants []) -> DENY", False, GET, "trainer-profiles/pTrNew", T, None, None),
    ("privileged P GET trainer-profiles/pTrNew (tenants []) -> DENY", False, GET, "trainer-profiles/pTrNew", P, None, None),
    ("admin B (t2) GET trainer-profiles/pTr -> DENY (foreign tenant)", False, GET, "trainer-profiles/pTr", B, None, None),
    ("trainer PATCH trainer-profiles/pTr nextNumber -> DENY", False, PATCH, "trainer-profiles/pTr", TR, body({"nextNumber": 1}), ["nextNumber"]),
    ("trainer PATCH trainer-profiles/pTr tenants -> DENY", False, PATCH, "trainer-profiles/pTr", TR, body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("trainer PATCH trainer-profiles/pTr removes nextNumber -> DENY", False, PATCH, "trainer-profiles/pTr", TR, body({}), ["nextNumber"]),
    ("trainer PATCH trainer-profiles/pTr companyName -> ALLOW", True, PATCH, "trainer-profiles/pTr", TR, body({"companyName": "Jucker Sport GmbH"}), ["companyName"]),
    ("trainer Tr2 PATCH trainer-profiles/pTr companyName -> DENY", False, PATCH, "trainer-profiles/pTr", TR2, body({"companyName": "X"}), ["companyName"]),
    ("treasurer T PATCH trainer-profiles/pTr companyName -> DENY", False, PATCH, "trainer-profiles/pTr", T, body({"companyName": "X"}), ["companyName"]),
    ("trainer DELETE trainer-profiles/pTr -> DENY", False, DELETE, "trainer-profiles/pTr", TR, None, None),
    # profile create (deny cases first: after the allowed create a POST answers 409, a false DENY)
    ("trainer Tr2 GET own missing trainer-profiles/pTr2 -> ALLOW (404)", True, GET, "trainer-profiles/pTr2", TR2, None, None),
    ("trainer Tr2 CREATE trainer-profiles/pTr2 tenants=[t1] -> DENY", False, POST, "trainer-profiles?documentId=pTr2", TR2,
     body({"tenants": ["t1"], "isArchived": False, "companyName": "", "nextNumber": 1}), None),
    ("trainer Tr2 CREATE trainer-profiles/pTr2 nextNumber=5 -> DENY", False, POST, "trainer-profiles?documentId=pTr2", TR2,
     body({"tenants": [], "isArchived": False, "companyName": "", "nextNumber": 5}), None),
    ("member A CREATE trainer-profiles/pTr2 -> DENY", False, POST, "trainer-profiles?documentId=pTr2", A,
     body({"tenants": [], "isArchived": False, "companyName": "", "nextNumber": 1}), None),
    ("trainer Tr2 CREATE trainer-profiles/pTr2 -> ALLOW", True, POST, "trainer-profiles?documentId=pTr2", TR2,
     body({"tenants": [], "isArchived": False, "companyName": "", "nextNumber": 1}), None),
    # trainer invoices: read like agreements, written by the server only
    ("trainer POST trainer-invoices -> DENY", False, POST, "trainer-invoices?documentId=tiNew", TR,
     body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "personKey": "pTr", "state": "sent"}), None),
    ("treasurer T POST trainer-invoices -> DENY", False, POST, "trainer-invoices?documentId=tiNew2", T,
     body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "personKey": "pTr", "state": "sent"}), None),
    ("trainer GET trainer-invoices/tiA -> ALLOW", True, GET, "trainer-invoices/tiA", TR, None, None),
    ("member A GET trainer-invoices/tiA -> DENY", False, GET, "trainer-invoices/tiA", A, None, None),
    ("treasurer T GET trainer-invoices/tiA -> ALLOW", True, GET, "trainer-invoices/tiA", T, None, None),
    ("privileged P GET trainer-invoices/tiA -> ALLOW", True, GET, "trainer-invoices/tiA", P, None, None),
    ("trainer PATCH trainer-invoices/tiA total -> DENY", False, PATCH, "trainer-invoices/tiA", TR, body({"total": 1}), ["total"]),
    ("treasurer T PATCH trainer-invoices/tiA state -> DENY (callable only)", False, PATCH, "trainer-invoices/tiA", T, body({"state": "rejected"}), ["state"]),
    ("admin D DELETE trainer-invoices/tiA -> DENY", False, DELETE, "trainer-invoices/tiA", D, None, None),
    ("member A CREATE cost-allocations -> DENY", False, POST, "cost-allocations?documentId=allocX", A, body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "fiscalYear": 2026, "title": "X"}), None),
    ("treasurer T CREATE cost-allocations -> ALLOW", True, POST, "cost-allocations?documentId=allocY", T, body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "fiscalYear": 2026, "title": "Y"}), None),
    ("treasurer T PATCH cost-allocations/allocA.title -> ALLOW", True, PATCH, "cost-allocations/allocA", T, body({"title": "Y"}), ["title"]),
    ("treasurer T DELETE cost-allocations/allocA -> DENY", False, DELETE, "cost-allocations/allocA", T, None, None),
    # energy-figures (spec 1.136): readable by the tenants on the document, never client-written
    ("member A GET energy-figures/158 -> ALLOW (tenant t1)", True, GET, "energy-figures/158", A, None, None),
    ("admin B (t2) GET energy-figures/158 -> DENY (other tenant)", False, GET, "energy-figures/158", B, None, None),
    ("privileged P PATCH energy-figures/158 -> DENY (job-only)", False, PATCH, "energy-figures/158", P, body({"municipality": "X"}), ["municipality"]),
    ("treasurer T PATCH rowOpen.tenants -> ['t2'] -> DENY", False, PATCH, "bank-import-rows/rowOpen", T, body({"tenants": ["t2"]}), ["tenants"]),
    ("treasurer T PATCH rowPosted.title -> DENY", False, PATCH, "bank-import-rows/rowPosted", T, body({"title": "X"}), ["title"]),
    ("treasurer T DELETE rowPosted -> DENY", False, DELETE, "bank-import-rows/rowPosted", T, None, None),
    ("member A PATCH rowOpen.title -> DENY", False, PATCH, "bank-import-rows/rowOpen", A, body({"title": "X"}), ["title"]),
    ("admin B (t2) GET bank-rules/ruleA -> DENY", False, GET, "bank-rules/ruleA", B, None, None),
    ("treasurer T GET bank-rules/ruleA -> ALLOW", True, GET, "bank-rules/ruleA", T, None, None),
    ("treasurer T CREATE bank-rules -> ALLOW", True, POST, "bank-rules?documentId=ruleNew", T,
     body({"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "term": "tesla", "active": True}), None),

    # ── login-id (spec 1.71): loginId / loginEmail are the login identity — clients ─────
    # (self or admin) may never change them; only Cloud Functions (Admin SDK) write them.
    ("userA(self) PATCH own loginId -> DENY", False, PATCH, "users/uidA", A,
     body({"loginId": "hacker"}), ["loginId"]),
    ("userA(self) PATCH own loginEmail -> DENY", False, PATCH, "users/uidA", A,
     body({"loginEmail": "other@evil.example"}), ["loginEmail"]),
    ("userD(admin t1) PATCH uidA.loginId -> DENY", False, PATCH, "users/uidA", D,
     body({"loginId": "hacker"}), ["loginId"]),
    ("userD(admin t1) PATCH uidL.firstName, loginId untouched -> ALLOW", True, PATCH, "users/uidL", D,
     body({"firstName": "X"}), ["firstName"]),
    # Review Focus 1: a legacy doc has NO loginId field at all. The client model default
    # ('') still equals resource.data.get('loginId','') on such a doc, so an unrelated
    # settings change must not be blocked by the missing field.
    ("userA(self) PATCH userLanguage on legacy doc (no loginId field), writes loginId='' -> ALLOW",
     True, PATCH, "users/uidA", A, body({"userLanguage": "fr", "loginId": ""}),
     ["userLanguage", "loginId"]),
    # a client-created user doc may never carry a Benutzername (admins provision accounts
    # through the openAccount callable after Task 8; Cloud Functions write loginId there).
    ("userD(admin t1) CREATE users with loginId -> DENY", False, POST, "users?documentId=uidNew", D,
     body({"tenants": ["t1"], "roles": {}, "firstName": "N", "personKey": "pN", "loginId": "sneaky"}), None),
    # 1.101 phase 0: an admin can never widen/move a users doc's tenants (operator escalation).
    ("userD(admin t1) PATCH own tenants ['t1','t2'] -> DENY", False, PATCH, "users/uidD", D,
     body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("userD(admin t1) PATCH uidA tenants ['t1','t2'] -> DENY", False, PATCH, "users/uidA", D,
     body({"tenants": ["t1", "t2"]}), ["tenants"]),
    ("userD(admin t1) PATCH uidA tenants ['t2'] -> DENY", False, PATCH, "users/uidA", D,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("userX(admin t1+t2, legacy) PATCH own tenants ['t2'] -> DENY", False, PATCH, "users/uidX", X,
     body({"tenants": ["t2"]}), ["tenants"]),
    ("userD(admin t1) CREATE users tenants ['t1','t2'] -> DENY", False, POST, "users?documentId=newD1", D,
     body({"tenants": ["t1", "t2"], "roles": {}, "firstName": "N", "personKey": "pN"}), None),
    ("userD(admin t1) CREATE users tenants ['t1'] -> ALLOW", True, POST, "users?documentId=newD2", D,
     body({"tenants": ["t1"], "roles": {}, "firstName": "N", "personKey": "pN"}), None),
    ("userD(admin t1) PATCH uidA firstName (tenants untouched) -> ALLOW", True, PATCH, "users/uidA", D,
     body({"firstName": "Z"}), ["firstName"]),
    ("fresh uid self-CREATE users/newS1 tenants ['t1','t2'] -> DENY", False, POST, "users?documentId=newS1", jwt("newS1"),
     body({"tenants": ["t1", "t2"], "roles": {}, "firstName": "S", "personKey": "pS"}), None),
    # No self-service create: a login without a users doc must not join any tenant by itself.
    ("fresh uid self-CREATE users/newS2 tenants ['t1'] -> DENY", False, POST, "users?documentId=newS2", jwt("newS2"),
     body({"tenants": ["t1"], "roles": {}, "firstName": "S", "personKey": "pS"}), None),
    ("userA (no admin) CREATE users/newA tenants ['t1'] -> DENY", False, POST, "users?documentId=newA", A,
     body({"tenants": ["t1"], "roles": {}, "firstName": "S", "personKey": "pS"}), None),
    ("userD(admin t1) PATCH uidW (multi-tenant) roles.admin=true -> DENY", False, PATCH, "users/uidW", D,
     body({"roles": {"admin": True}}), ["roles"]),
    ("userD(admin t1) DELETE uidW (multi-tenant) -> DENY", False, DELETE, "users/uidW", D, None, None),
    ("userX(admin t1+t2) CREATE users/newX tenants ['t2'] admin -> DENY (multi-tenant caller)", False, POST, "users?documentId=newX", X,
     body({"tenants": ["t2"], "roles": {"admin": True}, "firstName": "N", "personKey": "pN"}), None),
    # login-throttle: server-only failure counters, no client access at all.
    ("anon GET login-throttle/x -> DENY", False, GET, "login-throttle/x", None, None, None),
    ("userD(admin t1) GET login-throttle/x -> DENY", False, GET, "login-throttle/x", D, None, None),
    ("userD(admin t1) PATCH login-throttle/x -> DENY", False, PATCH, "login-throttle/x", D,
     body({"count": 0}), ["count"]),

    # closed-group tasks (spec 1.75)
    ("plain A GET tkClosed -> DENY (closed group)", False, GET, "tasks/tkClosed", A, None, None),
    ("author E GET tkClosed -> ALLOW", True, GET, "tasks/tkClosed", E, None, None),
    ("privileged P GET tkClosed -> ALLOW", True, GET, "tasks/tkClosed", P, None, None),
    ("plain A GET tkOpen -> ALLOW", True, GET, "tasks/tkOpen", A, None, None),
    # «Aufgabe delegieren»: order matters, the last case hands tkDel from pA to pC
    ("assignee A delegate tkDel as pE -> DENY (spoofed delegator)", False, PATCH, "tasks/tkDel", A,
     body({"assignee": {"key": "pC", "name1": "C"}, "delegation": {"by": {"key": "pE", "name1": "E"}, "note": "n", "at": "20261213120000"}}), ["assignee", "delegation"]),
    ("assignee A delegation without assignee change -> DENY", False, PATCH, "tasks/tkDel", A,
     body({"delegation": {"by": {"key": "pA", "name1": "A"}, "note": "n", "at": "20261213120000"}}), ["delegation"]),
    ("assignee A delegate tkDel to pC as pA -> ALLOW", True, PATCH, "tasks/tkDel", A,
     body({"assignee": {"key": "pC", "name1": "C"}, "delegation": {"by": {"key": "pA", "name1": "A"}, "note": "n", "at": "20261213120000"}}), ["assignee", "delegation"]),
    # tasks (spec 1.72): author lock — order matters, the last case changes tkA's author
    ("assignee A PATCH tkA.name -> ALLOW", True, PATCH, "tasks/tkA", A, body({"name": "Task A2"}), ["name"]),
    ("assignee A PATCH tkA.author -> self -> DENY (takeover)", False, PATCH, "tasks/tkA", A,
     body({"author": {"key": "pA", "name1": "A"}}), ["author"]),
    ("author E PATCH tkA.author -> pA -> DENY (only privileged)", False, PATCH, "tasks/tkA", E,
     body({"author": {"key": "pA", "name1": "A"}}), ["author"]),
    ("author E PATCH tkA.author same key, new name -> ALLOW", True, PATCH, "tasks/tkA", E,
     body({"author": {"key": "pE", "name1": "E2"}}), ["author"]),
    ("author E restore tkArch (reopen) -> ALLOW", True, PATCH, "tasks/tkArch", E,
     body({"isArchived": False, "state": "planned", "completionDate": ""}), ["isArchived", "state", "completionDate"]),
    ("privileged P PATCH tkA.author -> pC -> ALLOW", True, PATCH, "tasks/tkA", P,
     body({"author": {"key": "pC", "name1": "C"}}), ["author"]),
    # settlement task ids (spec 1.105): exit-* is server-only, even for privileged
    ("author E create tasks/exit-t1-m1 -> DENY (server-only id)", False, POST, "tasks?documentId=exit-t1-m1", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("privileged P create tasks/exit-t1-m1 -> DENY (server-only id)", False, POST, "tasks?documentId=exit-t1-m1", P,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    # move-notice task ids (spec 1.164): umzug-<hash> is server-only, other ids stay open
    ("author E create tasks/umzug-abc -> DENY (server-only id)", False, POST, "tasks?documentId=umzug-abc", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("privileged P create tasks/umzug-abc -> DENY (server-only id)", False, POST, "tasks?documentId=umzug-abc", P,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("author E create tasks/plain-random-id -> ALLOW (normal task)", True, POST, "tasks?documentId=plain-random-id", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    # course task ids (spec 1.132): course-<key>-end / course-<key>-compensation are server-only, too
    ("author E create tasks/course-c1-end -> DENY (server-only id)", False, POST, "tasks?documentId=course-c1-end", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("privileged P create tasks/course-c1-end -> DENY (server-only id)", False, POST, "tasks?documentId=course-c1-end", P,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("author E create tasks/course-c1-compensation -> DENY (server-only id)", False, POST,
     "tasks?documentId=course-c1-compensation", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    ("author E create tasks/course-notes -> ALLOW (other course-* id)", True, POST, "tasks?documentId=course-notes", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    # course end task (spec 1.132 §7.5): the assignee — a non-privileged responsible — works the task
    # author null: taskAuthorKept() calls .get('key') on null and errors -> denied for every non-privileged
    # assignee. Hence the course end task carries the system avatar (key ''); OCR/vcard tasks still write null.
    ("assignee R PATCH state of a task with author null -> DENY (null author, see note)", False, PATCH, "tasks/tkCourseNull", R,
     body({"state": "started"}), ["state"]),
    ("assignee R PATCH state of a task with the system author -> ALLOW", True, PATCH, "tasks/tkCourseSys", R,
     body({"state": "started"}), ["state"]),
    ("author E create tasks/abc -> ALLOW (normal id)", True, POST, "tasks?documentId=abc", E,
     body({"tenants": ["t1"], "isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}), None),
    # function-written tasks: taskAuthorKept() reads author.key, which errors on a present null author
    # (get('author', {}) only defaults a MISSING field) — so the writers stamp the system avatar instead.
    # The null case documents live docs until scripts/repair-null-task-authors.mjs has run.
    ("treasurer T PATCH state of OCR task with author null -> DENY (null author, see note)", False, PATCH,
     "tasks/tkOcrNull", T, body({"state": "started"}), ["state"]),
    ("treasurer T PATCH state of OCR task with system author -> ALLOW", True, PATCH,
     "tasks/tkOcrSys", T, body({"state": "started"}), ["state"]),
    ("privileged P PATCH state of OCR task with author null -> ALLOW (skips the author check)", True, PATCH,
     "tasks/tkOcrNull", P, body({"state": "planned"}), ["state"]),
    ("treasurer T PATCH OCR task author -> self -> DENY (takeover)", False, PATCH,
     "tasks/tkOcrSys", T, body({"author": {"key": "pT", "name1": "T"}}), ["author"]),
    # contracts / contract-documents (spec 1.5 §5.1)
    ("userA GET contracts/cLoanA (own party) -> ALLOW", True, GET, "contracts/cLoanA", A, None, None),
    ("userB GET contracts/cLoanA (stranger) -> DENY", False, GET, "contracts/cLoanA", B, None, None),
    ("userT(treasurer) GET contracts/cStrict -> ALLOW", True, GET, "contracts/cStrict", T, None, None),
    ("userP(privileged) GET contracts/cStrict -> DENY", False, GET, "contracts/cStrict", P, None, None),
    ("userU(auditor) GET contracts/cLoanA -> ALLOW", True, GET, "contracts/cLoanA", U, None, None),
    ("userA GET contracts/cRemoved (removed party) -> DENY", False, GET, "contracts/cRemoved", A, None, None),
    ("userP(privileged) PATCH contracts/cLoanA -> DENY", False, PATCH, "contracts/cLoanA", P, body({"name": "x"}), ["name"]),
    ("userT(treasurer) PATCH contracts/cLoanA -> ALLOW", True, PATCH, "contracts/cLoanA", T, body({"name": "x", "tenants": ["t1"]}), ["name", "tenants"]),
    ("userB(admin t2) PATCH contracts/cLoanA tenants=[t2] -> DENY (takeover)", False, PATCH, "contracts/cLoanA", B, body({"tenants": ["t2"]}), ["tenants"]),
    ("userT(treasurer t1) GET contracts/cSystem (tenants=[system]) -> DENY", False, GET, "contracts/cSystem", T, None, None),
    ("userA GET contract-documents/dA (own party) -> ALLOW", True, GET, "contract-documents/dA", A, None, None),
    ("userT(treasurer) PATCH contract-documents/dA -> DENY (CF-only)", False, PATCH, "contract-documents/dA", T, body({"title": "x"}), ["title"]),
    ("userD(admin) DELETE contracts/cLoanA -> DENY (archive only)", False, DELETE, "contracts/cLoanA", D, None, None),
    # documents[] / remindersSent are server-owned (register callable, scanner): a client never changes them
    ("userT(treasurer) PATCH contracts/cDocs documents=[] -> DENY (server-owned)", False, PATCH, "contracts/cDocs", T,
     body({"documents": []}), ["documents"]),
    ("userT(treasurer) PATCH contracts/cDocs remindersSent=[] -> DENY (server-owned)", False, PATCH, "contracts/cDocs", T,
     body({"remindersSent": []}), ["remindersSent"]),
    ("userT(treasurer) PATCH contracts/cDocs name only -> ALLOW (absent fields stay equal)", True, PATCH, "contracts/cDocs", T,
     body({"name": "Neu", "tenants": ["t1"]}), ["name", "tenants"]),
    ("userT(treasurer) CREATE contracts with documents -> DENY", False, POST, "contracts?documentId=cNewDocs", T,
     body({"tenants": ["t1"], "isArchived": False, "name": "N", "documents": [{"docKey": "x"}], "remindersSent": []}), None),
    ("userT(treasurer) CREATE contracts with empty documents/remindersSent -> ALLOW", True, POST, "contracts?documentId=cNewOk", T,
     body({"tenants": ["t1"], "isArchived": False, "name": "N", "documents": [], "remindersSent": []}), None),
]

# (label, expect_allow, collection, tenant, token)
list_cases = [
    ("userA LIST persons array-contains t1 (app query) -> ALLOW", True, "persons", "t1", A),
    ("userA LIST persons NO tenant filter -> DENY", False, "persons", None, A),
    ("userA LIST persons array-contains t2 (other tenant) -> DENY", False, "persons", "t2", A),
    ("userB(admin t2) LIST persons array-contains t2 -> ALLOW", True, "persons", "t2", B),
    ("userB(admin t2) LIST persons array-contains t1 -> DENY", False, "persons", "t1", B),
    ("anon LIST persons array-contains t1 -> DENY (C-2)", False, "persons", "t1", None),
    ("userA LIST memberships array-contains t1 -> ALLOW", True, "memberships", "t1", A),
    ("userA LIST courses array-contains t1 -> ALLOW", True, "courses", "t1", A),
    ("userA LIST courses NO tenant filter -> DENY", False, "courses", None, A),
    ("anon LIST pages array-contains t1 -> ALLOW (public)", True, "pages", "t1", None),
    # privacy 1.19 Phase 4: address-directory bulk stream (AppStore) — tenant-scoped
    ("userA LIST address-directory array-contains t1 -> ALLOW", True, "address-directory", "t1", A),
    ("userA LIST address-directory array-contains t2 -> DENY", False, "address-directory", "t2", A),
    ("anon LIST address-directory t1 -> DENY", False, "address-directory", "t1", None),
    # privacy 1.19 Phase 4: bulk addresses stream is DENIED for plain members —
    # they read the address-directory projection instead.
    ("userE(plain) LIST addresses array-contains t1 -> DENY (lock)", False, "addresses", "t1", E),
    ("userP(privileged) LIST addresses array-contains t1, no parentKey filter -> DENY (F2: cannot exclude prospect addresses)", False, "addresses", "t1", P),
    ("userM(memberAdmin) LIST addresses t1, no parentKey filter -> DENY (F2: cannot exclude prospect addresses)", False, "addresses", "t1", M),
    ("userM(memberAdmin) LIST addresses t2 (cross-tenant) -> DENY", False, "addresses", "t2", M),
    # AvatarService streams the whole avatars collection for the tenant (person + org + …)
    ("userA LIST avatars array-contains t1 -> ALLOW", True, "avatars", "t1", A),
    ("anon LIST avatars t1 -> DENY", False, "avatars", "t1", None),
    # C4 / 1.29: a partner has no account here at all — they list through `listTickets`,
    # authenticated by PartnerModel.serviceUid. The rule only ever serves bkaiser's own back office.
    ("userD(admin t1) LIST tickets array-contains t1 -> ALLOW", True, "tickets", "t1", D),
    ("userA(no role) LIST tickets array-contains t1 -> DENY", False, "tickets", "t1", A),
    ("userB(admin t2) LIST tickets array-contains t1 -> DENY (cross-tenant)", False, "tickets", "t1", B),
    # alias: the alias list (/alias/all) and the space overview are ordinary tenant streams.
    ("userA LIST aliases array-contains t1 -> ALLOW", True, "aliases", "t1", A),
    ("userA LIST aliases array-contains t2 -> DENY (cross-tenant)", False, "aliases", "t2", A),
    ("anon LIST aliases t1 -> DENY", False, "aliases", "t1", None),
    ("userA LIST aliasSpaces array-contains t1 -> ALLOW", True, "aliasSpaces", "t1", A),
    ("userA(plain) LIST aliasEvents t1 -> DENY (privileged only)", False, "aliasEvents", "t1", A),
    ("userP(privileged) LIST aliasEvents t1 -> ALLOW", True, "aliasEvents", "t1", P),
    # 1.101 phase 5: the AOC e-mail page runs an unfiltered (cross-tenant) collection query
    ("userO(admin bka) LIST emailEvents (no tenant filter) -> ALLOW (operator)", True, "emailEvents", None, O),
    ("userD(admin t1) LIST emailEvents (no tenant filter) -> DENY", False, "emailEvents", None, D),
    ("userD(admin t1) LIST emailEvents array-contains t1 -> DENY", False, "emailEvents", "t1", D),
]

# the AvatarService stream: tenants array-contains-any [tenant, 'system'] (own + shared defaults)
shared_list_cases = [
    ("userA LIST avatars array-contains-any [t1, system] -> ALLOW", True, "avatars", "t1", A),
    ("anon LIST avatars [t1, system] -> DENY", False, "avatars", "t1", None),
]

# (label, expect_allow, parentKey, token, tenant) — addresses query by parentKey
parent_cases = [
    ("userA(owner) QUERY addresses by own parentKey -> ALLOW", True, "person.pA", A, None),
    ("userE(plain) QUERY addresses by another parentKey -> DENY", False, "person.pA", E, None),
    ("userP(privileged) QUERY addresses by parentKey+tenant -> ALLOW", True, "person.pO", P, "t1"),
    # the exact read-then-write query PersonService.upsertScalarChannel runs before
    # saving ssn/dob — it MUST succeed for memberAdmin, or the save silently creates
    # a duplicate vault doc instead of updating the existing one.
    ("userM(memberAdmin) QUERY addresses by parentKey+tenant -> ALLOW (upsert lookup)", True, "person.pO", M, "t1"),
]

# (label, expect_allow, collection, [(field, op, value)], token) — contracts (spec 1.5 §5.1).
# EXACTLY the client query shapes of ContractService.listStaff / listMine (filters + orderBy name),
# so a drift in the client query fails here instead of as a 403 in the app.
STAFF = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS", "t1")]
SHARED = lambda k: [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS", "t1"), ("shareKey", "EQUAL", k)]
STAFF_NON_STRICT = STAFF + [("isStrictlyConfidential", "EQUAL", False)]
SYSQ = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"])]
MY = lambda pk: [("partyPersonKeys", "ARRAY_CONTAINS", pk), ("isArchived", "EQUAL", False)]
field_cases = [
    # presentations (spec 2.175): the exact PresentationService.list(false/true) query shapes
    ("userA(member) LIST presentations list(false) isPublished==true -> ALLOW", True, "presentations",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"]), ("isPublished", "EQUAL", True)], A),
    ("userA(member) LIST presentations without isPublished filter -> DENY", False, "presentations",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"])], A),
    ("userC(contentAdmin) LIST presentations list(true) no isPublished filter -> ALLOW", True, "presentations",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"])], C),
    # spec 1.114 §3: the album queries constrain authorKey alone (no tenant filter)
    ("userA LIST diaries authorKey == uidA only -> ALLOW", True, "diaries", [("authorKey", "EQUAL", "uidA")], A),
    ("userA LIST diaries authorKey == uidD (foreign) -> DENY", False, "diaries", [("authorKey", "EQUAL", "uidD")], A),
    ("userD(admin) LIST diaries tenants t1 only (no authorKey) -> DENY", False, "diaries",
     [("tenants", "ARRAY_CONTAINS", "t1")], D),
    ("userA LIST diaries authorKey + albumKeys (album query) -> ALLOW", True, "diaries",
     [("authorKey", "EQUAL", "uidA"), ("albumKeys", "ARRAY_CONTAINS", "event.anrudern")], A),
    ("userA LIST diaryAlbums authorKey == uidA only -> ALLOW", True, "diaryAlbums", [("authorKey", "EQUAL", "uidA")], A),
    ("userA LIST diaryAlbums authorKey == uidD (foreign) -> DENY", False, "diaryAlbums", [("authorKey", "EQUAL", "uidD")], A),
    ("userA LIST contracts listMine(pA) -> ALLOW", True, "contracts", MY("pA"), A),
    ("userA LIST contracts listMine with FOREIGN key pB -> DENY", False, "contracts", MY("pB"), A),
    ("userP(privileged) LIST contracts listStaff(false) -> ALLOW", True, "contracts", STAFF_NON_STRICT, P),
    ("userU(auditor) LIST contracts listStaff(false) -> ALLOW", True, "contracts", STAFF_NON_STRICT, U),
    ("userP(privileged) LIST contracts listStaff(true) -> DENY", False, "contracts", STAFF, P),
    ("userT(treasurer) LIST contracts listStaff(true) -> ALLOW", True, "contracts", STAFF, T),
    ("userD(admin) LIST contracts listStaff(true) -> ALLOW", True, "contracts", STAFF, D),
    ("userT(treasurer) LIST contracts listStaff(false) -> ALLOW", True, "contracts", STAFF_NON_STRICT, T),
    # regression: getSystemQuery's array-contains-any [t1, system] is unprovable for the staff leg
    ("userT(treasurer) LIST contracts tenants any-of [t1, system] -> DENY (getSystemQuery shape)", False, "contracts",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"])], T),
    # expenses: EXACTLY ExpenseService.listAll / listForUser / listForPayee (getSystemQuery + key)
    ("userT(treasurer) LIST expenses listAll -> ALLOW", True, "expenses", SYSQ, T),
    ("userA LIST expenses listAll (unfiltered) -> DENY", False, "expenses", SYSQ, A),
    ("userA LIST expenses listForUser(uidA) -> ALLOW", True, "expenses", SYSQ + [("userId", "EQUAL", "uidA")], A),
    ("userA LIST expenses listForUser(FOREIGN uidC) -> DENY", False, "expenses", SYSQ + [("userId", "EQUAL", "uidC")], A),
    ("userE LIST expenses listForPayee(pE) -> ALLOW", True, "expenses", SYSQ + [("payeeKey", "EQUAL", "pE")], E),
    ("userA LIST expenses listForPayee(FOREIGN pE) -> DENY", False, "expenses", SYSQ + [("payeeKey", "EQUAL", "pE")], A),
    # tasks (spec 1.75): the group-view query; a closed group is staff-only on the direct path
    ("userA LIST tasks shareKey gOpen -> ALLOW", True, "tasks", SHARED("gOpen"), A),
    ("userA LIST tasks shareKey gClosed -> DENY (closed group)", False, "tasks", SHARED("gClosed"), A),
    ("userP(privileged) LIST tasks shareKey gClosed -> ALLOW", True, "tasks", SHARED("gClosed"), P),
    ("userA LIST tasks shareKey meeting.m1 -> ALLOW (meeting key)", True, "tasks", SHARED("meeting.m1"), A),
    ("userA LIST tasks shareKey gNone -> ALLOW (no such group)", True, "tasks", SHARED("gNone"), A),
    # Trainer-Abrechnung (spec 1.167): list queries need the tenants filter (tenantRead) and, for the
    # trainer, the personKey filter (own records only)
    ("trainer LIST work-entries tenants t1 + personKey pTr -> ALLOW", True, "work-entries",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("personKey", "EQUAL", "pTr")], TR),
    ("trainer LIST work-entries tenants t1 + personKey pA -> DENY", False, "work-entries",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("personKey", "EQUAL", "pA")], TR),
    ("trainer LIST work-entries tenants t1 only -> DENY", False, "work-entries",
     [("tenants", "ARRAY_CONTAINS", "t1")], TR),
    ("treasurer T LIST work-entries tenants t1 + agreementKey taA -> ALLOW", True, "work-entries",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("agreementKey", "EQUAL", "taA")], T),
    ("member A LIST work-entries tenants t1 + agreementKey taA -> DENY", False, "work-entries",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("agreementKey", "EQUAL", "taA")], A),
    ("trainer LIST trainer-agreements tenants t1 + personKey pTr -> ALLOW", True, "trainer-agreements",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("personKey", "EQUAL", "pTr")], TR),
    ("treasurer T LIST trainer-agreements tenants t1 + accountingTenantId t1 -> ALLOW", True, "trainer-agreements",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("accountingTenantId", "EQUAL", "t1")], T),
    ("trainer LIST trainer-invoices tenants t1 + personKey pTr -> ALLOW", True, "trainer-invoices",
     [("tenants", "ARRAY_CONTAINS", "t1"), ("personKey", "EQUAL", "pTr")], TR),
    ("member A LIST trainer-invoices tenants t1 -> DENY", False, "trainer-invoices",
     [("tenants", "ARRAY_CONTAINS", "t1")], A),
    # list section (spec 1.195 §5): the client query pins listKey, groupKey and tenants; the rule reads
    # groups/$(groupKey), so a query without the groupKey filter is unprovable.
    ("1.195 member A LIST listItems listKey sL + groupKey gList + tenants t1 -> ALLOW", True, "listItems",
     [("listKey", "EQUAL", "sL"), ("groupKey", "EQUAL", "gList"), ("tenants", "ARRAY_CONTAINS", "t1")], A),
    ("1.195 userM(not member) LIST listItems listKey sL + groupKey gList + tenants t1 -> DENY", False, "listItems",
     [("listKey", "EQUAL", "sL"), ("groupKey", "EQUAL", "gList"), ("tenants", "ARRAY_CONTAINS", "t1")], M),
    ("1.195 member A LIST listItems listKey sL + tenants t1 (no groupKey) -> DENY", False, "listItems",
     [("listKey", "EQUAL", "sL"), ("tenants", "ARRAY_CONTAINS", "t1")], A),
    # regression: with data.get('groupKey', '') in the rule this query returned gList's entries to M
    ("1.195 userM(not member) LIST listItems listKey sL + tenants t1 (no groupKey) -> DENY (leak)", False, "listItems",
     [("listKey", "EQUAL", "sL"), ("tenants", "ARRAY_CONTAINS", "t1")], M),
    ("1.195 userL(t1) LIST listItems listKey sOpen + groupKey '' + tenants t1 -> ALLOW", True, "listItems",
     [("listKey", "EQUAL", "sOpen"), ("groupKey", "EQUAL", ""), ("tenants", "ARRAY_CONTAINS", "t1")], jwt("uidL")),
    ("1.195 member A LIST listItems groupKey gList, tenants t2 -> DENY", False, "listItems",
     [("listKey", "EQUAL", "sL"), ("groupKey", "EQUAL", "gList"), ("tenants", "ARRAY_CONTAINS", "t2")], A),
    # final review I1: the section delete / regroup cascade (ListItemService.removeAll) lists the entries
    # first; a content admin who is not a group member (pC) must pass that query.
    ("1.195 contentAdmin C(not member) LIST listItems listKey sL + groupKey gList + tenants t1 -> ALLOW", True, "listItems",
     [("listKey", "EQUAL", "sL"), ("groupKey", "EQUAL", "gList"), ("tenants", "ARRAY_CONTAINS", "t1")], C),
    ("1.195 contentAdmin C LIST listItems listKey sL + groupKey gList + tenants t2 -> DENY", False, "listItems",
     [("listKey", "EQUAL", "sL"), ("groupKey", "EQUAL", "gList"), ("tenants", "ARRAY_CONTAINS", "t2")], C),
    # final review 1.192 M6: CaleventStore's e-mail lookup (calevent.store.ts) — getSystemQuery + addressChannel
    # + `parentKey in [person.…]`, as privileged / memberAdmin. An `in` list naming a prospect key must still be
    # refused for them (prospect addresses are admin-only, F2).
    ("1.192 userP(privileged) LIST addresses parentKey in [person.pO, person.pA] -> ALLOW", True, "addresses",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"]), ("addressChannel", "EQUAL", "email"),
      ("parentKey", "IN", ["person.pO", "person.pA"])], P),
    ("1.192 userM(memberAdmin) LIST addresses parentKey in [person.pO, person.pA] -> ALLOW", True, "addresses",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"]), ("addressChannel", "EQUAL", "email"),
      ("parentKey", "IN", ["person.pO", "person.pA"])], M),
    ("1.192 userP(privileged) LIST addresses parentKey in [person.pO, prospect.pr1] -> DENY", False, "addresses",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"]), ("addressChannel", "EQUAL", "email"),
      ("parentKey", "IN", ["person.pO", "prospect.pr1"])], P),
    ("1.192 userM(memberAdmin) LIST addresses parentKey in [person.pO, prospect.pr1] -> DENY", False, "addresses",
     [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"]), ("addressChannel", "EQUAL", "email"),
      ("parentKey", "IN", ["person.pO", "prospect.pr1"])], M),
]


# ------------------------------------------------------------------- run -----
passed = failed = 0
for label, expect, method, path, token, data, mask in single_cases:
    code = req(method, path, token=token, data=data, mask=mask)
    allowed = code in (200, 201) or (method == GET and code == 404)
    ok = allowed == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

for label, expect, coll, tenant, token in list_cases:
    code = list_query(coll, tenant=tenant, token=token)
    ok = (code == 200) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

for label, expect, coll, tenant, token in shared_list_cases:
    code = list_query(coll, tenant=tenant, token=token, with_shared=True)
    ok = (code == 200) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

for label, expect, parentKey, token, tenant in parent_cases:
    code = parent_query(parentKey, token=token, tenant=tenant)
    ok = (code == 200) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

for label, expect, coll, filters, token in field_cases:
    code = field_query(coll, filters, token=token, order_by="name")
    ok = (code == 200) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------- travel journal (1.113) ---
# Change records carry uploadedAt = request.time, which only a commit with a server transform sets.
def create_change(doc_id, d, token, server_time=True):
    name = f"projects/{PROJ}/databases/(default)/documents/journal-changes/{doc_id}"
    write = {"update": {"name": name, **body(d)}, "currentDocument": {"exists": False}}
    if server_time:
        write["updateTransforms"] = [{"fieldPath": "uploadedAt", "setToServerValue": "REQUEST_TIME"}]
    hdr = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
    r = urllib.request.Request(f"{BASE}:commit", data=json.dumps({"writes": [write]}).encode(), headers=hdr, method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

def change(cid, jk, entity, key, op, author, tenant="t1"):
    return {"id": cid, "journalKey": jk, "deviceId": "d1", "seq": 1, "hlc": "000000000001000:000000:d1",
            "authorKey": author, "entity": entity, "entityKey": key, "op": op, "fields": {}, "tenants": [tenant]}

JA, JE = jwt("uidA"), jwt("uidE")
seed("journals/jA", {"tenants": ["t1"], "isArchived": False, "title": "Antarktis", "authorKeys": ["pA", "pC"]})
seed("journals/jA/footprints/fA", {"tenants": ["t1"], "isArchived": False, "type": "footprint", "journalKey": "jA"})
seed("journals/jA/private/peer", {"secret": "s"})
seed("journal-changes/cSeed", change("cSeed", "jA", "footprint", "fA", "create", "pA"))

journal_cases = [
    ("author A appends a footprint record -> ALLOW", True,
     lambda: create_change("c1", change("c1", "jA", "footprint", "f1", "create", "pA"), JA)),
    ("non-author E appends to jA -> DENY", False,
     lambda: create_change("c2", change("c2", "jA", "footprint", "f2", "create", "pE"), JE)),
    ("A appends a record in E's name -> DENY", False,
     lambda: create_change("c3", change("c3", "jA", "footprint", "f3", "create", "pE"), JA)),
    ("A uploads co-author C's record (received over P2P) -> ALLOW", True,
     lambda: create_change("c3b", change("c3b", "jA", "section", "s3b", "create", "pC"), JA)),
    ("record without server upload time -> DENY", False,
     lambda: create_change("c4", change("c4", "jA", "footprint", "f4", "create", "pA"), JA, server_time=False)),
    ("record id differs from doc id -> DENY", False,
     lambda: create_change("c5", change("other", "jA", "footprint", "f5", "create", "pA"), JA)),
    ("E creates a new journal with its own create record -> ALLOW", True,
     lambda: create_change("c6", change("c6", "jNew", "journal", "jNew", "create", "pE"), JE)),
    ("E writes a footprint into a journal that does not exist yet -> DENY", False,
     lambda: create_change("c7", change("c7", "jNew2", "footprint", "f7", "create", "pE"), JE)),
    ("E claims the existing jA with a journal create -> DENY", False,
     lambda: create_change("c8", change("c8", "jA", "journal", "jA", "create", "pE"), JE)),
    ("record for another tenant -> DENY", False,
     lambda: create_change("c9", change("c9", "jA", "footprint", "f9", "create", "pA", tenant="t2"), JA)),
    ("A updates a record -> DENY", False,
     lambda: req("PATCH", "journal-changes/cSeed", token=JA, data=body({"op": "archive"}), mask=["op"])),
    ("A reads jA -> ALLOW", True, lambda: req("GET", "journals/jA", token=JA)),
    ("E reads jA -> DENY", False, lambda: req("GET", "journals/jA", token=JE)),
    ("A writes jA directly -> DENY", False,
     lambda: req("PATCH", "journals/jA", token=JA, data=body({"title": "x"}), mask=["title"])),
    ("A reads a footprint of jA -> ALLOW", True, lambda: req("GET", "journals/jA/footprints/fA", token=JA)),
    ("E reads a footprint of jA -> DENY", False, lambda: req("GET", "journals/jA/footprints/fA", token=JE)),
    ("A reads the peer secret -> DENY", False, lambda: req("GET", "journals/jA/private/peer", token=JA)),
    ("A lists their journals (authorKeys array-contains pA) -> ALLOW", True,
     lambda: field_query("journals", [("authorKeys", "ARRAY_CONTAINS", "pA")], token=JA)),
    ("E lists A's journals -> DENY", False,
     lambda: field_query("journals", [("authorKeys", "ARRAY_CONTAINS", "pA")], token=JE)),
    ("A downloads jA's records -> ALLOW", True,
     lambda: field_query("journal-changes", [("journalKey", "EQUAL", "jA")], token=JA)),
    ("E downloads jA's records -> DENY", False,
     lambda: field_query("journal-changes", [("journalKey", "EQUAL", "jA")], token=JE)),
]
for label, expect, run in journal_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------ ledger: bookings + booking-lines (1.132 §16) ---
# Treasurer/admin and privileged read the ledger; a plain member reads ONLY the booking of their own expense
# (author or payee). An expense booking's id is the expense id (OCR pipeline); its lines carry bookingKey.
seed("expenses/exBk1", {"tenants": ["t1"], "isArchived": False, "userId": "uidA", "payeeKey": "pE",
                        "transferTo": "member", "bookingKey": "exBk1"})
seed("bookings/exBk1", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "status": "posted"})
seed("booking-lines/blEx1", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "bookingKey": "exBk1",
                             "debitAmount": {"amount": 4500, "currency": "CHF"}})
# compensation booking of trainer p1 for course c1 (spec 1.132 §7.7): never a member's own expense
seed("bookings/course-c1-p1", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "status": "posted",
                               "counterparty": {"key": "p1", "name1": "Trainer"}})
seed("booking-lines/blC1", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1",
                            "bookingKey": "course-c1-p1", "debitAmount": {"amount": 80000, "currency": "CHF"}})
# own expense without a booking yet (the member's GET must answer 404, not 403)
seed("expenses/exNoBk", {"tenants": ["t1"], "isArchived": False, "userId": "uidA", "payeeKey": ""})
# expense of another tenant authored by uidA: the tenant check of the expense must deny
seed("expenses/exT2", {"tenants": ["t2"], "isArchived": False, "userId": "uidA", "payeeKey": ""})
seed("bookings/exT2", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "status": "posted"})
seed("booking-lines/blExT2", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "bookingKey": "exT2"})
# expense without payeeKey: a caller with personKey '' must not match '' == ''
seed("expenses/exNoPayee", {"tenants": ["t1"], "isArchived": False, "userId": "uidC"})
seed("bookings/exNoPayee", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1", "status": "posted"})
seed("booking-lines/blNoPayee", {"tenants": ["t1"], "isArchived": False, "accountingTenantId": "t1",
                                 "bookingKey": "exNoPayee"})
BOOKS = SYSQ + [("accountingTenantId", "EQUAL", "t1")]
LINES_OF = lambda bk: SYSQ + [("bookingKey", "EQUAL", bk)]
ledger_cases = [
    ("author A GET bookings/exBk1 (own expense) -> ALLOW", True, lambda: req("GET", "bookings/exBk1", token=A)),
    ("payee E GET bookings/exBk1 (expense paid to E) -> ALLOW", True, lambda: req("GET", "bookings/exBk1", token=E)),
    ("other member M(memberAdmin) GET bookings/exBk1 -> DENY", False, lambda: req("GET", "bookings/exBk1", token=M)),
    ("other member C(contentAdmin) GET bookings/exBk1 -> DENY", False, lambda: req("GET", "bookings/exBk1", token=C)),
    ("admin B of t2 GET bookings/exBk1 (cross-tenant) -> DENY", False, lambda: req("GET", "bookings/exBk1", token=B)),
    ("author A GET bookings/course-c1-p1 (compensation) -> DENY", False,
     lambda: req("GET", "bookings/course-c1-p1", token=A)),
    ("member A GET a missing booking -> DENY (no existence probe of course-* ids)", False,
     lambda: req("GET", "bookings/bkMissing", token=A)),
    ("member A GET missing compensation booking course-c1-pX -> DENY", False,
     lambda: req("GET", "bookings/course-c1-pX", token=A)),
    ("author A GET bookings/exNoBk (own expense, no booking yet) -> ALLOW (404)", True,
     lambda: req("GET", "bookings/exNoBk", token=A)),
    ("author A GET bookings/exT2 (own userId, expense in t2) -> DENY", False,
     lambda: req("GET", "bookings/exT2", token=A)),
    ("author A LIST booking-lines bookingKey == exT2 (expense in t2) -> DENY", False,
     lambda: field_query("booking-lines", LINES_OF("exT2"), token=A)),
    ("N2 (personKey '') GET bookings/exNoPayee (no payeeKey) -> DENY", False,
     lambda: req("GET", "bookings/exNoPayee", token=N2)),
    ("N2 (personKey '') LIST booking-lines bookingKey == exNoPayee -> DENY", False,
     lambda: field_query("booking-lines", LINES_OF("exNoPayee"), token=N2)),
    ("N (no personKey) GET bookings/exNoPayee -> DENY", False,
     lambda: req("GET", "bookings/exNoPayee", token=N)),
    ("author A GET booking-lines/blEx1 (own expense) -> ALLOW", True, lambda: req("GET", "booking-lines/blEx1", token=A)),
    ("author A GET booking-lines/blC1 (compensation) -> DENY", False, lambda: req("GET", "booking-lines/blC1", token=A)),
    ("member A LIST bookings SYS + books -> DENY", False, lambda: field_query("bookings", BOOKS, token=A)),
    ("member A LIST booking-lines SYS (no bookingKey) -> DENY", False, lambda: field_query("booking-lines", SYSQ, token=A)),
    ("author A LIST booking-lines bookingKey == own expense -> ALLOW", True,
     lambda: field_query("booking-lines", LINES_OF("exBk1"), token=A)),
    ("payee E LIST booking-lines bookingKey == expense paid to E -> ALLOW", True,
     lambda: field_query("booking-lines", LINES_OF("exBk1"), token=E)),
    ("other member M LIST booking-lines bookingKey == exBk1 -> DENY", False,
     lambda: field_query("booking-lines", LINES_OF("exBk1"), token=M)),
    ("member A LIST booking-lines bookingKey == course-c1-p1 -> DENY", False,
     lambda: field_query("booking-lines", LINES_OF("course-c1-p1"), token=A)),
    ("auditor U LIST bookings SYS + books -> ALLOW (Revisor reads the books)", True,
     lambda: field_query("bookings", BOOKS, token=U)),
    ("auditor U LIST booking-lines SYS + books -> ALLOW", True,
     lambda: field_query("booking-lines", BOOKS, token=U)),
    ("auditor U GET bookings/course-c1-p1 -> ALLOW", True,
     lambda: req("GET", "bookings/course-c1-p1", token=U)),
    ("treasurer T LIST bookings SYS + books -> ALLOW", True, lambda: field_query("bookings", BOOKS, token=T)),
    ("privileged P LIST bookings SYS + books -> ALLOW", True, lambda: field_query("bookings", BOOKS, token=P)),
    ("admin D LIST bookings SYS + books -> ALLOW", True, lambda: field_query("bookings", BOOKS, token=D)),
    ("treasurer T LIST posted bookings (yearly totals shape) -> ALLOW", True,
     lambda: field_query("bookings", BOOKS + [("status", "EQUAL", "posted")], token=T)),
    ("privileged P LIST booking-lines SYS + books (project result) -> ALLOW", True,
     lambda: field_query("booking-lines", BOOKS, token=P)),
    ("treasurer T LIST booking-lines bookingKey == course-c1-p1 -> ALLOW", True,
     lambda: field_query("booking-lines", LINES_OF("course-c1-p1"), token=T)),
    ("treasurer T GET bookings/course-c1-p1 -> ALLOW", True, lambda: req("GET", "bookings/course-c1-p1", token=T)),
    ("privileged P GET booking-lines/blC1 -> ALLOW", True, lambda: req("GET", "booking-lines/blC1", token=P)),
    ("treasurer T PATCH bookings/exBk1 -> DENY (server-written)", False,
     lambda: req("PATCH", "bookings/exBk1", token=T, data=body({"status": "draft"}), mask=["status"])),
]
for label, expect, run in ledger_cases:
    code = run()
    ok = (code in (200, 201, 404)) == expect  # 404 = GET allowed, doc absent (a denial is 403)
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------ tracker track-points (plan 2) ---
def commit_batch(writes, token):
    """REST batch commit of plain document writes (d None = delete); returns the HTTP status."""
    name = lambda path: f"projects/{PROJ}/databases/(default)/documents/{path}"
    ws = [{"delete": name(path)} if d is None else {"update": {"name": name(path), **body(d)}} for path, d in writes]
    hdr = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
    r = urllib.request.Request(f"{BASE}:commit", data=json.dumps({"writes": ws}).encode(), headers=hdr, method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

def tracker_trip(owner):
    return {"tenants": ["t1"], "isArchived": False, "type": "tracker", "name": "Tour",
            "track": {"personKey": owner, "ownerUid": "x"}}

TA, TE = jwt("uidA"), jwt("uidE")
seed("trips/tkSeed", tracker_trip("pA"))
seed("trips/tkSeed/track-points/0", {"tenants": ["t1"], "section": 0, "mode": "foot", "count": 2, "encoded": "abc"})
seed("trips/tkSeed/track-points/2", {"tenants": ["t1"], "section": 2, "mode": "bus", "count": 2, "encoded": "abc"})

track_cases = [
    ("owner reads track-points/0 -> ALLOW", True, lambda: req("GET", "trips/tkSeed/track-points/0", token=TA)),
    ("another member reads track-points/0 -> DENY", False, lambda: req("GET", "trips/tkSeed/track-points/0", token=TE)),
    ("owner commits trip + points in one batch -> ALLOW", True,
     lambda: commit_batch([("trips/tkNew", tracker_trip("pA")),
                           ("trips/tkNew/track-points/0", {"tenants": ["t1"], "section": 0, "mode": "foot", "count": 1, "encoded": "x"})], TA)),
    ("non-owner writes points to the owner's trip -> DENY", False,
     lambda: commit_batch([("trips/tkSeed/track-points/1", {"tenants": ["t1"], "section": 1, "mode": "foot", "count": 1, "encoded": "x"})], TE)),
    ("non-owner deletes a stale points doc -> DENY", False,
     lambda: commit_batch([("trips/tkSeed/track-points/2", None)], TE)),
    # a corrected re-upload: trip overwritten + stale points doc deleted in the SAME batch
    ("owner batch = update trip + delete track-points/2 -> ALLOW", True,
     lambda: commit_batch([("trips/tkSeed", tracker_trip("pA")), ("trips/tkSeed/track-points/2", None)], TA)),
    # a track whose sections shrank before its FIRST upload: the stale delete sits in the batch that creates the trip
    ("owner batch = create NEW trip + delete track-points/1 -> ALLOW", True,
     lambda: commit_batch([("trips/tkFirst", tracker_trip("pA")),
                           ("trips/tkFirst/track-points/0", {"tenants": ["t1"], "section": 0, "mode": "foot", "count": 1, "encoded": "x"}),
                           ("trips/tkFirst/track-points/1", None)], TA)),
    ("owner delete-only of points on an existing trip -> ALLOW", True,
     lambda: commit_batch([("trips/tkSeed/track-points/0", None)], TA)),
]
# fix round 1 — rules access budget: one WriteBatch (like the series reconcile, calevent.store.ts) of 12
# courseKey assignments by a group admin. Each write needs users/uidE, courses/c1 and groups/gCourse.
course_batch_cases = [
    ("group admin assigns 12 events to c1 in ONE batch -> ALLOW (access budget)", True,
     lambda: commit_batch([(f"calevents/evBatch{i:02d}", {"tenants": ["t1"], "isArchived": False, "name": "Serie",
                                                          "courseKey": "c1"}) for i in range(12)], E)),
]
# A schedule poll writes one calevent per column in one commit (MAX_SCHEDULE_POLL_COLUMNS in schedule-poll.validations.ts).
POLL_COLUMNS = 20
def poll_event(**extra):
    return {"tenants": ["t1"], "isArchived": False, "name": "Umfrage", "state": "proposed", "seriesId": "poll1",
            "calendars": ["gCourse"], "courseKey": "", "attendance": {}, "attendanceConfirmedAt": "",
            "responsiblePersons": [{"key": "pA", "name1": "A"}], "attendees": [], **extra}
def poll_writes(**extra):
    return [(f"calevents/poll1{i:02d}", poll_event(**extra)) for i in range(POLL_COLUMNS)]
course_batch_cases += [
    (f"member creates a poll with {POLL_COLUMNS} dates in ONE batch -> ALLOW", True, lambda: commit_batch(poll_writes(), TA)),
    (f"another member answers all {POLL_COLUMNS} dates in ONE commit -> ALLOW", True,
     lambda: commit_batch(poll_writes(attendees=[{"person": {"key": "pE"}, "state": "accepted"}]), TE)),
    (f"author closes the poll: 2 winners, {POLL_COLUMNS - 2} deletes in ONE batch -> ALLOW", True,
     lambda: commit_batch(poll_writes(state="definitive")[:2] + [(path, None) for path, _ in poll_writes()[2:]], TA)),
    (f"author confirms all {POLL_COLUMNS} dates in ONE batch -> ALLOW", True,
     lambda: commit_batch(poll_writes(state="definitive"), TA)),
]
for label, expect, run in course_batch_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

for label, expect, run in track_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------ tracker trips (1.121) ---
# A tracker trip is shared across tenants but belongs to ONE person (track.personKey):
# only that person may read or write it. Every other trip keeps the plain tenant rules.
# Rules are not filters: a trips list query must carry a type constraint that excludes
# 'tracker' (or, for the owner, type == tracker + track.personKey), or it is denied as a whole.
seed("users/uidT1", {"tenants": ["t1"], "roles": {}, "firstName": "T1", "personKey": "pB"})
seed("users/uidT2", {"tenants": ["t2"], "roles": {}, "firstName": "T2", "personKey": "pB"})
seed("trips/trLog",   {"tenants": ["t1"], "isArchived": False, "type": "logbuch", "name": "Log"})
seed("trips/trNoType", {"tenants": ["t1"], "isArchived": False, "name": "Legacy"})  # pre-July-2026, no type field
seed("trips/trTrack", {"tenants": ["t1", "t2"], "isArchived": False, "type": "tracker", "name": "Track",
                       "track": {"personKey": "pB"}})
TT1, TT2, TC = jwt("uidT1"), jwt("uidT2"), jwt("uidC")
NON_TRACKER_TRIP_TYPES = ["", "logbuch", "private", "travel"]
TRIPS_BASE = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", "system"])]

def tracker_trip_body(person):
    return body({"tenants": ["t1"], "isArchived": False, "type": "tracker", "name": "New",
                 "track": {"personKey": person}})

tracker_cases = [
    ("uidT1(pB, t1) GET own tracker trip -> ALLOW", True, lambda: req("GET", "trips/trTrack", token=TT1)),
    ("uidT2(pB, t2) GET own tracker trip from the other tenant -> ALLOW", True,
     lambda: req("GET", "trips/trTrack", token=TT2)),
    ("uidC(pC, t1) GET pB's tracker trip -> DENY", False, lambda: req("GET", "trips/trTrack", token=TC)),
    # 404 = rules allowed the get of a missing doc (resource == null guard); 403 would be a deny.
    ("uidC GET trips/none (non-existent) -> ALLOW(404)", True,
     lambda: {404: 200}.get(req("GET", "trips/none", token=TC), 403)),
    ("uidC GET trLog (logbuch) -> ALLOW", True, lambda: req("GET", "trips/trLog", token=TC)),
    ("uidC trips list with type in NON_TRACKER_TRIP_TYPES -> ALLOW", True,
     lambda: field_query("trips", TRIPS_BASE + [("type", "IN", NON_TRACKER_TRIP_TYPES)], token=TC)),
    ("uidC trips list with type == travel -> ALLOW", True,
     lambda: field_query("trips", TRIPS_BASE + [("type", "EQUAL", "travel")], token=TC)),
    ("uidC trips list without a type filter -> DENY (rules are not filters)", False,
     lambda: field_query("trips", TRIPS_BASE, token=TC)),
    ("uidC GET legacy trip without type field -> ALLOW", True, lambda: req("GET", "trips/trNoType", token=TC)),
    ("uidT1 lists own tracker trips (type == tracker, track.personKey == pB) -> ALLOW", True,
     lambda: field_query("trips", TRIPS_BASE + [("type", "EQUAL", "tracker"), ("track.personKey", "EQUAL", "pB")],
                         token=TT1)),
    ("uidT1 lists tracker trips without a personKey filter -> DENY", False,
     lambda: field_query("trips", TRIPS_BASE + [("type", "EQUAL", "tracker")], token=TT1)),
    ("uidC lists pB's tracker trips -> DENY", False,
     lambda: field_query("trips", TRIPS_BASE + [("type", "EQUAL", "tracker"), ("track.personKey", "EQUAL", "pB")],
                         token=TC)),
    ("uidC CREATE tracker trip for pB -> DENY", False,
     lambda: req("POST", "trips?documentId=trNewB", token=TC, data=tracker_trip_body("pB"))),
    ("uidC CREATE tracker trip for pC -> ALLOW", True,
     lambda: req("POST", "trips?documentId=trNewC", token=TC, data=tracker_trip_body("pC"))),
    ("uidC UPDATE trLog -> ALLOW (Logbuch unchanged)", True,
     lambda: req("PATCH", "trips/trLog", token=TC, data=body({"name": "Log2"}), mask=["name"])),
    ("uidC UPDATE pB's tracker trip -> DENY", False,
     lambda: req("PATCH", "trips/trTrack", token=TC, data=body({"name": "x"}), mask=["name"])),
    ("uidT1 UPDATE own tracker trip -> ALLOW", True,
     lambda: req("PATCH", "trips/trTrack", token=TT1, data=body({"name": "Track2"}), mask=["name"])),
    ("uidT1 UPDATE own tracker trip handing it to pC -> DENY", False,
     lambda: req("PATCH", "trips/trTrack", token=TT1, data=body({"track": {"personKey": "pC"}}), mask=["track"])),
    ("uidC DELETE pB's tracker trip -> DENY", False, lambda: req("DELETE", "trips/trTrack", token=TC)),
    ("uidC UPDATE trLog into a tracker trip (type -> tracker, track.personKey pC) -> DENY", False,
     lambda: req("PATCH", "trips/trLog", token=TC,
                 data=body({"type": "tracker", "track": {"personKey": "pC"}}), mask=["type", "track"])),
    ("uidT1 UPDATE own tracker trip out of tracker (type -> logbuch) -> DENY", False,
     lambda: req("PATCH", "trips/trTrack", token=TT1, data=body({"type": "logbuch"}), mask=["type"])),
    ("uidC self-detach of pB's tracker trip (tenants minus t1) -> DENY", False,
     lambda: req("PATCH", "trips/trTrack", token=TC, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("uidC CREATE tracker trip without track -> DENY", False,
     lambda: req("POST", "trips?documentId=trNoTrack", token=TC,
                 data=body({"tenants": ["t1"], "isArchived": False, "type": "tracker", "name": "New"}))),
    ("uidT1 UPDATE own tracker trip keeping type, changing only name -> ALLOW", True,
     lambda: req("PATCH", "trips/trTrack", token=TT1, data=body({"name": "Track3"}), mask=["name"])),
]
for label, expect, run in tracker_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# -------------------------------------------- cross-tenant takeover (2026-11-02) ---
# tenantCreateOrDetach() used to be `tenantCreate() || selfDetach()`, which on an UPDATE checked
# only the NEW tenants: admin B of t2 could PATCH a t1 doc to tenants=['t2'] and own it. Every
# collection on that one-liner (plus activities and non-person avatars, which called
# tenantCreate() for updates) gets the takeover case and a same-tenant control, so a DENY is
# proven to come from the stored-tenant check and not from a role gate. B is admin, so every
# role gate on these collections (content manager, privileged, treasurer, admin) passes.
TAKEOVER_COLLECTIONS = [
    "pages", "sections", "categories", "tags", "resources", "accounting-configs", "accounts",
    "cost-centers", "boat-targets", "calendars", "calevents", "comments", "hearingQuizNodes",
    "crosswordTopics", "i18nTenantOverride", "icons", "invitations", "locations", "memberships",
    "ownerships", "personal-rels", "meetings", "reservations", "member-fees",
    "projects", "transfers", "workrels", "ocr-rules", "bank-profiles",
    "bank-rules", "assets", "asset-categories", "competition-levels", "formDefinitions", "periods",
    "responsibilities", "vat-codes", "workflow-rules", "aliasSpaces", "activities",
    "trainer-agreements",
]
takeover_cases = []
for coll in TAKEOVER_COLLECTIONS:
    seed(f"{coll}/tko1", {"tenants": ["t1"], "isArchived": False, "name": "x"})
    # Control first: a successful takeover would otherwise make the control fail for the wrong reason.
    takeover_cases += [
        (f"userD(admin t1) PATCH {coll}/<t1 doc> name -> ALLOW (control)", True,
         lambda c=coll: req("PATCH", f"{c}/tko1", token=D, data=body({"name": "y"}), mask=["name"])),
        (f"userB(admin t2) PATCH {coll}/<t1 doc> tenants=[t2] -> DENY (takeover)", False,
         lambda c=coll: req("PATCH", f"{c}/tko1", token=B, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ]
# Non-person avatars are ordinary tenant content (person avatars follow the person, by design).
seed("avatars/t1.org.oTko", {"tenants": ["t1"], "isArchived": False, "storagePath": "tenant/t1/org/oTko/avatar/a.jpg"})
seed("calevents/tkoJoin", {"tenants": ["t1"], "isArchived": False, "name": "x"})
seed("calevents/tkoShared", {"tenants": ["t1", "t2"], "isArchived": False, "name": "shared"})
seed("calevents/tkoShared2", {"tenants": ["t1", "t2"], "isArchived": False, "name": "shared"})
takeover_cases += [
    ("userD(admin t1) PATCH avatars/t1.org.oTko storagePath -> ALLOW (control)", True,
     lambda: req("PATCH", "avatars/t1.org.oTko", token=D, data=body({"storagePath": "tenant/t1/org/oTko/avatar/b.jpg"}), mask=["storagePath"])),
    ("userB(admin t2) PATCH avatars/t1.org.oTko tenants=[t2] -> DENY (takeover)", False,
     lambda: req("PATCH", "avatars/t1.org.oTko", token=B, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("userB(admin t2) PATCH calevents/<t1 doc> tenants=[t1,t2] -> DENY (joins a foreign doc)", False,
     lambda: req("PATCH", "calevents/tkoJoin", token=B, data=body({"tenants": ["t1", "t2"]}), mask=["tenants"])),
    ("userB(admin t2) PATCH calevents/<t1 doc> name, tenants untouched -> DENY", False,
     lambda: req("PATCH", "calevents/tkoJoin", token=B, data=body({"name": "hijack"}), mask=["name"])),
    ("userD(admin t1) CREATE calevents tenants=[t1] -> ALLOW (create unchanged)", True,
     lambda: req("POST", "calevents?documentId=tkoNew", token=D, data=body({"tenants": ["t1"], "isArchived": False, "name": "n"}))),
    ("userB(admin t2) CREATE calevents tenants=[t1] -> DENY (create unchanged)", False,
     lambda: req("POST", "calevents?documentId=tkoNew2", token=B, data=body({"tenants": ["t1"], "isArchived": False, "name": "n"}))),
    ("userD(admin t1) detaches t1 AND edits name in one write -> DENY", False,
     lambda: req("PATCH", "calevents/tkoShared2", token=D, data=body({"tenants": ["t2"], "name": "z"}), mask=["tenants", "name"])),
    ("userD(admin t1) self-detach shared calevent tenants=[t2] -> ALLOW", True,
     lambda: req("PATCH", "calevents/tkoShared", token=D, data=body({"tenants": ["t2"]}), mask=["tenants"])),
]
# An invitation stays in one tenant and on one event: the functions read `caleventKey` with the
# Admin SDK, so a second tenant, a self-detach down to the foreign one or a repointed key would
# reach another tenant's event.
seed("invitations/invOne", {"tenants": ["t1"], "isArchived": False, "caleventKey": "ev1", "state": "pending"})
seed("invitations/invTwo", {"tenants": ["t1", "t2"], "isArchived": False, "caleventKey": "ev1", "state": "pending"})
takeover_cases += [
    ("userD(admin t1) CREATE invitations tenants=[t1] -> ALLOW (control)", True,
     lambda: req("POST", "invitations?documentId=invNew", token=D, data=body({"tenants": ["t1"], "isArchived": False, "caleventKey": "ev1"}))),
    ("userD(admin t1) CREATE invitations tenants=[t2,t1] -> DENY (a second tenant)", False,
     lambda: req("POST", "invitations?documentId=invNew2", token=D, data=body({"tenants": ["t2", "t1"], "isArchived": False, "caleventKey": "ev1"}))),
    ("userD(admin t1) PATCH invitations state -> ALLOW (an answer)", True,
     lambda: req("PATCH", "invitations/invOne", token=D, data=body({"state": "accepted"}), mask=["state"])),
    ("userD(admin t1) PATCH invitations caleventKey -> DENY (repointed)", False,
     lambda: req("PATCH", "invitations/invOne", token=D, data=body({"caleventKey": "ev2"}), mask=["caleventKey"])),
    ("userD(admin t1) PATCH invitations tenants=[t2,t1] -> DENY (adds a tenant)", False,
     lambda: req("PATCH", "invitations/invOne", token=D, data=body({"tenants": ["t2", "t1"]}), mask=["tenants"])),
    ("userD(admin t1) self-detach invitations tenants=[t2] -> DENY (down to the foreign tenant)", False,
     lambda: req("PATCH", "invitations/invTwo", token=D, data=body({"tenants": ["t2"]}), mask=["tenants"])),
]
for label, expect, run in takeover_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ---------------------------------------------------------- PDF templates ----
# templates (2026-11-02): create/update used to check only the role, so a privileged user of ANY
# tenant could rewrite any tenant's template. Now the caller's tenant must be on the stored doc
# (update) or the new one (create). Version docs carry no tenants[]: they are checked against
# the parent template via get(). B is admin of t2, C contentAdmin of t1, P privileged of t1.
def tpl(tenant, name="Tpl", archived=False):
    return {"tenants": [tenant], "isArchived": archived, "name": name, "status": "draft",
            "currentVersion": 1, "category": "invoice"}
def tpl_version(n, status="draft"):
    return {"version": n, "html": "<p>v</p>", "css": "", "status": status, "changelog": ""}
seed("templates/tplA",            tpl("t1", "Rechnung t1"))
seed("templates/tplA/versions/1", tpl_version(1, "published"))
seed("templates/tplA/versions/2", tpl_version(2))
seed("templates/tplA/versions/3", tpl_version(3))
seed("templates/tplB",            tpl("t2", "Rechnung t2"))
seed("templates/tplB/versions/1", tpl_version(1))
seed("templates/tplArch",         tpl("t1", "Stub"))
seed("templates/tplDel",          tpl("t1", "Weg"))
# spec 1.141: the renderer finds email templates by fixed id, so an id and its tenants must be
# beyond another tenant's reach. B (admin t2) is the attacker, t1 the victim.
def email_tpl(tenants, kind="emailText", **extra):
    return {"tenants": tenants, "kind": kind, "isArchived": False, "name": "Mail", "status": "draft",
            "currentVersion": 0, **extra}
seed("templates/tplShared",                      {**tpl("t1"), "tenants": ["t2", "t1"]})
seed("templates/tplSharedPdf",                   {**tpl("t1"), "tenants": ["t2", "t1"], "kind": "pdf"})
seed("templates/emailMixed",                     email_tpl(["t2", "t1"]))
seed("templates/email-text-password-reset_t1",   email_tpl(["t1"], currentVersion=1, status="published"))
seed("templates/email-text-password-reset",      email_tpl(["system"], currentVersion=1, status="published"))
seed("templates/email-layout-plain_t1",          email_tpl(["t1"], "emailLayout", isArchived=True))
seed("templates/email-layout-plain_t1/versions/1", tpl_version(1, "published"))

def versions_query(template_key, token):
    """listVersions(): the versions subcollection of one template, ordered by version."""
    sq = {"from": [{"collectionId": "versions"}],
          "orderBy": [{"field": {"fieldPath": "version"}, "direction": "DESCENDING"}]}
    r = urllib.request.Request(f"{BASE}/templates/{template_key}:runQuery",
                               data=json.dumps({"structuredQuery": sq}).encode(),
                               headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
                               method="POST")
    try:
        return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e:
        return e.code

V = "templates/tplA/versions"
template_cases = [
    # takeover: admin of t2 against a t1 template
    ("userB(admin t2) GET templates/tplA -> DENY", False, lambda: req(GET, "templates/tplA", token=B)),
    ("userB(admin t2) PATCH templates/tplA name -> DENY (takeover)", False,
     lambda: req(PATCH, "templates/tplA", token=B, data=body({"name": "x"}), mask=["name"])),
    ("userB(admin t2) PATCH templates/tplA tenants=[t2] -> DENY (takeover)", False,
     lambda: req(PATCH, "templates/tplA", token=B, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("userB(admin t2) PATCH templates/tplA name + tenants=[t2] -> DENY (takeover)", False,
     lambda: req(PATCH, "templates/tplA", token=B, data=body({"name": "x", "tenants": ["t2"]}),
                 mask=["name", "tenants"])),
    ("userB(admin t2) CREATE templates/tplPlant tenants=[t1] -> DENY", False,
     lambda: req(POST, "templates?documentId=tplPlant", token=B, data=body(tpl("t1")))),
    ("userB(admin t2) DELETE templates/tplDel -> DENY", False, lambda: req(DELETE, "templates/tplDel", token=B)),
    ("userB(admin t2) GET tplA/versions/1 -> DENY", False, lambda: req(GET, f"{V}/1", token=B)),
    ("userB(admin t2) LIST tplA/versions -> DENY", False, lambda: versions_query("tplA", B)),
    ("userB(admin t2) CREATE tplA/versions/9 -> DENY (takeover)", False,
     lambda: req(POST, f"{V}?documentId=9", token=B, data=body(tpl_version(9)))),
    ("userB(admin t2) PATCH tplA/versions/2 (draft) html -> DENY (takeover)", False,
     lambda: req(PATCH, f"{V}/2", token=B, data=body({"html": "<p>pwned</p>"}), mask=["html"])),
    ("userB(admin t2) DELETE tplA/versions/3 (draft) -> DENY", False, lambda: req(DELETE, f"{V}/3", token=B)),
    ("userB(admin t2) CREATE versions under a missing template -> DENY", False,
     lambda: req(POST, "templates/tplNone/versions?documentId=1", token=B, data=body(tpl_version(1)))),
    # controls: admin of t2 in its own tenant
    ("userB(admin t2) PATCH templates/tplB name -> ALLOW", True,
     lambda: req(PATCH, "templates/tplB", token=B, data=body({"name": "Neu"}), mask=["name"])),
    ("userB(admin t2) CREATE tplB/versions/2 -> ALLOW", True,
     lambda: req(POST, "templates/tplB/versions?documentId=2", token=B, data=body(tpl_version(2)))),
    ("userB(admin t2) LIST tplB/versions -> ALLOW", True, lambda: versions_query("tplB", B)),
    # controls: the t1 editors
    ("userC(contentAdmin t1) PATCH templates/tplA name -> ALLOW", True,
     lambda: req(PATCH, "templates/tplA", token=C, data=body({"name": "Rechnung"}), mask=["name"])),
    ("userP(privileged t1) PATCH templates/tplA publish pointer -> ALLOW", True,
     lambda: req(PATCH, "templates/tplA", token=P, data=body({"status": "published", "currentVersion": 1,
                                                                "draftVersion": None}),
                 mask=["status", "currentVersion", "draftVersion"])),
    ("userC(contentAdmin t1) PATCH templates/tplA tenants=[t2] -> DENY (gives it away)", False,
     lambda: req(PATCH, "templates/tplA", token=C, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("userC(contentAdmin t1) CREATE templates/tplNewC tenants=[t1] -> ALLOW", True,
     lambda: req(POST, "templates?documentId=tplNewC", token=C, data=body(tpl("t1")))),
    ("userC(contentAdmin t1) CREATE templates/tplNewT2 tenants=[t2] -> DENY", False,
     lambda: req(POST, "templates?documentId=tplNewT2", token=C, data=body(tpl("t2")))),
    ("userC(contentAdmin t1) archive templates/tplArch (discardUnsaved) -> ALLOW", True,
     lambda: req(PATCH, "templates/tplArch", token=C, data=body({"isArchived": True}), mask=["isArchived"])),
    ("userA(member t1) PATCH templates/tplA -> DENY (no editor role)", False,
     lambda: req(PATCH, "templates/tplA", token=A, data=body({"name": "x"}), mask=["name"])),
    ("userC(contentAdmin t1) GET tplA/versions/1 -> ALLOW", True, lambda: req(GET, f"{V}/1", token=C)),
    ("userA(member t1) LIST tplA/versions -> ALLOW", True, lambda: versions_query("tplA", A)),
    ("userC(contentAdmin t1) CREATE tplA/versions/4 -> ALLOW", True,
     lambda: req(POST, f"{V}?documentId=4", token=C, data=body(tpl_version(4)))),
    ("userC(contentAdmin t1) CREATE versions under a missing template -> DENY", False,
     lambda: req(POST, "templates/tplNone/versions?documentId=1", token=C, data=body(tpl_version(1)))),
    ("userC(contentAdmin t1) PATCH tplA/versions/2 (draft) -> ALLOW", True,
     lambda: req(PATCH, f"{V}/2", token=C, data=body({"html": "<p>neu</p>"}), mask=["html"])),
    ("userC(contentAdmin t1) PATCH tplA/versions/1 (published) -> DENY (history)", False,
     lambda: req(PATCH, f"{V}/1", token=C, data=body({"html": "<p>neu</p>"}), mask=["html"])),
    ("userA(member t1) PATCH tplA/versions/2 -> DENY (no editor role)", False,
     lambda: req(PATCH, f"{V}/2", token=A, data=body({"html": "x"}), mask=["html"])),
    ("userC(contentAdmin t1) DELETE tplA/versions/3 (draft) -> ALLOW", True, lambda: req(DELETE, f"{V}/3", token=C)),
    ("userC(contentAdmin t1) DELETE tplA/versions/1 (published) -> DENY (history)", False,
     lambda: req(DELETE, f"{V}/1", token=C)),
    ("userC(contentAdmin t1) DELETE templates/tplDel -> DENY (admin only)", False,
     lambda: req(DELETE, "templates/tplDel", token=C)),
    ("userD(admin t1) DELETE templates/tplDel -> ALLOW", True, lambda: req(DELETE, "templates/tplDel", token=D)),

    # a template is created for exactly one tenant
    ("userC(contentAdmin t1) CREATE tenants=[t1,t2] -> DENY (mixed)", False,
     lambda: req(POST, "templates?documentId=tplMixed1", token=C, data=body({**tpl("t1"), "tenants": ["t1", "t2"]}))),
    ("userC(contentAdmin t1) CREATE tenants=[t1,system] -> DENY (mixed)", False,
     lambda: req(POST, "templates?documentId=tplMixed2", token=C, data=body({**tpl("t1"), "tenants": ["t1", "system"]}))),
    # the attack: create with both tenants, publish, detach, and the doc looks like the victim's own
    ("userB(admin t2) CREATE email-text-password-reset_t3 tenants=[t2,t3] -> DENY (plant)", False,
     lambda: req(POST, "templates?documentId=email-text-password-reset_t3", token=B, data=body(email_tpl(["t2", "t3"])))),
    ("userB(admin t2) detach from a mixed email doc -> DENY (leaves it to the victim)", False,
     lambda: req(PATCH, "templates/emailMixed", token=B, data=body({"tenants": ["t1"]}), mask=["tenants"])),
    ("userB(admin t2) detach from a legacy multi-tenant PDF doc -> ALLOW", True,
     lambda: req(PATCH, "templates/tplShared", token=B, data=body({"tenants": ["t1"]}), mask=["tenants"])),
    ("userB(admin t2) detach from a multi-tenant doc of kind pdf -> ALLOW", True,
     lambda: req(PATCH, "templates/tplSharedPdf", token=B, data=body({"tenants": ["t1"]}), mask=["tenants"])),
    ("userC(contentAdmin t1) PATCH tplA tenants=[t1,t2] -> DENY (adds a foreign tenant)", False,
     lambda: req(PATCH, "templates/tplA", token=C, data=body({"tenants": ["t1", "t2"]}), mask=["tenants"])),
    ("userC(contentAdmin t1) PATCH own email doc tenants=[t1,t2] -> DENY (adds a foreign tenant)", False,
     lambda: req(PATCH, "templates/email-text-password-reset_t1", token=C, data=body({"tenants": ["t1", "t2"]}), mask=["tenants"])),
    # squatting another tenant's fixed id
    ("userB(admin t2) CREATE email-layout_t3 kind emailLayout tenants=[t2] -> DENY (squat)", False,
     lambda: req(POST, "templates?documentId=email-layout_t3", token=B, data=body(email_tpl(["t2"], "emailLayout")))),
    ("userB(admin t2) CREATE email-layout_t3 kind pdf tenants=[t2] -> DENY (squat)", False,
     lambda: req(POST, "templates?documentId=email-layout_t3", token=B, data=body(email_tpl(["t2"], "pdf")))),
    ("userB(admin t2) CREATE email-layout_t3 without kind tenants=[t2] -> DENY (squat)", False,
     lambda: req(POST, "templates?documentId=email-layout_t3", token=B, data=body(tpl("t2")))),
    ("userB(admin t2) CREATE the base id email-text-x tenants=[t2] -> DENY (squat)", False,
     lambda: req(POST, "templates?documentId=email-text-x", token=B, data=body(email_tpl(["t2"])))),
    ("userB(admin t2) CREATE its own email-layout_t2 -> ALLOW", True,
     lambda: req(POST, "templates?documentId=email-layout_t2", token=B, data=body(email_tpl(["t2"], "emailLayout")))),
    ("userC(contentAdmin t1) CREATE a [system] doc -> DENY (operator only)", False,
     lambda: req(POST, "templates?documentId=email-text-y", token=C, data=body(email_tpl(["system"])))),
    ("userO(operator) CREATE a [system] doc on a base id -> ALLOW (no suffix)", True,
     lambda: req(POST, "templates?documentId=email-text-y", token=O, data=body(email_tpl(["system"])))),
    # kind is fixed for the life of a doc
    ("userC(contentAdmin t1) PATCH tplA kind=emailText -> DENY (kind is immutable)", False,
     lambda: req(PATCH, "templates/tplA", token=C, data=body({"kind": "emailText"}), mask=["kind"])),
    ("userC(contentAdmin t1) PATCH own email doc kind=pdf -> DENY (kind is immutable)", False,
     lambda: req(PATCH, "templates/email-text-password-reset_t1", token=C, data=body({"kind": "pdf"}), mask=["kind"])),
    ("userC(contentAdmin t1) PATCH legacy tplA kind=pdf -> ALLOW (still pdf)", True,
     lambda: req(PATCH, "templates/tplA", token=C, data=body({"kind": "pdf"}), mask=["kind"])),
    # the shared docs stay the operator's
    ("userC(contentAdmin t1) PATCH a [system] doc -> DENY", False,
     lambda: req(PATCH, "templates/email-text-password-reset", token=C, data=body({"name": "x"}), mask=["name"])),
    ("userO(operator) PATCH a [system] doc -> ALLOW", True,
     lambda: req(PATCH, "templates/email-text-password-reset", token=O, data=body({"name": "Reset"}), mask=["name"])),
    # copyEmailTemplate: create under the fixed id, draft, pointer, publish; then delete and reset
    ("userC(contentAdmin t1) copy: CREATE email-text-password-x_t1 -> ALLOW", True,
     lambda: req(POST, "templates?documentId=email-text-password-x_t1", token=C, data=body(email_tpl(["t1"])))),
    ("userC(contentAdmin t1) copy: CREATE draft version -> ALLOW", True,
     lambda: req(POST, "templates/email-text-password-x_t1/versions?documentId=1", token=C, data=body(tpl_version(1)))),
    ("userC(contentAdmin t1) copy: PATCH draft pointer -> ALLOW", True,
     lambda: req(PATCH, "templates/email-text-password-x_t1", token=C, data=body({"draftVersion": 1}), mask=["draftVersion"])),
    ("userC(contentAdmin t1) publish: PATCH the version -> ALLOW", True,
     lambda: req(PATCH, "templates/email-text-password-x_t1/versions/1", token=C, data=body({"status": "published"}), mask=["status"])),
    ("userC(contentAdmin t1) publish: PATCH the pointer -> ALLOW", True,
     lambda: req(PATCH, "templates/email-text-password-x_t1", token=C,
                 data=body({"status": "published", "currentVersion": 1, "draftVersion": None}),
                 mask=["status", "currentVersion", "draftVersion"])),
    ("userC(contentAdmin t1) delete: archive own email doc -> ALLOW", True,
     lambda: req(PATCH, "templates/email-text-password-x_t1", token=C, data=body({"isArchived": True}), mask=["isArchived"])),
    ("userC(contentAdmin t1) copy: reset an archived own doc -> ALLOW", True,
     lambda: req(PATCH, "templates/email-layout-plain_t1", token=C,
                 data=body({"isArchived": False, "currentVersion": 0, "status": "draft", "draftVersion": 2}),
                 mask=["isArchived", "currentVersion", "status", "draftVersion"])),
    ("userC(contentAdmin t1) copy: CREATE the next draft on the reset doc -> ALLOW", True,
     lambda: req(POST, "templates/email-layout-plain_t1/versions?documentId=2", token=C, data=body(tpl_version(2)))),
]
for label, expect, run in template_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ---------------------------------------------------------------- mailJobs ----
# spec 1.141: onMailJob checks the sender against the job's tenant, so a job names exactly one.
# P is privileged of t1, A a plain member of t1, B admin of t2.
def mail_job(tenants):
    return {"tenants": tenants, "to": ["a@t1.ch"], "subject": "s", "body": "<p>x</p>", "state": "pending"}
mail_job_cases = [
    ("mailJobs: userP(privileged t1) CREATE tenants=[t1] -> ALLOW", True,
     lambda: req("POST", "mailJobs?documentId=mj1", token=P, data=body(mail_job(["t1"])))),
    ("mailJobs: userP(privileged t1) CREATE tenants=[t1,t2] -> DENY (picks the sender limit)", False,
     lambda: req("POST", "mailJobs?documentId=mj2", token=P, data=body(mail_job(["t1", "t2"])))),
    ("mailJobs: userB(admin t2) CREATE tenants=[t2,t1] -> DENY", False,
     lambda: req("POST", "mailJobs?documentId=mj3", token=B, data=body(mail_job(["t2", "t1"])))),
    ("mailJobs: userB(admin t2) CREATE tenants=[t1] -> DENY (foreign tenant)", False,
     lambda: req("POST", "mailJobs?documentId=mj4", token=B, data=body(mail_job(["t1"])))),
    ("mailJobs: userA(member t1) CREATE tenants=[t1] -> DENY (no role)", False,
     lambda: req("POST", "mailJobs?documentId=mj5", token=A, data=body(mail_job(["t1"])))),
    # only onMailing ties a job to a Versand's delivery status; a client-set category could poison another one
    ("mailJobs: userP(privileged t1) CREATE with category -> DENY", False,
     lambda: req("POST", "mailJobs?documentId=mj6", token=P, data=body({**mail_job(["t1"]), "category": "mailing.x"}))),
]
for label, expect, run in mail_job_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ---------------------------------------------------------------- formStats ----
# 1.125 B (spec §11/§19): the response counter. Read: content managers of the tenant (the builder's
# «7 von 8 Antworten»); write: nobody but submitForm (Admin SDK, bypasses rules).
seed("formStats/fsT1", {"tenants": ["t1"], "responseCount": 3})
FS_C, FS_D, FS_B, FS_A, FS_P = jwt("uidC"), jwt("uidD"), jwt("uidB"), jwt("uidA"), jwt("uidP")
form_stats_cases = [
    ("formStats: uidC (contentAdmin t1) READ -> ALLOW", True, lambda: req("GET", "formStats/fsT1", token=FS_C)),
    ("formStats: uidD (admin t1) READ -> ALLOW", True, lambda: req("GET", "formStats/fsT1", token=FS_D)),
    ("formStats: uidP (privileged t1) READ -> ALLOW", True, lambda: req("GET", "formStats/fsT1", token=FS_P)),
    ("formStats: uidB (admin of another tenant) READ -> DENY", False, lambda: req("GET", "formStats/fsT1", token=FS_B)),
    ("formStats: uidA (plain member t1) READ -> DENY", False, lambda: req("GET", "formStats/fsT1", token=FS_A)),
    ("formStats: anonymous READ -> DENY", False, lambda: req("GET", "formStats/fsT1")),
    ("formStats: uidC UPDATE count -> DENY", False,
     lambda: req("PATCH", "formStats/fsT1", token=FS_C, data=body({"responseCount": 0}), mask=["responseCount"])),
    ("formStats: uidD (admin) CREATE -> DENY", False,
     lambda: req("POST", "formStats?documentId=fsNew", token=FS_D, data=body({"tenants": ["t1"], "responseCount": 0}))),
    ("formStats: uidD (admin) DELETE -> DENY", False, lambda: req("DELETE", "formStats/fsT1", token=FS_D)),
    ("formStats: anonymous CREATE -> DENY", False,
     lambda: req("POST", "formStats?documentId=fsAnon", data=body({"tenants": ["t1"], "responseCount": 0}))),
]
for label, expect, run in form_stats_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------------------- diarySources ----
# 1.77 §12: the pull settings are owner-only, document id = the owner's uid; `diaryConsents` is written by the
# callable setDiaryConsent only (Admin SDK), `personKey` no longer by a tenant admin (D-R6, D-R10).
seed("diarySources/uidE", {"tenants": ["t1"], "authorKey": "uidE", "from": "", "to": "", "pulls": []})
DS_A, DS_D, DS_E = jwt("uidA"), jwt("uidD"), jwt("uidE")
# 1.77 §12.9: «Aus dem Tagebuch entfernen» on a shared recording, the trip with the diary tenant
seed("trips/tkDetach", {**tracker_trip("pA"), "tenants": ["t2", "t1"]})
seed("trips/tkDetachOther", {**tracker_trip("pA"), "tenants": ["t2", "t1"]})
DS_DOC = {"tenants": ["t1"], "authorKey": "uidA", "from": "", "to": "", "pulls": []}
AI_YES = {"aiConsent": "granted", "aiConsentVersion": "2026-12", "aiConsentAt": "20261228"}
diary_source_cases = [
    ("diarySources: owner READ of a missing doc -> ALLOW (not found, not denied)", True,
     lambda: 200 if req("GET", "diarySources/uidA", token=DS_A) == 404 else 403),
    ("diarySources: owner READ -> ALLOW", True, lambda: req("GET", "diarySources/uidE", token=DS_E)),
    ("diarySources: admin of the tenant READ -> DENY", False, lambda: req("GET", "diarySources/uidE", token=DS_D)),
    ("diarySources: anonymous READ -> DENY", False, lambda: req("GET", "diarySources/uidE")),
    ("diarySources: owner CREATE under their uid -> ALLOW", True,
     lambda: req("POST", "diarySources?documentId=uidA", token=DS_A, data=body(DS_DOC))),
    ("diarySources: CREATE under another id -> DENY", False,
     lambda: req("POST", "diarySources?documentId=uidX", token=DS_A, data=body(DS_DOC))),
    ("diarySources: CREATE naming another author -> DENY", False,
     lambda: req("POST", "diarySources?documentId=uidD", token=DS_D, data=body(DS_DOC))),
    ("diarySources: owner UPDATE -> ALLOW", True,
     lambda: req("PATCH", "diarySources/uidE", token=DS_E, data=body({"from": "20261001"}), mask=["from"])),
    ("diarySources: admin of the tenant UPDATE -> DENY", False,
     lambda: req("PATCH", "diarySources/uidE", token=DS_D, data=body({"from": "20261001"}), mask=["from"])),
    ("diarySources: owner cannot hand the doc over -> DENY", False,
     lambda: req("PATCH", "diarySources/uidE", token=DS_E, data=body({"authorKey": "uidA"}), mask=["authorKey"])),
    ("diarySources: admin DELETE -> DENY", False, lambda: req("DELETE", "diarySources/uidE", token=DS_D)),
    ("diarySources: owner DELETE -> ALLOW", True, lambda: req("DELETE", "diarySources/uidE", token=DS_E)),
    ("tracker trip: owner detaches their own tenant -> ALLOW", True,
     lambda: req("PATCH", "trips/tkDetach", token=DS_A, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("tracker trip: another member of the tenant detaches it -> DENY", False,
     lambda: req("PATCH", "trips/tkDetachOther", token=DS_E, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("users: self WRITE diaryConsents -> DENY (callable only)", False,
     lambda: req("PATCH", "users/uidA", token=DS_A, data=body({"diaryConsents": []}), mask=["diaryConsents"])),
    ("users: admin WRITE diaryConsents -> DENY (D-R2)", False,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"diaryConsents": []}), mask=["diaryConsents"])),
    ("users: admin WRITE personKey -> DENY (D-R6)", False,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"personKey": "pB"}), mask=["personKey"])),
    ("users: self WRITE personKey -> DENY", False,
     lambda: req("PATCH", "users/uidA", token=DS_A, data=body({"personKey": "pB"}), mask=["personKey"])),
    ("users: self WRITE a normal field -> ALLOW", True,
     lambda: req("PATCH", "users/uidA", token=DS_A, data=body({"firstName": "Aa"}), mask=["firstName"])),
    ("users: admin WRITE a normal field -> ALLOW", True,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"firstName": "Ab"}), mask=["firstName"])),
    # spec 1.179: only the person answers the question about Google AI
    ("users: self WRITE aiConsent -> ALLOW", True,
     lambda: req("PATCH", "users/uidA", token=DS_A, data=body(AI_YES), mask=list(AI_YES))),
    ("users: admin WRITE aiConsent of another person -> DENY", False,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"aiConsent": "declined"}), mask=["aiConsent"])),
    ("users: admin raises aiConsentVersion of another person -> DENY", False,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"aiConsentVersion": "x"}), mask=["aiConsentVersion"])),
    ("users: support session WRITE aiConsent -> DENY", False,
     lambda: req("PATCH", "users/uidA", token=jwt("uidA", claims={"impersonatedBy": "uidOp"}), data=body({"aiConsent": "declined"}), mask=["aiConsent"])),
    ("users: support session WRITE a normal field -> ALLOW", True,
     lambda: req("PATCH", "users/uidA", token=jwt("uidA", claims={"impersonatedBy": "uidOp"}), data=body({"firstName": "Ac"}), mask=["firstName"])),
    ("users: admin WRITE their own aiConsent -> ALLOW", True,
     lambda: req("PATCH", "users/uidD", token=DS_D, data=body(AI_YES), mask=list(AI_YES))),
    ("users: admin WRITE a normal field of a person who answered -> ALLOW", True,
     lambda: req("PATCH", "users/uidA", token=DS_D, data=body({"firstName": "Ad"}), mask=["firstName"])),
]
for label, expect, run in diary_source_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------------------------ NewsCenter ----
# Design 2026-11-08 §6. A=plain member t1 (registered), C=contentAdmin t1, D=admin t1, B=admin t2.
# Channel writes are admin-only because the relay's feedUrl/viaRelay allowlist depends on it.
seed("news-channels/ncT1", {"tenants": ["t1"], "segment": "video", "order": 1, "feedUrl": "https://a.example/f", "viaRelay": False})
seed("news-subscriptions/uidA", {"tenants": ["t1"], "channelKeys": []})
seed("news-subscriptions/uidE", {"tenants": ["t1"], "channelKeys": []})
seed("news-channel-requests/ncrA", {"tenants": ["t1"], "requesterUid": "uidA", "requesterName": "A", "status": "open"})
NC_A, NC_B, NC_C, NC_D, NC_E = jwt("uidA"), jwt("uidB"), jwt("uidC"), jwt("uidD"), jwt("uidE")
def nc_req(uid, status="open", tenants=("t1",)):
    return {"tenants": list(tenants), "requesterUid": uid, "requesterName": "n", "status": status}
news_cases = [
    ("news-channels: member of t1 READ -> ALLOW", True, lambda: req("GET", "news-channels/ncT1", token=NC_A)),
    ("news-channels: admin of other tenant READ -> DENY", False, lambda: req("GET", "news-channels/ncT1", token=NC_B)),
    ("news-channels: contentAdmin t1 CREATE -> ALLOW", True,
     lambda: req("POST", "news-channels?documentId=ncC", token=NC_C, data=body({"tenants": ["t1"], "segment": "text", "order": 2, "feedUrl": "https://b.example/f", "viaRelay": False}))),
    ("news-channels: admin t1 UPDATE -> ALLOW", True,
     lambda: req("PATCH", "news-channels/ncT1", token=NC_D, data=body({"order": 3}), mask=["order"])),
    ("news-channels: registered member CREATE -> DENY", False,
     lambda: req("POST", "news-channels?documentId=ncX", token=NC_A, data=body({"tenants": ["t1"], "segment": "text", "order": 2, "feedUrl": "https://evil.example/f", "viaRelay": True}))),
    ("news-channels: registered member UPDATE feedUrl -> DENY", False,
     lambda: req("PATCH", "news-channels/ncT1", token=NC_A, data=body({"feedUrl": "http://169.254.169.254/"}), mask=["feedUrl"])),
    ("news-channels: registered member flips viaRelay -> DENY", False,
     lambda: req("PATCH", "news-channels/ncT1", token=NC_A, data=body({"viaRelay": True}), mask=["viaRelay"])),
    ("news-channels: admin of other tenant UPDATE -> DENY", False,
     lambda: req("PATCH", "news-channels/ncT1", token=NC_B, data=body({"order": 9}), mask=["order"])),
    ("news-subscriptions: owner READ -> ALLOW", True, lambda: req("GET", "news-subscriptions/uidA", token=NC_A)),
    ("news-subscriptions: owner WRITE -> ALLOW", True,
     lambda: req("PATCH", "news-subscriptions/uidA", token=NC_A, data=body({"channelKeys": ["ncT1"]}), mask=["channelKeys"])),
    ("news-subscriptions: owner CREATE own doc -> ALLOW", True,
     lambda: req("POST", "news-subscriptions?documentId=uidC", token=NC_C, data=body({"tenants": ["t1"], "channelKeys": []}))),
    ("news-subscriptions: another uid READ -> DENY", False, lambda: req("GET", "news-subscriptions/uidE", token=NC_A)),
    ("news-subscriptions: another uid WRITE -> DENY", False,
     lambda: req("PATCH", "news-subscriptions/uidE", token=NC_A, data=body({"channelKeys": ["x"]}), mask=["channelKeys"])),
    ("news-subscriptions: admin cannot READ another user's doc -> DENY", False, lambda: req("GET", "news-subscriptions/uidE", token=NC_D)),
    ("news-subscriptions: own doc with foreign tenant CREATE -> DENY", False,
     lambda: req("POST", "news-subscriptions?documentId=uidB", token=NC_B, data=body({"tenants": ["t1"], "channelKeys": []}))),
    ("news-channel-requests: member CREATE own open -> ALLOW", True,
     lambda: req("POST", "news-channel-requests?documentId=ncrE", token=NC_E, data=body(nc_req("uidE")))),
    ("news-channel-requests: CREATE with another requesterUid -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrF", token=NC_E, data=body(nc_req("uidA")))),
    ("news-channel-requests: CREATE with status accepted -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrG", token=NC_E, data=body(nc_req("uidE", status="accepted")))),
    ("news-channel-requests: CREATE for a foreign tenant -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrH", token=NC_B, data=body(nc_req("uidB", tenants=("t1",))))),
    ("news-channel-requests: requester READ own -> ALLOW", True, lambda: req("GET", "news-channel-requests/ncrA", token=NC_A)),
    ("news-channel-requests: other member READ -> DENY", False, lambda: req("GET", "news-channel-requests/ncrA", token=NC_E)),
    ("news-channel-requests: contentAdmin READ -> ALLOW", True, lambda: req("GET", "news-channel-requests/ncrA", token=NC_C)),
    ("news-channel-requests: contentAdmin decides status/decidedAt/channelKey -> ALLOW", True,
     lambda: req("PATCH", "news-channel-requests/ncrA", token=NC_C,
                 data=body({"status": "accepted", "decidedAt": "20261108", "channelKey": "ncT1"}),
                 mask=["status", "decidedAt", "channelKey"])),
    ("news-channel-requests: contentAdmin edits requesterUid -> DENY", False,
     lambda: req("PATCH", "news-channel-requests/ncrA", token=NC_C, data=body({"requesterUid": "uidC"}), mask=["requesterUid"])),
    ("news-channel-requests: requester UPDATE own -> DENY", False,
     lambda: req("PATCH", "news-channel-requests/ncrA", token=NC_A, data=body({"status": "accepted"}), mask=["status"])),
    ("news-channel-requests: CREATE with two tenants -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrI", token=NC_E, data=body(nc_req("uidE", tenants=("t1", "t2"))))),
    ("news-channel-requests: CREATE carrying channelKey -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrJ", token=NC_E, data=body({**nc_req("uidE"), "channelKey": "ncT1"}))),
    ("news-channel-requests: CREATE with an unknown key -> DENY", False,
     lambda: req("POST", "news-channel-requests?documentId=ncrK", token=NC_E, data=body({**nc_req("uidE"), "extra": "x"}))),
    ("news-channel-requests: contentAdmin sets status to an unknown value -> DENY", False,
     lambda: req("PATCH", "news-channel-requests/ncrA", token=NC_C, data=body({"status": "weird"}), mask=["status"])),
]
for label, expect, run in news_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ----------------------------------------------------------- applications ----
# 1.152: an anonymous client create (Anmeldung) never puts the application on a course. courseKey /
# courseState / invitedAt / answeredAt are written by submitForm / the course callables (Admin SDK)
# only; absent (old clients) or '' is allowed, any value is denied.
def application(**extra):
    return {"tenants": ["t1"], "state": "applied", "taskKey": "", "personKey": "",
            "firstName": "Anna", "lastName": "Muster", **extra}
APP_EMPTY_COURSE = {"courseKey": "", "courseState": "", "invitedAt": "", "answeredAt": ""}
application_cases = [
    ("applications: anonymous CREATE without course fields -> ALLOW", True,
     lambda: req("POST", "applications?documentId=apNone", data=body(application()))),
    ("applications: anonymous CREATE with all four course fields '' -> ALLOW", True,
     lambda: req("POST", "applications?documentId=apEmpty", data=body(application(**APP_EMPTY_COURSE)))),
    ("applications: anonymous CREATE with courseKey 'c1' -> DENY", False,
     lambda: req("POST", "applications?documentId=apCourse", data=body(application(**{**APP_EMPTY_COURSE, "courseKey": "c1"})))),
    ("applications: anonymous CREATE with courseState 'invited' -> DENY", False,
     lambda: req("POST", "applications?documentId=apInvited", data=body(application(**{**APP_EMPTY_COURSE, "courseState": "invited"})))),
    ("applications: anonymous CREATE with invitedAt set -> DENY", False,
     lambda: req("POST", "applications?documentId=apInvitedAt", data=body(application(invitedAt="20261110")))),
]
for label, expect, run in application_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------- postal addresses as locations (1.164) ---
# Register locations (tenants ['address-register']) hold one shared doc per postal address. Any
# signed-in user may GET one by key (to render an own address or a map); NO client may list them,
# privileged and admin included — the register has no tenant, so a list would expose every home of
# every tenant. Only Cloud Functions (Admin SDK) write them. Club locations are unchanged.
REG = "address-register"
REG_PROPS = [{"key": "egaid", "value": "101880576"}, {"key": "countryCode", "value": "CH"},
             {"key": "validated", "value": "swisstopo"}]
def reg_loc(**extra):
    return {"tenants": [REG], "isArchived": False, "type": "address", "name": "Seestrasse 12, 8712 Stäfa",
            "address": "Seestrasse 12, 8712 Stäfa", "properties": REG_PROPS, **extra}
seed("locations/regL1", reg_loc())
seed("locations/regL2", reg_loc())
seed("locations/clubL1", {"tenants": ["t1"], "isArchived": False, "type": "geomarker", "name": "Bootshaus"})
seed("locations/clubDel", {"tenants": ["t1"], "isArchived": False, "type": "geomarker", "name": "Del"})
seed("locations/clubShared", {"tenants": ["t1", "t2"], "isArchived": False, "type": "geomarker", "name": "Shared"})
# a (mis)configured users doc carrying the register marker as its tenant must not unlock a list either
seed("users/uidAR", {"tenants": [REG], "roles": {"admin": True}, "firstName": "AR", "personKey": "pAR"})
AR = jwt("uidAR")
REG_LIST = [("tenants", "ARRAY_CONTAINS", REG)]
REG_SYSQ = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", [REG, "system"])]
EGAID_Q = [("properties", "ARRAY_CONTAINS", REG_PROPS[0])]
T1_LIST = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS", "t1")]
MIXED = [("tenants", "ARRAY_CONTAINS_ANY", ["t1", REG])]
MIXED_SYS = [("isArchived", "EQUAL", False), ("tenants", "ARRAY_CONTAINS_ANY", ["t1", REG])]
location_cases = [
    # register: get by key for any signed-in user
    ("register: userA(plain t1) GET locations/regL1 -> ALLOW", True,
     lambda: req("GET", "locations/regL1", token=A)),
    ("register: userB(admin t2) GET locations/regL1 -> ALLOW", True,
     lambda: req("GET", "locations/regL1", token=B)),
    ("register: anon GET locations/regL1 -> DENY", False, lambda: req("GET", "locations/regL1")),
    ("register: signed-in without users doc GET locations/regL1 -> DENY", False,
     lambda: req("GET", "locations/regL1", token=NODOC)),
    ("register: userA GET a missing location -> ALLOW (clean not-found)", True,
     lambda: req("GET", "locations/missingLoc", token=A)),
    # register: no list, for anyone
    ("register: userA LIST tenants array-contains address-register -> DENY", False,
     lambda: field_query("locations", REG_LIST, token=A)),
    ("register: userP(privileged) LIST tenants array-contains address-register -> DENY", False,
     lambda: field_query("locations", REG_LIST, token=P)),
    ("register: userD(admin t1) LIST tenants array-contains address-register -> DENY", False,
     lambda: field_query("locations", REG_LIST, token=D)),
    ("register: userD(admin t1) LIST getSystemQuery(address-register) -> DENY", False,
     lambda: field_query("locations", REG_SYSQ, token=D)),
    ("register: userAR(users doc tenants [address-register]) LIST register -> DENY", False,
     lambda: field_query("locations", REG_LIST, token=AR)),
    ("register: userA(plain t1) LIST array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED, token=A)),
    ("register: userA(plain t1) LIST isArchived + array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED_SYS, token=A)),
    ("register: userP(privileged) LIST array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED, token=P)),
    ("register: userP(privileged) LIST isArchived + array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED_SYS, token=P)),
    ("register: userD(admin t1) LIST array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED, token=D)),
    ("register: userD(admin t1) LIST isArchived + array-contains-any [t1, address-register] -> DENY", False,
     lambda: field_query("locations", MIXED_SYS, token=D)),
    ("register: userP(privileged) LIST by egaid property -> DENY (lookup is server-side)", False,
     lambda: field_query("locations", EGAID_Q, token=P)),
    ("register: userD(admin t1) LIST locations without tenant filter -> DENY", False,
     lambda: field_query("locations", [("isArchived", "EQUAL", False)], token=D)),
    # register: no client write, admin included
    ("register: userD(admin) PATCH regL1 name -> DENY", False,
     lambda: req("PATCH", "locations/regL1", token=D, data=body({"name": "x"}), mask=["name"])),
    ("register: userD(admin) PATCH regL1 tenants=[t1] (pull into a club) -> DENY", False,
     lambda: req("PATCH", "locations/regL1", token=D, data=body({"tenants": ["t1"]}), mask=["tenants"])),
    ("register: userA PATCH regL1 tenants=[t1, address-register] -> DENY", False,
     lambda: req("PATCH", "locations/regL1", token=A, data=body({"tenants": ["t1", REG]}), mask=["tenants"])),
    ("register: userD(admin) DELETE regL2 -> DENY", False, lambda: req("DELETE", "locations/regL2", token=D)),
    ("register: userD(admin) CREATE tenants=[address-register] -> DENY", False,
     lambda: req("POST", "locations?documentId=regNew1", token=D, data=body(reg_loc()))),
    ("register: userD(admin) CREATE tenants=[t1, address-register] -> DENY", False,
     lambda: req("POST", "locations?documentId=regNew2", token=D, data=body(reg_loc(tenants=["t1", REG])))),
    ("register: userD(admin) PATCH club clubL1 tenants=[t1, address-register] -> DENY", False,
     lambda: req("PATCH", "locations/clubL1", token=D, data=body({"tenants": ["t1", REG]}), mask=["tenants"])),
    # club locations: unchanged
    ("club: userA GET clubL1 -> ALLOW", True, lambda: req("GET", "locations/clubL1", token=A)),
    ("club: userB(admin t2) GET clubL1 -> DENY", False, lambda: req("GET", "locations/clubL1", token=B)),
    ("club: userA LIST getSystemQuery(t1) -> ALLOW", True, lambda: field_query("locations", SYSQ, token=A)),
    ("club: userP(privileged) LIST getSystemQuery(t1) -> ALLOW", True, lambda: field_query("locations", SYSQ, token=P)),
    ("club: userD(admin) LIST array-contains t1 (AOC planIndex shape) -> ALLOW", True,
     lambda: field_query("locations", [("tenants", "ARRAY_CONTAINS", "t1")], token=D)),
    ("club: userA LIST isArchived + array-contains t1 + type -> ALLOW", True,
     lambda: field_query("locations", T1_LIST + [("type", "EQUAL", "geomarker")], token=A)),
    ("club: userA LIST array-contains t2 -> DENY", False,
     lambda: field_query("locations", [("tenants", "ARRAY_CONTAINS", "t2")], token=A)),
    ("club: userA CREATE tenants=[t1] -> ALLOW", True,
     lambda: req("POST", "locations?documentId=clubNew", token=A,
                 data=body({"tenants": ["t1"], "isArchived": False, "type": "geomarker", "name": "N"}))),
    ("club: userB(admin t2) CREATE tenants=[t1] -> DENY", False,
     lambda: req("POST", "locations?documentId=clubNew2", token=B,
                 data=body({"tenants": ["t1"], "isArchived": False, "type": "geomarker", "name": "N"}))),
    ("club: userA PATCH clubL1 name -> ALLOW", True,
     lambda: req("PATCH", "locations/clubL1", token=A, data=body({"name": "Bootshaus 2"}), mask=["name"])),
    ("club: userD(admin t1) self-detach clubShared -> ALLOW", True,
     lambda: req("PATCH", "locations/clubShared", token=D, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("club: userB(admin t2) DELETE clubDel -> DENY", False, lambda: req("DELETE", "locations/clubDel", token=B)),
    ("club: userA DELETE clubDel -> ALLOW", True, lambda: req("DELETE", "locations/clubDel", token=A)),
]
for label, expect, run in location_cases:
    code = run()
    ok = (code in (200, 201) or (label.find(" GET ") >= 0 and code == 404)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# Postal rows (spec 1.164 §6.5): once a residence carries every club of the person, a plain member
# of any of those clubs could rewrite a home address. Postal create / update / delete therefore
# need owner ∨ privileged ∨ memberAdmin (canWriteSensitive); other channels are unchanged.
def postal(parent, **extra):
    return {"tenants": ["t1"], "isArchived": False, "isFavorite": True, "parentKey": parent,
            "addressChannel": "postal", "addressUsage": "home", "streetName": "Seestrasse",
            "streetNumber": "12", "zipCode": "8712", "city": "Stäfa", "countryCode": "CH",
            "locationKey": "regL1", "validFrom": "", "validTo": "", **extra}
seed("addresses/adrO_postal", postal("person.pO"))
seed("addresses/adrO_postal_del", postal("person.pO"))
seed("addresses/adrO_postal_del2", postal("person.pO"))
seed("addresses/adrA_postal", postal("person.pA"))
seed("addresses/adrE_email", {"tenants": ["t1"], "isArchived": False, "isFavorite": True,
                              "parentKey": "person.pE", "addressChannel": "email", "email": "e@t1.ch"})
STREET = lambda v: body({"streetName": v})
postal_cases = [
    ("postal: userE(plain) PATCH another's postal row -> DENY", False,
     lambda: req("PATCH", "addresses/adrO_postal", token=E, data=STREET("Bahnhofstrasse"), mask=["streetName"])),
    ("postal: userA(owner) PATCH own postal row -> ALLOW", True,
     lambda: req("PATCH", "addresses/adrA_postal", token=A, data=STREET("Bahnhofstrasse"), mask=["streetName"])),
    ("postal: userM(memberAdmin) PATCH another's postal row -> ALLOW", True,
     lambda: req("PATCH", "addresses/adrO_postal", token=M, data=STREET("Dorfstrasse"), mask=["streetName"])),
    ("postal: userP(privileged) PATCH another's postal row -> ALLOW", True,
     lambda: req("PATCH", "addresses/adrO_postal", token=P, data=STREET("Kirchgasse"), mask=["streetName"])),
    ("postal: userD(admin t1) PATCH another's postal row -> ALLOW", True,
     lambda: req("PATCH", "addresses/adrO_postal", token=D, data=STREET("Seestrasse"), mask=["streetName"])),
    ("postal: userB(admin t2) PATCH a t1 postal row -> DENY (tenant)", False,
     lambda: req("PATCH", "addresses/adrO_postal", token=B, data=STREET("x"), mask=["streetName"])),
    ("postal: userE(plain) PATCH another's email row -> ALLOW (unchanged)", True,
     lambda: req("PATCH", "addresses/adrO_email", token=E, data=body({"email": "o2@t1.ch"}), mask=["email"])),
    ("postal: userE(plain) turns another's email row into postal -> DENY", False,
     lambda: req("PATCH", "addresses/adrO_email", token=E, data=body({"addressChannel": "postal"}), mask=["addressChannel"])),
    ("postal: userE(plain) turns another's postal row into email -> DENY", False,
     lambda: req("PATCH", "addresses/adrO_postal", token=E, data=body({"addressChannel": "email"}), mask=["addressChannel"])),
    ("postal: userE(plain) repoints own email row to another's postal row -> DENY", False,
     lambda: req("PATCH", "addresses/adrE_email", token=E,
                 data=body({"addressChannel": "postal", "parentKey": "person.pO"}), mask=["addressChannel", "parentKey"])),
    ("postal: userA(owner) repoints own postal row to another person -> DENY", False,
     lambda: req("PATCH", "addresses/adrA_postal", token=A, data=body({"parentKey": "person.pO"}), mask=["parentKey"])),
    ("postal: userE(plain) CREATE postal for another person -> DENY", False,
     lambda: req("POST", "addresses?documentId=adrPostNew1", token=E, data=body(postal("person.pO")))),
    ("postal: userE(plain) CREATE own postal row -> ALLOW", True,
     lambda: req("POST", "addresses?documentId=adrPostNew2", token=E, data=body(postal("person.pE")))),
    ("postal: userM(memberAdmin) CREATE postal for another person -> ALLOW", True,
     lambda: req("POST", "addresses?documentId=adrPostNew3", token=M, data=body(postal("person.pO")))),
    ("postal: userP(privileged) CREATE postal for another person -> ALLOW", True,
     lambda: req("POST", "addresses?documentId=adrPostNew4", token=P, data=body(postal("person.pO")))),
    ("postal: userE(plain) DELETE another's postal row -> DENY", False,
     lambda: req("DELETE", "addresses/adrO_postal_del", token=E)),
    ("postal: userM(memberAdmin) DELETE another's postal row -> ALLOW", True,
     lambda: req("DELETE", "addresses/adrO_postal_del", token=M)),
    ("postal: userP(privileged) DELETE another's postal row -> ALLOW", True,
     lambda: req("DELETE", "addresses/adrO_postal_del2", token=P)),
    ("postal: userE(plain) GET another's postal row -> DENY (vault read unchanged)", False,
     lambda: req("GET", "addresses/adrO_postal", token=E)),
    ("postal: userA(owner) GET own postal row -> ALLOW", True, lambda: req("GET", "addresses/adrA_postal", token=A)),
]
for label, expect, run in postal_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# Tenant add on persons/orgs (1.164 follow-up): syncResidenceTenants widens every postal row to the
# parent's tenants, so a client that appends a foreign tenant to a person/org hands that tenant's
# privileged/memberAdmin the home address. A client may add only its own tenants; operator excepted.
for d in ("pTA1", "pTA2", "pTA3", "pTA4", "pTOwn"):
    seed(f"persons/{d}", {"tenants": ["t1"], "isArchived": False, "lastName": "TA"})
seed("persons/pTShared", {"tenants": ["t1", "t2"], "isArchived": False, "lastName": "TS"})
seed("persons/pTDetach", {"tenants": ["t1", "t2"], "isArchived": False, "lastName": "TD"})
seed("persons/pTOp", {"tenants": ["bka"], "isArchived": False, "lastName": "OP"})
seed("orgs/oTA1", {"tenants": ["t1"], "isArchived": False, "name": "Org TA"})
seed("orgs/oTA2", {"tenants": ["t1"], "isArchived": False, "name": "Org TA2"})
seed("orgs/oTOp", {"tenants": ["bka"], "isArchived": False, "name": "Org OP"})
TEN = lambda ts: body({"tenants": ts})
tenant_add_cases = [
    ("tenant-add: userA(member t1) adds t2 to a t1 person -> DENY", False,
     lambda: req("PATCH", "persons/pTA1", token=A, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userA(member t1) adds t2 to a t1 person with a name edit -> DENY", False,
     lambda: req("PATCH", "persons/pTA1", token=A, data=body({"tenants": ["t1", "t2"], "lastName": "X"}),
                 mask=["tenants", "lastName"])),
    ("tenant-add: userA(member t1) adds t2 to a t1 org -> DENY", False,
     lambda: req("PATCH", "orgs/oTA1", token=A, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userM(memberAdmin t1) adds t2 to a t1 person -> DENY", False,
     lambda: req("PATCH", "persons/pTA2", token=M, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userP(privileged t1) adds t2 to a t1 person -> DENY", False,
     lambda: req("PATCH", "persons/pTA3", token=P, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userD(admin t1) adds t2 to a t1 person -> DENY", False,
     lambda: req("PATCH", "persons/pTA4", token=D, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userP(privileged t1) adds t2 to a t1 org -> DENY", False,
     lambda: req("PATCH", "orgs/oTA2", token=P, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userO3(admin bka+t1, not operator) adds t2 to a t1 person -> DENY", False,
     lambda: req("PATCH", "persons/pTA4", token=O3, data=TEN(["t1", "t2"]), mask=["tenants"])),
    ("tenant-add: userA(member t1) rewrites shared person tenants t2 -> t3 -> DENY", False,
     lambda: req("PATCH", "persons/pTShared", token=A, data=TEN(["t1", "t3"]), mask=["tenants"])),
    ("tenant-add: userO(operator) adds t2 to a bka person -> ALLOW", True,
     lambda: req("PATCH", "persons/pTOp", token=O, data=TEN(["bka", "t2"]), mask=["tenants"])),
    ("tenant-add: userO(operator) adds t2 to a bka org -> ALLOW", True,
     lambda: req("PATCH", "orgs/oTOp", token=O, data=TEN(["bka", "t2"]), mask=["tenants"])),
    ("tenant-add: userA(member t1) self-detaches t1 from shared person -> ALLOW", True,
     lambda: req("PATCH", "persons/pTDetach", token=A, data=TEN(["t2"]), mask=["tenants"])),
    ("tenant-add: userA(member t1) edits a field of shared person [t1,t2] -> ALLOW", True,
     lambda: req("PATCH", "persons/pTShared", token=A, data=body({"lastName": "TS2"}), mask=["lastName"])),
    ("tenant-add: userA(member t1) full write of shared person, tenants unchanged -> ALLOW", True,
     lambda: req("PATCH", "persons/pTShared", token=A,
                 data=body({"tenants": ["t1", "t2"], "isArchived": False, "lastName": "TS3"}))),
    ("tenant-add: userA(member t1) re-adds own t1 to a t1 person (no-op) -> ALLOW", True,
     lambda: req("PATCH", "persons/pTOwn", token=A, data=TEN(["t1", "t1"]), mask=["tenants"])),
    ("tenant-add: userA(member t1) edits a field of a t1 org -> ALLOW", True,
     lambda: req("PATCH", "orgs/oTA1", token=A, data=body({"name": "Org TA renamed"}), mask=["name"])),
    # create: a new person/org may carry only the caller's own tenants (operator excepted)
    ("tenant-add: userA(member t1) CREATE person [t1,t2] -> DENY", False,
     lambda: req("POST", "persons?documentId=pTNew1", token=A,
                 data=body({"tenants": ["t1", "t2"], "isArchived": False, "lastName": "N"}))),
    ("tenant-add: userA(member t1) CREATE person [t1] -> ALLOW", True,
     lambda: req("POST", "persons?documentId=pTNew2", token=A,
                 data=body({"tenants": ["t1"], "isArchived": False, "lastName": "N"}))),
    ("tenant-add: userA(member t1) CREATE org [t1,t2] -> DENY", False,
     lambda: req("POST", "orgs?documentId=oTNew1", token=A,
                 data=body({"tenants": ["t1", "t2"], "isArchived": False, "name": "N"}))),
    ("tenant-add: userA(member t1) CREATE org [t1] -> ALLOW", True,
     lambda: req("POST", "orgs?documentId=oTNew2", token=A,
                 data=body({"tenants": ["t1"], "isArchived": False, "name": "N"}))),
    ("tenant-add: userP(privileged t1) CREATE person [t1,t2] -> DENY", False,
     lambda: req("POST", "persons?documentId=pTNew3", token=P,
                 data=body({"tenants": ["t1", "t2"], "isArchived": False, "lastName": "N"}))),
    ("tenant-add: userO(operator) CREATE person [bka,t2] -> ALLOW", True,
     lambda: req("POST", "persons?documentId=pTNew4", token=O,
                 data=body({"tenants": ["bka", "t2"], "isArchived": False, "lastName": "N"}))),
    ("tenant-add: userO(operator) CREATE org [bka,t2] -> ALLOW", True,
     lambda: req("POST", "orgs?documentId=oTNew4", token=O,
                 data=body({"tenants": ["bka", "t2"], "isArchived": False, "name": "N"}))),
]
for label, expect, run in tenant_add_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# --------------------------------------------------- newsletter (1.169) ---
# newsletterSubscriptions: readable by privileged, memberAdmin, the admin of the newsletter group
# (groupKey) and the subscriber (personKey); LIST queries must be provable from the filters.
# newsletterSignups (pending double-opt-in): no client access at all. All writes are Admin SDK.
seed("groups/nl1", {"tenants": ["t1"], "name": "Newsletter", "kind": "newsletter",
                    "admins": [{"key": "pA"}], "adminKeys": ["pA"]})
seed("newsletterSubscriptions/nsE", {"tenants": ["t1"], "isArchived": False, "personKey": "pE",
                                     "groupKey": "nl1", "dateOfEntry": "20261101", "dateOfExit": ""})
seed("newsletterSubscriptions/nsC", {"tenants": ["t1"], "isArchived": False, "personKey": "pC",
                                     "groupKey": "nl1", "dateOfEntry": "20261102", "dateOfExit": ""})
seed("newsletterSignups/nsg1", {"tenants": ["t1"], "groupKey": "nl1", "email": "x@y.ch", "state": "pending"})
NS_T = ("tenants", "ARRAY_CONTAINS", "t1")
NS_GRP = [NS_T, ("groupKey", "EQUAL", "nl1")]
newsletter_cases = [
    ("newsletter: plain member LIST groupKey==nl1 -> DENY", False,
     lambda: field_query("newsletterSubscriptions", NS_GRP, token=E)),
    ("newsletter: memberAdmin LIST groupKey==nl1 -> ALLOW", True,
     lambda: field_query("newsletterSubscriptions", NS_GRP, token=M)),
    ("newsletter: privileged LIST groupKey==nl1 -> ALLOW", True,
     lambda: field_query("newsletterSubscriptions", NS_GRP, token=P)),
    ("newsletter: admin of nl1 LIST groupKey==nl1 -> ALLOW", True,
     lambda: field_query("newsletterSubscriptions", NS_GRP, token=A)),
    ("newsletter: subscriber LIST personKey==own -> ALLOW", True,
     lambda: field_query("newsletterSubscriptions", [NS_T, ("personKey", "EQUAL", "pE")], token=E)),
    ("newsletter: subscriber LIST personKey==someone else -> DENY", False,
     lambda: field_query("newsletterSubscriptions", [NS_T, ("personKey", "EQUAL", "pC")], token=E)),
    ("newsletter: subscriber GET own subscription -> ALLOW", True,
     lambda: req("GET", "newsletterSubscriptions/nsE", token=E)),
    ("newsletter: plain member GET foreign subscription -> DENY", False,
     lambda: req("GET", "newsletterSubscriptions/nsC", token=E)),
    ("newsletter: other-tenant admin GET subscription -> DENY", False,
     lambda: req("GET", "newsletterSubscriptions/nsE", token=B)),
    ("newsletter: privileged CREATE subscription -> DENY", False,
     lambda: req("POST", "newsletterSubscriptions?documentId=nsNew", token=P,
                 data=body({"tenants": ["t1"], "isArchived": False, "personKey": "pE", "groupKey": "nl1"}))),
    ("newsletter: subscriber UPDATE own subscription -> DENY", False,
     lambda: req("PATCH", "newsletterSubscriptions/nsE", token=E, data=body({"dateOfExit": "20261201"}), mask=["dateOfExit"])),
    ("newsletter: admin of nl1 DELETE subscription -> DENY", False,
     lambda: req("DELETE", "newsletterSubscriptions/nsE", token=A)),
    ("newsletter: privileged GET signup -> DENY", False,
     lambda: req("GET", "newsletterSignups/nsg1", token=P)),
    ("newsletter: admin GET signup -> DENY", False,
     lambda: req("GET", "newsletterSignups/nsg1", token=D)),
    ("newsletter: privileged CREATE signup -> DENY", False,
     lambda: req("POST", "newsletterSignups?documentId=nsg2", token=P, data=body({"tenants": ["t1"], "state": "pending"}))),
    ("newsletter: anonymous CREATE signup -> DENY", False,
     lambda: req("POST", "newsletterSignups?documentId=nsg3", data=body({"tenants": ["t1"], "state": "pending"}))),
]
for label, expect, run in newsletter_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

# ------------------------------------------- mailPages (spec 1.172 §7.7) ---
# Versand mails as pages of sections. The composer writes drafts directly: create / update / delete by a
# Versand sender (memberAdmin, privileged, or an admin of the draft's own groupKey) of exactly their own
# tenant, senderUid == caller, only while mailingKey is absent (server-only). Read: the sender, or —
# once sent — privileged / memberAdmin of the tenant. mailingWeb/{token} is Admin SDK only.
def mail_page(sender, **extra):
    d = {"tenants": ["t1"], "senderUid": sender, "type": "mail", "sections": [], "createdAt": "2026-11-22T10:00:00.000Z"}
    d.update(extra)
    return d
def mail_page_without_created_at(sender):
    d = mail_page(sender)
    del d["createdAt"]
    return d
# own group: gAdm is deleted by an earlier groups case. E (no role) is admin of gMail only.
seed("groups/gMail", {"tenants": ["t1"], "name": "Versand", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
seed("mailPages/mpA", mail_page("uidM"))
seed("mailPages/mpSent", mail_page("uidM", mailingKey="m1"))
seed("mailPages/mpDel", mail_page("uidM"))
seed("mailPages/mpGrp", mail_page("uidE", groupKey="gMail"))
# own draft + section for the discard batch (sections and page deleted in one commit, spec §7.2)
seed("mailPages/mpDiscard", mail_page("uidM"))
seed("mailPages/mpDiscard/sections/s1", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "d"}})
seed("mailPages/mpDiscard/sections/s2", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "e"}})
seed("mailPages/mpA/sections/s1", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "a"}})
seed("mailPages/mpSent/sections/s1", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "s"}})
seed("mailingWeb/w1", {"tenants": ["t1"], "mailingKey": "m1", "html": "<p>x</p>", "createdAt": "20261122"})
MP_SEC = {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "b"}}
# spec 1.176 (§8.5, §12): drafts live 30 days; the block editor adds subject / layout / webVersion / changedAt.
# A sent page of another sender (privileged) with a section, a draft of the same sender, and two group drafts.
seed("mailPages/mpSentP", mail_page("uidP", mailingKey="m2", subject="S"))
seed("mailPages/mpSentP/sections/s1", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "p"}})
seed("mailPages/mpDraftP", mail_page("uidP"))
seed("mailPages/mpDraftP/sections/s1", {"tenants": ["t1"], "type": "article", "content": {"htmlContent": "q"}})
seed("groups/gMail2", {"tenants": ["t1"], "name": "Versand 2", "admins": [{"key": "pE"}], "adminKeys": ["pE"]})
seed("groups/gMailX", {"tenants": ["t1"], "name": "Fremd", "admins": [{"key": "pM"}], "adminKeys": ["pM"]})
seed("mailPages/mpGrpFields", mail_page("uidE", groupKey="gMail"))
seed("mailPages/mpGrpMove", mail_page("uidE", groupKey="gMail"))
seed("mailPages/mpGrpForeign", mail_page("uidE", groupKey="gMail"))
seed("mailings/mq1", {"tenants": ["t1"], "subject": "Q"})
seed("mailings/mq1/content/sent", {"tenants": ["t1"], "letterBody": {"blocks": []}, "noticeBlocks": []})
mailpage_cases = [
    # create
    ("mailPages: memberAdmin CREATE own draft -> ALLOW", True,
     lambda: req("POST", "mailPages?documentId=mpNew", token=M, data=body(mail_page("uidM")))),
    ("mailPages: memberAdmin CREATE with foreign senderUid -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew2", token=M, data=body(mail_page("uidA")))),
    ("mailPages: memberAdmin CREATE in tenant t2 -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew3", token=M, data=body(mail_page("uidM", tenants=["t2"])))),
    ("mailPages: memberAdmin CREATE in [t1,t2] -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew4", token=M, data=body(mail_page("uidM", tenants=["t1", "t2"])))),
    ("mailPages: memberAdmin CREATE with mailingKey -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew5", token=M, data=body(mail_page("uidM", mailingKey="m9")))),
    ("mailPages: memberAdmin CREATE with empty mailingKey -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew13", token=M, data=body(mail_page("uidM", mailingKey="")))),
    ("mailPages: memberAdmin CREATE without createdAt -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew14", token=M, data=body(mail_page_without_created_at("uidM")))),
    ("mailPages: memberAdmin CREATE with empty createdAt -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew15", token=M, data=body(mail_page("uidM", createdAt="")))),
    ("mailPages: memberAdmin CREATE with numeric createdAt -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew16", token=M, data=body(mail_page("uidM", createdAt=1)))),
    ("mailPages: plain member CREATE own draft -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew6", token=A, data=body(mail_page("uidA")))),
    ("mailPages: group admin of gMail CREATE without groupKey -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew7", token=E, data=body(mail_page("uidE")))),
    ("mailPages: group admin of gMail CREATE groupKey gMail -> ALLOW", True,
     lambda: req("POST", "mailPages?documentId=mpNew8", token=E, data=body(mail_page("uidE", groupKey="gMail")))),
    ("mailPages: group admin of gMail CREATE groupKey gOther -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew9", token=E, data=body(mail_page("uidE", groupKey="gOther")))),
    ("mailPages: privileged CREATE own draft -> ALLOW", True,
     lambda: req("POST", "mailPages?documentId=mpNew10", token=P, data=body(mail_page("uidP")))),
    ("mailPages: admin t2 CREATE t1 draft -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew11", token=B, data=body(mail_page("uidB")))),
    ("mailPages: anon CREATE -> DENY", False,
     lambda: req("POST", "mailPages?documentId=mpNew12", data=body(mail_page("")))),
    # update / delete
    ("mailPages: sender UPDATE own draft -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"title": "Neu"}), mask=["title"])),
    ("mailPages: sender UPDATE sets mailingKey -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"mailingKey": "m9"}), mask=["mailingKey"])),
    ("mailPages: sender UPDATE adds empty mailingKey -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"mailingKey": ""}), mask=["mailingKey"])),
    ("mailPages: sender UPDATE hands senderUid to another -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"senderUid": "uidP"}), mask=["senderUid"])),
    ("mailPages: sender UPDATE moves tenant to t2 -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"tenants": ["t2"]}), mask=["tenants"])),
    ("mailPages: sender UPDATE sent page -> DENY", False,
     lambda: req("PATCH", "mailPages/mpSent", token=M, data=body({"title": "Neu"}), mask=["title"])),
    ("mailPages: sender UPDATE clears mailingKey of sent page -> DENY", False,
     lambda: req("PATCH", "mailPages/mpSent", token=M, data=body({}), mask=["mailingKey"])),
    ("mailPages: privileged (not sender) UPDATE draft -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA", token=P, data=body({"title": "X"}), mask=["title"])),
    ("mailPages: group admin UPDATE own draft -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpGrp", token=E, data=body({"title": "G"}), mask=["title"])),
    ("mailPages: group admin moves own draft to gOther -> DENY", False,
     lambda: req("PATCH", "mailPages/mpGrp", token=E, data=body({"groupKey": "gOther"}), mask=["groupKey"])),
    ("mailPages: group admin drops groupKey of own draft -> DENY", False,
     lambda: req("PATCH", "mailPages/mpGrp", token=E, data=body({}), mask=["groupKey"])),
    ("mailPages: sender DELETE sent page -> DENY", False,
     lambda: req("DELETE", "mailPages/mpSent", token=M)),
    ("mailPages: privileged (not sender) DELETE draft -> DENY", False,
     lambda: req("DELETE", "mailPages/mpDel", token=P)),
    ("mailPages: sender DELETE own draft -> ALLOW", True,
     lambda: req("DELETE", "mailPages/mpDel", token=M)),
    # sections subcollection — delegates to the parent page
    ("mailPages: sender CREATE section on draft -> ALLOW", True,
     lambda: req("POST", "mailPages/mpA/sections?documentId=s2", token=M, data=body(MP_SEC))),
    ("mailPages: sender UPDATE section on draft -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA/sections/s1", token=M, data=body({"name": "x"}), mask=["name"])),
    ("mailPages: sender CREATE section on sent page -> DENY", False,
     lambda: req("POST", "mailPages/mpSent/sections?documentId=s2", token=M, data=body(MP_SEC))),
    ("mailPages: sender UPDATE section on sent page -> DENY", False,
     lambda: req("PATCH", "mailPages/mpSent/sections/s1", token=M, data=body({"name": "x"}), mask=["name"])),
    ("mailPages: sender DELETE section on sent page -> DENY", False,
     lambda: req("DELETE", "mailPages/mpSent/sections/s1", token=M)),
    ("mailPages: privileged (not sender) UPDATE section on draft -> DENY", False,
     lambda: req("PATCH", "mailPages/mpA/sections/s1", token=P, data=body({"name": "x"}), mask=["name"])),
    ("mailPages: section on a missing page -> DENY", False,
     lambda: req("POST", "mailPages/mpNone/sections?documentId=s1", token=M, data=body(MP_SEC))),
    ("mailPages: sender CREATE page + first section in ONE batch -> ALLOW", True,
     lambda: commit_batch([("mailPages/mpBatch", mail_page("uidM")), ("mailPages/mpBatch/sections/s1", MP_SEC)], M)),
    ("mailPages: sender discards draft = DELETE sections + page in ONE batch -> ALLOW", True,
     lambda: commit_batch([("mailPages/mpDiscard/sections/s1", None), ("mailPages/mpDiscard/sections/s2", None),
                           ("mailPages/mpDiscard", None)], M)),
    ("mailPages: sender DELETE draft section -> ALLOW", True,
     lambda: req("DELETE", "mailPages/mpA/sections/s2", token=M)),
    # read
    ("mailPages: sender GET own draft -> ALLOW", True, lambda: req("GET", "mailPages/mpA", token=M)),
    ("mailPages: privileged (not sender) GET draft -> DENY", False, lambda: req("GET", "mailPages/mpA", token=P)),
    ("mailPages: privileged GET sent page -> ALLOW", True, lambda: req("GET", "mailPages/mpSent", token=P)),
    ("mailPages: plain member GET sent page -> DENY", False, lambda: req("GET", "mailPages/mpSent", token=A)),
    ("mailPages: admin t2 GET sent t1 page -> DENY", False, lambda: req("GET", "mailPages/mpSent", token=B)),
    ("mailPages: anon GET draft -> DENY", False, lambda: req("GET", "mailPages/mpA")),
    ("mailPages: anon GET sent page -> DENY", False, lambda: req("GET", "mailPages/mpSent")),
    ("mailPages: sender GET draft section -> ALLOW", True, lambda: req("GET", "mailPages/mpA/sections/s1", token=M)),
    ("mailPages: privileged GET draft section -> DENY", False, lambda: req("GET", "mailPages/mpA/sections/s1", token=P)),
    ("mailPages: privileged GET sent section -> ALLOW", True, lambda: req("GET", "mailPages/mpSent/sections/s1", token=P)),
    ("mailPages: anon GET sent section -> DENY", False, lambda: req("GET", "mailPages/mpSent/sections/s1")),
    ("mailPages: sender LIST own drafts (senderUid==uid) -> ALLOW", True,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidM")], token=M)),
    # mailingWeb: server-only snapshot
    ("mailingWeb: anon GET -> DENY", False, lambda: req("GET", "mailingWeb/w1")),
    ("mailingWeb: admin GET -> DENY", False, lambda: req("GET", "mailingWeb/w1", token=D)),
    ("mailingWeb: admin CREATE -> DENY", False,
     lambda: req("POST", "mailingWeb?documentId=w2", token=D, data=body({"tenants": ["t1"], "html": "x"}))),
    ("mailingWeb: anon CREATE -> DENY", False,
     lambda: req("POST", "mailingWeb?documentId=w3", data=body({"tenants": ["t1"], "html": "x"}))),
    ("mailingWeb: admin DELETE -> DENY", False, lambda: req("DELETE", "mailingWeb/w1", token=D)),
    # --- spec 1.176: the two queries of §8.5 and who sees which page
    ("mailPages: own drafts query senderUid==uid, filtered by tenant -> ALLOW", True,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidM"), ("tenants", "ARRAY_CONTAINS", "t1")], token=M)),
    ("mailPages: drafts query WITHOUT senderUid (tenant only) -> DENY", False,
     lambda: field_query("mailPages", [("tenants", "ARRAY_CONTAINS", "t1")], token=M)),
    ("mailPages: drafts query WITHOUT senderUid, privileged -> DENY", False,
     lambda: field_query("mailPages", [("tenants", "ARRAY_CONTAINS", "t1")], token=P)),
    ("mailPages: drafts query for another sender's uid -> DENY", False,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidM")], token=P)),
    ("mailPages: group admin LIST own pages (senderUid==uid) -> ALLOW", True,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidE")], token=E)),
    ("mailPages: group admin LIST pages of another sender -> DENY", False,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidM")], token=E)),
    ("mailPages: group admin LIST by tenant only -> DENY", False,
     lambda: field_query("mailPages", [("tenants", "ARRAY_CONTAINS", "t1")], token=E)),
    ("mailPages: group admin GET own group draft -> ALLOW", True, lambda: req("GET", "mailPages/mpGrp", token=E)),
    ("mailPages: group admin GET another sender's draft -> DENY", False, lambda: req("GET", "mailPages/mpA", token=E)),
    ("mailPages: group admin GET another sender's sent page -> DENY", False, lambda: req("GET", "mailPages/mpSent", token=E)),
    ("mailPages: group admin GET section of another sender's sent page -> DENY", False,
     lambda: req("GET", "mailPages/mpSent/sections/s1", token=E)),
    ("mailPages: memberAdmin GET sent page of another sender -> ALLOW", True, lambda: req("GET", "mailPages/mpSentP", token=M)),
    ("mailPages: memberAdmin GET section of a sent page of another sender -> ALLOW", True,
     lambda: req("GET", "mailPages/mpSentP/sections/s1", token=M)),
    ("mailPages: memberAdmin GET draft of another sender -> DENY", False, lambda: req("GET", "mailPages/mpDraftP", token=M)),
    ("mailPages: memberAdmin GET section of another sender's draft -> DENY", False,
     lambda: req("GET", "mailPages/mpDraftP/sections/s1", token=M)),
    ("mailPages: memberAdmin LIST drafts of another sender (senderUid==uidP) -> DENY", False,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidP")], token=M)),
    ("mailPages: admin t2 GET sent page of t1 -> DENY", False, lambda: req("GET", "mailPages/mpSentP", token=B)),
    ("mailPages: admin t2 GET draft of t1 -> DENY", False, lambda: req("GET", "mailPages/mpDraftP", token=B)),
    ("mailPages: admin t2 GET section of a sent t1 page -> DENY", False,
     lambda: req("GET", "mailPages/mpSentP/sections/s1", token=B)),
    ("mailPages: admin t2 LIST t1 sender's pages -> DENY", False,
     lambda: field_query("mailPages", [("senderUid", "EQUAL", "uidM")], token=B)),
    # sender updates the fields of the block editor
    ("mailPages: sender UPDATE subject -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"subject": "Betreff"}), mask=["subject"])),
    ("mailPages: sender UPDATE layout -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"layout": "default"}), mask=["layout"])),
    ("mailPages: sender UPDATE webVersion -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"webVersion": True}), mask=["webVersion"])),
    ("mailPages: sender UPDATE changedAt -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpA", token=M, data=body({"changedAt": "2026-11-26T09:00:00.000Z"}), mask=["changedAt"])),
    ("mailPages: group admin UPDATE subject, layout, webVersion, changedAt together -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpGrpFields", token=E,
                 data=body({"subject": "S", "layout": "default", "webVersion": False, "changedAt": "2026-11-26T09:00:00.000Z"}),
                 mask=["subject", "layout", "webVersion", "changedAt"])),
    ("mailPages: group admin UPDATE groupKey to another group they administer -> ALLOW", True,
     lambda: req("PATCH", "mailPages/mpGrpMove", token=E, data=body({"groupKey": "gMail2"}), mask=["groupKey"])),
    ("mailPages: group admin UPDATE groupKey to a group they do not administer -> DENY", False,
     lambda: req("PATCH", "mailPages/mpGrpForeign", token=E, data=body({"groupKey": "gMailX"}), mask=["groupKey"])),
    ("mailPages: group admin UPDATE groupKey to a missing group -> DENY", False,
     lambda: req("PATCH", "mailPages/mpGrpForeign", token=E, data=body({"groupKey": "gNone"}), mask=["groupKey"])),
    # mailings/{id}/content/sent: server-only (Admin SDK), no rule, so default deny
    ("mailings content/sent: privileged GET -> DENY", False, lambda: req("GET", "mailings/mq1/content/sent", token=P)),
    ("mailings content/sent: memberAdmin GET -> DENY", False, lambda: req("GET", "mailings/mq1/content/sent", token=M)),
    ("mailings content/sent: admin GET -> DENY", False, lambda: req("GET", "mailings/mq1/content/sent", token=D)),
    ("mailings content/sent: admin t2 GET -> DENY", False, lambda: req("GET", "mailings/mq1/content/sent", token=B)),
    ("mailings content/sent: anon GET -> DENY", False, lambda: req("GET", "mailings/mq1/content/sent")),
    ("mailings content/sent: admin CREATE -> DENY", False,
     lambda: req("POST", "mailings/mq1/content?documentId=other", token=D, data=body({"tenants": ["t1"], "noticeBlocks": []}))),
    ("mailings content/sent: admin CREATE with documentId=sent -> DENY", False,
     lambda: req("POST", "mailings/mq2/content?documentId=sent", token=D, data=body({"tenants": ["t1"], "noticeBlocks": []}))),
    ("mailings content/sent: memberAdmin CREATE with documentId=sent -> DENY", False,
     lambda: req("POST", "mailings/mq2/content?documentId=sent", token=M, data=body({"tenants": ["t1"], "noticeBlocks": []}))),
    ("mailings content/sent: admin UPDATE -> DENY", False,
     lambda: req("PATCH", "mailings/mq1/content/sent", token=D, data=body({"noticeBlocks": []}), mask=["noticeBlocks"])),
    ("mailings content/sent: memberAdmin DELETE -> DENY", False, lambda: req("DELETE", "mailings/mq1/content/sent", token=M)),
]
for label, expect, run in mailpage_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")


# --------------------------------------------- mandates (spec 1.180 §7) ---
# Vollmacht: grantor → grantee, one tenant, never deleted by a client (revoking sets revokedAt).
# Create: the grantor, privileged / memberAdmin, or — proxy only — the chair of the meeting named by
# meetingKey; createdByKey == caller, revokedAt == ''. Update: only revokedAt / revokedByKey (+ validTo by
# the grantor), by grantor, grantee, privileged / memberAdmin or (proxy) the chair. Read: grantor,
# grantee, privileged / memberAdmin, and every tenant member for a proxy.
seed("users/uidVCh", {"tenants": ["t1"], "roles": {}, "firstName": "Ch", "personKey": "pVCh"})  # chair of mtgV
seed("users/uidV3", {"tenants": ["t1"], "roles": {}, "firstName": "V3", "personKey": "pV3"})    # third member
VCH, V3 = jwt("uidVCh"), jwt("uidV3")
seed("meetings/mtgV", {"tenants": ["t1"], "isArchived": False, "name": "GV", "state": "invited",
                       "chair": {"key": "pVCh", "name1": "C", "name2": "H", "modelType": "person"}})
seed("meetings/mtgVt2", {"tenants": ["t2"], "isArchived": False, "name": "GV t2", "state": "invited",
                         "chair": {"key": "pVCh", "name1": "C", "name2": "H", "modelType": "person"}})
def mandate(**extra):
    d = {"tenants": ["t1"], "isArchived": False, "index": "", "notes": "", "kind": "family",
         "grantorKey": "pA", "grantor": {"key": "pA", "name1": "A", "name2": "A", "modelType": "person"},
         "granteeKey": "pE", "grantee": {"key": "pE", "name1": "E", "name2": "E", "modelType": "person"},
         "actions": ["calevent.attend", "invitation.answer"], "validFrom": "", "validTo": "",
         "meetingKey": "", "createdByKey": "pA", "revokedAt": "", "revokedByKey": ""}
    # keep the display avatars in step with an overridden key, unless a test sets the avatar itself
    if "grantorKey" in extra and "grantor" not in extra:
        d["grantor"] = {**d["grantor"], "key": extra["grantorKey"]}
    if "granteeKey" in extra and "grantee" not in extra:
        d["grantee"] = {**d["grantee"], "key": extra["granteeKey"]}
    d.update(extra)
    return d
def proxy(**extra):
    return mandate(**{"kind": "proxy", "actions": ["meeting.represent"], "meetingKey": "mtgV", **extra})
seed("mandates/mFam", mandate())
seed("mandates/mFamRevoke", mandate())
seed("mandates/mProxy", proxy(createdByKey="pVCh"))
seed("mandates/mProxyRevoke", proxy(createdByKey="pVCh"))
seed("mandates/mFamT2", mandate(tenants=["t2"]))
seed("mandates/mFamRevoked", mandate(revokedAt="20261120100000", revokedByKey="pA"))  # already revoked by the grantor
seed("mandates/mFamStamp", mandate())
# the draft / invited lock (security review S3): from `held` on a proxy is neither created nor revoked
seed("meetings/mtgVHeld", {"tenants": ["t1"], "isArchived": False, "name": "GV held", "state": "held",
                           "chair": {"key": "pVCh", "name1": "C", "name2": "H", "modelType": "person"}})
seed("meetings/mtgVLegacy", {"tenants": ["t1"], "isArchived": False, "name": "GV legacy",
                             "chair": {"key": "pVCh", "name1": "C", "name2": "H", "modelType": "person"}})
seed("mandates/mProxyHeld", proxy(meetingKey="mtgVHeld"))
seed("mandates/mProxyOpenGrantor", proxy())
seed("mandates/mProxyOpenAdmin", proxy())

def _allowed(code):
    return code in (200, 201)
def _create(doc_id, d, token):
    return _allowed(req(POST, f"mandates?documentId={doc_id}", token=token, data=body(d)))
def _patch(doc_id, fields, token):
    return _allowed(req(PATCH, f"mandates/{doc_id}", token=token, data=body(fields), mask=list(fields)))
def _get(doc_id, token):
    return _allowed(req(GET, f"mandates/{doc_id}", token=token))
REVOKE_BY = lambda pk: {"revokedAt": "20261126120000", "revokedByKey": pk}

# Each test returns True when the rules behave as specified.
def test_mandate_grantor_creates_family():
    return _create("cGrantor", mandate(), A)
def test_mandate_other_member_cannot_create_for_someone():
    return not _create("cOther", mandate(createdByKey="pE"), E)
def test_mandate_chair_records_proxy():
    return _create("cChairProxy", proxy(createdByKey="pVCh"), VCH)
def test_mandate_chair_cannot_create_family():
    return not _create("cChairFam", mandate(meetingKey="mtgV", createdByKey="pVCh"), VCH)
def test_mandate_memberadmin_creates_for_minor():
    return _create("cMinor", mandate(grantorKey="pKid", granteeKey="pA", createdByKey="pM"), M)
def test_mandate_createdby_must_be_caller():
    return not _create("cCreatedBy", mandate(createdByKey="pE"), A)
def test_mandate_grantee_gives_back():
    return _patch("mFamRevoke", REVOKE_BY("pE"), E)
def test_mandate_update_cannot_change_grantee():
    return not _patch("mFam", {"granteeKey": "pV3"}, A)
def test_mandate_third_member_cannot_read_family():
    return (not _get("mFam", V3)
            and field_query("mandates", [("tenants", "ARRAY_CONTAINS", "t1"), ("granteeKey", "EQUAL", "pE")], token=V3) != 200)
def test_mandate_member_reads_proxy():
    return (_get("mProxy", V3)
            and field_query("mandates", [("tenants", "ARRAY_CONTAINS", "t1"), ("meetingKey", "EQUAL", "mtgV"),
                                         ("kind", "EQUAL", "proxy")], token=V3) == 200)
def test_mandate_client_cannot_delete():
    return (req(DELETE, "mandates/mFam", token=A) == 403 and req(DELETE, "mandates/mFam", token=D) == 403
            and req(DELETE, "mandates/mProxy", token=VCH) == 403)
def test_mandate_two_tenants_rejected():
    return not _create("cTwoTenants", mandate(tenants=["t1", "t2"], grantorKey="pX", createdByKey="pX"), X)
# further cases: the grantor's and grantee's own queries, chair / proxy edge cases, tenant isolation
def test_mandate_grantee_queries_own():
    return field_query("mandates", [("tenants", "ARRAY_CONTAINS", "t1"), ("granteeKey", "EQUAL", "pE")], token=E) == 200
def test_mandate_grantor_queries_own():
    return field_query("mandates", [("tenants", "ARRAY_CONTAINS", "t1"), ("grantorKey", "EQUAL", "pA")], token=A) == 200
def test_mandate_privileged_reads_family():
    return _get("mFam", P) and _get("mFam", M)
def test_mandate_other_tenant_cannot_read():
    return not _get("mFam", B) and not _get("mProxy", B) and not _get("mFamT2", E)
def test_mandate_create_must_not_be_revoked():
    return not _create("cRevoked", mandate(revokedAt="20261126120000", revokedByKey="pA"), A)
def test_mandate_create_in_foreign_tenant_rejected():
    return not _create("cForeign", mandate(tenants=["t2"]), A)
def test_mandate_member_cannot_record_proxy_for_someone():
    return not _create("cProxyOther", proxy(createdByKey="pV3"), V3)
def test_mandate_chair_of_foreign_meeting_cannot_record_proxy():
    return not _create("cProxyForeignMtg", proxy(meetingKey="mtgVt2", createdByKey="pVCh"), VCH)
def test_mandate_chair_of_missing_meeting_cannot_record_proxy():
    return not _create("cProxyNoMtg", proxy(meetingKey="mtgNone", createdByKey="pVCh"), VCH)
def test_mandate_chair_revokes_proxy():
    return _patch("mProxyRevoke", REVOKE_BY("pVCh"), VCH)
def test_mandate_chair_cannot_revoke_family():
    return not _patch("mFam", REVOKE_BY("pVCh"), VCH)
def test_mandate_grantor_changes_valid_to():
    return _patch("mFam", {"validTo": "20271231"}, A)
def test_mandate_grantee_cannot_change_valid_to():
    return not _patch("mFam", {"validTo": "20281231"}, E)
def test_mandate_third_member_cannot_revoke():
    return not _patch("mFam", REVOKE_BY("pV3"), V3)
def test_mandate_update_cannot_change_frozen_fields():
    return not any(_patch("mFam", {k: v}, A) for k, v in [("grantorKey", "pV3"), ("kind", "proxy"),
                   ("meetingKey", "mtgV"), ("tenants", ["t1", "t2"]), ("createdByKey", "pE"), ("actions", ["meeting.represent"])])
def test_mandate_memberadmin_revokes():
    return _patch("mFam", REVOKE_BY("pM"), M)
# review fixes: revoking is one-way and caller-stamped; actions / meetingKey follow kind
def test_mandate_grantee_cannot_unrevoke():
    return not _patch("mFamRevoked", {"revokedAt": "", "revokedByKey": ""}, E)
def test_mandate_grantor_cannot_unrevoke():
    return not _patch("mFamRevoked", {"revokedAt": "", "revokedByKey": ""}, A)
def test_mandate_revoker_cannot_stamp_other_key():
    return (not _patch("mFamStamp", REVOKE_BY("pA"), E)
            and not _patch("mFamStamp", REVOKE_BY("pE"), M)
            and not _patch("mFamStamp", {"revokedAt": "20261126120000"}, E))
def test_mandate_cannot_rerevoke():
    return not _patch("mFamRevoked", REVOKE_BY("pA"), A) and not _patch("mFamRevoked", REVOKE_BY("pM"), M)
def test_mandate_grantor_changes_valid_to_after_revoke():
    return _patch("mFamRevoked", {"validTo": "20271231"}, A)
def test_mandate_chair_cannot_create_proxy_with_family_actions():
    return not _create("cProxyFamActs", proxy(createdByKey="pVCh", actions=["calevent.attend", "invitation.answer"]), VCH)
def test_mandate_proxy_needs_meeting():
    return not _create("cProxyNoKey", proxy(grantorKey="pM", createdByKey="pM", meetingKey=""), M)
def test_mandate_family_shape():
    return (not _create("cFamRepr", mandate(actions=["meeting.represent"]), A)
            and not _create("cFamNoActs", mandate(actions=[]), A)
            and not _create("cFamMeeting", mandate(meetingKey="mtgV"), A))
def test_mandate_create_needs_empty_revoked_by():
    return not _create("cRevokedBy", mandate(revokedByKey="pA"), A)
def test_mandate_create_grantor_avatar_must_match_key():
    return not _create("cGrantorAvatar", mandate(grantor={"key": "pX", "name1": "X", "name2": "X", "modelType": "person"}), A)
def test_mandate_create_grantee_avatar_must_match_key():
    return not _create("cGranteeAvatar", mandate(grantee={"key": "pX", "name1": "X", "name2": "X", "modelType": "person"}), A)
def test_mandate_create_self_grant_rejected():
    return not _create("cSelfGrant", mandate(granteeKey="pA"), A)
# draft / invited lock (S3)
def test_mandate_proxy_create_after_held_denied():
    return (not _create("cHeldGrantor", proxy(meetingKey="mtgVHeld"), A)
            and not _create("cHeldChair", proxy(meetingKey="mtgVHeld", createdByKey="pVCh"), VCH)
            and not _create("cHeldAdmin", proxy(meetingKey="mtgVHeld", createdByKey="pM"), M))
def test_mandate_proxy_revoke_after_held_denied():
    return (not _patch("mProxyHeld", REVOKE_BY("pA"), A)
            and not _patch("mProxyHeld", REVOKE_BY("pE"), E)
            and not _patch("mProxyHeld", REVOKE_BY("pVCh"), VCH)
            and not _patch("mProxyHeld", REVOKE_BY("pM"), M))
def test_mandate_proxy_create_while_invited_allowed():
    return (_create("cOpenGrantor", proxy(), A)
            and _create("cOpenAdmin", proxy(createdByKey="pM"), M)
            and _create("cOpenChair", proxy(createdByKey="pVCh"), VCH))
def test_mandate_proxy_revoke_while_invited_allowed():
    return _patch("mProxyOpenGrantor", REVOKE_BY("pA"), A) and _patch("mProxyOpenAdmin", REVOKE_BY("pM"), M)
def test_mandate_proxy_on_legacy_meeting_without_state_allowed():
    return _create("cLegacyGrantor", proxy(meetingKey="mtgVLegacy"), A)

mandate_tests = [v for k, v in list(globals().items()) if k.startswith("test_mandate_") and callable(v)]
for fn in mandate_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# --------------------------------------------- absences (spec 1.254 §4) ---
# Abwesenheit: every member of the one tenant reads it while it is not archived; only the operator reads archived
# ones, in every tenant. Written by the person themself or privileged / memberAdmin; deleting sets isArchived (never a real delete).
def absence(pk="pA", by=None, **extra):
    d = {"tenants": ["t1"], "isArchived": False, "index": "n:a", "tags": "", "notes": "", "personKey": pk,
         "person": {"key": pk, "name1": "N", "name2": "N", "modelType": "person", "type": "", "subType": "", "label": ""},
         "fromDate": "20270102", "toDate": "20270114", "reason": "Abwesend", "createdByKey": by or pk}
    d.update(extra)
    return d
seed("absences/abRead", absence())
seed("absences/abT2", absence("pB", tenants=["t2"]))
seed("absences/abW", absence("pW"))
seed("absences/abOp", absence("pO2", tenants=["bka"]))
for _id in ("abEdit", "abFrozen", "abDelSelf", "abDelM", "abDelP", "abDelOther", "abNoDelete"):
    seed(f"absences/{_id}", absence())
seed("absences/abByAdmin", absence(by="pM"))
for _id in ("abArc", "abArcSelf", "abArcEdit"):
    seed(f"absences/{_id}", absence(isArchived=True))
seed("absences/abArcOp", absence("pO2", tenants=["bka"], isArchived=True))
seed("absences/abArcOpBack", absence("pO2", tenants=["bka"], isArchived=True))
seed("users/uidAbNoPk", {"tenants": ["t1"], "roles": {}, "firstName": "NoPk"})  # no personKey (P: privileged without one)
seed("users/uidAbPriv", {"tenants": ["t1"], "roles": {"privileged": True}, "firstName": "Pk", "personKey": "pAbPriv"})
seed("users/uidAbGA", {"tenants": ["t1"], "roles": {"groupAdmin": True, "contentAdmin": True}, "firstName": "GA", "personKey": "pAbGA"})
ABNOPK, ABPRIV, ABGA, ABOP, ABOPM = jwt("uidAbNoPk"), jwt("uidAbPriv"), jwt("uidAbGA"), jwt("uidO"), jwt("uidO2")

def _ab_create(doc_id, d, token):
    return _allowed(req(POST, f"absences?documentId={doc_id}", token=token, data=body(d)))
def _ab_patch(doc_id, fields, token):
    return _allowed(req(PATCH, f"absences/{doc_id}", token=token, data=body(fields), mask=list(fields)))
def _ab_create_no(doc_id, d, token):  # denied: exactly 403, so a typo (404, 409, 400) never passes as a denial
    return _ab_denied(req(POST, f"absences?documentId={doc_id}", token=token, data=body(d)))
def _ab_patch_no(doc_id, fields, token, removed=()):
    return _ab_denied(req(PATCH, f"absences/{doc_id}", token=token, data=body(fields), mask=[*fields, *removed]))
def _ab_get(doc_id, token):
    return _allowed(req(GET, f"absences/{doc_id}", token=token))
def _ab_denied(code):
    return code == 403
def _ab_list(token, archived=False, tenant="t1", person=None, shared=False):
    f = [("tenants", "ARRAY_CONTAINS_ANY", [tenant, "system"]) if shared else ("tenants", "ARRAY_CONTAINS", tenant)]
    if archived is not None: f.append(("isArchived", "EQUAL", archived))
    if person: f.append(("personKey", "EQUAL", person))
    f.append(("toDate", "GREATER_THAN_OR_EQUAL", "20270101"))
    return field_query("absences", f, token=token, order_by="toDate")

# read
def test_absence_member_reads_other_members():
    return _ab_get("abRead", E) and _ab_get("abRead", A) and _ab_get("abRead", M)
def test_absence_member_live_query():
    return _ab_list(E) == 200 and _ab_list(E, shared=True) == 200  # shared: the operator getSystemQuery really uses
def test_absence_member_person_query():
    return _ab_list(E, person="pA") == 200 and _ab_list(A, person="pA", shared=True) == 200
def test_absence_query_without_archive_filter_denied():
    return all(_ab_denied(_ab_list(t, archived=None)) for t in (E, A, M, D)) and _ab_denied(_ab_list(A, archived=None, person="pA"))
def test_absence_query_for_archived_denied():
    return all(_ab_denied(_ab_list(t, archived=True)) for t in (E, A, M, D)) and _ab_denied(_ab_list(A, archived=True, person="pA"))
def test_absence_query_without_tenant_filter_denied():
    return _ab_denied(field_query("absences", [("isArchived", "EQUAL", False)], token=E))
def test_absence_other_tenant_or_signed_out_cannot_read():
    return (_ab_denied(req(GET, "absences/abRead", token=B)) and _ab_denied(req(GET, "absences/abRead"))
            and _ab_denied(_ab_list(B)) and _ab_denied(_ab_list(None)) and _ab_denied(req(GET, "absences/abT2", token=D)))
def test_absence_missing_doc_is_not_found():
    return req(GET, "absences/abNone", token=E) == 404 and _ab_denied(req(GET, "absences/abNone"))
def test_absence_archived_hidden_from_everybody_in_tenant():
    return all(_ab_denied(req(GET, "absences/abArc", token=t)) for t in (A, E, M, P, D))
def test_absence_operator_reads_archived():
    return _ab_get("abArcOp", ABOP) and _ab_get("abArc", ABOP)  # own tenant and another one
def test_absence_operator_lists_archived():
    return (_ab_list(ABOP, archived=True, tenant="bka") == 200 and _ab_list(ABOP, archived=True) == 200
            and field_query("absences", [("isArchived", "EQUAL", True)], token=ABOP) == 200)
def test_absence_bka_member_cannot_read_archived():
    return _ab_get("abOp", ABOPM) and _ab_denied(req(GET, "absences/abArcOp", token=ABOPM))
def test_absence_operator_cannot_read_active_of_other_tenant():
    return (_ab_denied(req(GET, "absences/abRead", token=ABOP)) and _ab_denied(_ab_list(ABOP)) and _ab_denied(_ab_list(ABOP, archived=None))
            and _ab_denied(field_query("absences", [("isArchived", "EQUAL", False)], token=ABOP)))
def test_absence_operator_reads_active_of_own_tenant():
    return _ab_get("abOp", ABOP) and _ab_list(ABOP, tenant="bka", shared=True) == 200
def test_absence_operator_role_needs_exactly_bka():
    return _ab_denied(req(GET, "absences/abArc", token=jwt("uidO3"))) and _ab_denied(req(GET, "absences/abArc", token=B))  # admins of [bka, t1] and of t2

# create
def test_absence_member_creates_own():
    return _ab_create("abC1", absence(), A) and _ab_create("abC1b", absence(fromDate="20270102", toDate="20270102", reason="x" * 100), A)
def test_absence_admins_create_for_other():
    return _ab_create("abC2", absence(by="pM"), M) and _ab_create("abC3", absence(by="pAbPriv"), ABPRIV) and _ab_create("abC4", absence(by="pD"), D)
def test_absence_member_cannot_create_for_other():
    return (_ab_create_no("abN1", absence(by="pE"), E) and _ab_create_no("abN2", absence(), E)
            and _ab_create_no("abN3", absence(by="pAbGA"), ABGA))
def test_absence_signed_out_or_foreign_cannot_create():
    return (_ab_create_no("abN4", absence(), None) and _ab_create_no("abN5", absence(by="pB"), B)
            and _ab_create_no("abN6", absence(tenants=["t2"]), A))
def test_absence_caller_without_person_key_cannot_create():
    return (_ab_create_no("abN7", absence("", by=""), ABNOPK) and _ab_create_no("abN8", {**absence(), "createdByKey": ""}, P)
            and _ab_create_no("abN9", absence(), ABNOPK))
def _absence_create_denied(name, **extra):
    d = {k: v for k, v in absence(**extra).items() if v is not None}  # None = field missing
    return _ab_denied(req(POST, f"absences?documentId=abX_{name}", token=A, data=body(d)))
def test_absence_create_two_tenants_denied():
    return _absence_create_denied("two", tenants=["t1", "t2"]) and _absence_create_denied("none", tenants=[]) \
        and _absence_create_denied("sys", tenants=["system"]) and _absence_create_denied("t1sys", tenants=["t1", "system"])
def test_absence_create_person_must_match_key():
    return _absence_create_denied("pm", person={"key": "pE", "name1": "E", "name2": "E", "modelType": "person"}) and _absence_create_denied("pn", person=None)
def test_absence_create_bad_dates_denied():
    return (_absence_create_denied("d1", fromDate="20270115") and _absence_create_denied("d2", toDate="")
            and _absence_create_denied("d3", toDate=None) and _absence_create_denied("d4", fromDate="2027-01-02")
            and _absence_create_denied("d5", toDate=20270114)
            and _absence_create_denied("d6", toDate="20270114x") and _absence_create_denied("d7", fromDate="20270102x"))  # only the pattern rejects these
def test_absence_create_invalid_person_key_denied():
    return _ab_create_no("abX_k1", absence("", by="pM"), M) and _ab_create_no("abX_k2", absence("a/b", by="pM"), M)
def test_absence_free_text_beside_reason_denied():
    return (all(_absence_create_denied(f"n{i}", **f) for i, f in enumerate(({"notes": "x"}, {"tags": "x"}, {"notes": None}, {"tags": None})))
            and all(_ab_patch_no("abFrozen", f, t) for t in (A, M) for f in ({"notes": "x"}, {"tags": "x"})))
def test_absence_unbounded_or_unknown_fields_denied():
    # what the app never writes: longer names than any form accepts, other types, and fields no model has
    pa = absence()["person"]
    bad = ([{"person": {**pa, f: v}} for f in ("name1", "name2", "modelType", "type", "subType", "label") for v in ("x" * 101, 1)]
           + [{"person": {**pa, "extra": "x"}}, {"index": "x" * 211}, {"index": 1}, {"extra": "x"}, {"okey": "x"}])
    return (all(_absence_create_denied(f"u{i}", **f) for i, f in enumerate(bad))
            and all(_ab_patch_no("abFrozen", f, t) for t in (A, M) for f in bad)
            and _ab_patch_no("abFrozen", {**absence(isArchived=True), "extra": "x"}, A)
            and _ab_create_no("abX_pk", absence("p" * 129, by="pM"), M))
def test_absence_longest_names_allowed():
    n = {"name1": "x" * 100, "name2": "y" * 100}
    d = absence(person={**absence()["person"], **n}, index="n:" + n["name1"] + " " + n["name2"])
    return _ab_create("abLong", d, A) and _ab_patch("abLong", {**d, "reason": "Reise"}, A) and _ab_patch("abLong", {**d, "isArchived": True}, A)
def test_absence_as_the_app_writes_it():
    # every field of AbsenceModel but okey, the person as getAvatarInfoForCurrentUser / selectPersonAvatar build it
    own = absence(index="n:Anna Muster", person={"key": "pA", "name1": "Anna", "name2": "Muster", "modelType": "person", "type": "", "subType": "", "label": ""})
    other = {**own, "person": {**own["person"], "type": "female"}, "createdByKey": "pM"}
    return all(_ab_create(i, d, t) and _ab_patch(i, {**d, "toDate": "20270120", "reason": "Ferien"}, t) and _ab_patch(i, {**d, "isArchived": True}, t)
               for i, d, t in (("abApp1", own, A), ("abApp2", other, M)))
def test_absence_system_tenant_denied_for_operator():
    return (_ab_create_no("abX_sys", absence("pO", tenants=["system"]), ABOP) and _ab_patch_no("abOp", {"tenants": ["system"]}, ABOP)
            and _ab_create("abOpOwn", absence("pO", tenants=["bka"]), ABOP))
def test_absence_create_bad_reason_denied():
    return (_absence_create_denied("r1", reason="x" * 101) and _absence_create_denied("r2", reason=["x"])
            and _absence_create_denied("r3", reason=None))
def test_absence_create_created_by_somebody_else_denied():
    return (_absence_create_denied("c1", createdByKey="pE") and _absence_create_denied("c2", createdByKey=None)
            and _ab_create_no("abX_c3", absence(by="pA"), M))
def test_absence_create_archived_denied():
    return _absence_create_denied("a1", isArchived=True) and _absence_create_denied("a2", isArchived=None)

# update; the app writes the whole model (updateModel / deleteModel), so most cases do too
def test_absence_person_edits_dates_and_reason():
    return (_ab_patch("abEdit", {"fromDate": "20270103", "toDate": "20270120", "reason": "Ferien"}, A)
            and _ab_patch("abEdit", absence(reason="Reise"), A) and _ab_patch("abByAdmin", absence(by="pM", reason="Reise"), A))
def test_absence_admins_edit_for_other():
    return all(_ab_patch("abEdit", absence(toDate="20270121"), t) for t in (M, P, D))
def test_absence_member_cannot_edit_other():
    return (all(_ab_patch_no("abFrozen", {"reason": "X"}, t) for t in (E, ABGA, ABNOPK, B, None))
            and _ab_patch_no("abT2", {"reason": "X"}, D) and _ab_patch_no("abFrozen", {"reason": "X"}, ABOP))
def test_absence_person_deletes_by_archiving():
    return _ab_patch("abDelSelf", absence(isArchived=True), A)
def test_absence_admins_delete_by_archiving():
    return _ab_patch("abDelM", absence(isArchived=True), M) and _ab_patch("abDelP", absence(isArchived=True), P)
def test_absence_member_cannot_archive_other():
    return _ab_patch_no("abDelOther", {"isArchived": True}, E) and _ab_patch_no("abDelOther", {"isArchived": True}, B)
def test_absence_update_frozen_fields_denied():
    return all(_ab_patch_no("abFrozen", f, t) for t in (A, M, D) for f in (
        {"personKey": "pE"}, {"personKey": "pE", "person": {"key": "pE", "name1": "E"}}, {"person": {"key": "pE", "name1": "E"}},
        {"tenants": ["t1", "t2"]}, {"tenants": ["t2"]}, {"tenants": []}, {"createdByKey": "pE"}, {"createdByKey": "pM"}))
def test_absence_update_tenant_move_denied():
    # callers in both tenants: only `d.tenants == old.tenants` stops them
    return (_ab_patch_no("abFrozen", {"tenants": ["t2"]}, X) and _ab_patch_no("abW", {"tenants": ["t2"]}, jwt("uidW"))
            and _ab_patch("abW", {"reason": "Reise"}, jwt("uidW")))
def test_absence_update_archive_flag_must_be_bool():
    return (all(_ab_patch_no("abFrozen", {"isArchived": v}, t) for t in (A, M) for v in (None, "x", 1))
            and all(_ab_patch_no("abFrozen", {}, t, removed=["isArchived"]) for t in (A, M))
            and _ab_patch_no("abOp", {"isArchived": None}, ABOP))
def test_absence_update_bad_shape_denied():
    return all(_ab_patch_no("abFrozen", f, A) for f in ({"toDate": "20260101"}, {"toDate": ""}, {"reason": "x" * 101}, {"isArchived": True, "reason": "x" * 101}))
def test_absence_unarchive_denied():
    return all(_ab_patch_no("abArcSelf", {"isArchived": False}, t) for t in (A, E, M, P, D, ABOP))
def test_absence_archived_cannot_be_edited():
    return all(_ab_patch_no("abArcEdit", absence(isArchived=True, reason="X"), t) for t in (A, M, D))
def test_absence_operator_unarchives():
    return _ab_patch_no("abArcOpBack", {"isArchived": False}, ABOPM) and _ab_patch("abArcOpBack", {"isArchived": False}, ABOP)
def test_absence_client_cannot_delete():
    return (all(_ab_denied(req(DELETE, "absences/abNoDelete", token=t)) for t in (A, E, M, P, D, None))
            and _ab_denied(req(DELETE, "absences/abOp", token=ABOP)))
def test_absence_write_lock():
    seed("security/lock", {"at": "x"})
    try:
        return (_ab_create_no("abLock", absence(), A) and _ab_patch_no("abFrozen", {"reason": "Lock"}, A)
                and _ab_patch("abOp", {"reason": "Lock"}, ABOP))
    finally:
        assert req(DELETE, "security/lock", token=OWNER) == 200

absence_tests = [v for k, v in list(globals().items()) if k.startswith("test_absence_") and callable(v)]
for fn in absence_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# ------------------------------- users help users (spec 1.188 §6, §12, §13, §16) ---
# The rows of planning/reference/uhu-rules-matrix.md (R1–R12) plus the final-review fixes: 2LS ratings stay in
# their club, a 1LS profile names the club only with showClub, the operator reads every target, request
# stamps are StoreDateTimes. Clubs: ua (no enabledFeatures = on), ub (lists uhu), un (UHU off).
seed("app-config/ua", {"tenantId": "ua", "appTitle": "UA"})
seed("app-config/ub", {"tenantId": "ub", "appTitle": "UB", "enabledFeatures": ["uhu", "chat"]})
seed("app-config/un", {"tenantId": "un", "appTitle": "UN", "enabledFeatures": ["calevent"]})
seed("users/uidUA", {"tenants": ["ua"], "roles": {}, "firstName": "UA", "personKey": "pUA"})          # 1LS helper
seed("users/uidUB", {"tenants": ["ub"], "roles": {"admin": True}, "firstName": "UB", "personKey": "pUB"})  # requester, 2LS helper
seed("users/uidUB2", {"tenants": ["ub"], "roles": {}, "firstName": "UB2", "personKey": "pUB2"})       # member of ub
seed("users/uidUC", {"tenants": ["ua"], "roles": {}, "firstName": "UC", "personKey": "pUC"})          # third person
seed("users/uidUN", {"tenants": ["un"], "roles": {}, "firstName": "UN", "personKey": "pUN"})          # club with UHU off
seed("users/uidUM", {"tenants": ["ua", "uhu"], "roles": {}, "firstName": "UM", "personKey": "pUM"})   # carries the marker
# the clubs' default orgs (orgs/{tenantId}): the name a 1LS helper shows with showClub (final review item 12)
seed("orgs/ua", {"tenants": ["ua"], "isArchived": False, "name": "Club A"})
seed("orgs/ub", {"tenants": ["ub"], "isArchived": False, "name": "Club B"})
UA, UB, UB2, UC, UN, UM = (jwt(u) for u in ("uidUA", "uidUB", "uidUB2", "uidUC", "uidUN", "uidUM"))
OP = jwt("uidO")   # operator: admin of exactly ['bka'] (seeded above); bka has no app-config here

def uhu_helper(**extra):
    d = {"tenants": ["uhu"], "isArchived": False, "index": "", "level": "1ls", "personKey": "pUC", "displayName": "U C.",
         "homeTenant": "", "homeTenantName": "", "showClub": False, "avatarKey": "", "intro": "", "topicKeys": ["cms"],
         "languages": ["de"], "channels": ["chat"], "externalChannelLabel": "", "availability": "", "isPaused": False,
         "isDefault2ls": False, "conductAcceptedAt": "20261201120000", "createdAt": "20261201120000"}
    d.update(extra)
    return d
def uhu_request(**extra):
    d = {"tenants": ["uhu"], "isArchived": False, "level": "1ls", "helperKey": "pUA", "helperPersonKey": "pUA", "helperName": "U A.",
         "requesterPersonKey": "pUB", "requesterName": "U B", "requesterTenant": "", "topicKey": "cms", "title": "Kalender",
         "description": "Serie", "preferredChannels": ["chat"], "allowsScreenSharing": False, "state": "requested",
         "matrixRoomId": "", "hours": 0, "amountDue": 0, "paymentKey": "", "thankedAt": "", "createdAt": "20261201120000",
         "answeredAt": "", "doneAt": ""}
    d.update(extra)
    return d
def uhu_rating(**extra):
    d = {"tenants": ["uhu"], "isArchived": False, "helperKey": "pUA", "stars": 4, "text": "gut", "month": "2026-11", "topicKey": "cms"}
    d.update(extra)
    return d
def uhu_report(**extra):
    d = {"tenants": ["uhu"], "isArchived": False, "target": "helper", "targetKey": "pUA", "reason": "spam", "text": "",
         "reporterPersonKey": "pUA", "state": "open", "createdAt": "20261201120000"}
    d.update(extra)
    return d

seed("uhu-helpers/pUA", uhu_helper(personKey="pUA", displayName="U A."))
seed("uhu-helpers/ub.pUB", uhu_helper(tenants=["ub"], level="2ls", personKey="pUB", isDefault2ls=True, homeTenant="ub",
                                      homeTenantName="Club B", conductAcceptedAt=""))
seed("uhu-requests/rq1", uhu_request())
seed("uhu-requests/rqDecline", uhu_request())
seed("uhu-requests/rqDone", uhu_request(state="accepted"))
seed("uhu-requests/rq1/private/contact", {"helperContact": "a@b.ch", "channel": "email", "label": ""})
seed("uhu-ratings/rt1", uhu_rating())
seed("uhu-ratings/rt2", uhu_rating(tenants=["ub"], helperKey="ub.pUB", text="hilft im Club B"))
seed("uhu-reports/rp1", uhu_report())

def _ok(code, method=GET):
    return code in (200, 201) or (method == GET and code == 404)
def _uhu_get(path, token):
    return _ok(req(GET, path, token=token))
def _uhu_create(coll, doc_id, d, token):
    return _ok(req(POST, f"{coll}?documentId={doc_id}", token=token, data=body(d)), POST)
def _uhu_patch(path, fields, token):
    return _ok(req(PATCH, path, token=token, data=body(fields), mask=list(fields)), PATCH)
def _uhu_list(coll, filters, token, order_by=None):
    return field_query(coll, filters, token=token, order_by=order_by) == 200
LIST_1LS = [("tenants", "ARRAY_CONTAINS", "uhu"), ("level", "EQUAL", "1ls"), ("isPaused", "EQUAL", False), ("isArchived", "EQUAL", False)]

# R1 / R2: the feature gate (field absent = on) and the marker caller
def test_uhu_r1_reader_with_feature_on_reads_1ls():
    return (_uhu_get("uhu-helpers/pUA", UC) and _uhu_list("uhu-helpers", LIST_1LS, UC)
            and _uhu_get("uhu-helpers/pUA", UB) and _uhu_list("uhu-helpers", LIST_1LS, UB))
def test_uhu_r2_club_with_feature_off_denied():
    return (not _uhu_get("uhu-helpers/pUA", UN) and not _uhu_list("uhu-helpers", LIST_1LS, UN)
            and not _uhu_get("uhu-ratings/rt1", UN))
def test_uhu_marker_caller_refused():
    return (not _uhu_get("uhu-helpers/pUA", UM) and not _uhu_get("uhu-ratings/rt1", UM)
            and not _uhu_create("uhu-helpers", "pUM", uhu_helper(personKey="pUM"), UM))
# R3 / R5: own profile under its deterministic id
def test_uhu_r3_create_own_1ls_only():
    return (_uhu_create("uhu-helpers", "pUC", uhu_helper(), UC)
            and not _uhu_create("uhu-helpers", "pUN", uhu_helper(personKey="pUN"), UC)
            and not _uhu_create("uhu-helpers", "pUN", uhu_helper(personKey="pUN"), UN))   # club with UHU off
def test_uhu_r5_2ls_only_in_own_club():
    two = dict(level="2ls", personKey="pUB2", conductAcceptedAt="")
    return (_uhu_create("uhu-helpers", "ub.pUB2", uhu_helper(tenants=["ub"], homeTenant="ub", **two), UB2)
            and not _uhu_create("uhu-helpers", "ua.pUB2", uhu_helper(tenants=["ua"], **two), UB2)
            and not _uhu_create("uhu-helpers", "ua.pUB2b", uhu_helper(tenants=["ub"], **two), UB2))
def test_uhu_create_never_default_2ls_or_counters():
    return (not _uhu_create("uhu-helpers", "ua.pUA", uhu_helper(tenants=["ua"], level="2ls", personKey="pUA", isDefault2ls=True), UA)
            and not _uhu_create("uhu-helpers", "ua.pUA", uhu_helper(tenants=["ua"], level="2ls", personKey="pUA", thanksCount=3), UA))
# R4: counters are function-only
def test_uhu_r4_counters_function_only():
    return (not _uhu_patch("uhu-helpers/pUA", {"thanksCount": 5}, UA)
            and not _uhu_patch("uhu-helpers/pUA", {"ratingCount": 1, "ratingSum": 5}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"intro": "Ich helfe gern."}, UA))
# final review item 2: a 1LS profile names the club only with showClub
def test_uhu_1ls_club_only_with_show_club():
    return (not _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ua", "homeTenantName": "Club A"}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ua", "homeTenantName": "Club A", "showClub": True}, UA)
            and not _uhu_patch("uhu-helpers/pUA", {"showClub": False}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"showClub": False, "homeTenant": "", "homeTenantName": ""}, UA))
def test_uhu_1ls_create_with_club_needs_show_club():
    seed_free = req(DELETE, "uhu-helpers/pUC", token=OWNER)   # the R3 case created it
    return (seed_free in (200, 204)
            and not _uhu_create("uhu-helpers", "pUC", uhu_helper(homeTenant="ua", homeTenantName="Club A"), UC)
            and _uhu_create("uhu-helpers", "pUC", uhu_helper(homeTenant="ua", homeTenantName="Club A", showClub=True), UC))
# final review item 12: with showClub the club is one of the caller's, and its name is that club's default org name
def test_uhu_1ls_show_club_cannot_claim_a_foreign_club():
    return (not _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ub", "homeTenantName": "Club B", "showClub": True}, UA)
            and not _uhu_patch("uhu-helpers/pUA", {"homeTenant": "uhu", "homeTenantName": "Club A", "showClub": True}, UA)
            and not _uhu_patch("uhu-helpers/pUA", {"homeTenant": "", "homeTenantName": "", "showClub": True}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ua", "homeTenantName": "Club A", "showClub": True}, UA))
def test_uhu_1ls_show_club_name_cannot_be_forged():
    return (not _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ua", "homeTenantName": "Der beste Verein", "showClub": True}, UA)
            and not _uhu_patch("uhu-helpers/pUA", {"homeTenantName": "Der beste Verein"}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"homeTenant": "ua", "homeTenantName": "Club A", "showClub": True}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"isPaused": True}, UA)
            and _uhu_patch("uhu-helpers/pUA", {"isPaused": False}, UA))
def test_uhu_1ls_create_with_foreign_club_denied():
    seed_free = req(DELETE, "uhu-helpers/pUC", token=OWNER)
    return (seed_free in (200, 204)
            and not _uhu_create("uhu-helpers", "pUC", uhu_helper(homeTenant="ub", homeTenantName="Club B", showClub=True), UC)
            and not _uhu_create("uhu-helpers", "pUC", uhu_helper(homeTenant="ua", homeTenantName="Club B", showClub=True), UC)
            and _uhu_create("uhu-helpers", "pUC", uhu_helper(homeTenant="ua", homeTenantName="Club A", showClub=True), UC))
# R6 / R7: requests are written by callables and read by the two parties
def test_uhu_r6_client_never_creates_a_request():
    return not _uhu_create("uhu-requests", "rqNew", uhu_request(), UB)
def test_uhu_r7_foreign_request_unreadable():
    return (not _uhu_get("uhu-requests/rq1", UC)
            and not _uhu_list("uhu-requests", [("requesterPersonKey", "EQUAL", "pUB")], UC)
            and _uhu_get("uhu-requests/rq1", UB) and _uhu_get("uhu-requests/rq1", UA)
            and _uhu_list("uhu-requests", [("requesterPersonKey", "EQUAL", "pUB")], UB)
            and _uhu_list("uhu-requests", [("helperPersonKey", "EQUAL", "pUA")], UA))
# R8 and final review item 11: the client transitions, with StoreDateTime stamps
def test_uhu_r8_no_client_accept():
    return not _uhu_patch("uhu-requests/rq1", {"state": "accepted"}, UA)
def test_uhu_stamps_are_store_date_times():
    return (not _uhu_patch("uhu-requests/rqDecline", {"state": "declined", "answeredAt": "gestern"}, UA)
            and not _uhu_patch("uhu-requests/rqDone", {"state": "done", "doneAt": 20261201}, UB)
            and not _uhu_patch("uhu-requests/rqDone", {"state": "done", "doneAt": "2026120112"}, UB)
            and _uhu_patch("uhu-requests/rqDone", {"state": "done", "doneAt": "20261201130000"}, UB)
            and _uhu_patch("uhu-requests/rqDecline", {"state": "declined", "answeredAt": "20261201130000"}, UA))
# R9: the marker on any other collection
def test_uhu_r9_marker_refused_elsewhere():
    task = {"isArchived": False, "shareKey": "", "name": "N", "author": {"key": "pE", "name1": "E"}, "state": "planned", "completionDate": ""}
    return (not _uhu_create("tasks", "uhuMarkerTask", {**task, "tenants": ["t1", "uhu"]}, E)
            and not _uhu_create("kiosk-status", "uidUA", {"uid": "uidUA", "tenants": ["ua", "uhu"]}, UA)
            and _uhu_create("kiosk-status", "uidUC", {"uid": "uidUC", "tenants": ["ua"]}, UC))
# R10: the contact sub-document
def test_uhu_r10_contact_two_parties_only():
    return (_uhu_get("uhu-requests/rq1/private/contact", UB) and _uhu_get("uhu-requests/rq1/private/contact", UA)
            and not _uhu_get("uhu-requests/rq1/private/contact", UC))
# R11: ratings are written by the nightly job only
def test_uhu_r11_client_never_writes_ratings():
    return (not _uhu_create("uhu-ratings", "rtNew", uhu_rating(), UB)
            and not _uhu_patch("uhu-ratings/rt1", {"stars": 1}, UA)
            and not _uhu_create("uhu-ratings", "rtNew2", uhu_rating(), OP))
# final review item 1: a 2LS rating stays inside its club
def test_uhu_2ls_rating_stays_in_its_club():
    list_2ls = [("tenants", "ARRAY_CONTAINS", "ub"), ("helperKey", "EQUAL", "ub.pUB"), ("isArchived", "EQUAL", False)]
    list_1ls = [("tenants", "ARRAY_CONTAINS", "uhu"), ("helperKey", "EQUAL", "pUA"), ("isArchived", "EQUAL", False)]
    return (_uhu_get("uhu-ratings/rt2", UB2) and _uhu_list("uhu-ratings", list_2ls, UB2)
            and not _uhu_get("uhu-ratings/rt2", UA) and not _uhu_list("uhu-ratings", list_2ls, UA)
            and _uhu_get("uhu-ratings/rt1", UA) and _uhu_list("uhu-ratings", list_1ls, UB))
def test_uhu_2ls_profile_stays_in_its_club():
    return _uhu_get("uhu-helpers/ub.pUB", UB2) and not _uhu_get("uhu-helpers/ub.pUB", UA)
# R12 and reports: create as oneself in the marker scope, read by the operator only
def test_uhu_r12_reports_operator_only():
    open_list = [("state", "EQUAL", "open")]
    return (not _uhu_list("uhu-reports", open_list, UA) and not _uhu_get("uhu-reports/rp1", UA)
            and not _uhu_list("uhu-reports", open_list, D)          # a tenant admin is not the operator
            and _uhu_list("uhu-reports", open_list, OP) and _uhu_get("uhu-reports/rp1", OP))
def test_uhu_report_shape():
    return (_uhu_create("uhu-reports", "rpA", uhu_report(), UA)
            and not _uhu_create("uhu-reports", "rpB", uhu_report(reporterPersonKey="pUC"), UA)
            and not _uhu_create("uhu-reports", "rpC", uhu_report(tenants=["ua"]), UA)
            and not _uhu_create("uhu-reports", "rpD", uhu_report(state="resolved"), UA)
            and not _uhu_patch("uhu-reports/rp1", {"state": "resolved"}, UA))
# final review item 5: the operator reads every reported target, also without UHU in bka
def test_uhu_operator_reads_reported_targets():
    return (_uhu_get("uhu-helpers/pUA", OP) and _uhu_get("uhu-helpers/ub.pUB", OP)
            and _uhu_get("uhu-requests/rq1", OP) and _uhu_get("uhu-ratings/rt1", OP) and _uhu_get("uhu-ratings/rt2", OP))
# spec §19: payment and thanks fields are function-only, also next to an allowed transition
seed("uhu-requests/rqPay", uhu_request(state="accepted"))
def test_uhu_payment_fields_function_only():
    stamp = "20261201130000"
    return (not _uhu_patch("uhu-requests/rqPay", {"amountDue": 10}, UB)
            and not _uhu_patch("uhu-requests/rqPay", {"hours": 2}, UA)
            and not _uhu_patch("uhu-requests/rqPay", {"paymentKey": "pay1"}, UB)
            and not _uhu_patch("uhu-requests/rqPay", {"thankedAt": stamp}, UB)
            and not _uhu_patch("uhu-requests/rqPay", {"state": "done", "doneAt": stamp, "amountDue": 5}, UB)
            and not _uhu_patch("uhu-requests/rqPay", {"state": "done", "doneAt": stamp, "matrixRoomId": "!x:y"}, UA))
# spec §7: each client transition belongs to one party; a third person makes none
seed("uhu-requests/rqParty", uhu_request())
seed("uhu-requests/rqPartyAcc", uhu_request(state="accepted"))
def test_uhu_transitions_by_the_right_party_only():
    stamp = "20261201130000"
    return (not _uhu_patch("uhu-requests/rqParty", {"state": "declined", "answeredAt": stamp}, UB)   # requester declines
            and not _uhu_patch("uhu-requests/rqParty", {"state": "cancelled"}, UA)                   # helper cancels
            and not _uhu_patch("uhu-requests/rqParty", {"state": "cancelled"}, UC)                   # third person
            and not _uhu_patch("uhu-requests/rqParty", {"state": "done", "doneAt": stamp}, UB)        # skips accepted
            and not _uhu_patch("uhu-requests/rqPartyAcc", {"state": "done", "doneAt": stamp}, UC)
            and not _uhu_patch("uhu-requests/rqPartyAcc", {"state": "requested"}, UA)                 # no way back
            and _uhu_patch("uhu-requests/rqParty", {"state": "cancelled"}, UB)
            and _uhu_patch("uhu-requests/rqPartyAcc", {"state": "done", "doneAt": stamp}, UA))
# a party cannot re-point a request at other people or move it into a club
seed("uhu-requests/rqRewrite", uhu_request())
def test_uhu_party_cannot_rewrite_request():
    return (not _uhu_patch("uhu-requests/rqRewrite", {"helperPersonKey": "pUC", "helperKey": "pUC"}, UB)
            and not _uhu_patch("uhu-requests/rqRewrite", {"requesterPersonKey": "pUC"}, UA)
            and not _uhu_patch("uhu-requests/rqRewrite", {"tenants": ["ua"]}, UA)
            and not _uhu_patch("uhu-requests/rqRewrite", {"level": "2ls"}, UB))
# spec §6.6: the 2LS helper search lists only the caller's own club
def test_uhu_2ls_helper_list_own_club_only():
    list_ub = [("tenants", "ARRAY_CONTAINS", "ub"), ("level", "EQUAL", "2ls"), ("isPaused", "EQUAL", False), ("isArchived", "EQUAL", False)]
    return _uhu_list("uhu-helpers", list_ub, UB2) and not _uhu_list("uhu-helpers", list_ub, UA)
# reports: a club with UHU off and a marker caller cannot report
def test_uhu_report_needs_uhu_caller():
    return (not _uhu_create("uhu-reports", "rpUN", uhu_report(reporterPersonKey="pUN"), UN)
            and not _uhu_create("uhu-reports", "rpUM", uhu_report(reporterPersonKey="pUM"), UM))
# spec §18 phase C: payouts, payments and purchases have no client rules yet (default deny), so paid content
# cannot be read without a purchase while that phase is unbuilt
for _c in ("uhu-payouts", "uhu-payments", "uhu-purchases"):
    seed(f"{_c}/x1", {"tenants": ["uhu"], "isArchived": False})
def test_uhu_phase_bc_collections_closed():
    return all(not _uhu_get(f"{c}/x1", t) and not _uhu_create(c, "x2", {"tenants": ["uhu"], "isArchived": False}, t)
               for c in ("uhu-payouts", "uhu-payments", "uhu-purchases") for t in (UA, UB, OP))
# ---- phase B: the help library (spec 1.188 §6.4, §10; matrix rows L1–L8) ----
# Authors: pUA (1LS helper), pLA (1LS profile archived by moderation), pLN (no profile), pUB (2LS profile only),
# pLO (1LS profile, club un with UHU off). Stamps are StoreDateTimes (zurichStoreDateTime, 14 digits).
seed("users/uidLA", {"tenants": ["ua"], "roles": {}, "firstName": "LA", "personKey": "pLA"})
seed("users/uidLN", {"tenants": ["ua"], "roles": {}, "firstName": "LN", "personKey": "pLN"})
seed("users/uidLO", {"tenants": ["un"], "roles": {}, "firstName": "LO", "personKey": "pLO"})
seed("uhu-helpers/pLA", uhu_helper(personKey="pLA", displayName="L A.", isArchived=True))
seed("uhu-helpers/pLO", uhu_helper(personKey="pLO", displayName="L O."))
LA, LN, LO = (jwt(u) for u in ("uidLA", "uidLN", "uidLO"))
# a stamp of "now" (UTC; never past the request.time + 1 day bound of the rules)
import datetime as _dt
LIB_STAMP = _dt.datetime.now(_dt.timezone.utc).strftime("%Y%m%d%H%M%S")
LIB_FUTURE = "99991231235959"
def uhu_entry(**extra):
    d = {"tenants": ["uhu"], "isArchived": False, "index": "", "tags": "", "kind": "guide", "title": "Serien im Kalender",
         "summary": "So legst du eine Serie an.", "body": "<p>Text</p>", "videoUrl": "", "videoDocumentKey": "",
         "topicKeys": ["cms"], "language": "de", "kringVersion": "7.65", "authorPersonKey": "pUA", "authorName": "U A.",
         "state": "draft", "price": 0, "allowKringReuse": False, "thanksCount": 0, "ratingCount": 0, "ratingSum": 0,
         "createdAt": "20261201120000", "publishedAt": "", "updatedAt": "20261201120000"}
    d.update(extra)
    return d
seed("uhu-library/eDraft", uhu_entry())
seed("uhu-library/ePub", uhu_entry(state="published", publishedAt="20261201120000"))
seed("uhu-library/ePub2", uhu_entry(state="published", publishedAt="20261201120000"))
seed("uhu-library/eHidden", uhu_entry(state="hidden", publishedAt="20261201120000"))
seed("uhu-library/eArch", uhu_entry(state="published", publishedAt="20261201120000"))
seed("uhu-library/eLA", uhu_entry(authorPersonKey="pLA", authorName="L A."))
seed("uhu-library/eLO", uhu_entry(authorPersonKey="pLO", authorName="L O."))
seed("uhu-library/eDraft2", uhu_entry())
seed("uhu-library/eArchPub", uhu_entry(state="published", publishedAt="20261201120000", isArchived=True))
seed("uhu-library/eHidden2", uhu_entry(state="hidden", publishedAt="20261201120000"))
seed("uhu-library/eLAPub", uhu_entry(authorPersonKey="pLA", authorName="L A.", state="published", publishedAt="20261201120000"))
seed("uhu-library/eLAArc", uhu_entry(authorPersonKey="pLA", authorName="L A."))
seed("uhu-library/eLOPub", uhu_entry(authorPersonKey="pLO", authorName="L O.", state="published", publishedAt="20261201120000"))
seed("users/uidLD", {"tenants": ["ua"], "roles": {}, "firstName": "LD", "personKey": "pLD"})
seed("uhu-helpers/pLD", uhu_helper(personKey="pLD", displayName="L D."))
LD = jwt("uidLD")
# the two queries of UhuLibraryService: listPublished() and listMine(personKey)
LIB_PUBLISHED = [("tenants", "ARRAY_CONTAINS", "uhu"), ("state", "EQUAL", "published"), ("isArchived", "EQUAL", False)]
def lib_mine(pk):
    return [("tenants", "ARRAY_CONTAINS", "uhu"), ("authorPersonKey", "EQUAL", pk)]

# L1: an author with a 1LS profile creates a draft, publishes it, or creates it published
# (1.188 Q4: an author submits for review; only reviewUhuEntry publishes — see test_uhu_m2_*)
def test_uhu_library_author_creates_and_publishes():
    return (_uhu_create("uhu-library", "eNew1", uhu_entry(), UA)
            and _uhu_patch("uhu-library/eNew1", {"state": "review", "updatedAt": LIB_STAMP}, UA)
            and _uhu_create("uhu-library", "eNew2", uhu_entry(state="review", allowKringReuse=True), UA)
            and _uhu_patch("uhu-library/eNew2", {"state": "draft", "updatedAt": LIB_STAMP}, UA)      # withdraw
            and not _uhu_create("uhu-library", "eNew3", uhu_entry(authorPersonKey="pUC"), UA))     # as somebody else
# L2: a draft is readable by its author (and the operator) only, also through a list query
def test_uhu_library_draft_private():
    return (not _uhu_get("uhu-library/eDraft", UC) and not _uhu_get("uhu-library/eDraft", UB)
            and not _uhu_list("uhu-library", lib_mine("pUA"), UC)
            and not _uhu_list("uhu-library", [("tenants", "ARRAY_CONTAINS", "uhu"), ("isArchived", "EQUAL", False)], UC)
            and _uhu_list("uhu-library", LIB_PUBLISHED, UC, order_by="publishedAt")
            and _uhu_get("uhu-library/ePub", UC) and _uhu_get("uhu-library/ePub", UB)
            and _uhu_get("uhu-library/eDraft", UA) and _uhu_list("uhu-library", lib_mine("pUA"), UA, order_by="updatedAt")
            and _uhu_get("uhu-library/eDraft", OP) and not _uhu_get("uhu-library/ePub", UM))
# L3: publishing needs a 1LS profile — a 2LS-only helper and a member without a profile cannot write
def test_uhu_library_needs_1ls_profile():
    return (not _uhu_create("uhu-library", "eUB", uhu_entry(authorPersonKey="pUB"), UB)
            and not _uhu_create("uhu-library", "eLN", uhu_entry(authorPersonKey="pLN"), LN)
            and not _uhu_create("uhu-library", "eLN2", uhu_entry(authorPersonKey="pLN", state="published",
                                                                 publishedAt=LIB_STAMP), LN))
# L4: an author whose 1LS profile was archived (hidden by moderation) can neither publish nor edit
def test_uhu_library_archived_helper_cannot_publish():
    return (not _uhu_create("uhu-library", "eLA2", uhu_entry(authorPersonKey="pLA"), LA)
            and not _uhu_patch("uhu-library/eLA", {"state": "published", "publishedAt": LIB_STAMP}, LA)
            and not _uhu_patch("uhu-library/eLA", {"title": "Neuer Titel"}, LA))
# L5: counters, author and createdAt are function-only / fixed
def test_uhu_library_counters_function_only():
    return (not _uhu_patch("uhu-library/ePub", {"thanksCount": 5}, UA)
            and not _uhu_patch("uhu-library/ePub", {"ratingCount": 1, "ratingSum": 5}, UA)
            and not _uhu_patch("uhu-library/ePub", {"authorPersonKey": "pUC"}, UA)
            and not _uhu_patch("uhu-library/ePub", {"createdAt": "20200101000000"}, UA)
            and not _uhu_create("uhu-library", "eCnt", uhu_entry(thanksCount=3), UA)
            and not _uhu_patch("uhu-library/ePub", {"title": "Fremd"}, UC)                         # not the author
            and _uhu_patch("uhu-library/ePub", {"title": "Serien im Kalender anlegen", "state": "review", "updatedAt": LIB_STAMP}, UA))
# L6: moderation's 'hidden' is set by functions only and stays
def test_uhu_library_hidden_stays_hidden():
    return (not _uhu_patch("uhu-library/eHidden", {"state": "published"}, UA)
            and not _uhu_patch("uhu-library/eHidden", {"state": "draft"}, UA)
            and not _uhu_patch("uhu-library/eHidden", {"title": "Neu"}, UA)
            and not _uhu_patch("uhu-library/ePub2", {"state": "hidden"}, UA)
            and not _uhu_create("uhu-library", "eHid", uhu_entry(state="hidden"), UA))
# L7: free only (phase B) — any price is refused
def test_uhu_library_free_only():
    return (not _uhu_create("uhu-library", "ePrice", uhu_entry(price=500), UA)
            and not _uhu_patch("uhu-library/ePub", {"price": 500}, UA))
# L8: a club with UHU off (or a marker caller) neither reads nor writes, even with a 1LS profile
def test_uhu_library_club_off_denied():
    return (not _uhu_get("uhu-library/ePub", LO) and not _uhu_get("uhu-library/ePub", UN)
            and not _uhu_list("uhu-library", LIB_PUBLISHED, LO)
            and not _uhu_create("uhu-library", "eLO2", uhu_entry(authorPersonKey="pLO"), LO)
            and not _uhu_patch("uhu-library/eLO", {"title": "Neu"}, LO)
            and not _uhu_create("uhu-library", "eUM", uhu_entry(authorPersonKey="pUM"), UM))
# L8b: in a club with UHU off the author still reads and lists own entries (to withdraw or archive them), nothing else
def test_uhu_library_club_off_reads_own():
    return (_uhu_get("uhu-library/eLO", LO) and _uhu_list("uhu-library", lib_mine("pLO"), LO)
            and not _uhu_get("uhu-library/eLA", LO) and not _uhu_get("uhu-library/eLO", UN)
            and not _uhu_list("uhu-library", lib_mine("pLA"), LO)
            and not _uhu_get("uhu-library/eLO", UM))
# the author archives instead of deleting; un-archiving and deleting are refused
def test_uhu_library_archive_not_delete():
    return (not req(DELETE, "uhu-library/eArch", token=UA) in (200, 204)
            and _uhu_patch("uhu-library/eArch", {"isArchived": True, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eArch", {"isArchived": False}, UA)
            and not _uhu_create("uhu-library", "eArc", uhu_entry(isArchived=True), UA))
# fix round 1 — a moderation-archived helper cannot delete the profile (and re-create a fresh one to publish again)
def test_uhu_library_archived_helper_cannot_delete_profile():
    return (not req(DELETE, "uhu-helpers/pLA", token=LA) in (200, 204)
            and req(DELETE, "uhu-helpers/pLD", token=LD) in (200, 204))       # a non-archived helper still can
# publishedAt cannot pin an entry atop listPublished: bounded by request.time + 1 day, then fixed
def test_uhu_library_published_at_not_gameable():
    return (not _uhu_create("uhu-library", "eFut", uhu_entry(state="published", publishedAt=LIB_FUTURE), UA)
            and not _uhu_patch("uhu-library/eDraft2", {"state": "published", "publishedAt": LIB_FUTURE, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/ePub", {"publishedAt": LIB_STAMP, "updatedAt": LIB_STAMP}, UA)   # bump
            and not _uhu_patch("uhu-library/eDraft2", {"state": "published", "publishedAt": LIB_STAMP, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eDraft2", {"state": "review", "publishedAt": LIB_STAMP, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eDraft2", {"publishedAt": "20261201120000"}, UA))
# authorName is the author's 1LS profile displayName (no impersonation on the shared list)
def test_uhu_library_author_name_from_profile():
    return (not _uhu_create("uhu-library", "eName", uhu_entry(authorName="Kring Team"), UA)
            and not _uhu_patch("uhu-library/ePub", {"authorName": "Kring Team"}, UA))
# an archived entry is the author's (and the operator's) only, and stays archived
def test_uhu_library_archived_entry_private():
    return (not _uhu_get("uhu-library/eArchPub", UC) and _uhu_get("uhu-library/eArchPub", UA)
            and _uhu_get("uhu-library/eArchPub", OP)
            and not _uhu_patch("uhu-library/eArchPub", {"isArchived": False, "updatedAt": LIB_STAMP}, UA))
# withdraw (revDSG) is always open to the author: archived profile, UHU off, hidden entry — never to published
def test_uhu_library_withdraw_always_allowed():
    return (_uhu_patch("uhu-library/eLAPub", {"state": "draft", "updatedAt": LIB_STAMP}, LA)
            and _uhu_patch("uhu-library/eLAArc", {"isArchived": True, "updatedAt": LIB_STAMP}, LA)
            and _uhu_patch("uhu-library/eLOPub", {"isArchived": True, "state": "draft", "updatedAt": LIB_STAMP}, LO)
            and _uhu_patch("uhu-library/eHidden2", {"isArchived": True, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eHidden2", {"state": "draft", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eLAPub", {"state": "published", "updatedAt": LIB_STAMP}, LA)
            and not _uhu_patch("uhu-library/eLOPub", {"isArchived": False, "updatedAt": LIB_STAMP}, LO)
            and not _uhu_patch("uhu-library/eLAPub", {"state": "draft", "title": "Neu", "updatedAt": LIB_STAMP}, LA)
            and not _uhu_patch("uhu-library/ePub2", {"isArchived": True, "updatedAt": LIB_STAMP}, UC))   # not the author
# sizes, types and the field list
def test_uhu_library_sizes_and_fields():
    return (not _uhu_create("uhu-library", "eBig", uhu_entry(body="x" * 20001), UA)
            and not _uhu_create("uhu-library", "eTit", uhu_entry(title="x" * 81), UA)
            and not _uhu_create("uhu-library", "eSum", uhu_entry(summary="x" * 301), UA)
            and not _uhu_create("uhu-library", "eVid", uhu_entry(videoUrl="x" * 501), UA)
            and not _uhu_create("uhu-library", "eTyp", uhu_entry(title=5), UA)
            and not _uhu_create("uhu-library", "eExtra", uhu_entry(isFeatured=True), UA)
            and not _uhu_patch("uhu-library/ePub", {"body": "x" * 20001}, UA)
            and _uhu_create("uhu-library", "eMax", uhu_entry(body="x" * 20000, title="x" * 80, summary="x" * 300), UA))
# shape: tenants exactly ['uhu'], StoreDateTime stamps, publishedAt set once published, allowKringReuse a bool
def test_uhu_library_shape():
    return (not _uhu_create("uhu-library", "eS1", uhu_entry(tenants=["uhu", "ua"]), UA)
            and not _uhu_create("uhu-library", "eS2", uhu_entry(tenants=["ua"]), UA)
            and not _uhu_create("uhu-library", "eS3", uhu_entry(createdAt="gestern"), UA)
            and not _uhu_create("uhu-library", "eS4", uhu_entry(updatedAt="2026120412"), UA)
            and not _uhu_create("uhu-library", "eS5", uhu_entry(state="published"), UA)          # publishedAt ''
            and not _uhu_create("uhu-library", "eS6", uhu_entry(allowKringReuse="ja"), UA)
            and not _uhu_patch("uhu-library/ePub", {"updatedAt": 20261204}, UA)
            and not _uhu_patch("uhu-library/ePub", {"tenants": ["uhu", "ua"]}, UA))
# functions-only collections
def test_uhu_functions_only_collections():
    return (not _uhu_get("uhu-rating-queue/x", UA) and not _uhu_create("uhu-rating-queue", "x", {"helperKey": "pUA"}, UA)
            and not _uhu_get("uhu-rated/x", UA) and not _uhu_create("uhu-rated", "x", {}, UA))

# ---- 1.188 owner decisions Q2, Q4–Q7 (matrix rows M1–M6) ----
# uidUMod: a UHU moderator who is not the operator (roles.uhuModerator in a club). uidUB3 / uidUBMod: members of
# ub, whose admin is uidUB. Only the operator's callables write roles.uhuModerator and the partner mark.
seed("users/uidUMod", {"tenants": ["ua"], "roles": {"uhuModerator": True}, "firstName": "UMod", "personKey": "pUMod"})
seed("users/uidUB3", {"tenants": ["ub"], "roles": {}, "firstName": "UB3", "personKey": "pUB3"})
seed("users/uidUBMod", {"tenants": ["ub"], "roles": {"uhuModerator": True}, "firstName": "UBMod", "personKey": "pUBMod"})
UMOD, UB3 = jwt("uidUMod"), jwt("uidUB3")
def _roles(path, roles, token):
    return _ok(req(PATCH, path, token=token, data=body({"roles": roles}), mask=["roles"]), PATCH)
seed("uhu-library/eMPub", uhu_entry(state="published", publishedAt="20261201120000"))
seed("uhu-library/eMRev", uhu_entry(state="review"))
seed("uhu-library/eMRev2", uhu_entry(state="review"))
seed("uhu-library/eMNote", uhu_entry(reviewNote="Bitte ergänze ein Beispiel."))
seed("uhu-helpers/pUMod", uhu_helper(personKey="pUMod", displayName="U Mod."))
seed("uhu-helpers/pUMP", uhu_helper(personKey="pUMP", displayName="U MP.", partnerKey="prt1", partnerName="Partner AG"))
seed("users/uidUMP", {"tenants": ["ua"], "roles": {}, "firstName": "UMP", "personKey": "pUMP"})
UMP = jwt("uidUMP")
LIB_REVIEW = [("tenants", "ARRAY_CONTAINS", "uhu"), ("state", "EQUAL", "review")]

# M1 (Review Focus 1): no client adds, changes or removes roles.uhuModerator — not the user, not a tenant admin,
# not on create; edits of the unlocked roles by a tenant admin stay allowed (also next to a stored uhuModerator).
# `privileged` is a locked role too since spec 1.228: the callable op setUserRoles writes it.
def test_uhu_m1_moderator_role_function_only():
    return (not _roles("users/uidUB3", {"uhuModerator": True}, UB)                          # tenant admin grants
            and not _roles("users/uidUB3", {"uhuModerator": False}, UB)                     # adds the key
            and not _roles("users/uidUBMod", {}, UB)                                       # tenant admin revokes
            and not _roles("users/uidUBMod", {"uhuModerator": False}, UB)
            and not _roles("users/uidUB3", {"uhuModerator": True}, UB3)                     # self-grant
            and not _roles("users/uidUMod", {"uhuModerator": False}, UMOD)                  # self-revoke
            and not _roles("users/uidUB3", {"uhuModerator": True}, OP)                      # operator, from the client
            and not _ok(req(POST, "users?documentId=uidUBNew", token=UB,
                            data=body({"tenants": ["ub"], "roles": {"uhuModerator": True}, "firstName": "N"})), POST)
            and _ok(req(POST, "users?documentId=uidUBNew2", token=UB,
                        data=body({"tenants": ["ub"], "roles": {"contentAdmin": True}, "firstName": "N"})), POST)  # control
            and not _roles("users/uidUB3", {"privileged": True}, UB)                        # locked since 1.228
            and _roles("users/uidUB3", {"contentAdmin": True}, UB)                          # unlocked roles: still fine
            and _roles("users/uidUBMod", {"uhuModerator": True, "contentAdmin": True}, UB)) # keeps the stored flag
# M2 (Review Focus 2): an author never publishes — not on create, not review → published, not draft → published
def test_uhu_m2_author_never_publishes():
    return (not _uhu_create("uhu-library", "eM2a", uhu_entry(state="published", publishedAt=LIB_STAMP), UA)
            and not _uhu_create("uhu-library", "eM2b", uhu_entry(state="review", publishedAt=LIB_STAMP), UA)
            and not _uhu_patch("uhu-library/eMRev", {"state": "published", "publishedAt": LIB_STAMP, "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eMRev", {"state": "published", "updatedAt": LIB_STAMP}, UA)
            and _uhu_create("uhu-library", "eM2c", uhu_entry(state="review"), UA))
# M3 (Review Focus 3): a content edit of a published entry goes back to review; saving it published is denied
def test_uhu_m3_published_edit_returns_to_review():
    return (not _uhu_patch("uhu-library/eMPub", {"title": "Neuer Titel", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eMPub", {"title": "Neuer Titel", "state": "published", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eMPub", {"title": "Neuer Titel", "state": "draft", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eMPub", {"title": "Neuer Titel", "state": "review", "publishedAt": "", "updatedAt": LIB_STAMP}, UA)
            and _uhu_patch("uhu-library/eMPub", {"title": "Neuer Titel", "state": "review", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_get("uhu-library/eMPub", UC))                                   # left the lists
# M4: reviewNote and publishedAt are the moderator's; the author withdraws (review → draft) any time
def test_uhu_m4_review_note_and_withdraw():
    return (not _uhu_create("uhu-library", "eM4a", uhu_entry(reviewNote="selbst gelobt"), UA)
            and _uhu_create("uhu-library", "eM4b", uhu_entry(reviewNote=""), UA)
            and not _uhu_patch("uhu-library/eMNote", {"reviewNote": "", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eMNote", {"reviewNote": "", "state": "review", "updatedAt": LIB_STAMP}, UA)
            and _uhu_patch("uhu-library/eMNote", {"body": "<p>Mit Beispiel</p>", "state": "review", "updatedAt": LIB_STAMP}, UA)
            and _uhu_patch("uhu-library/eMRev2", {"state": "draft", "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eLAArc", {"state": "review", "updatedAt": LIB_STAMP}, LA))   # archived profile
# M5 (Review Focus 4, rules part): a moderator who is not the operator reads hidden and in-review entries, the
# review queue, the reports and every reported target; a tenant admin or a plain user does not
def test_uhu_m5_moderator_reads():
    return (_uhu_get("uhu-library/eHidden", UMOD) and _uhu_get("uhu-library/eMRev2", UMOD)
            and _uhu_list("uhu-library", LIB_REVIEW, UMOD)
            and _uhu_list("uhu-reports", [("state", "EQUAL", "open")], UMOD) and _uhu_get("uhu-reports/rp1", UMOD)
            and _uhu_get("uhu-helpers/ub.pUB", UMOD) and _uhu_get("uhu-requests/rq1", UMOD)
            and _uhu_get("uhu-ratings/rt2", UMOD)
            and not _uhu_get("uhu-library/eHidden", UB) and not _uhu_get("uhu-library/eHidden", UC)
            and not _uhu_list("uhu-library", LIB_REVIEW, UB) and not _uhu_list("uhu-library", LIB_REVIEW, UC)
            and not _uhu_get("uhu-reports/rp1", UB) and not _uhu_get("uhu-requests/rq1", UB3)
            and _uhu_get("uhu-library/eHidden", OP) and _uhu_list("uhu-library", LIB_REVIEW, OP))
# M6: the partner mark is the operator's — pinned to '' on create, unchanged on update
def test_uhu_m6_partner_mark_function_only():
    return (not _uhu_create("uhu-helpers", "pUB3", uhu_helper(personKey="pUB3", partnerKey="prt1"), UB3)
            and not _uhu_create("uhu-helpers", "pUB3", uhu_helper(personKey="pUB3", partnerName="Partner AG"), UB3)
            and _uhu_create("uhu-helpers", "pUB3", uhu_helper(personKey="pUB3", partnerKey="", partnerName=""), UB3)
            and not _uhu_patch("uhu-helpers/pUB3", {"partnerKey": "prt1"}, UB3)
            and not _uhu_patch("uhu-helpers/pUB3", {"partnerName": "Partner AG"}, UB3)
            and not _uhu_patch("uhu-helpers/pUMP", {"partnerKey": ""}, UMP)
            and not _uhu_patch("uhu-helpers/pUMP", {"partnerName": "Andere AG"}, UMP)
            and _uhu_patch("uhu-helpers/pUMP", {"intro": "Ich helfe gern.", "partnerKey": "prt1", "partnerName": "Partner AG"}, UMP)
            and _uhu_patch("uhu-helpers/pUA", {"intro": "Ich helfe gern, ohne Partner."}, UA))    # legacy doc without the fields

# ---- 1.188 B4/B5: uploaded library videos and followed topics (matrix rows V1–V2, F1–F4) ----
# V1: videoDocumentKey is '' or exactly uhu/library/<the entry's own id>/<uuid>.(mp4|mov|webm) — never another
# entry's folder, a '..' segment, another prefix, another extension or a name without the uuid.
VID_UUID = "0f8fad5b-d9cb-469f-a165-70867728950e"
seed("uhu-library/eVDraft", uhu_entry(kind="video"))
def test_uhu_library_video_path_bound_to_entry():
    v = lambda path: uhu_entry(kind="video", videoDocumentKey=path)
    return (_uhu_create("uhu-library", "eV1", v(f"uhu/library/eV1/{VID_UUID}.mp4"), UA)
            and _uhu_create("uhu-library", "eV2", v(f"uhu/library/eV2/{VID_UUID}.webm"), UA)
            and _uhu_create("uhu-library", "eV3", v(""), UA)
            and not _uhu_create("uhu-library", "eV4", v(f"uhu/library/eOther/{VID_UUID}.mp4"), UA)
            and not _uhu_create("uhu-library", "eV5", v(f"uhu/library/../{VID_UUID}.mp4"), UA)
            and not _uhu_create("uhu-library", "eV6", v(f"uhu/library/eV6/../ePub/{VID_UUID}.mp4"), UA)
            and not _uhu_create("uhu-library", "eV7", v("tenant/ua/finance/x.pdf"), UA)
            and not _uhu_create("uhu-library", "eV8", v(f"uhu/library/eV8/{VID_UUID}.avi"), UA)
            and not _uhu_create("uhu-library", "eV9", v("uhu/library/eV9/video.mp4"), UA)
            and not _uhu_create("uhu-library", "eV10", v(f"uhu/library/eV10/{VID_UUID}.mp4.exe"), UA)
            and not _uhu_create("uhu-library", "eV11", v(f"/uhu/library/eV11/{VID_UUID}.mp4"), UA)
            and not _uhu_create("uhu-library", "eV12", v(5), UA)
            and _uhu_patch("uhu-library/eVDraft", {"videoDocumentKey": f"uhu/library/eVDraft/{VID_UUID}.mov",
                                                   "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eVDraft", {"videoDocumentKey": f"uhu/library/ePub/{VID_UUID}.mp4",
                                                       "updatedAt": LIB_STAMP}, UA)
            and not _uhu_patch("uhu-library/eVDraft", {"videoDocumentKey": f"uhu/library/../{VID_UUID}.mp4",
                                                       "updatedAt": LIB_STAMP}, UA)
            and _uhu_patch("uhu-library/eVDraft", {"videoDocumentKey": "", "updatedAt": LIB_STAMP}, UA))
# F1–F4: uhu-follows/<personKey> — own doc only; shape; a club with UHU off may still delete its own doc
def uhu_follow(**extra):
    d = {"tenants": ["uhu"], "topicKeys": ["cms", "calendar"], "updatedAt": "20261205120000"}
    d.update(extra)
    return d
seed("uhu-follows/pUB", uhu_follow())
seed("uhu-follows/pLO", uhu_follow())
def test_uhu_follows_own_only():
    return (_uhu_create("uhu-follows", "pUA", uhu_follow(), UA)
            and _ok(req(GET, "uhu-follows/pUA", token=UA))
            and _uhu_patch("uhu-follows/pUA", {"topicKeys": ["cms"], "updatedAt": LIB_STAMP}, UA)
            and not _uhu_get("uhu-follows/pUA", UC)
            and not _uhu_get("uhu-follows/pUA", UM)
            and not _uhu_get("uhu-follows/pUB", UA)
            and not _uhu_get("uhu-follows/pUB", UMOD) and not _uhu_get("uhu-follows/pUB", OP)   # F4
            and not _uhu_patch("uhu-follows/pUB", {"topicKeys": []}, UA)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(), UA)
            and req(DELETE, "uhu-follows/pUB", token=UA) not in (200, 204)
            and req(DELETE, "uhu-follows/pUA", token=UA) in (200, 204))
def test_uhu_follows_shape():
    return (not _uhu_create("uhu-follows", "pUC", uhu_follow(extra=True), UC)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(tenants=["ua"]), UC)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(tenants=["uhu", "ua"]), UC)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(topicKeys=[f"t{i}" for i in range(21)]), UC)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(topicKeys="cms"), UC)
            and not _uhu_create("uhu-follows", "pUC", uhu_follow(updatedAt="2026-12-05"), UC)
            and not _uhu_create("uhu-follows", "pUM", uhu_follow(), UM)                       # marker caller
            and _uhu_create("uhu-follows", "pUC", uhu_follow(topicKeys=[f"t{i}" for i in range(20)]), UC)
            and not _uhu_patch("uhu-follows/pUC", {"topicKeys": [f"t{i}" for i in range(21)]}, UC)
            and not _uhu_patch("uhu-follows/pUC", {"updatedAt": "gestern"}, UC))
def test_uhu_follows_club_off():
    return (not _uhu_create("uhu-follows", "pUN", uhu_follow(), UN)
            and not _uhu_patch("uhu-follows/pLO", {"topicKeys": ["cms"], "updatedAt": LIB_STAMP}, LO)
            and _ok(req(GET, "uhu-follows/pLO", token=LO))
            and req(DELETE, "uhu-follows/pLO", token=LO) in (200, 204))

uhu_tests = [v for k, v in list(globals().items()) if k.startswith("test_uhu_") and callable(v)]
for fn in uhu_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# ------------------------------------------- prospect CRM + prospect comments (spec 1.192) ---
# D = admin of t1, A = plain member of t1, B = admin of t2. Pool / claim / conversion fields stay
# Admin-SDK-only; an admin edits only CRM_EDITABLE_FIELDS and cannot set stage 'customer'.
def prospect_doc(**extra):
    d = {"tenants": ["t1"], "isArchived": False, "name": "Turnverein X", "status": "open", "source": "cold",
         "stage": "new", "claimedByPartnerKey": ""}
    d.update(extra)
    return d
seed("prospects/pCrm", prospect_doc())
seed("prospects/pSelf", prospect_doc(source="self-signup"))
seed("prospects/pConv", prospect_doc(status="converted", stage="customer", convertedTenantId="tX"))
seed("comments/cmProspect", {"tenants": ["t1"], "isArchived": False, "parentKey": "prospect.pCrm",
                             "authorKey": "pD", "text": "Anruf"})
seed("comments/cmNormal", {"tenants": ["t1"], "isArchived": False, "parentKey": "page.x",
                           "authorKey": "pA", "text": "hallo"})
def _pp(doc_id, fields, token):
    return _allowed(req(PATCH, f"prospects/{doc_id}", token=token, data=body(fields), mask=list(fields)))
def _pc(doc_id, d, token):
    return _allowed(req(POST, f"prospects?documentId={doc_id}", token=token, data=body(d)))
def _cget(doc_id, token):
    return _allowed(req(GET, f"comments/{doc_id}", token=token))
def _ccreate(doc_id, d, token):
    return _allowed(req(POST, f"comments?documentId={doc_id}", token=token, data=body(d)))

def test_prospect_admin_updates_crm_fields():
    return _pp("pCrm", {"stage": "demo", "nextStep": "Demo vereinbaren"}, D)
def test_prospect_admin_updates_source():
    return _pp("pCrm", {"source": "messe"}, D)
def test_prospect_admin_cannot_set_self_signup_source():
    return not _pp("pCrm", {"source": "self-signup"}, D)
def test_prospect_admin_cannot_change_self_signup_source():
    return not _pp("pSelf", {"source": "manual"}, D)
def test_prospect_admin_cannot_update_status():
    return not _pp("pCrm", {"status": "converted"}, D)
def test_prospect_admin_cannot_update_claim_fields():
    return (not _pp("pCrm", {"claimedByPartnerKey": "pr1"}, D)
            and not _pp("pCrm", {"convertedTenantId": "tX"}, D)
            and not _pp("pCrm", {"consentAt": "20261201"}, D))
def test_prospect_admin_update_stage_customer_allowed():
    # spec 1.209 §4.2: «Kunde» may be set by hand on update; create still refuses it (see the create test below)
    return _pp("pCrm", {"stage": "customer"}, D)
def test_prospect_admin_updates_converted_prospect_note():
    return _pp("pConv", {"nextStep": "Onboarding-Call"}, D)
def test_prospect_member_cannot_update():
    return not _pp("pCrm", {"nextStep": "x"}, A)
def test_prospect_foreign_admin_cannot_update():
    return not _pp("pCrm", {"nextStep": "x"}, B)
def test_prospect_admin_creates_manual_prospect():
    return _pc("pNew1", prospect_doc(source="cold"), D) and _pc("pNew2", prospect_doc(source="manual", stage="contacted"), D)
def test_prospect_admin_create_with_status_claimed_denied():
    return not _pc("pNewBad1", prospect_doc(status="claimed"), D)
def test_prospect_admin_create_with_claim_fields_denied():
    return (not _pc("pNewBad2", prospect_doc(claimedByPartnerKey="pr1"), D)
            and not _pc("pNewBad3", prospect_doc(convertedAt="20261201"), D))
def test_prospect_admin_create_bad_source_or_stage_denied():
    return (not _pc("pNewBad4", prospect_doc(source="self-signup"), D)
            and not _pc("pNewBad4b", prospect_doc(source="kring.ch"), D)
            and not _pc("pNewBad4c", prospect_doc(source="x" * 41), D)
            and not _pc("pNewBad4d", prospect_doc(source=""), D)
            and not _pc("pNewBad5", prospect_doc(stage="customer"), D))
def test_prospect_admin_creates_tenant_added_source():
    return _pc("pNewSrc", prospect_doc(source="messe"), D)
def test_prospect_admin_create_foreign_tenant_denied():
    return not _pc("pNewBad6", prospect_doc(tenants=["t2"]), D)
def test_prospect_member_cannot_create():
    return not _pc("pNewBad7", prospect_doc(), A)
def test_prospect_delete_denied():
    return req(DELETE, "prospects/pCrm", token=D) == 403
def test_prospect_comment_member_cannot_read():
    return not _cget("cmProspect", A)
def test_prospect_comment_admin_reads():
    return _cget("cmProspect", D)
def test_prospect_comment_member_cannot_create():
    return not _ccreate("cmP2", {"tenants": ["t1"], "isArchived": False, "parentKey": "prospect.pCrm",
                                 "authorKey": "pA", "text": "x"}, A)
def test_prospect_comment_admin_creates_and_updates():
    return (_ccreate("cmP3", {"tenants": ["t1"], "isArchived": False, "parentKey": "prospect.pCrm",
                              "authorKey": "pD", "text": "x"}, D)
            and _allowed(req(PATCH, "comments/cmP3", token=D, data=body({"text": "y"}), mask=["text"])))
def test_prospect_comment_foreign_admin_denied():
    return not _cget("cmProspect", B)
def test_prospect_comment_admin_deletes():
    return req(DELETE, "comments/cmP3", token=D) in (200, 204)
def test_prospect_comment_member_cannot_move_normal_comment_onto_prospect():
    return not _allowed(req(PATCH, "comments/cmNormal", token=A, data=body({"parentKey": "prospect.pCrm"}), mask=["parentKey"]))
def test_prospect_comment_queries():
    f = lambda pk, tok: field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"), ("parentKey", "EQUAL", pk)], token=tok)
    return f("page.x", A) == 200 and f("prospect.pCrm", A) != 200 and f("prospect.pCrm", D) == 200
def test_prospect_normal_comment_still_readable():
    return _cget("cmNormal", A)
# F-C1: a list query that does not filter on parentKey must not let a member list prospect comments.
def test_prospect_comment_member_tenant_only_query_denied():
    return field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"), ("isArchived", "EQUAL", False)], token=A) != 200
def test_prospect_comment_member_parentkey_in_documents_allowed():
    return field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"),
                                    ("parentKey", "IN", ["document.d1", "document.d2"])], token=A) == 200
def test_prospect_comment_member_parentkey_person_query_denied():
    # since 2026-12-14 person comments are staff-only (see the application/person comments block below)
    return field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"), ("parentKey", "EQUAL", "person.x")], token=A) != 200
def test_prospect_comment_admin_tenant_only_query_allowed():
    return field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"), ("isArchived", "EQUAL", False)], token=D) == 200

# ------------------------------------------- application + person comments (Anmeldungen log, 2026-12-14) ---
# The Anmeldungen log (pasted applicant mails, call and mail notes) lives on 'application.<okey>' and moves to
# 'person.<personKey>'. Application comments: privileged/memberAdmin/admin. Person comments: also resourceAdmin.
# A = member, D = admin, M = memberAdmin, P = privileged, RA = resourceAdmin, B = admin of t2.
seed("users/uidRA", {"tenants": ["t1"], "roles": {"resourceAdmin": True}, "firstName": "RA", "personKey": "pRA"})
RA = jwt("uidRA")
seed("comments/cmAppl", {"tenants": ["t1"], "isArchived": False, "parentKey": "application.ap1",
                         "authorKey": "pM", "text": "Mail der Bewerberin"})
seed("comments/cmPers", {"tenants": ["t1"], "isArchived": False, "parentKey": "person.pX1",
                         "authorKey": "pM", "text": "Anruf"})
def _cq(pk, tok):
    return field_query("comments", [("tenants", "ARRAY_CONTAINS", "t1"), ("parentKey", "EQUAL", pk)], token=tok)
def test_staffcomment_application_comment_member_cannot_read_or_list():
    return not _cget("cmAppl", A) and _cq("application.ap1", A) != 200
def test_staffcomment_application_comment_resourceadmin_cannot_read_or_list():
    return not _cget("cmAppl", RA) and _cq("application.ap1", RA) != 200
def test_staffcomment_application_comment_staff_reads_and_lists():
    return all(_cget("cmAppl", t) and _cq("application.ap1", t) == 200 for t in (M, P, D))
def test_staffcomment_application_comment_foreign_admin_denied():
    return not _cget("cmAppl", B)
def test_staffcomment_person_comment_member_cannot_read_or_list():
    return not _cget("cmPers", A) and _cq("person.pX1", A) != 200
def test_staffcomment_person_comment_staff_reads_and_lists():
    return all(_cget("cmPers", t) and _cq("person.pX1", t) == 200 for t in (M, P, RA, D))
def test_staffcomment_person_comment_staff_still_denied_prospect():
    return all(not _cget("cmProspect", t) and _cq("prospect.pCrm", t) != 200 for t in (M, P, RA))
def test_staffcomment_application_comment_member_can_still_create():
    # writes are unchanged: a member may add a comment, but cannot read it back
    return _ccreate("cmApplNew", {"tenants": ["t1"], "isArchived": False, "parentKey": "application.ap1",
                                  "authorKey": "pA", "text": "x"}, A)
def test_staffcomment_application_comment_memberadmin_moves_log_to_person():
    return _allowed(req(PATCH, "comments/cmAppl", token=M, data=body({"parentKey": "person.pX1"}), mask=["parentKey"]))
def test_staffcomment_other_comments_still_member_readable():
    return _cget("cmNormal", A) and _cq("page.x", A) == 200 and _cq("group.g1", A) == 200

staffcomment_tests = [v for k, v in list(globals().items()) if k.startswith("test_staffcomment_") and callable(v)]
for fn in staffcomment_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# F2: prospect addresses (parentKey 'prospect.<okey>') are admin-only on every operation. M = memberAdmin, P = privileged.
seed("addresses/adrPr_email", {"tenants": ["t1"], "isArchived": False, "isFavorite": True,
                               "parentKey": "prospect.pX", "addressChannel": "email", "email": "lead@club.ch"})
seed("addresses/adrO_dob", {"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                            "parentKey": "person.pO", "addressChannel": "dob", "dob": "19800101"})
seed("addresses/adrO_cc", {"tenants": ["t1"], "isArchived": False, "isFavorite": False, "isCc": True,
                           "parentKey": "person.pO", "addressChannel": "email", "email": "cc@t1.ch"})
seed("addresses/adrPr_del", {"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                             "parentKey": "prospect.pX", "addressChannel": "email", "email": "del@club.ch"})
def _addr_q(pk, tok):
    return field_query("addresses", [("tenants", "ARRAY_CONTAINS", "t1"), ("parentKey", "EQUAL", pk)], token=tok)
def _addr_new(doc_id, pk, tok):
    return _allowed(req(POST, f"addresses?documentId={doc_id}", token=tok,
                        data=body({"tenants": ["t1"], "isArchived": False, "isFavorite": False,
                                   "parentKey": pk, "addressChannel": "email", "email": "n@club.ch"})))
def test_prospect_address_admin_gets_and_lists():
    return (_allowed(req(GET, "addresses/adrPr_email", token=D)) and _addr_q("prospect.pX", D) == 200)
def test_prospect_address_memberadmin_and_privileged_cannot_get_or_list():
    return (not _allowed(req(GET, "addresses/adrPr_email", token=M)) and not _allowed(req(GET, "addresses/adrPr_email", token=P))
            and _addr_q("prospect.pX", M) != 200 and _addr_q("prospect.pX", P) != 200)
def test_prospect_address_memberadmin_still_lists_person_addresses():
    return _addr_q("person.pO", M) == 200 and _allowed(req(GET, "addresses/adrO_email", token=M))
def test_prospect_address_memberadmin_cannot_write():
    return (not _addr_new("adrPrN1", "prospect.pX", M)
            and not _allowed(req(PATCH, "addresses/adrPr_email", token=M, data=body({"email": "z@club.ch"}), mask=["email"]))
            and req(DELETE, "addresses/adrPr_del", token=M) not in (200, 204))
def test_prospect_address_admin_can_write():
    return (_addr_new("adrPrN2", "prospect.pX", D)
            and _allowed(req(PATCH, "addresses/adrPr_email", token=D, data=body({"email": "z@club.ch"}), mask=["email"]))
            and req(DELETE, "addresses/adrPr_del", token=D) in (200, 204))
def test_prospect_address_memberadmin_lists_dob_and_cc_tenant_wide():
    base = [("tenants", "ARRAY_CONTAINS", "t1"), ("isArchived", "EQUAL", False)]
    return (field_query("addresses", base + [("addressChannel", "EQUAL", "dob")], token=M) == 200
            and field_query("addresses", base + [("addressChannel", "EQUAL", "email"), ("isCc", "EQUAL", True)], token=M) == 200
            and field_query("addresses", base + [("addressChannel", "EQUAL", "email")], token=M) != 200)
def test_prospect_address_admin_cannot_create_cc_or_sensitive_channel():
    f = lambda doc_id, extra: _allowed(req(POST, f"addresses?documentId={doc_id}", token=D, data=body(
        {"tenants": ["t1"], "isArchived": False, "isFavorite": False, "parentKey": "prospect.pX", **extra})))
    return (not f("adrPrCc", {"addressChannel": "email", "email": "c@club.ch", "isCc": True})
            and not f("adrPrDob", {"addressChannel": "dob", "dob": "19800101"}))
def test_prospect_address_memberadmin_cannot_move_person_address_onto_prospect():
    return not _allowed(req(PATCH, "addresses/adrO_email", token=M, data=body({"parentKey": "prospect.pX"}), mask=["parentKey"]))

# spec 1.209 §4.3/§4.7: an admin links a contact person and a place and keeps the delivery milestones.
def test_prospect_admin_updates_person_location_milestones():
    return _pp("pCrm", {"personKey": "pD", "locationKey": "loc1",
                        "milestones": [{"kind": "live", "effortDays": 2, "tenantId": "t1", "dueDate": "20270101", "doneDate": ""}]}, D)
def test_prospect_member_and_foreign_admin_cannot_update_milestones():
    m = {"milestones": [{"kind": "live", "effortDays": 1, "tenantId": "", "dueDate": "", "doneDate": ""}]}
    return not _pp("pCrm", m, A) and not _pp("pCrm", m, B)

# spec 1.209 §4.6: private prospect files (prospects/{id}/files/{fileId}). Admins of a tenant of the
# PARENT prospect only; storagePath bound to tenant/<parent tenant>/prospect/<id>/files/<fileId>-<name>;
# tenants == parent.tenants; uploadedBy == caller; storagePath immutable on update.
seed("prospects/pFiles", prospect_doc())
def prospect_file_doc(file_id="f1", **extra):
    d = {"name": "offerte.pdf", "mimeType": "application/pdf", "size": 1234,
         "storagePath": f"tenant/t1/prospect/pFiles/files/{file_id}-offerte.pdf", "tag": "",
         "uploadedBy": "uidD", "uploadedAt": "20261208120000", "tenants": ["t1"]}
    d.update(extra)
    return d
seed("prospects/pFiles/files/fSeed", prospect_file_doc("fSeed"))
def _pf_create(file_id, d, token):
    return _allowed(req(POST, f"prospects/pFiles/files?documentId={file_id}", token=token, data=body(d)))
def _pf_patch(file_id, fields, token):
    return _allowed(req(PATCH, f"prospects/pFiles/files/{file_id}", token=token, data=body(fields), mask=list(fields)))

def test_prospect_file_admin_creates_reads_updates_deletes():
    return (_pf_create("fA", prospect_file_doc("fA"), D)
            and _pf_create("fM", prospect_file_doc("fM", tag="milestone:live"), D)
            and _allowed(req(GET, "prospects/pFiles/files/fA", token=D))
            and _pf_patch("fA", {"name": "offerte-v2.pdf"}, D)
            and req(DELETE, "prospects/pFiles/files/fA", token=D) in (200, 204))
def test_prospect_file_foreign_admin_denied():
    return (not _pf_create("fB", prospect_file_doc("fB", uploadedBy="uidB"), B)
            and not _allowed(req(GET, "prospects/pFiles/files/fSeed", token=B))
            and not _pf_patch("fSeed", {"name": "x.pdf"}, B)
            and req(DELETE, "prospects/pFiles/files/fSeed", token=B) not in (200, 204))
def test_prospect_file_member_denied():
    return (not _pf_create("fMem", prospect_file_doc("fMem", uploadedBy="uidA"), A)
            and not _allowed(req(GET, "prospects/pFiles/files/fSeed", token=A))
            and not _pf_patch("fSeed", {"name": "x.pdf"}, A)
            and req(DELETE, "prospects/pFiles/files/fSeed", token=A) not in (200, 204))
def test_prospect_file_forged_storage_path_denied():
    bad = {
        "fP1": "tenant/t2/prospect/pFiles/files/fP1-offerte.pdf",       # other tenant
        "fP2": "tenant/t1/prospect/pCrm/files/fP2-offerte.pdf",         # other prospect
        "fP3": "tenant/t1/prospect/pFiles/files/fOther-offerte.pdf",    # other fileId
        "fP4": "tenant/t1/prospect/pFiles/files/fP4-a/offerte.pdf",     # extra slash
        "fP5": "tenant/t1/prospect/pFiles/files/fP5-",                  # no name after the fileId
    }
    return all(not _pf_create(fid, prospect_file_doc(fid, storagePath=p), D) for fid, p in bad.items())
def test_prospect_file_tenants_must_equal_parent():
    return (not _pf_create("fT1", prospect_file_doc("fT1", tenants=["t2"]), D)
            and not _pf_create("fT2", prospect_file_doc("fT2", tenants=["t1", "t2"]), D))
def test_prospect_file_uploaded_by_must_be_caller():
    return not _pf_create("fU1", prospect_file_doc("fU1", uploadedBy="uidA"), D)
def test_prospect_file_update_cannot_change_storage_path():
    return not _pf_patch("fSeed", {"storagePath": "tenant/t1/prospect/pFiles/files/fSeed-other.pdf"}, D)
def test_prospect_file_bad_tag_or_extra_field_denied():
    return (not _pf_create("fX1", prospect_file_doc("fX1", tag="public"), D)
            and not _pf_create("fX2", prospect_file_doc("fX2", downloadUrl="https://x"), D))

prospect_tests = [v for k, v in list(globals().items()) if k.startswith("test_prospect_") and callable(v)]
for fn in prospect_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# spec 1.215 «Mode 2»: live Schieber tables. Host A (pA) and guest E (pE) in t1; C (pC, t1) is a stranger.
# Members are matched by personKey; the guest writes only pendingAction, its heartbeat and its answer.
def sb_table(status="invited", **extra):
    d = {"tenants": ["t1"], "hostPersonKey": "pA", "guestPersonKey": "pE", "hostName": "A", "guestName": "E",
         "status": status, "state": None, "pendingAction": None, "heartbeat": {"host": 0, "guest": 0},
         "guestReplaced": False, "createdAt": "2026-12-12T10:00:00.000Z", "updatedAt": "2026-12-12T10:00:00.000Z"}
    d.update(extra)
    return d
seed("schieber-tables/sbInv", sb_table())
seed("schieber-tables/sbInv2", sb_table())
seed("schieber-tables/sbPlay", sb_table("playing"))
seed("schieber-tables/sbDel", sb_table("finished"))
seed("schieber-tables/sbPlay/hands/pE", {"cards": [{"suit": "rosen", "rank": 6}], "handNo": 0})
seed("schieber-tables/sbPlay/hands/pA", {"cards": [{"suit": "rosen", "rank": 7}], "handNo": 0})
def _sb_patch(doc, fields, token, mask=None):
    return _allowed(req(PATCH, f"schieber-tables/{doc}", token=token, data=body(fields), mask=mask or list(fields)))

def test_schieber_host_creates_invitation():
    return _allowed(req(POST, "schieber-tables?documentId=sbNew", token=A, data=body(sb_table())))
def test_schieber_create_for_another_host_denied():
    return (not _allowed(req(POST, "schieber-tables?documentId=sbNew2", token=C, data=body(sb_table())))
            and not _allowed(req(POST, "schieber-tables?documentId=sbNew3", token=A, data=body(sb_table(guestPersonKey="pA"))))
            and not _allowed(req(POST, "schieber-tables?documentId=sbNew4", token=A, data=body(sb_table("playing"))))
            and not _allowed(req(POST, "schieber-tables?documentId=sbNew5", token=A, data=body(sb_table(tenants=["t2"]))))
            and not _allowed(req(POST, "schieber-tables?documentId=sbNew6", token=A, data=body(sb_table(hostName="x" * 61))))
            and not _allowed(req(POST, "schieber-tables?documentId=sbNew7", token=A, data=body(sb_table(guestName="y" * 61)))))
def test_schieber_guest_lists_invitations():
    q = [("tenants", "ARRAY_CONTAINS", "t1"), ("guestPersonKey", "EQUAL", "pE"), ("status", "EQUAL", "invited")]
    return _allowed(field_query("schieber-tables", q, token=E)) and not _allowed(field_query("schieber-tables", q, token=C))
def test_schieber_stranger_cannot_read():
    return (_allowed(req(GET, "schieber-tables/sbInv", token=A)) and _allowed(req(GET, "schieber-tables/sbInv", token=E))
            and not _allowed(req(GET, "schieber-tables/sbInv", token=C)) and not _allowed(req(GET, "schieber-tables/sbInv", token=B)))
def test_schieber_guest_answers_invitation():
    return _sb_patch("sbInv", {"status": "playing"}, E) and _sb_patch("sbInv2", {"status": "declined"}, E)
def test_schieber_guest_cannot_finish_or_write_state():
    return (not _sb_patch("sbPlay", {"status": "finished"}, E)
            and not _sb_patch("sbPlay", {"state": {"handNo": 1}}, E)
            and not _sb_patch("sbPlay", {"guestReplaced": True}, E)
            and not _sb_patch("sbPlay", {"heartbeat": {"host": 9, "guest": 0}}, E, ["heartbeat.host"]))
def test_schieber_guest_moves_and_beats():
    return (_sb_patch("sbPlay", {"pendingAction": {"id": "x1", "action": {"type": "push", "seat": 2}}}, E)
            and _sb_patch("sbPlay", {"heartbeat": {"host": 0, "guest": 3}}, E, ["heartbeat.guest"]))
def test_schieber_guest_cannot_move_before_playing():
    return not _sb_patch("sbInv2", {"pendingAction": {"id": "x2", "action": {"type": "push", "seat": 2}}}, E)
def test_schieber_host_writes_state_and_hand():
    return (_sb_patch("sbPlay", {"state": {"handNo": 0}, "pendingAction": None}, A)
            and _sb_patch("sbPlay", {"heartbeat": {"host": 4, "guest": 0}}, A, ["heartbeat.host"])
            and not _sb_patch("sbPlay", {"heartbeat": {"host": 0, "guest": 99}}, A, ["heartbeat.guest"])
            and not _sb_patch("sbPlay", {"guestPersonKey": "pC"}, A)
            and not _sb_patch("sbPlay", {"hostName": "<b>A</b>"}, A)
            and _allowed(req(PATCH, "schieber-tables/sbPlay/hands/pE", token=A, data=body({"cards": [], "handNo": 1}))))
def test_schieber_hand_only_for_its_guest():
    return (_allowed(req(GET, "schieber-tables/sbPlay/hands/pE", token=E))
            and not _allowed(req(GET, "schieber-tables/sbPlay/hands/pA", token=E))
            and not _allowed(req(GET, "schieber-tables/sbPlay/hands/pE", token=C))
            and not _allowed(req(PATCH, "schieber-tables/sbPlay/hands/pE", token=E, data=body({"cards": [], "handNo": 0}))))
def test_schieber_only_host_deletes():
    return (req(DELETE, "schieber-tables/sbDel", token=E) not in (200, 204)
            and req(DELETE, "schieber-tables/sbDel", token=A) in (200, 204))

schieber_tests = [v for k, v in list(globals().items()) if k.startswith("test_schieber_") and callable(v)]
for fn in schieber_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# spec 1.227 «Live play»: live KringDog tables. Host A (pA); mode with: guest E (pE); mode four: guests E, C, D
# (pE, pC, pD). M (pM, t1) is a stranger, B (t2) another tenant. Members are matched by personKey; a guest writes
# only its heartbeat entry, its seat's `accepted`, its decline / leave and its own action doc.

def kd_seats(mode="with", guests=("pE",)):
    host = {"kind": "host", "personKey": "pA", "name": "A"}
    cpu = {"kind": "computer"}
    g = [{"kind": "guest", "personKey": k, "name": k[1:], "accepted": False} for k in guests]
    if mode == "with":
        return [host, cpu, g[0], cpu]
    if mode == "against":
        return [host, g[0], cpu, cpu]
    return [host, g[0], g[1], g[2]]
def kd_ttl(minutes=10):
    return datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=minutes)
def kd_table(status="invited", mode="with", guests=("pE",), **extra):
    d = {"tenants": ["t1"], "hostPersonKey": "pA", "hostName": "A", "mode": mode,
         "seats": extra.pop("seats") if "seats" in extra else kd_seats(mode, guests),
         "guestPersonKeys": list(guests), "status": status, "state": None, "replaced": [],
         "heartbeat": {"pA": 0}, "createdAt": "2026-12-14T10:00:00.000Z", "updatedAt": "2026-12-14T10:00:00.000Z",
         "expiresAt": kd_ttl()}
    d.update(extra)
    return d
FOUR = ("pE", "pC", "pD")
seed("kringdog-tables/kdInv", kd_table())
seed("kringdog-tables/kdInv2", kd_table())
seed("kringdog-tables/kdInv4", kd_table(mode="four", guests=FOUR))
seed("kringdog-tables/kdPlay", kd_table("playing"))
seed("kringdog-tables/kdPlay4", kd_table("playing", mode="four", guests=FOUR))
seed("kringdog-tables/kdDel", kd_table("finished"))
seed("kringdog-tables/kdPlay/hands/pE", {"cards": [{"id": 3, "rank": "4", "suit": "S"}], "round": 0, "expiresAt": kd_ttl()})
seed("kringdog-tables/kdPlay/hands/pA", {"cards": [{"id": 5, "rank": "6", "suit": "S"}], "round": 0, "expiresAt": kd_ttl()})
seed("kringdog-tables/kdPlay4/actions/pC", {"id": "a1", "action": {"type": "play"}, "expiresAt": kd_ttl()})
seed("kringdog-tables/kdFin", kd_table("finished"))
seed("kringdog-tables/kdT2", kd_table("playing", guests=("pG2",)))
G2T = jwt("uidG2")
def _kd_patch(doc, fields, token, mask=None):
    return _allowed(req(PATCH, f"kringdog-tables/{doc}", token=token, data=body(fields), mask=mask or list(fields)))
def _kd_create(doc_id, d, token=A):
    return _allowed(req(POST, f"kringdog-tables?documentId={doc_id}", token=token, data=body(d)))

def test_kringdog_host_creates_invitation():
    return (_kd_create("kdNew1", kd_table()) and _kd_create("kdNew2", kd_table(mode="against"))
            and _kd_create("kdNew3", kd_table(mode="four", guests=FOUR)))
def test_kringdog_bad_create_denied():
    return (not _kd_create("kdBad1", kd_table(), token=C)
            and not _kd_create("kdBad2", kd_table(guests=("pA",)))
            and not _kd_create("kdBad3", kd_table("playing"))
            and not _kd_create("kdBad4", kd_table(tenants=["t2"]))
            and not _kd_create("kdBad5", kd_table(hostName="x" * 61))
            and not _kd_create("kdBad6", kd_table(mode="solo", seats=kd_seats()))
            and not _kd_create("kdBad7", kd_table(mode="four", seats=kd_seats("four", FOUR)))  # 1 guest in mode four
            and not _kd_create("kdBad8", kd_table(guests=FOUR, seats=kd_seats("four", FOUR)))  # 3 guests in mode with
            and not _kd_create("kdBad9", kd_table(mode="four", guests=("pE", "pE", "pC")))
            and not _kd_create("kdBad10", kd_table(seats=kd_seats()[:3]))
            and not _kd_create("kdBad11", kd_table(state={"round": 0}))
            and not _kd_create("kdBad12", kd_table(seats=kd_seats("against")))                 # guest on the wrong seat
            and not _kd_create("kdBad13", kd_table(seats=[{"kind": "host", "personKey": "pA", "name": "A"},
                                                         {"kind": "computer"},
                                                         {"kind": "guest", "personKey": "pE", "name": "y" * 61},
                                                         {"kind": "computer"}])))
def test_kringdog_guest_lists_invitations():
    q = [("tenants", "EQUAL", ["t1"]), ("guestPersonKeys", "ARRAY_CONTAINS", "pE"), ("status", "EQUAL", "invited")]
    return _allowed(field_query("kringdog-tables", q, token=E)) and not _allowed(field_query("kringdog-tables", q, token=M))
def test_kringdog_stranger_cannot_read():
    return (_allowed(req(GET, "kringdog-tables/kdInv", token=A)) and _allowed(req(GET, "kringdog-tables/kdInv", token=E))
            and _allowed(req(GET, "kringdog-tables/kdInv4", token=D))
            and not _allowed(req(GET, "kringdog-tables/kdInv", token=C)) and not _allowed(req(GET, "kringdog-tables/kdInv", token=M))
            and not _allowed(req(GET, "kringdog-tables/kdInv", token=B)))
def test_kringdog_guest_answers_invitation():
    accepted = kd_seats()
    accepted[2] = dict(accepted[2], accepted=True)
    four = kd_seats("four", FOUR)
    four[2] = dict(four[2], accepted=True)  # C (pC) sits on seat 2
    return (_kd_patch("kdInv", {"seats": accepted}, E)
            and _kd_patch("kdInv4", {"seats": four}, C)
            # a «no» is the guest's own seat only (ruling R12): no table-level decline, for guest or host
            and not _kd_patch("kdInv2", {"status": "declined"}, E)
            and not _kd_patch("kdInv2", {"status": "declined"}, A))
def test_kringdog_guest_cannot_answer_for_others():
    other = kd_seats("four", FOUR)
    other[1] = dict(other[1], accepted=True)  # E's seat, written by C
    renamed = kd_seats("four", FOUR)
    renamed[2] = dict(renamed[2], name="Z")  # C's own seat, but not `accepted`
    return (not _kd_patch("kdInv4", {"seats": other}, C)
            and not _kd_patch("kdInv4", {"seats": renamed}, C)
            and not _kd_patch("kdInv4", {"status": "playing"}, C)
            and not _kd_patch("kdInv4", {"seats": kd_seats("four", FOUR)}, M))
def test_kringdog_guest_cannot_finish_or_write_state():
    return (not _kd_patch("kdPlay", {"status": "finished"}, E)
            and not _kd_patch("kdPlay", {"state": {"round": 1}}, E)
            and not _kd_patch("kdPlay", {"replaced": [2]}, E)
            and not _kd_patch("kdPlay", {"heartbeat": {"pA": 9}}, E, ["heartbeat.pA"])
            and not _kd_patch("kdPlay4", {"seats": kd_seats("four", FOUR)[:3] + [{"kind": "computer"}]}, C))
def test_kringdog_guest_beats_and_leaves():
    return (_kd_patch("kdPlay4", {"heartbeat": {"pC": 3}}, C, ["heartbeat.pC"])
            and not _kd_patch("kdPlay4", {"heartbeat": {"pE": 3}}, C, ["heartbeat.pE"])
            and _kd_patch("kdPlay", {"status": "aborted"}, E))
def test_kringdog_host_writes_state_and_hand():
    reinvite = kd_seats("four", ("pE", "pM", "pD"))
    return (_kd_patch("kdPlay4", {"state": {"round": 0}, "replaced": [1]}, A)
            and _kd_patch("kdPlay4", {"heartbeat": {"pA": 4}}, A, ["heartbeat.pA"])
            and not _kd_patch("kdPlay4", {"heartbeat": {"pE": 99}}, A, ["heartbeat.pE"])
            and _kd_patch("kdInv4", {"seats": reinvite, "guestPersonKeys": ["pE", "pM", "pD"]}, A)
            and not _kd_patch("kdPlay4", {"guestPersonKeys": ["pE", "pC"]}, A)
            and not _kd_patch("kdPlay4", {"mode": "with"}, A)
            and not _kd_patch("kdPlay4", {"hostName": "<b>A</b>"}, A)
            and not _kd_patch("kdPlay4", {"state": {"round": 1}}, M)
            and _allowed(req(PATCH, "kringdog-tables/kdPlay/hands/pE", token=A,
                             data=body({"cards": [], "round": 1, "expiresAt": kd_ttl()}))))
def test_kringdog_hand_only_for_its_guest():
    return (_allowed(req(GET, "kringdog-tables/kdPlay/hands/pE", token=E))
            and not _allowed(req(GET, "kringdog-tables/kdPlay/hands/pA", token=E))
            and not _allowed(req(GET, "kringdog-tables/kdPlay/hands/pE", token=C))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay/hands/pE", token=E, data=body({"cards": [], "round": 0}))))
def test_kringdog_action_written_by_its_guest_only():
    act = body({"id": "a2", "action": {"type": "play", "card": 7}, "expiresAt": kd_ttl()})
    return (_allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pE", token=E, data=act))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pC", token=E, data=act))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pA", token=A, data=act))
            and not _allowed(req(PATCH, "kringdog-tables/kdInv4/actions/pE", token=E, data=act))   # not playing
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pD", token=D,
                                 data=body({"id": "a3", "action": {}, "extra": 1, "expiresAt": kd_ttl()})))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pM", token=M, data=act)))
def test_kringdog_host_reads_and_clears_actions():
    return (_allowed(req(GET, "kringdog-tables/kdPlay4/actions/pC", token=A))
            and not _allowed(req(GET, "kringdog-tables/kdPlay4/actions/pC", token=E))
            # the guest reads back its own pending move (gone = answered), never another's
            and _allowed(req(GET, "kringdog-tables/kdPlay4/actions/pC", token=C))
            and not _allowed(req(GET, "kringdog-tables/kdPlay4/actions/pC", token=M))
            and req(DELETE, "kringdog-tables/kdPlay4/actions/pC", token=C) not in (200, 204)
            and req(DELETE, "kringdog-tables/kdPlay4/actions/pC", token=A) in (200, 204))
def test_kringdog_only_host_deletes():
    return (req(DELETE, "kringdog-tables/kdDel", token=E) not in (200, 204)
            and req(DELETE, "kringdog-tables/kdDel", token=A) in (200, 204))

def test_kringdog_ttl_is_required_and_bounded():
    no_ttl = kd_table()
    del no_ttl["expiresAt"]
    return (not _kd_create("kdTtl1", no_ttl)
            and not _kd_create("kdTtl2", kd_table(expiresAt=kd_ttl(60 * 24)))
            and not _kd_create("kdTtl3", kd_table(expiresAt="2026-12-14T10:10:00.000Z"))
            and not _kd_patch("kdPlay4", {"expiresAt": kd_ttl(60)}, A)
            and _kd_patch("kdPlay4", {"expiresAt": kd_ttl(10)}, A)
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay/hands/pE", token=A, data=body({"cards": [], "round": 2})))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay/hands/pE", token=A,
                                 data=body({"cards": [], "round": 2, "expiresAt": kd_ttl(60)})))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pD", token=D,
                                 data=body({"id": "a4", "action": {"type": "play"}})))
            and not _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pD", token=D,
                                 data=body({"id": "a4", "action": {"type": "play"}, "expiresAt": kd_ttl(60)}))))
def test_kringdog_guest_updated_at_bounded():
    return (_kd_patch("kdPlay4", {"updatedAt": "2026-12-14T10:01:00.000Z"}, D)
            and not _kd_patch("kdPlay4", {"updatedAt": 5}, D)
            and not _kd_patch("kdPlay4", {"updatedAt": "x" * 31}, D))
def test_kringdog_action_bounded():
    def put(a):
        return _allowed(req(PATCH, "kringdog-tables/kdPlay4/actions/pD", token=D, data=body(dict(a, expiresAt=kd_ttl()))))
    return (put({"id": "a5", "action": {"type": "play", "card": 7}})
            and not put({"id": "a5", "action": {f"k{i}": i for i in range(9)}})
            and not put({"id": "a5", "action": {"type": "t" * 33}})
            and not put({"id": "i" * 65, "action": {"type": "play"}}))
def test_kringdog_closed_schema_and_transitions():
    cpu_with_key = kd_seats()
    cpu_with_key[1] = {"kind": "computer", "personKey": "pM"}
    return (not _kd_create("kdS1", kd_table(extra=1))
            and not _kd_create("kdS2", kd_table(heartbeat=[1]))
            and not _kd_create("kdS3", kd_table(createdAt="x" * 31))
            and not _kd_create("kdS4", kd_table(seats=cpu_with_key))
            and not _kd_patch("kdPlay4", {"replaced": [5]}, A)
            and not _kd_patch("kdPlay4", {"replaced": ["1"]}, A)
            and not _kd_patch("kdPlay4", {"status": "won"}, A)
            and not _kd_patch("kdPlay4", {"extra": 1}, A)
            and not _kd_patch("kdFin", {"status": "playing"}, E)
            and not _kd_patch("kdFin", {"status": "playing"}, A)
            and not _kd_patch("kdPlay4", {"state": {"round": 9}}, B)
            # a t2 user whose personKey is a guest of the t1 table: denied by the tenant clause alone
            and not _kd_patch("kdT2", {"heartbeat": {"pG2": 1}}, G2T, ["heartbeat.pG2"])
            and not _allowed(req(GET, "kringdog-tables/kdT2", token=G2T)))
# Task 12: the writes exactly as KringDogTableService sends them. Guest seats start without `accepted`
# (absent = not answered); a «no» writes only the guest's own seat (ruling R12), the table stays invited.
def kd_open_seats(mode="four", guests=FOUR):
    return [{k: v for k, v in s.items() if k != "accepted"} for s in kd_seats(mode, guests)]
def kd_service_table(mode="four", guests=FOUR):
    return kd_table(mode=mode, guests=guests, seats=kd_open_seats(mode, guests),
                    heartbeat={"pA": 0, **{g: 0 for g in guests}}, expiresAt=kd_ttl(5))
seed("kringdog-tables/kdSvc4", kd_service_table())
seed("kringdog-tables/kdSvcPlay", kd_table("playing", mode="four", guests=FOUR, seats=kd_open_seats()))
seed("kringdog-tables/kdSvcPlay/hands/pE", {"cards": [], "round": 0, "expiresAt": kd_ttl()})
seed("kringdog-tables/kdSvcRm", kd_table("playing", mode="four", guests=FOUR, seats=kd_open_seats()))
seed("kringdog-tables/kdSvcRm/hands/pE", {"cards": [], "round": 0, "expiresAt": kd_ttl()})
seed("kringdog-tables/kdSvcRm/actions/pC", {"id": "a1", "action": {"type": "play"}, "expiresAt": kd_ttl()})
KD_INVITES = lambda pk: [("tenants", "EQUAL", ["t1"]), ("guestPersonKeys", "ARRAY_CONTAINS", pk),
                         ("status", "EQUAL", "invited")]

def test_kringdog_service_invite_is_one_batch_set():
    return (commit_batch([("kringdog-tables/kdSvcNew4", kd_service_table())], A) == 200
            and commit_batch([("kringdog-tables/kdSvcNew1", kd_service_table("with", ("pE",)))], A) == 200
            and commit_batch([("kringdog-tables/kdSvcNew2", kd_service_table("against", ("pE",)))], A) == 200
            and commit_batch([("kringdog-tables/kdSvcNewC", kd_service_table())], C) != 200)
def test_kringdog_service_invites_query_allowed_for_each_guest():
    return all(_allowed(field_query("kringdog-tables", KD_INVITES(pk), token=t)) for pk, t in (("pE", E), ("pC", C), ("pD", D)))
def test_kringdog_service_answer_no_then_yes_seats_only():
    no = kd_open_seats()
    no[1] = dict(no[1], accepted=False)                       # E says no
    yes = [dict(x) for x in no]
    yes[2] = dict(yes[2], accepted=True)                      # then C says yes
    d_yes = [dict(x) for x in yes]
    d_yes[3] = dict(d_yes[3], accepted=True)                  # and D
    upd = "2026-12-14T10:02:00.000Z"
    return (_kd_patch("kdSvc4", {"seats": no, "updatedAt": upd}, E)
            and _kd_patch("kdSvc4", {"seats": yes, "updatedAt": upd}, C)
            # the table is still an open invitation for everyone, the decliner included (the client skips it)
            and _allowed(field_query("kringdog-tables", KD_INVITES("pE"), token=E))
            and _allowed(field_query("kringdog-tables", KD_INVITES("pD"), token=D))
            # a guest never writes expiresAt: D's own yes is allowed alone, denied with it
            and not _kd_patch("kdSvc4", {"seats": d_yes, "updatedAt": upd, "expiresAt": kd_ttl()}, D)
            and _kd_patch("kdSvc4", {"seats": d_yes, "updatedAt": upd}, D))
def test_kringdog_service_beats_and_status():
    upd = "2026-12-14T10:03:00.000Z"
    return (_kd_patch("kdSvcPlay", {"heartbeat": {"pE": 7}}, E, ["heartbeat.pE"])
            and _kd_patch("kdSvcPlay", {"heartbeat": {"pA": 7}, "expiresAt": kd_ttl()}, A, ["heartbeat.pA", "expiresAt"])
            # kd_ttl(11): a value equal to the stored one is no change at all, and the rules rightly ignore it
            and not _kd_patch("kdSvcPlay", {"heartbeat": {"pE": 8}, "expiresAt": kd_ttl(11)}, E, ["heartbeat.pE", "expiresAt"])
            and _kd_patch("kdSvcPlay", {"state": {"round": 1}, "updatedAt": upd, "expiresAt": kd_ttl(), "replaced": [1]}, A)
            and not _kd_patch("kdSvc4", {"status": "declined", "updatedAt": upd}, D))  # R12: no table-level decline
def test_kringdog_service_hand_submit_touch():
    hand = {"cards": [{"id": 1, "rank": "A", "suit": "S"}], "round": 1, "expiresAt": kd_ttl()}
    act = {"id": "a9", "action": {"type": "play", "seat": 3, "cardId": 4, "as": "4", "move": {"kind": "step"}}, "expiresAt": kd_ttl()}
    return (commit_batch([("kringdog-tables/kdSvcPlay/hands/pC", hand)], A) == 200
            and commit_batch([("kringdog-tables/kdSvcPlay/actions/pD", act)], D) == 200
            and commit_batch([("kringdog-tables/kdSvcPlay/actions/pD", act)], C) != 200
            and _allowed(req(PATCH, "kringdog-tables/kdSvcPlay/hands/pE", token=A,
                             data=body({"expiresAt": kd_ttl()}), mask=["expiresAt"])))
def test_kringdog_service_host_removes_in_one_batch():
    ws = [("kringdog-tables/kdSvcRm/hands/" + k, None) for k in FOUR] \
         + [("kringdog-tables/kdSvcRm/actions/" + k, None) for k in FOUR] + [("kringdog-tables/kdSvcRm", None)]
    return commit_batch(ws, E) != 200 and commit_batch(ws, A) == 200
kringdog_tests = [v for k, v in list(globals().items()) if k.startswith("test_kringdog_") and callable(v)]
for fn in kringdog_tests:
    ok = bool(fn())
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  {fn.__name__}")

# ------------------------------------------------------------- esignList ----
# Spec 1.246: a contract run points at a contract file, so it follows the approval runs.
seed("esignList/eContract", {"tenantId": "t1", "sourceRef": "contract-document.d1"})
seed("esignList/eMeeting", {"tenantId": "t1", "sourceRef": "meeting.m1"})
ES_A, ES_B, ES_C = jwt("uidA"), jwt("uidB"), jwt("uidC")
esign_cases = [
    ("esignList: member GET contract run -> DENY", False, lambda: req("GET", "esignList/eContract", token=ES_A)),
    ("esignList: contentAdmin GET contract run -> ALLOW", True, lambda: req("GET", "esignList/eContract", token=ES_C)),
    ("esignList: admin of other tenant GET contract run -> DENY", False, lambda: req("GET", "esignList/eContract", token=ES_B)),
    ("esignList: contentAdmin query by tenantId -> ALLOW", True,
     lambda: field_query("esignList", [("tenantId", "EQUAL", "t1")], token=ES_C)),
    ("esignList: member GET meeting run -> ALLOW", True, lambda: req("GET", "esignList/eMeeting", token=ES_A)),
]
for label, expect, run in esign_cases:
    code = run()
    ok = (code in (200, 201)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}  [{code}]  {label}")

print(f"\n{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
