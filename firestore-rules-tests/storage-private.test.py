#!/usr/bin/env python3
"""
Firebase Storage security-rules tests for the private bucket (storage-private.rules,
spec 1.74 / 1.82 §4).

Clients never read the private bucket (delivery is signed URLs from Cloud Functions),
except three carve-outs: track thumbnails (owner), private prospect files (tenant admins,
spec 1.209 §4.6) and personal documents (the person, privileged, memberAdmin, admin). The other client write is creating an album video under
a section or a room-less folder. Verifies: no client read, update or delete elsewhere; the
album-video create path with its tenant, modelType, folder-room, renderings and extension
gates; the thumbnail and prospect-file carve-outs; and default-deny elsewhere.

The Storage emulator applies one ruleset to every bucket, so run.sh runs this file in
its own emulator pass with storage-private.rules. Directly:
    node scripts/build-rules.mjs && firebase emulators:exec --only firestore,storage --project bkaiser-org \
        --config <firebase.json copy with "storage": {"rules": "storage-private.rules"}> \
        "python3 firestore-rules-tests/storage-private.test.py"

Not covered:
- the 100 MB cap of album videos (the prospect cases below test the same number);
- an overwrite as Production sees it. The documentation does not say whether that is an
  update (which the rules deny) or a create; the emulator takes every upload as a create
  (firebase-tools lib/emulator/storage/files.js uploadObject). For folder album videos the
  rule itself asks for `resource == null`, so there the overwrite is denied either way and
  is tested here. For section videos it would wrongly pass in the emulator.
"""
import os, json, base64, urllib.request, urllib.error, urllib.parse

FS = os.environ.get("FIRESTORE_EMULATOR_HOST")
ST = os.environ.get("FIREBASE_STORAGE_EMULATOR_HOST")
if not FS or not ST:
    raise SystemExit("Run via firebase emulators:exec --only firestore,storage (see run.sh).")
PROJ = os.environ.get("RULES_TEST_PROJECT", "bkaiser-org")
BUCKET = f"{PROJ}-private"
FS_BASE = f"http://{FS}/v1/projects/{PROJ}/databases/(default)/documents"


def b64u(d): return base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()
def jwt(uid):
    h = b64u({"alg": "none", "typ": "JWT"})
    p = b64u({"iss": f"https://securetoken.google.com/{PROJ}", "aud": PROJ, "sub": uid,
              "user_id": uid, "email": "u@test.ch", "iat": 1700000000, "exp": 4100000000,
              "firebase": {"identities": {}, "sign_in_provider": "password"}})
    return f"{h}.{p}.sig"

def fsval(v):
    if isinstance(v, bool): return {"booleanValue": v}
    if isinstance(v, str): return {"stringValue": v}
    if isinstance(v, list): return {"arrayValue": {"values": [fsval(x) for x in v]}}
    if isinstance(v, dict): return {"mapValue": {"fields": {k: fsval(x) for k, x in v.items()}}}

def seed_doc(coll, doc_id, d):
    body = {"fields": {k: fsval(v) for k, v in d.items()}}
    r = urllib.request.Request(f"{FS_BASE}/{coll}?documentId={doc_id}", data=json.dumps(body).encode(),
                               headers={"Content-Type": "application/json", "Authorization": "Bearer owner"},
                               method="POST")
    try:
        urllib.request.urlopen(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"seed {coll}/{doc_id} failed {e.code}: {e.read().decode()}")

def set_lock(doc):
    """security/lock (spec 1.228 §4.9): the doc is the lock, whatever it holds; None deletes it."""
    data = None if doc is None else json.dumps({"fields": {k: fsval(v) for k, v in doc.items()}}).encode()
    r = urllib.request.Request(f"{FS_BASE}/security/lock", data=data, method="DELETE" if data is None else "PATCH",
                               headers={"Content-Type": "application/json", "Authorization": "Bearer owner"})
    urllib.request.urlopen(r)

def obj_url(path): return f"http://{ST}/v0/b/{BUCKET}/o/{urllib.parse.quote(path, safe='')}"

def call(req):
    try: return urllib.request.urlopen(req).status
    except urllib.error.HTTPError as e: return e.code

def auth(token): return {"Authorization": f"Bearer {token}"} if token else {}

def get_obj(path, token=None):
    return call(urllib.request.Request(obj_url(path), headers=auth(token), method="GET"))

def put_obj(path, token=None, ctype="video/mp4", data=b"x"):
    enc = urllib.parse.quote(path, safe="")
    hdr = {"Content-Type": ctype, **auth(token)}
    return call(urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o?name={enc}", data=data,
                                       headers=hdr, method="POST"))

