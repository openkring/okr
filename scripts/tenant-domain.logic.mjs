/**
 * Pure logic of the tenant-domain runbook script (spec 1.186, Task 9). No I/O: unit-tested in
 * `tenant-domain.test.mjs`, used by `tenant-domain.mjs`.
 *
 * INFOMANIAK ENDPOINTS PINNED HERE (https://developer.infomaniak.com/docs/api, read 2026-11-29)
 * Base https://api.infomaniak.com, `Authorization: Bearer <token>`, JSON bodies, envelope
 * { result: 'success'|'error'|'asynchronous', data }. Rate limit 60 requests/minute.
 *
 *   Domain check   POST /2/domains/accounts/{account}/check          body { domain, with_option_prices? }
 *                  data { domain, is_available, need_transfer, status, is_premium } (booleans arrive as strings)
 *   Domain create  POST /2/domains/accounts/{account}/create         PREPAID payment. body { domain, registration_period,
 *                  amount_total_excl_tax (must equal the calculated price or the call fails), address?, contacts?
 *                  { owner, admin, tech, billing }: contact ids (integers), additional_fields?, with_options? }
 *   Retry create   POST /2/domains/accounts/{account}/create/{domain}   body { additional_fields?, contact_fields? }
 *   Domain transfer POST /2/domains/accounts/{account}/transfer      PREPAID. body { domain, amount_total_excl_tax,
 *                  additional_fields { auth_code (max 64) }, contacts { owner, admin, tech, billing } (ids),
 *                  nameserver_choice 'keep'|'infomaniak'|'custom', nameservers?, address?, with_options? }
 *                  NOTE: the brief named `.../transfer/{domain}`; that path is "Retry Transfer Domain"
 *                  (body { additional_fields: { auth_code }, contact_fields }), used for `order --retry`.
 *   Contact create POST /2/domains/accounts/{account}/contacts       body { type 'Association'|'Organization'|'Other'|'Person',
 *                  first_name, last_name, company?, street1, street2?, postal_code, city, state?, country_code (ISO-2),
 *                  email, phone (+41.223456789), language }   data: Contact with `id`
 *   Zone show      GET    /2/zones/{zone}?with=records           data { id, fqdn, dnssec, nameservers }
 *   Records list   GET    /2/zones/{zone}/records                data: [{ id, source, type, ttl, target, updated_at }]
 *                  (paged via ?page=: envelope fields total/page/pages/items_per_page)
 *   Record create  POST   /2/zones/{zone}/records                body { type, source?, target, ttl (60..86400) }
 *                  types: A AAAA CAA CNAME DNAME DS MX NS SMIMEA SRV SSHFP TLSA TXT
 *   Record update  PUT    /2/zones/{zone}/records/{record}       body { target?, ttl? }  (type and source cannot change)
 *   Record delete  DELETE /2/zones/{zone}/records/{record}
 *   Mailbox create POST   /1/mail_hostings/{service_mail}/mailboxes  body { mailbox_name (max 64), target? 'current_user'|
 *                  'ksuite_user'|'other_user', note?, link_to_current_user? }   (no password field)
 *
 * NOT PINNED (the docs do not say, or the endpoint was not found; the CLI stops with a clear message instead of guessing):
 *   - creating a Mail Service (mail hosting) for a domain, and looking up its id: the Service Mail group has no
 *     list/create. `GET /1/products?with=fqdn` exists but its Product shape and filters are undocumented.
 *     The operator creates the mail service in the Infomaniak Manager and passes `--mail-hosting-id`.
 *   - the record `source` spelling of the apex (we send '' and leave `source` out), whether a CNAME/MX `target` carries a
 *     trailing dot, and whether the MX priority sits inside `target` ("5 host"). We send the zone-file form; compare
 *     the first `zone --dry-run` against an existing zone (`GET /2/zones/{zone}/records`) before the first real write.
 *   - the DKIM key: it is per mail hosting. Until `--dkim-selector` and `--dkim-value` are given `zone` refuses to write.
 *   - quoting of TXT values (we send them unquoted), `target: 'current_user'` for the mailbox and the password-less mailbox
 *     (no way to set a password through this call), and the shape of the Created Mailbox response.
 *   - a rejected order leaves its freshly created contacts orphaned at Infomaniak (they are created before the order).
 *   - OWNER CHECK: the SPF ends in `-all` (hard fail); the tenant owner confirms no other sender (newsletter tool, website
 *     forms) mails from the domain before the first `zone` write.
 *   - MX host and SPF include are Infomaniak's published mail-DNS values as known on 2026-11-29 (mta-gw.infomaniak.ch,
 *     spf.infomaniak.ch); they could not be re-read in the API reference. Verify against the Manager's DNS assistant.
 */

export const MX_TARGET = '5 mta-gw.infomaniak.ch.';
export const SPF_INFOMANIAK = 'include:spf.infomaniak.ch';
export const SPF_MAILTRAP = 'include:_spf.smtp.mailtrap.live';
export const DMARC = 'v=DMARC1; p=quarantine';
export const DKIM_PLACEHOLDER = 'DKIM_PLACEHOLDER_SET_FROM_INFOMANIAK_MANAGER';
export const DEFAULT_TTL = 3600;

