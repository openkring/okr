#!/usr/bin/env python3
"""
Firebase Storage security-rules tests for bk2 (storage.rules).

Runs against the Storage + Firestore emulators together (the rules call
firestore.get to read the caller's users/{uid} doc). Verifies tenant isolation
across the three storage prefixes (tenant/, tenants/, bare {tenantId}/.../documents/),
the public logo/ assets, function-owned generated-docs/, and default-deny.

Run via firestore-rules-tests/run.sh, or directly:
    node scripts/build-rules.mjs && firebase emulators:exec --only firestore,storage --project bkaiser-org \
        "python3 firestore-rules-tests/storage.test.py"

Note: content-type allowlisting is intentionally not enforced by the rules
(see the NOTE in storage.rules), and the Storage emulator does not populate
request.resource.contentType anyway — so these tests cover tenant isolation,
the size-gated write path, prefix routing, and default-deny.
"""
import os, json, base64, urllib.request, urllib.error, urllib.parse

FS = os.environ.get("FIRESTORE_EMULATOR_HOST")
ST = os.environ.get("FIREBASE_STORAGE_EMULATOR_HOST")
if not FS or not ST:
    raise SystemExit("Run via firebase emulators:exec --only firestore,storage (see README).")
PROJ = os.environ.get("RULES_TEST_PROJECT", "bkaiser-org")
BUCKET = f"{PROJ}.appspot.com"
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

def seed_user(uid, d):
    body = {"fields": {k: fsval(v) for k, v in d.items()}}
    r = urllib.request.Request(f"{FS_BASE}/users?documentId={uid}", data=json.dumps(body).encode(),
                               headers={"Content-Type": "application/json", "Authorization": "Bearer owner"},
                               method="POST")
    try:
        urllib.request.urlopen(r)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"seed {uid} failed {e.code}: {e.read().decode()}")

def set_lock(doc):
    """security/lock (spec 1.228 §4.9): the doc is the lock, whatever it holds; None deletes it."""
    data = None if doc is None else json.dumps({"fields": {k: fsval(v) for k, v in doc.items()}}).encode()
    r = urllib.request.Request(f"{FS_BASE}/security/lock", data=data, method="DELETE" if data is None else "PATCH",
                               headers={"Content-Type": "application/json", "Authorization": "Bearer owner"})
    urllib.request.urlopen(r)

def get_obj(path, token=None):
    enc = urllib.parse.quote(path, safe="")
    hdr = {"Authorization": f"Bearer {token}"} if token else {}
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o/{enc}", headers=hdr, method="GET")
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code

def put_obj(path, token=None, ctype="image/png", data=b"x"):
    enc = urllib.parse.quote(path, safe="")
    hdr = {"Content-Type": ctype}
    if token: hdr["Authorization"] = f"Bearer {token}"
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o?name={enc}", data=data, headers=hdr, method="POST")
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code

def put_as(path, token, uploaded_by):
    """Upload with the custom metadata the app writes (multipart, like the SDK)."""
    meta = {"name": path, "contentType": "image/png"}
    if uploaded_by is not None: meta["metadata"] = {"uploadedBy": uploaded_by}
    body = (f"--b\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{json.dumps(meta)}\r\n"
            "--b\r\nContent-Type: image/png\r\n\r\nx\r\n--b--").encode()
    hdr = {"Content-Type": "multipart/related; boundary=b", "X-Goog-Upload-Protocol": "multipart",
           "Authorization": f"Bearer {token}"}
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o?name={urllib.parse.quote(path, safe='')}",
                               data=body, headers=hdr, method="POST")
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code

def patch_meta(path, token, metadata):
    hdr = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o/{urllib.parse.quote(path, safe='')}",
                               data=json.dumps({"metadata": metadata}).encode(), headers=hdr, method="PATCH")
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code

def uploaded_by(path):
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o/{urllib.parse.quote(path, safe='')}",
                               headers={"Authorization": "Bearer owner"})
    return json.load(urllib.request.urlopen(r)).get("metadata", {}).get("uploadedBy")

def del_obj(path, token=None):
    enc = urllib.parse.quote(path, safe="")
    hdr = {"Authorization": f"Bearer {token}"} if token else {}
    r = urllib.request.Request(f"http://{ST}/v0/b/{BUCKET}/o/{enc}", headers=hdr, method="DELETE")
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code


