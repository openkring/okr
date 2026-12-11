// Avatar doc id + tenants per subject type (spec 2026-12-11-avatar-tenancy §3.1).
//   person                      → `person.<okey>`, the person's tenants (never 'system' or '')
//   org, location               → `<type>.<okey>`, ['system'] (shared by all tenants)
//   group, responsibility, resource → `<tenantId>.<type>.<okey>`, [tenantId]
const SHARED = new Set(['org', 'location']);
const TENANT_OWNED = new Set(['group', 'responsibility', 'resource']);
const TYPES = new Set(['person', ...SHARED, ...TENANT_OWNED]);

export function avatarDoc(modelType, okey, tenantId, personTenants) {
  if (modelType === 'person') {
    const own = (personTenants ?? []).filter((t) => t && t !== 'system');
    return { id: `person.${okey}`, tenants: own.length > 0 ? own : [tenantId] };
  }
  if (SHARED.has(modelType)) return { id: `${modelType}.${okey}`, tenants: ['system'] };
  if (TENANT_OWNED.has(modelType)) {
    // the id prefix is the tenant: a dotted or type-named one would parse as another shape
    if (!tenantId || tenantId.includes('.') || TYPES.has(tenantId)) throw new Error(`avatarDoc: invalid tenant id '${tenantId}'`);
    return { id: `${tenantId}.${modelType}.${okey}`, tenants: [tenantId] };
  }
  throw new Error(`avatarDoc: unknown modelType '${modelType}'`);
}