def put_jpeg(path, token=None, ctype="image/jpeg", data=b"x"):
    """Multipart upload with metadata, like the SDK's uploadBytes: the emulator takes contentType from the metadata
    part only (a plain POST leaves request.resource.contentType unset)."""
    boundary = "rulesTestBoundary"
    meta = json.dumps({"name": path, "contentType": ctype}).encode()
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n".encode() + meta
            + f"\r\n--{boundary}\r\nContent-Type: {ctype}\r\n\r\n".encode() + data + f"\r\n--{boundary}--".encode())
    hdr = {"Content-Type": f"multipart/related; boundary={boundary}", "X-Goog-Upload-Protocol": "multipart", **auth(token)}
    enc = urllib.parse.quote(path, safe="")
    return call(urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o?name={enc}&uploadType=multipart", data=body,
                                       headers=hdr, method="POST"))

def delete_obj(path, token=None):
    return call(urllib.request.Request(obj_url(path), headers=auth(token), method="DELETE"))


seed_doc("users", "uidA", {"tenants": ["t1"], "roles": {}})
seed_doc("users", "uidB", {"tenants": ["t2"], "roles": {"admin": True}})
A, B = jwt("uidA"), jwt("uidB")
NODOC = jwt("uidNoDoc")                                         # authenticated, no users/{uid}

seed_doc("folders", "fPlain", {"name": "plain"})                # legacy: no matrixRoomId
seed_doc("folders", "fEmpty", {"matrixRoomId": ""})
seed_doc("folders", "fRoom", {"matrixRoomId": "!room:matrix.test"})

# An existing video, seeded with the owner token (rules-bypassing, like the Admin SDK),
# so read/update/delete denials run against an object that actually exists.
EXISTING = "tenant/t1/section/s1/album/a/existing.mp4"
if put_obj(EXISTING, "owner") != 200:
    raise SystemExit("could not seed the existing private video")

# Track thumbnails (tracker photos): owner by track.personKey, across tenants.
seed_doc("trips", "trTrack", {"track": {"personKey": "pB"}})
seed_doc("users", "uidT1", {"tenants": ["t1"], "roles": {}, "personKey": "pB"})
seed_doc("users", "uidT2", {"tenants": ["t2"], "roles": {}, "personKey": "pB"})
seed_doc("users", "uidC", {"tenants": ["t1"], "roles": {}, "personKey": "pC"})
T1, T2, C = jwt("uidT1"), jwt("uidT2"), jwt("uidC")
THUMB = "tenant/t1/tracks/trTrack/0.jpg"
if put_obj(THUMB, "owner", "image/jpeg") != 200:
    raise SystemExit("could not seed the existing thumbnail")

# read: no client read, ever (denied -> 403 even though the object exists)
read_cases = [
    ("uidA GET own-tenant album video -> DENY",  EXISTING, A),
    ("uidB(admin t2) GET t1 album video -> DENY", EXISTING, B),
    ("anon GET album video -> DENY",             EXISTING, None),
    ("uidA GET finance doc -> DENY",             "tenant/t1/finance/x.pdf", A),
]
# create: allowed -> 200 ; denied -> 403
write_cases = [
    ("uidA create section album video -> ALLOW",       True,  "tenant/t1/section/s1/album/a/v1.mp4", A),
    ("uidA create .mov (case-insensitive) -> ALLOW",   True,  "tenant/t1/section/s1/album/a/V2.MOV", A),
    ("uidA create .avi -> ALLOW",                      True,  "tenant/t1/section/s1/album/a/v3.avi", A),
    ("uidA create nested path in album -> ALLOW",      True,  "tenant/t1/section/s1/album/a/b/c/v4.mp4", A),
    ("uidA create in legacy folder (no room) -> ALLOW", True, "tenant/t1/folder/fPlain/album/a/v5.mp4", A),
    ("uidA create in folder with empty room -> ALLOW", True,  "tenant/t1/folder/fEmpty/album/a/v6.mp4", A),
    ("uidA create in chat-room folder -> DENY",        False, "tenant/t1/folder/fRoom/album/a/v7.mp4", A),
    ("uidA create in missing folder -> DENY",          False, "tenant/t1/folder/fMissing/album/a/v8.mp4", A),
    ("uidA create into renderings/ -> DENY",           False, "tenant/t1/section/s1/album/renderings/v9.mp4", A),
    ("uidA create non-video (.png) -> DENY",           False, "tenant/t1/section/s1/album/a/img.png", A),
    ("uidA create .mp4 in the middle only -> DENY",    False, "tenant/t1/section/s1/album/a/v.mp4.exe", A),
    ("uidA create other modelType (person) -> DENY",   False, "tenant/t1/person/p1/album/a/v.mp4", A),
    ("uidA create into other tenant t2 -> DENY",       False, "tenant/t2/section/s1/album/a/v.mp4", A),
    ("uidB(admin t2) create into t1 -> DENY",          False, "tenant/t1/section/s1/album/a/vb.mp4", B),
    ("anon create album video -> DENY",                False, "tenant/t1/section/s1/album/a/vanon.mp4", None),
    ("user without users doc create -> DENY",          False, "tenant/t1/section/s1/album/a/vnodoc.mp4", NODOC),
    ("uidA create outside album -> DENY",              False, "tenant/t1/section/s1/v.mp4", A),
    ("uidA create into private exports -> DENY",       False, "tenant/t1/private/exports/uidA/x.zip", A),
    ("uidA create unknown prefix -> DENY",             False, "random/v.mp4", A),
    # 1.188 B4: UHU library videos arrive only via prepareUhuEntryVideoUpload's signed URL (pinning: the
    # catch-all already denies it)
    ("uidA create uhu library video -> DENY",          False, "uhu/library/e1/0f8fad5b-d9cb-469f-a165-70867728950e.mp4", A),
]
# delete: denied -> 403
delete_cases = [
    ("uidA DELETE own-tenant album video -> DENY",   EXISTING, A),
    ("uidB(admin t2) DELETE album video -> DENY",    EXISTING, B),
]