seed_user("uidA", {"tenants": ["t1"], "roles": {}})
seed_user("uidB", {"tenants": ["t2"], "roles": {"admin": True}})
# tenant settings images (tenant/<id>/app/): written by an admin of the tenant only
seed_user("uidC", {"tenants": ["t1"], "roles": {"privileged": True}})
seed_user("uidD", {"tenants": ["t1"], "roles": {"admin": True}})
A, B, C, D = jwt("uidA"), jwt("uidB"), jwt("uidC"), jwt("uidD")
APP_OBJ = "tenant/t1/app/welcome-20261124101500.png"
for name in (APP_OBJ, "tenant/t1/app/old-1.png", "tenant/t1/app/old-2.png", "tenant/t1/app/old-3.png", "tenant/t1/section/old.png"):
    if put_obj(name, "owner") != 200:
        raise SystemExit(f"could not seed {name}")

# privacy 1.19 Phase 5B (D-P5-1): a real export artifact in the CF-only prefix. Seeded
# with the emulator's owner token (rules-bypassing, like the Admin SDK the CF uses), so
# the read denials below are exercised against an object that actually exists.
PRIVATE_OBJ = "tenant/t1/private/exports/uidA/20260729-abc.zip"
if put_obj(PRIVATE_OBJ, "owner") != 200:
    raise SystemExit("could not seed the private export artifact")

# read: allowed -> 404 (missing) ; denied -> 403
read_cases = [
    ("anon GET tenant/t1 -> DENY",            False, "tenant/t1/x.pdf", None),
    ("uidA GET tenant/t1 (own) -> ALLOW",     True,  "tenant/t1/x.pdf", A),
    ("uidA GET tenant/t2 (other) -> DENY",    False, "tenant/t2/x.pdf", A),
    ("uidB(admin t2) GET tenant/t2 -> ALLOW", True,  "tenant/t2/x.pdf", B),
    ("uidB(admin t2) GET tenant/t1 -> DENY",  False, "tenant/t1/x.pdf", B),
    ("uidA GET tenants/t1 esign -> ALLOW",    True,  "tenants/t1/esign/x.pdf", A),
    ("uidA GET t1/p/k/documents -> ALLOW",    True,  "t1/person/k/documents/x.pdf", A),
    ("uidA GET t2/p/k/documents -> DENY",     False, "t2/person/k/documents/x.pdf", A),
    ("anon GET logo (public) -> ALLOW",       True,  "logo/icons/x.svg", None),
    ("uidA GET unknown prefix -> DENY",       False, "random/x", A),
    ("uidA(member) GET t1 app/ image -> ALLOW", True, "tenant/t1/app/missing.png", A),
    ("uidB(admin t2) GET t1 app/ image -> DENY", False, "tenant/t1/app/missing.png", B),
    # spec 1.210: donor receipts sit here, so only the owner, privileged and treasurers of the tenant
    ("uidA GET own generated-docs -> ALLOW",  True,  "generated-docs/t1/uidA/x.pdf", A),
    ("uidA GET another user's generated-docs -> DENY", False, "generated-docs/t1/u/x.pdf", A),
    ("uidB(admin t2) GET t1 generated-docs -> DENY", False, "generated-docs/t1/uidA/x.pdf", B),
    # privacy 1.19 Phase 5B (D-P5-1): the export ZIPs hold AHV, dob and IBAN in plaintext.
    # No client may read them — not the owner of the export, not a tenant admin. They are
    # served exclusively through the 15-minute signed URL exportMyData returns.
    ("uidA GET own export ZIP -> DENY",       False, PRIVATE_OBJ, A),
    ("uidB(admin t2) GET t1 export ZIP -> DENY", False, PRIVATE_OBJ, B),
    ("anon GET export ZIP -> DENY",           False, PRIVATE_OBJ, None),
    # website template sets are admin-SDK only
    ("uidB(admin) GET website template -> DENY", False, "websites/scs/templates/v1/layout.hbs", B),
    ("anon GET website template -> DENY",     False, "websites/scs/templates/v1/layout.hbs", None),
]
# write(create): allowed -> 200 ; denied -> 403
write_cases = [
    ("uidA PUT tenant/t1 -> ALLOW",         True,  "tenant/t1/a.png", A),
    ("uidA PUT tenant/t2 -> DENY",          False, "tenant/t2/a.png", A),
    ("anon PUT tenant/t1 -> DENY",          False, "tenant/t1/a.png", None),
    ("uidA PUT tenants/t1 esign -> ALLOW",  True,  "tenants/t1/esign/a.pdf", A),
    ("uidA PUT t1/p/k/documents -> ALLOW",  True,  "t1/person/k/documents/a.pdf", A),
    ("uidA PUT forms/fk -> ALLOW",          True,  "forms/fk/a.enc", A),
    ("uidA PUT logo (not priv) -> DENY",    False, "logo/icons/a.svg", A),
    ("uidB(admin) PUT logo -> ALLOW",       True,  "logo/icons/a.svg", B),
    ("uidA PUT generated-docs -> DENY",     False, "generated-docs/t1/u/a.pdf", A),
    ("uidA PUT unknown prefix -> DENY",     False, "random/a", A),
    # nobody may plant or overwrite anything in the CF-only prefix
    ("uidA PUT into private/ -> DENY",      False, "tenant/t1/private/exports/uidA/x.zip", A),
    ("uidA PUT private/ (any depth) -> DENY", False, "tenant/t1/private/x.zip", A),
    ("uidB(admin) PUT website template -> DENY", False, "websites/scs/templates/v1/layout.hbs", B),
    # tenant settings images: create and overwrite (update) need admin of that tenant
    ("uidA(member) PUT new app/ image -> DENY",       False, "tenant/t1/app/welcome-new.png", A),
    ("uidA(member) overwrite app/ image -> DENY",     False, APP_OBJ, A),
    ("uidC(privileged) PUT app/ image -> DENY",       False, "tenant/t1/app/welcome-new.png", C),
    ("uidC(privileged) overwrite app/ image -> DENY", False, APP_OBJ, C),
    ("anon PUT app/ image -> DENY",                   False, "tenant/t1/app/welcome-new.png", None),
    ("uidB(admin t2) PUT t1 app/ image -> DENY",      False, "tenant/t1/app/welcome-new.png", B),
    ("uidD(admin t1) PUT new app/ image -> ALLOW",    True,  "tenant/t1/app/welcome-new.png", D),
    ("uidD(admin t1) overwrite app/ image -> ALLOW",  True,  APP_OBJ, D),
    ("uidA(member) PUT another sub (section) -> ALLOW", True, "tenant/t1/section/a.png", A),
]
# delete: allowed -> 204 ; denied -> 403
delete_cases = [
    ("uidA(member) DELETE app/ image -> DENY",        False, APP_OBJ, A),
    ("uidC(privileged) DELETE app/ image -> DENY",    False, APP_OBJ, C),
    ("uidB(admin t2) DELETE t1 app/ image -> DENY",   False, APP_OBJ, B),
    ("anon DELETE app/ image -> DENY",                False, APP_OBJ, None),
    ("uidD(admin t1) DELETE app/ image -> ALLOW",     True,  "tenant/t1/app/old-1.png", D),
    ("uidA(member) DELETE another sub (section) -> ALLOW", True, "tenant/t1/section/old.png", A),
]

