/**
 * Planning logic of the spec 1.189 group-folder migration. Pure: no Firestore, tested by
 * migrate-group-folders-1189.test.mjs.
 *
 * A group's folder has the group's okey as its okey (FolderService.ensureGroupFolder). The migration puts every
 * such folder below its tenant's «Gruppen» folder (`<tenantId>-groups`, `groupsFolderKey`) and names it after
 * the group. Files are linked to folders by key (`docs.folderKeys`), never by path, so no file moves: a group's
 * files and sub-folders come along with its folder.
 */

/** Mirrors `groupsFolderKey` / `GROUPS_FOLDER_NAME` in libs/content/folder/util/src/lib/folder.util.ts (a test pins it). */
export const groupsFolderKey = (tenantId) => `${tenantId}-groups`;
export const GROUPS_FOLDER_NAME = 'Gruppen';

export const USAGE = 'Usage: node scripts/migrate-group-folders-1189.mjs [--dry-run | --apply] [--tenant <id>]';

/** CLI args → { apply, tenant } or { error }. Dry run is the default; `--tenant` limits the run to one tenant. */
export function parseArgs(args) {
  let tenant = '';
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tenant') {
      tenant = args[++i] ?? '';
      if (!/^[a-z0-9]+$/.test(tenant)) return { error: USAGE };
    } else rest.push(args[i]);
  }
  if (rest.some((a) => !['--apply', '--dry-run'].includes(a))) return { error: USAGE };
  const apply = rest.includes('--apply');
  if (apply && rest.includes('--dry-run')) return { error: USAGE };
  return { apply, tenant };
}

const arr = (v) => (Array.isArray(v) ? v : []);
const firstTenant = (doc) => arr(doc.tenants)[0] ?? '';
const index = (name, description = '') => [name ? `n:${name}` : '', description ? `d:${description}` : ''].filter(Boolean).join(' ');

/** The tenants that have at least one live group (sorted). */
export function groupTenants(groups) {
  return [...new Set(groups.filter((g) => g.isArchived !== true).map(firstTenant).filter(Boolean))].sort();
}

/**
 * The «Gruppen» folder of a tenant: create it (top level, owned by nobody, no member uploads), or skip when a
 * doc of exactly that shape exists. Archived, foreign-tenant, owned or member-upload docs under the key are a
 * decision by hand: warn (the `folders` create rule reserves `*-groups` keys for content managers since 1.189).
 */
export function planGroupsFolder(tenantId, existing) {
  const id = groupsFolderKey(tenantId);
  if (!existing) {
    return {
      id, action: 'create', reason: `create «${GROUPS_FOLDER_NAME}» for ${tenantId}`,
      doc: {
        name: GROUPS_FOLDER_NAME, title: '', description: '', parents: [], membersMayUpload: false, ownerKey: '',
        coverDocumentKey: '', matrixRoomId: '', tags: '', tenants: [tenantId], isArchived: false, index: index(GROUPS_FOLDER_NAME),
      },
    };
  }
  if (existing.isArchived === true) return { id, action: 'warn', reason: 'archived; not revived' };
  if (!arr(existing.tenants).includes(tenantId)) return { id, action: 'warn', reason: `belongs to [${arr(existing.tenants).join(', ')}]` };
  // Adoption guard: an owner of the «Gruppen» folder may edit and delete it, and member uploads would let anyone
  // drop files at the top of every group's tree. Only the shape this script writes is accepted as «done».
  if ((existing.ownerKey ?? '') !== '') return { id, action: 'warn', reason: `owned by ${existing.ownerKey}; check by hand before adopting it` };
  if (existing.membersMayUpload === true) return { id, action: 'warn', reason: 'member uploads are on; check by hand before adopting it' };
  return { id, action: 'skip', reason: 'exists' };
}

/**
 * A group's folder: `parents[0]` becomes the tenant's «Gruppen» folder (other parents are kept after it), and the
 * name becomes the group's name. The title follows the name only where it repeated the old name (the breadcrumb
 * shows title before name); a deliberate title is left. A folder of another tenant than its group is not touched.
 */
export function planGroupFolder(folder, group) {
  const tenantId = firstTenant(group);
  const base = { id: folder.id };
  if (folder.isArchived === true) return { ...base, action: 'skip', reason: 'archived' };
  if (!arr(folder.tenants).includes(tenantId)) return { ...base, action: 'warn', reason: `folder tenants [${arr(folder.tenants).join(', ')}] do not include the group's ${tenantId}` };
  const target = groupsFolderKey(tenantId);
  const parents = arr(folder.parents);
  const newParents = [target, ...parents.filter((p) => p !== target)];
  const name = (group.name ?? '').trim() || folder.name;
  const set = {};
  if (parents[0] !== target) set.parents = newParents;
  if (folder.name !== name) {
    set.name = name;
    set.index = index(name, folder.description ?? '');
    if (folder.title && folder.title === folder.name) set.title = name;
  }
  if (Object.keys(set).length === 0) return { ...base, action: 'skip', reason: 'below «Gruppen», named after the group' };
  const what = [set.parents ? `parent → ${target}` : '', set.name ? `name «${folder.name}» → «${name}»` : ''].filter(Boolean).join(', ');
  return { ...base, action: 'update', set, reason: what };
}

/**
 * Every plan of a run: per tenant with groups, the «Gruppen» folder; per group with a folder (okey = group okey),
 * that folder. Groups without a folder get one on first use, created below «Gruppen» by the app.
 */
export function planAll({ groups, folders, tenant = '' }) {
  const live = groups.filter((g) => g.isArchived !== true && (!tenant || firstTenant(g) === tenant));
  const foldersById = new Map(folders.map((f) => [f.id, f]));
  const groupsFolders = groupTenants(live).map((t) => planGroupsFolder(t, foldersById.get(groupsFolderKey(t))));
  const groupFolders = live.filter((g) => foldersById.has(g.id)).map((g) => planGroupFolder(foldersById.get(g.id), g));
  const withoutFolder = live.filter((g) => !foldersById.has(g.id)).map((g) => g.id);
  return { groupsFolders, groupFolders, withoutFolder };
}