thumb_cases = [
    ("owner uidT1 uploads thumbnail -> ALLOW",        200, lambda: put_jpeg("tenant/t1/tracks/trTrack/1.jpg", T1, "image/jpeg")),
    ("owner uidT2 (other tenant) reads -> ALLOW",     200, lambda: get_obj(THUMB, T2)),
    ("uidC (other person) reads -> DENY",             403, lambda: get_obj(THUMB, C)),
    ("anon reads thumbnail -> DENY",                  403, lambda: get_obj(THUMB, None)),
    ("owner uploads x.png -> DENY",                   403, lambda: put_jpeg("tenant/t1/tracks/trTrack/x.png", T1, "image/png")),
    ("owner uploads 4.jpg as image/png -> DENY",      403, lambda: put_jpeg("tenant/t1/tracks/trTrack/4.jpg", T1, "image/png")),
    ("owner uploads 600 KB -> DENY",                  403, lambda: put_jpeg("tenant/t1/tracks/trTrack/2.jpg", T1, "image/jpeg", b"x" * 600 * 1024)),
    ("uidC uploads thumbnail -> DENY",                403, lambda: put_jpeg("tenant/t1/tracks/trTrack/3.jpg", C, "image/jpeg")),
    ("owner uploads for missing trip -> DENY",        403, lambda: put_jpeg("tenant/t1/tracks/trMissing/0.jpg", T1, "image/jpeg")),
    ("uidC deletes thumbnail -> DENY",                403, lambda: delete_obj(THUMB, C)),
    ("owner uidT1 deletes thumbnail -> ALLOW",        204, lambda: delete_obj("tenant/t1/tracks/trTrack/1.jpg", T1)),
]

# Private prospect files (spec 1.209 §4.6): tenant/<t>/prospect/<p>/files/<f>, admins of <t> only, at most 100 MB.
seed_doc("users", "uidD", {"tenants": ["t1"], "roles": {"admin": True}})
D = jwt("uidD")
PF = "tenant/t1/prospect/pr1/files/f1-offerte.pdf"
if put_obj(PF, "owner", "application/pdf") != 200:
    raise SystemExit("could not seed the existing prospect file")