passed = failed = 0
for label, expect, path, tok in read_cases:
    c = get_obj(path, tok); ok = (c == 404) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'} [{c}] {label}")
for label, expect, path, tok in write_cases:
    c = put_obj(path, tok); ok = (c == 200) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'} [{c}] {label}")
for label, expect, path, tok in delete_cases:
    c = del_obj(path, tok); ok = (c in (200, 204)) == expect
    passed += ok; failed += not ok
    print(f"{'PASS' if ok else 'FAIL'} [{c}] {label}")

# One cap for every file, album videos included: 100 MB (spec 1.32 §7.1b).
MB100 = 100 * 1024 * 1024
for path, ctype in (("tenant/t1/document/big.pdf", "application/pdf"), ("tenant/t1/section/s1/album/a/big.mp4", "video/mp4")):
    for size, want in ((MB100, 200), (MB100 + 1, 403)):
        c = put_obj(path, A, ctype, b"x" * size); ok = c == want
        passed += ok; failed += not ok
        print(f"{'PASS' if ok else 'FAIL'} [{c}] uidA PUT {path} with {size} bytes -> {'ALLOW' if want == 200 else 'DENY'}")

# `uploadedBy` decides whose consent sends the content to Google AI (1.179): it is the caller's own uid or absent, also
# when a file is overwritten. uidA uploaded each file; uidC is another member of the same tenant.
def owned(path):
    assert put_as(path, A, "uidA") == 200 and uploaded_by(path) == "uidA", f"could not seed {path}"
    return path