const withDot = (host) => (host.endsWith('.') ? host : `${host}.`);

/** @returns {{ type: string, source: string, target: string, ttl: number }[]} */
export function buildZoneRecords({ domain, websiteIps, appTarget, hostingTxt, mailtrap = false, dkim, ttl = DEFAULT_TTL }) {
  const rec = (type, source, target) => ({ type, source, target, ttl });
  const records = [
    ...websiteIps.map((ip) => rec('A', '', ip)),
    rec('CNAME', 'www', withDot(domain)),
    rec('CNAME', 'app', withDot(appTarget)),
    rec('TXT', '', hostingTxt),
    rec('MX', '', MX_TARGET),
    rec('TXT', '', `v=spf1 ${SPF_INFOMANIAK}${mailtrap ? ` ${SPF_MAILTRAP}` : ''} -all`),
    rec('TXT', '_dmarc', DMARC),
  ];
  if (dkim) records.push(rec('TXT', `${dkim.selector}._domainkey`, dkim.value));
  return records;
}

/** True when the DKIM flags do not carry a real key; `zone --dry-run` tolerates it, the real write refuses. */
export function dkimMissing(flags) {
  const sel = flags['dkim-selector'];
  const val = flags['dkim-value'];
  return typeof sel !== 'string' || !sel || typeof val !== 'string' || !val || val.includes(DKIM_PLACEHOLDER);
}

/** The slot a record occupies; undefined = not managed by this script (e.g. a Google site verification TXT, NS, SOA). */
function slotOf(r) {
  const src = r.source === '@' ? '' : (r.source ?? '');
  if (r.type === 'A' && src === '') return { key: 'A', multi: true };
  if (r.type === 'MX' && src === '') return { key: 'MX', multi: true };
  if (r.type === 'CNAME' && (src === 'www' || src === 'app')) return { key: `CNAME:${src}`, multi: false };
  if (r.type === 'TXT') {
    if (src === '' && /^v=spf1\b/i.test(r.target)) return { key: 'TXT:spf', multi: false };
    if (src === '' && /^hosting-site=/i.test(r.target)) return { key: 'TXT:hosting', multi: false };
    if (src === '_dmarc') return { key: 'TXT:dmarc', multi: false };
    if (src.endsWith('._domainkey')) return { key: `TXT:dkim:${src}`, multi: false };
  }
  return undefined;
}

const norm = (r) => (r.type === 'TXT' ? r.target.trim() : r.target.trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, ' '));

/**
 * Plan the writes. Only managed slots are touched. Multi-valued slots (A, MX) are matched value by value; single-valued slots
 * are updated in place when their value differs (PUT changes target/ttl only, so the slot's type and source stay).
 * @returns {{ add: object[], update: { id: number, target: string, ttl: number }[], remove: object[] }}
 */
export function diffRecords(current, wanted) {
  const add = [];
  const update = [];
  const remove = [];
  const keys = new Set();
  const bySlot = (list) => {
    const m = new Map();
    for (const r of list) {
      const s = slotOf(r);
      if (!s) continue;
      keys.add(s.key);
      m.set(s.key, [...(m.get(s.key) ?? []), { r, multi: s.multi }]);
    }
    return m;
  };
  const cur = bySlot(current);
  for (const r of wanted) {
    if (!slotOf(r)) throw new Error(`wanted record ${r.type} ${r.source || '@'} is outside every managed slot`);
  }
  const want = bySlot(wanted);
  for (const key of keys) {
    const c = cur.get(key) ?? [];
    const w = want.get(key) ?? [];
    const multi = (c[0] ?? w[0]).multi;
    if (multi) {
      const left = [...c];
      for (const { r } of w) {
        const i = left.findIndex((x) => norm(x.r) === norm(r));
        if (i >= 0) left.splice(i, 1);
        else add.push(r);
      }
      remove.push(...left.map((x) => x.r));
    } else if (w.length) {
      const target = w[0].r;
      const exact = c.find((x) => norm(x.r) === norm(target));
      if (exact) remove.push(...c.filter((x) => x !== exact).map((x) => x.r));
      else if (c.length) {
        update.push({ id: c[0].r.id, target: target.target, ttl: target.ttl });
        remove.push(...c.slice(1).map((x) => x.r));
      } else add.push(target);
    }
    // a managed slot that is present but not wanted (single-valued, e.g. DKIM when not requested) is left alone
  }
  return { add, update, remove };
}

/** @returns {'register'|'transfer'|'unavailable'} from a `check` response (booleans may arrive as strings). */
export function orderAction(check) {
  const yes = (v) => v === true || v === 'true';
  if (yes(check.is_premium)) return 'unavailable';
  if (yes(check.is_available)) return 'register';
  if (yes(check.need_transfer)) return 'transfer';
  return 'unavailable';
}

/** `order --retry` never calls `check` (the domain is already ordered): the action comes from `--transfer`. */
export function resolveOrderAction(flags, check) {
  if (flags.retry) return flags.transfer ? 'transfer' : 'register';
  return orderAction(check);
}
