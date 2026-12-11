// Avatar doc id + tenants per subject type (spec 2026-12-11-avatar-tenancy §3.1).
//   person                      → `person.<okey>`, the person's tenants (never 'system')
//   org, location               → `<type>.<okey>`, ['system'] (shared by all tenants)
//   group, responsibility, resource → `<tenantId>.<type>.<okey>`, [tenantId]
const SHARED = new Set(['org', 'location']);
const TENANT_OWNED = new Set(['group', 'responsibility', 'resource']);

export function avatarDoc(modelType, okey, tenantId, personTenants) {
  if (modelType === 'person') return { id: `person.${okey}`, tenants: [...(personTenants ?? [tenantId])] };
  if (SHARED.has(modelType)) return { id: `${modelType}.${okey}`, tenants: ['system'] };
  if (TENANT_OWNED.has(modelType)) return { id: `${tenantId}.${modelType}.${okey}`, tenants: [tenantId] };
  throw new Error(`avatarDoc: unknown modelType '${modelType}'`);
}