MB100 = 100 * 1024 * 1024
prospect_cases = [
    ("uidD(admin t1) reads prospect file -> ALLOW",          200, lambda: get_obj(PF, D)),
    ("uidD(admin t1) uploads prospect file -> ALLOW",        200, lambda: put_jpeg("tenant/t1/prospect/pr1/files/f2-a.pdf", D, "application/pdf")),
    ("uidD(admin t1) uploads exactly 100 MB -> ALLOW",       200, lambda: put_jpeg("tenant/t1/prospect/pr1/files/f3-big.pdf", D, "application/pdf", b"x" * MB100)),
    ("uidD(admin t1) uploads 100 MB + 1 byte -> DENY",       403, lambda: put_jpeg("tenant/t1/prospect/pr1/files/f4-big.pdf", D, "application/pdf", b"x" * (MB100 + 1))),
    ("uidB(admin t2) reads t1 prospect file -> DENY",        403, lambda: get_obj(PF, B)),
    ("uidB(admin t2) uploads into t1 -> DENY",               403, lambda: put_jpeg("tenant/t1/prospect/pr1/files/f5-b.pdf", B, "application/pdf")),
    ("uidB(admin t2) deletes t1 prospect file -> DENY",      403, lambda: delete_obj(PF, B)),
    ("uidA(member t1) reads prospect file -> DENY",          403, lambda: get_obj(PF, A)),
    ("uidA(member t1) uploads prospect file -> DENY",        403, lambda: put_jpeg("tenant/t1/prospect/pr1/files/f6-a.pdf", A, "application/pdf")),
    ("uidA(member t1) deletes prospect file -> DENY",        403, lambda: delete_obj(PF, A)),
    ("anon reads prospect file -> DENY",                     403, lambda: get_obj(PF, None)),
    ("uidD(admin t1) uploads into t2 -> DENY",               403, lambda: put_jpeg("tenant/t2/prospect/pr1/files/f7-a.pdf", D, "application/pdf")),
    ("uidD(admin t1) deletes own upload -> ALLOW",           204, lambda: delete_obj("tenant/t1/prospect/pr1/files/f2-a.pdf", D)),
]

