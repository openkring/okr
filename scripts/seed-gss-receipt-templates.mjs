/**
 * One-off: two templates of the GSS receipt. The PDF «GSS Gönnerbestätigung» lists every payment with its date and type;
 * the mail «GSS definitive Gönnerbestätigung» names the year. Each gets a new version as a copy of its live one;
 * refuses when another version is live.
 *   node scripts/seed-gss-receipt-templates.mjs            # dry run
 *   node scripts/seed-gss-receipt-templates.mjs --apply    # write
 */
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const BY = 'seed-gss-receipt-templates';

const CSS = `  /* ---- Payments: date, type, amount ---- */
  .payments {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 7mm;
  }

  .payments th {
    font-weight: 400;
    text-align: left;
    border-bottom: 0.3mm solid var(--hairline);
    padding: 0 0 1.5mm 0;
  }

  .payments td {
    padding: 1.5mm 0 0 0;
  }

  .payments th:first-child {
    width: 42mm;
  }

  .payments .amount {
    text-align: right;
    white-space: nowrap;
  }

  .payments tr.total td {
    font-weight: 700;
    padding-top: 3mm;
  }

`;

const TABLE = `    {{#if payments}}
    <table class="payments">
      <thead>
        <tr><th>Datum</th><th>Art</th><th class="amount">Betrag</th></tr>
      </thead>
      <tbody>
        {{#each payments}}
        <tr><td>{{date}}</td><td>{{label}}</td><td class="amount">CHF {{amount}}</td></tr>
        {{/each}}
        <tr class="total"><td>Total</td><td></td><td class="amount">CHF {{total}}</td></tr>
      </tbody>
    </table>
    {{else}}
`;

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`expected exactly once: ${from.slice(0, 40)}`);
  return text.replace(from, () => to);
}

/** Version 6 with the payment table and the new wording; without `payments` the single date and amount stay. */
export function withPayments(html) {
  let out = replaceOnce(html, '  .legal {', `${CSS}  .legal {`);
  out = replaceOnce(out, 'finanzielle Unterstützung des Jugendsports im Seeclub Stäfa.</p>', 'finanzielle Unterstützung an den Gönnerverein Seeclub Stäfa (GSS).</p>');
  out = replaceOnce(out, 'bestätigen wir gerne deine Zuwendung</p>', 'bestätigen wir gerne deinen Beitrag</p>');
  out = replaceOnce(out, 'Mit freundlichen Grüssen und bestem Dank,', 'Herzliche Grüsse,');
  out = replaceOnce(out, '    <div class="field">\n      <div class="label">Datum:', `${TABLE}    <div class="field">\n      <div class="label">Datum:`);
  return replaceOnce(out, '    <p class="legal">', '    {{/if}}\n\n    <p class="legal">');
}

/** «deinen Beitrag» instead of «deine Zuwendungen», and «im vergangenen Jahr» becomes the year of the receipt; a mail without `receiptYear` keeps the old wording. */
export function withReceiptWording(half) {
  const out = replaceOnce(half, 'für deine Zuwendungen an den', 'für deinen Beitrag an den');
  return replaceOnce(out, 'im vergangenen Jahr', '{{#if receiptYear}}im Jahr {{receiptYear}}{{else}}im vergangenen Jahr{{/if}}');
}

const PAYMENTS = [
  { date: '07.05.2026', label: 'Mitgliederbeitrag', amount: '500.00' },
  { date: '09.11.2026', label: 'Spende', amount: '1’000.00' },
];

const CHANGES = [
  {
    key: 'gss-spendenbestaetigung', from: 6, changelog: 'Jede Zahlung mit Datum und Art statt nur Datum und Total, neue Formulierungen',
    version: (v) => ({ html: withPayments(v.html) }),
    doc: (d) => ({
      sampleData: JSON.stringify({ ...JSON.parse(d.sampleData), year: '2026', date: '09.11.2026', amount: '1’500.00', total: '1’500.00', payments: PAYMENTS }, null, 2),
    }),
  },
  {
    key: 'email-layout-gss-goennerbestaetigung_scs', from: 3, changelog: '«deinen Beitrag» statt «deine Zuwendungen», das Jahr der Bestätigung statt «im vergangenen Jahr»',
    version: (v) => ({ html: withReceiptWording(v.html), text: withReceiptWording(v.text) }),
    doc: () => ({}),
  },
];

async function main() {
  const apply = process.argv.includes('--apply');
  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const d = new Date();
  const now = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  await db.runTransaction(async (tx) => {
    const writes = [];
    for (const { key, from, changelog, version, doc } of CHANGES) {
      const ref = db.doc(`templates/${key}`);
      const next = from + 1;
      const [live, source, taken] = await Promise.all(
        [ref, ref.collection('versions').doc(String(from)), ref.collection('versions').doc(String(next))].map((x) => tx.get(x)));
      const data = live.data();
      if (data?.currentVersion !== from || data.draftVersion || taken.exists) throw new Error(`${key}: version ${from} is not the live one, or a newer version or a draft exists`);
      writes.push(() => {
        tx.create(taken.ref, {
          ...source.data(), ...version(source.data()), version: next, status: 'published', changelog,
          createdAt: now, createdBy: BY, publishedAt: now, publishedBy: BY,
        });
        tx.update(ref, { ...doc(data), currentVersion: next, updatedAt: now, updatedBy: BY });
      });
      version(source.data());
      console.log(`PUBLISH  ${key} v${next}: ${changelog}`);
    }
    if (apply) writes.forEach((write) => write());
  });
  console.log(apply ? 'Written.' : 'Dry run, nothing written. Pass --apply to write.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
