/**
 * One-off (2026-12-11): gives every bkg subscription contract imported by
 * import-bkg-subscriptions.mjs its counterparty org — the vendor's contracting legal entity.
 * An existing org (matched by exact name or key) is reused and gets the tenants bka + bkg;
 * a missing one is created for bka + bkg. The org is added as party 'counterparty' and as
 * subscription.vendor; the contract index is recomputed like getContractIndex.
 *
 * Idempotent: orgs are looked up by name first; a contract that already has the counterparty is skipped.
 *
 * Run with:  node scripts/link-bkg-subscription-vendors.mjs            (dry run, the default)
 *            node scripts/link-bkg-subscription-vendors.mjs --apply
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const TENANTS = ['bka', 'bkg'];

/** Vendor legal entities. `key` = reuse that existing org. Sources: vendor terms / imprint / Swiss register (Dec 2026). */
const ORGS = {
  supertext: { name: 'Supertext AG', zip: '8005', taxId: 'CHE-112.927.973', notes: 'Hardturmstrasse 253, 8005 Zürich\nhttps://www.supertext.com' },
  tresorit: { name: 'Tresorit AG', zip: '8005', taxId: 'CHE-349.825.210', notes: 'Pfingstweidstrasse 60b, 8005 Zürich (Sitz laut Nutzungsbedingungen)\nhttps://tresorit.com' },
  dropbox: { name: 'Dropbox International Unlimited Company', zip: '', taxId: '', notes: 'Dublin, Irland — Vertragspartner für Kunden ausserhalb Nordamerikas\nhttps://www.dropbox.com' },
  precht: { name: 'Precht Goat Academy', zip: '', taxId: '', notes: 'Rechtsträger nicht ermittelt (kein Impressum gefunden)\nhttps://goatacademy.org' },
  parallels: { name: 'Parallels International GmbH', zip: '8200', taxId: '', notes: 'Schaffhausen — Vertragspartner laut EULA\nhttps://www.parallels.com' },
  etke: { name: 'Etke, Sociedade Unipessoal, LDA', zip: '', taxId: '', notes: 'Portugal — Betreiber von etke.cc (Matrix-Hosting)\nhttps://etke.cc' },
  hostpoint: { key: 'tm8ukduy5in1ctpcsmgv', name: 'Hostpoint AG' },
  netzone: { name: 'NetZone AG', zip: '5040', taxId: 'CHE-109.613.066', notes: 'Panoramaweg 2, 5040 Schöftland\nhttps://www.netzone.ch' },
  ionos: { name: 'IONOS SE', zip: '', taxId: '', notes: 'Elgendorfer Str. 57, 56410 Montabaur, Deutschland\nhttps://www.ionos.de' },
  bexio: { key: 'XUZFAYvUrOwgc0pFdWJF', name: 'bexio AG' },
  lummi: { key: 'ChGrZiRGKSupNNT97T3p', name: 'Udemy, Inc.' }, // Lummi belongs to Udemy (owner, 2026-12-11); org first created as Blush Design Inc.
  mailtrap: { name: 'Railsware Products Studio LLC', zip: '', taxId: '', notes: 't/a Mailtrap, Delaware (USA)\nhttps://mailtrap.io' },
  what3words: { name: 'what3words Limited', zip: '', taxId: '', notes: 'London, Vereinigtes Königreich\nhttps://what3words.com' },
  coalist: { key: '2vqlzjoy1b1julu2mmy8', name: 'Coalist Genossenschaft' },
  google: { name: 'Google Cloud EMEA Limited', zip: '', taxId: '', notes: 'Dublin, Irland — Vertragspartner Google Cloud / Firebase für EMEA\nhttps://cloud.google.com' },
  firefoo: { name: 'ChatPDF CH GmbH', zip: '6340', taxId: 'CHE-142.709.122 MWST', notes: 'Neugasse 6a, 6340 Baar — Herausgeber von Firefoo\nhttps://firefoo.app' },
  anthropic: { name: 'Anthropic, PBC', zip: '', taxId: '', notes: 'San Francisco (USA)\nhttps://www.anthropic.com' },
  onepassword: { name: 'AgileBits Inc.', zip: '', taxId: '', notes: 'd/b/a 1Password, Toronto (Kanada)\nhttps://1password.com' },
  imgix: { name: 'Zebrafish Labs, Inc.', zip: '', taxId: '', notes: 'd/b/a imgix, San Francisco (USA)\nhttps://www.imgix.com' },
  github: { name: 'GitHub, Inc.', zip: '', taxId: '', notes: 'San Francisco (USA)\nhttps://github.com' },
  apple: { key: 'mp1qxoc3m3rwn26h960f', name: 'Apple Inc.' },
  init7: { name: 'Init7 (Schweiz) AG', zip: '8406', taxId: 'CHE-101.606.393', notes: 'Technoparkstrasse 5, 8406 Winterthur\nhttps://www.init7.net' },
  sms: { name: 'swiss made software GmbH', zip: '4055', taxId: '', notes: 'Burgfelderstrasse 191, 4055 Basel\nhttps://www.swissmadesoftware.org' },
};