# Personal documents: tenant/<t>/person/<p>/documents/<id>, the person plus privileged/memberAdmin/admin of <t>, 25 MB.
def list_dir(prefix, token=None):
    q = urllib.parse.urlencode({"prefix": prefix + "/", "delimiter": "/"})
    return call(urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o?{q}", headers=auth(token), method="GET"))

seed_doc("users", "uidP", {"tenants": ["t1"], "roles": {"privileged": True}, "personKey": "pP"})
seed_doc("users", "uidM", {"tenants": ["t1"], "roles": {"memberAdmin": True}, "personKey": "pM"})
seed_doc("users", "uidM2", {"tenants": ["t2"], "roles": {"memberAdmin": True}, "personKey": "pM2"})
P, M, M2 = jwt("uidP"), jwt("uidM"), jwt("uidM2")
PDIR = "tenant/t1/person/pB/documents"
PD = f"{PDIR}/d1"
for seeded in (PD, f"{PDIR}/d2", f"{PDIR}/d3"):
    if put_obj(seeded, "owner", "application/pdf") != 200:
        raise SystemExit("could not seed the existing personal document")
MB25 = 25 * 1024 * 1024
person_cases = [
    ("the person reads own document -> ALLOW",               200, lambda: get_obj(PD, T1)),
    ("the person lists own documents -> ALLOW",              200, lambda: list_dir(PDIR, T1)),
    ("the person uploads exactly 25 MB -> ALLOW",            200, lambda: put_jpeg(f"{PDIR}/u1", T1, "application/pdf", b"x" * MB25)),
    ("the person uploads 25 MB + 1 byte -> DENY",            403, lambda: put_jpeg(f"{PDIR}/u2", T1, "application/pdf", b"x" * (MB25 + 1))),
    ("the person deletes own document -> ALLOW",             204, lambda: delete_obj(f"{PDIR}/u1", T1)),
    ("the person uploads into a foreign tenant -> DENY",     403, lambda: put_jpeg("tenant/t2/person/pB/documents/u3", T1, "application/pdf")),
    ("same person, login of another tenant reads -> DENY",   403, lambda: get_obj(PD, T2)),
    ("other member reads -> DENY",                           403, lambda: get_obj(PD, C)),
    ("other member lists -> DENY",                           403, lambda: list_dir(PDIR, C)),
    ("other member uploads -> DENY",                         403, lambda: put_jpeg(f"{PDIR}/u4", C, "application/pdf")),
    ("other member deletes -> DENY",                         403, lambda: delete_obj(PD, C)),
    ("member without personKey reads -> DENY",               403, lambda: get_obj(PD, A)),
    ("anon reads -> DENY",                                   403, lambda: get_obj(PD, None)),
    ("anon lists -> DENY",                                   403, lambda: list_dir(PDIR, None)),
    ("privileged reads -> ALLOW",                            200, lambda: get_obj(PD, P)),
    ("memberAdmin reads -> ALLOW",                           200, lambda: get_obj(PD, M)),
    ("memberAdmin lists -> ALLOW",                           200, lambda: list_dir(PDIR, M)),
    ("memberAdmin uploads -> ALLOW",                         200, lambda: put_jpeg(f"{PDIR}/u5", M, "application/pdf")),
    ("memberAdmin deletes -> ALLOW",                         204, lambda: delete_obj(f"{PDIR}/d2", M)),
    ("admin reads -> ALLOW",                                 200, lambda: get_obj(PD, D)),
    ("memberAdmin of t2 reads -> DENY",                      403, lambda: get_obj(PD, M2)),
    ("memberAdmin of t2 lists -> DENY",                      403, lambda: list_dir(PDIR, M2)),
    ("the person uploads beside documents/ -> DENY",         403, lambda: put_jpeg("tenant/t1/person/pB/other/u6", T1, "application/pdf")),
]

passed = failed = 0
def report(ok, code, label):
    global passed, failed
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'} [{code}] {label}")

for label, path, tok in read_cases:
    c = get_obj(path, tok); report(c == 403, c, label)
for label, expect, path, tok in write_cases:
    c = put_obj(path, tok); report((c == 200) == expect, c, label)
for label, path, tok in delete_cases:
    c = delete_obj(path, tok); report(c == 403, c, label)
for label, expect, fn in thumb_cases:
    c = fn(); report(c == expect, c, label)
for label, expect, fn in prospect_cases:
    c = fn(); report(c == expect, c, label)
for label, expect, fn in person_cases:
    c = fn(); report(c == expect, c, label)
c = get_obj(PF, "owner"); report(c == 200, c, "prospect file survives the denied deletes")
# the denied deletes must have left the object in place
c = get_obj(EXISTING, "owner"); report(c == 200, c, "existing video survives the denied deletes")

# The project write lock. The folder album and the thumbnails already read two Firestore docs, the limit of one
# evaluation: they are the exemptions of scripts/rules-lock-codemod.logic.mjs and stay open while locked.
seed_doc("users", "uidOp", {"tenants": ["bka"], "roles": {"admin": True}})
OP = jwt("uidOp")
if put_obj("tenant/t1/folder/fPlain/album/a/taken.mp4", "owner") != 200:
    raise SystemExit("could not seed the existing folder video")
for state, name in [({"readOnly": True}, "locked"), (None, "no lock doc"), ({}, "empty lock doc"), ({"readOnly": False}, "readOnly false")]:
    put_obj("tenant/t1/prospect/pr1/files/lk.pdf", "owner", "application/pdf")
    set_lock(state)
    is_open = state is None
    lock_cases = [
        (is_open, "uidA create section album video", lambda: put_obj("tenant/t1/section/s1/album/a/lk.mp4", A)),
        (is_open, "uidD(admin t1) uploads prospect file", lambda: put_jpeg("tenant/t1/prospect/pr1/files/lk2.pdf", D, "application/pdf")),
        (is_open, "uidD(admin t1) deletes prospect file", lambda: delete_obj("tenant/t1/prospect/pr1/files/lk.pdf", D)),
        (is_open, "the person uploads a document", lambda: put_jpeg(f"{PDIR}/lk-{name}".replace(" ", "-"), T1, "application/pdf")),
        (is_open, "the person deletes a document", lambda: delete_obj(f"{PDIR}/d3", T1)),
        (True, "the person reads a document", lambda: get_obj(PD, T1)),
        (True, "uidD(admin t1) reads prospect file", lambda: get_obj(PF, D)),
        (True, "owner reads thumbnail", lambda: get_obj(THUMB, T1)),
        (True, "operator create section album video", lambda: put_obj("tenant/bka/section/s1/album/a/lk.mp4", OP)),
        (True, "operator uploads prospect file", lambda: put_jpeg("tenant/bka/prospect/pr1/files/lk.pdf", OP, "application/pdf")),
        (True, "EXEMPT: uidA creates a new folder album video", lambda: put_obj(f"tenant/t1/folder/fPlain/album/a/{name}.mp4".replace(" ", "-"), A)),
        (False, "EXEMPT: uidA overwrites an existing folder album video", lambda: put_obj("tenant/t1/folder/fPlain/album/a/taken.mp4", A)),
        (True, "EXEMPT: owner uploads thumbnail", lambda: put_jpeg("tenant/t1/tracks/trTrack/9.jpg", T1)),
        (True, "EXEMPT: owner deletes thumbnail", lambda: delete_obj("tenant/t1/tracks/trTrack/9.jpg", T1)),
    ]
    for expect, label, fn in lock_cases:
        c = fn(); report((c in (200, 204)) if expect else c == 403, c, f"{name}: {label} -> {'ALLOW' if expect else 'DENY'}")

print(f"\n{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