for prefix in ("tenant/t1/document/", "tenant/t1/ocr/expense/e1/", "tenants/t1/esign/", "t1/person/k/documents/"):
    uploader_cases = [
        (False, "new file in another member's name", lambda p: put_as(p + "n1.png", C, "uidA")),
        (True,  "new file in the own name", lambda p: put_as(p + "n2.png", C, "uidC")),
        (True,  "new file without uploader", lambda p: put_as(p + "n3.png", C, None)),
        (False, "overwrite keeping the first uploader", lambda p: put_as(owned(p + "o1.png"), C, "uidA")),
        (True,  "overwrite in the own name", lambda p: put_as(owned(p + "o2.png"), C, "uidC")),
        (True,  "overwrite without uploader", lambda p: put_as(owned(p + "o3.png"), C, None)),
        (True,  "the uploader overwrites the own file", lambda p: put_as(owned(p + "o4.png"), A, "uidA")),
        (True,  "the uploader changes the metadata", lambda p: patch_meta(owned(p + "m1.png"), A, {"width": "1"})),
        (False, "another member changes the metadata, uploader kept", lambda p: patch_meta(owned(p + "m2.png"), C, {"width": "1"})),
    ]
    for expect, label, run in uploader_cases:
        c = run(prefix); ok = (c == 200) == expect and c in (200, 403)
        passed += ok; failed += not ok
        print(f"{'PASS' if ok else 'FAIL'} [{c}] {prefix}: {label} -> {'ALLOW' if expect else 'DENY'}")
# without an uploader left behind, nobody's consent covers the new content
c = uploaded_by("tenant/t1/document/o3.png"); ok = c is None
passed += ok; failed += not ok
print(f"{'PASS' if ok else 'FAIL'} overwrite without uploader leaves none ({c})")

# The project write lock: member and tenant admin writes stop, the operator (admin of exactly ['bka']) and reads go on.
# (want while locked, label, fn); without the lock doc every write is allowed.
seed_user("uidOp", {"tenants": ["bka"], "roles": {"admin": True}})
OP = jwt("uidOp")
for state, name in [({"readOnly": True}, "locked"), (None, "no lock doc"), ({}, "empty lock doc"), ({"readOnly": False}, "readOnly false")]:
    for p in ("tenant/t1/section/lk.png", "tenants/t1/esign/lk.pdf", "tenant/bka/section/lk.png"):
        assert put_obj(p, "owner") == 200
    set_lock(state)
    is_open = state is None
    lock_cases = [
        (is_open, "uidA PUT tenant/t1", put_obj("tenant/t1/section/lk1.png", A)),
        (is_open, "uidA PUT album video", put_obj("tenant/t1/section/s1/album/a/lk.mp4", A, "video/mp4")),
        (is_open, "uidA PUT tenants/t1 esign", put_obj("tenants/t1/esign/lk1.pdf", A)),
        (is_open, "uidA PUT t1/p/k/documents", put_obj("t1/person/k/documents/lk.pdf", A)),
        (is_open, "uidA PUT forms/fk", put_obj("forms/fk/lk.enc", A)),
        (is_open, "uidD(admin t1) PUT app/ image", put_obj("tenant/t1/app/lk.png", D)),
        (is_open, "uidB(admin t2) PUT logo", put_obj("logo/icons/lk.svg", B)),
        (is_open, "uidA DELETE tenant/t1", del_obj("tenant/t1/section/lk.png", A)),
        (is_open, "uidA DELETE tenants/t1 esign", del_obj("tenants/t1/esign/lk.pdf", A)),
        (True, "operator PUT tenant/bka", put_obj("tenant/bka/section/lk1.png", OP)),
        (True, "operator PUT logo", put_obj("logo/icons/lk2.svg", OP)),
        (True, "operator DELETE tenant/bka", del_obj("tenant/bka/section/lk.png", OP)),
        (True, "uidA GET tenant/t1 (missing object)", get_obj("tenant/t1/missing.pdf", A)),
    ]
    for expect, label, c in lock_cases:
        ok = (c != 403) == expect and c in (200, 204, 403, 404)
        passed += ok; failed += not ok
        print(f"{'PASS' if ok else 'FAIL'} [{c}] {name}: {label} -> {'ALLOW' if expect else 'DENY'}")

print(f"\n{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