/** contract doc id → ORGS entry */
const CONTRACT_VENDOR = {
  'sub_bkg_supertext-essential': 'supertext',
  'sub_bkg_tresorit-business-plus-2users': 'tresorit',
  'sub_bkg_dropbox-bruno-seeclub-org-plus-2tb': 'dropbox',
  'sub_bkg_dropbox-bruno-seeclub-org-basic-5gb': 'dropbox',
  'sub_bkg_dropbox-bruno-bkaiser-ch-plus-2tb': 'dropbox',
  'sub_bkg_dropbox-bruno-bkaiser-ch-basic-2-gb': 'dropbox',
  'sub_bkg_precht-goat-academy-founder-monthly': 'precht',
  'sub_bkg_parallels-desktop-for-mac-pro-1-year': 'parallels',
  'sub_bkg_matrix-baibot-3-bridges-5-hosting-medium-15-voip-5-matrix-5': 'etke',
  'sub_bkg_hostpoint-standard-webhosting': 'hostpoint',
  'sub_bkg_netzone-webhosting-domains': 'netzone',
  'sub_bkg_nextcloud-managed-nextcloud-1-tb': 'ionos',
  'sub_bkg_bexio-scs-advanced': 'bexio',
  'sub_bkg_bexio-bkaiser-advanced': 'bexio',
  'sub_bkg_bexio-bruno-advanced': 'bexio',
  'sub_bkg_lummi-pro': 'lummi',
  'sub_bkg_mailtrap-basic-10k': 'mailtrap',
  'sub_bkg_what3words-basic-api': 'what3words',
  'sub_bkg_coalist-membership': 'coalist',
  'sub_bkg_google-gcp-cloud-hosting-bkaiser-org': 'google',
  'sub_bkg_firefoo-license': 'firefoo',
  'sub_bkg_anthropic-claude-max-5x': 'anthropic',
  'sub_bkg_1password-family-3': 'onepassword',
  'sub_bkg_imgix-starter': 'imgix',
  'sub_bkg_github': 'github',
  'sub_bkg_apple-developer-program': 'apple',
  'sub_bkg_init7': 'init7',
  'sub_bkg_swiss-made-software': 'sms',
};

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const orgIndex = (name, zip) => [`n:${name}`, zip ? `z:${zip}` : '', 'ot:legalEntity'].filter(Boolean).join(' ');
const avatarOf = (key, name) => ({ key, name1: '', name2: name, modelType: 'org', type: '', subType: '', label: '' });

/** Resolve (find or create) each vendor org once; returns ORGS id → avatar. */
async function resolveOrgs() {
  const out = {};
  for (const [id, o] of Object.entries(ORGS)) {
    let ref;
    if (o.key) {
      ref = db.collection('orgs').doc(o.key);
      const snap = await ref.get();
      if (!snap.exists) throw new Error(`org ${o.key} (${o.name}) not found`);
      const missing = TENANTS.filter((t) => !(snap.get('tenants') ?? []).includes(t));
      console.log(`org ${id.padEnd(11)} reuse  ${o.key} ${snap.get('name')}${missing.length ? ` + tenants ${missing}` : ''}`);
      if (APPLY && missing.length) await ref.update({ tenants: FieldValue.arrayUnion(...missing) });
      out[id] = avatarOf(o.key, snap.get('name'));
      continue;
    }
    const hits = (await db.collection('orgs').where('name', '==', o.name).get()).docs.filter((d) => !d.get('isArchived'));
    if (hits.length) {
      const d = hits[0];
      const missing = TENANTS.filter((t) => !(d.get('tenants') ?? []).includes(t));
      console.log(`org ${id.padEnd(11)} found  ${d.id} ${o.name}${missing.length ? ` + tenants ${missing}` : ''}`);
      if (APPLY && missing.length) await d.ref.update({ tenants: FieldValue.arrayUnion(...missing) });
      out[id] = avatarOf(d.id, o.name);
      continue;
    }
    ref = db.collection('orgs').doc();
    const org = {
      name: o.name, type: 'legalEntity', dateOfFoundation: '', dateOfLiquidation: '',
      taxId: o.taxId, notes: o.notes, tags: '', bexioId: '', membershipCategoryKey: 'mcat',
      tenants: TENANTS, isArchived: false, index: orgIndex(o.name, o.zip), favZipCode: o.zip,
    };
    console.log(`org ${id.padEnd(11)} CREATE ${ref.id} ${o.name}`);
    if (APPLY) await ref.set(org);
    out[id] = avatarOf(ref.id, o.name);
  }
  return out;
}

const avatars = await resolveOrgs();
let linked = 0; let skipped = 0;
for (const [contractId, vendorId] of Object.entries(CONTRACT_VENDOR)) {
  const ref = db.collection('contracts').doc(contractId);
  const snap = await ref.get();
  if (!snap.exists) { console.log(`contract ${contractId}: NOT FOUND`); continue; }
  const c = snap.data();
  const avatar = avatars[vendorId];
  if ((c.parties ?? []).some((p) => p.role === 'counterparty' && p.avatar?.key === avatar.key)) { skipped++; continue; }
  const parties = [...(c.parties ?? []), { role: 'counterparty', avatar }];
  const partyNames = parties.map((p) => `${p.avatar?.name1 ?? ''} ${p.avatar?.name2 ?? ''}`.trim()).filter(Boolean).join(' ');
  const patch = {
    parties,
    'subscription.vendor': avatar,
    index: `n:${c.name} t:${c.contractType} nr:${c.contractNumber} p:${partyNames}`,
  };
  console.log(`contract ${contractId.padEnd(66)} ← ${avatar.name2}`);
  if (APPLY) await ref.update(patch);
  linked++;
}
console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN'}: ${linked} contract(s) ${APPLY ? 'linked' : 'to link'}, ${skipped} already linked`);
