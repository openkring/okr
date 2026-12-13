import { describe, expect, it, vi } from 'vitest';
import type { WebsiteModel } from '@okr/shared-models';
import { HostingSiteExistsError, HostingSiteIdInvalidError } from './hosting-client';
import {
  normalizeDomain,
  runCreateWebsite,
  runSetWebsiteArchived,
  runUpdateWebsiteOperator,
  type ArchiveDeps,
  type CreateWebsiteDeps,
  type UpdateDeps,
} from './website-admin';

const valid = { tenantId: 'scs', siteId: 'abc', name: 'ABC', domain: 'abc.ch', languages: ['de', 'en'] };

function createDeps(over: Partial<CreateWebsiteDeps> = {}): CreateWebsiteDeps {
  return {
    tenantExists: vi.fn(async () => true),
    siteExists: vi.fn(async () => false),
    createHostingSite: vi.fn(async () => undefined),
    hostingSiteInProject: vi.fn(async () => true),
    hostingSiteClaimed: vi.fn(async () => false),
    writeSite: vi.fn(async () => undefined),
    ...over,
  };
}

describe('runCreateWebsite', () => {
  it('creates the Hosting site, then writes the doc with tenants, hostingSite and no templateVersion', async () => {
    const deps = createDeps();
    const result = await runCreateWebsite(deps, valid);
    expect(result.hostingSite).toBe('abc-website-54aef');
    expect(result.checklist).toHaveLength(4);
    expect(deps.createHostingSite).toHaveBeenCalledWith('abc-website-54aef');
    const [id, doc] = (deps.writeSite as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(id).toBe('abc');
    expect(doc).toMatchObject({ tenants: ['scs'], hostingSite: 'abc-website-54aef', name: 'ABC', domain: 'https://abc.ch', languages: ['de', 'en'] });
    expect(doc).not.toHaveProperty('templateVersion');
    expect(doc).not.toHaveProperty('okey');
  });

  it('refuses a bad siteId, an unknown tenant and an existing doc, without creating a Hosting site', async () => {
    const deps = createDeps({ tenantExists: vi.fn(async () => false) });
    await expect(runCreateWebsite(deps, { ...valid, siteId: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runCreateWebsite(deps, valid)).rejects.toMatchObject({ code: 'failed-precondition' });
    const exists = createDeps({ siteExists: vi.fn(async () => true) });
    await expect(runCreateWebsite(exists, valid)).rejects.toMatchObject({ code: 'already-exists' });
    expect(deps.createHostingSite).not.toHaveBeenCalled();
    expect(exists.createHostingSite).not.toHaveBeenCalled();
  });

  it('refuses missing name and languages without de', async () => {
    await expect(runCreateWebsite(createDeps(), { ...valid, name: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runCreateWebsite(createDeps(), { ...valid, languages: ['en'] })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('fails clearly when the Hosting site cannot be created and writes no doc', async () => {
    const deps = createDeps({ createHostingSite: vi.fn(async () => { throw new Error('403'); }) });
    await expect(runCreateWebsite(deps, valid)).rejects.toMatchObject({ code: 'internal' });
    expect(deps.writeSite).not.toHaveBeenCalled();
  });

  it('adopts an already existing Hosting site (retry after a failed doc write)', async () => {
    const deps = createDeps({ createHostingSite: vi.fn(async () => { throw new HostingSiteExistsError('abc-website-54aef'); }) });
    await expect(runCreateWebsite(deps, valid)).resolves.toMatchObject({ hostingSite: 'abc-website-54aef' });
    expect(deps.writeSite).toHaveBeenCalled();
  });

  it('refuses to adopt a Hosting site of another project or one a website doc already claims', async () => {
    const exists = () => vi.fn(async () => { throw new HostingSiteExistsError('abc-website-54aef'); });
    const foreign = createDeps({ createHostingSite: exists(), hostingSiteInProject: vi.fn(async () => false) });
    await expect(runCreateWebsite(foreign, valid)).rejects.toMatchObject({ code: 'already-exists' });
    expect(foreign.writeSite).not.toHaveBeenCalled();
    const claimed = createDeps({ createHostingSite: exists(), hostingSiteClaimed: vi.fn(async () => true) });
    await expect(runCreateWebsite(claimed, valid)).rejects.toMatchObject({ code: 'already-exists' });
    expect(claimed.writeSite).not.toHaveBeenCalled();
  });

  it('requires a lowercase siteId of at most 40 characters and a safe tenantId', async () => {
    await expect(runCreateWebsite(createDeps(), { ...valid, siteId: 'Abc' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runCreateWebsite(createDeps(), { ...valid, siteId: 'a_b' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runCreateWebsite(createDeps(), { ...valid, siteId: 'a'.repeat(41) })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runCreateWebsite(createDeps(), { ...valid, tenantId: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('maps a Hosting 400 to invalid-argument with Hosting\'s message', async () => {
    const deps = createDeps({ createHostingSite: vi.fn(async () => { throw new HostingSiteIdInvalidError('Hosting POST failed (400): bad id'); }) });
    await expect(runCreateWebsite(deps, valid)).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('bad id') });
  });

  it('maps a concurrent create (gRPC ALREADY_EXISTS) to already-exists', async () => {
    const deps = createDeps({ writeSite: vi.fn(async () => { throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 }); }) });
    await expect(runCreateWebsite(deps, valid)).rejects.toMatchObject({ code: 'already-exists' });
  });

  it('refuses an invalid domain', async () => {
    await expect(runCreateWebsite(createDeps(), { ...valid, domain: 'not a host' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('reports aborted with the hostingSite when the doc write fails after the site was created', async () => {
    const deps = createDeps({ writeSite: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(runCreateWebsite(deps, valid)).rejects.toMatchObject({ code: 'aborted', details: { hostingSite: 'abc-website-54aef' } });
  });
});

describe('normalizeDomain', () => {
  it.each([
    ['abc.ch', 'https://abc.ch'],
    ['ABC.ch', 'https://abc.ch'],
    ['http://Abc.ch/', 'https://abc.ch'],
    ['https://www.abc.ch/impressum?x=1#top', 'https://www.abc.ch'],
    ['', ''],
    [undefined, ''],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });

  it.each(['not a host', 'localhost', 'ftp://abc.ch', 'abc.ch:8080', 'a..ch', '-a.ch', 42])('rejects %s', (input) => {
    expect(() => normalizeDomain(input)).toThrow(expect.objectContaining({ code: 'invalid-argument' }));
  });
});

const SITE = { okey: 'abc', tenants: ['scs'], languages: ['de', 'en'], hostingSite: 'abc-website-54aef' } as unknown as WebsiteModel;

function archiveDeps(site: WebsiteModel | undefined = SITE): ArchiveDeps {
  return {
    loadSite: vi.fn(async () => site),
    isPublishRunning: vi.fn(async () => false),
    setArchived: vi.fn(async () => undefined),
    publish: vi.fn(async () => ({ files: 1, pages: 1, durationMs: 1, problems: [] })),
  };
}

describe('runSetWebsiteArchived', () => {
  it('archives: writes the flag, then publishes with isArchived true and the operator personKey', async () => {
    const deps = archiveDeps();
    await runSetWebsiteArchived(deps, 'p1', { siteId: 'abc', archived: true });
    expect(deps.setArchived).toHaveBeenCalledWith('abc', true);
    const [site, key] = (deps.publish as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(site.isArchived).toBe(true);
    expect(key).toBe('p1');
    const order = [(deps.setArchived as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0], (deps.publish as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]];
    expect(order[0]).toBeLessThan(order[1]);
  });

  it('unarchives: publishes with isArchived false', async () => {
    const deps = archiveDeps({ ...SITE, isArchived: true } as WebsiteModel);
    await runSetWebsiteArchived(deps, 'p1', { siteId: 'abc', archived: false });
    expect((deps.publish as ReturnType<typeof vi.fn>).mock.calls[0][0].isArchived).toBe(false);
  });

  it('refuses with failed-precondition, without writing the flag, while a publish is running', async () => {
    const deps = archiveDeps();
    (deps.isPublishRunning as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    await expect(runSetWebsiteArchived(deps, 'p1', { siteId: 'abc', archived: true })).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(deps.setArchived).not.toHaveBeenCalled();
    expect(deps.publish).not.toHaveBeenCalled();
  });

  it('keeps the flag and returns the problems when the publish is refused', async () => {
    const deps = archiveDeps();
    (deps.publish as ReturnType<typeof vi.fn>).mockResolvedValue({ files: 0, pages: 1, durationMs: 1, problems: [{ code: 'templateMissing' }] });
    const result = await runSetWebsiteArchived(deps, 'p1', { siteId: 'abc', archived: true });
    expect(result.problems).toEqual([{ code: 'templateMissing' }]);
    (deps.publish as ReturnType<typeof vi.fn>).mockResolvedValue({ files: 0, pages: 1, durationMs: 1, problems: [] });
    const silent = await runSetWebsiteArchived(deps, 'p1', { siteId: 'abc', archived: true });
    expect(silent.version).toBeUndefined();
    expect(silent.problems).toHaveLength(1);
  });

  it('refuses a bad siteId, a non-boolean flag and an unknown site', async () => {
    await expect(runSetWebsiteArchived(archiveDeps(), 'p', { siteId: '../x', archived: true })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runSetWebsiteArchived(archiveDeps(), 'p', { siteId: 'abc', archived: 'yes' })).rejects.toMatchObject({ code: 'invalid-argument' });
    const none = archiveDeps(undefined);
    (none.loadSite as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await expect(runSetWebsiteArchived(none, 'p', { siteId: 'abc', archived: true })).rejects.toMatchObject({ code: 'not-found' });
    expect(none.setArchived).not.toHaveBeenCalled();
  });
});

function updateDeps(): UpdateDeps {
  return { loadSite: vi.fn(async () => SITE), update: vi.fn(async () => undefined), now: () => new Date('2026-12-13T10:00:00.000Z') };
}

describe('runUpdateWebsiteOperator', () => {
  it('writes the whitelisted fields and stamps draftChangedAt', async () => {
    const deps = updateDeps();
    await runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { name: 'New', tagline: 'Hi', taglineI18n: { en: 'Hi' }, languages: ['de', 'en', 'fr'] } });
    expect(deps.update).toHaveBeenCalledWith('abc', {
      name: 'New',
      tagline: 'Hi',
      taglineI18n: { en: 'Hi' },
      languages: ['de', 'en', 'fr'],
      draftChangedAt: '2026-12-13T10:00:00.000Z',
    });
  });

  it('refuses an unknown patch key, tenants included', async () => {
    const deps = updateDeps();
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { tenants: ['x'] } })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { name: 'a', hostingSite: 'x' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(deps.update).not.toHaveBeenCalled();
  });

  it('normalises a domain in the patch and refuses an invalid one', async () => {
    const deps = updateDeps();
    await runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { domain: 'Abc.ch/' } });
    expect((deps.update as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({ domain: 'https://abc.ch' });
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { domain: 'x y' } })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('refuses removing a language', async () => {
    const deps = updateDeps();
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { languages: ['de'] } })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(deps.update).not.toHaveBeenCalled();
  });

  it('refuses an empty patch, a blank name, and an unknown site', async () => {
    const deps = updateDeps();
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: {} })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { name: '' } })).rejects.toMatchObject({ code: 'invalid-argument' });
    (deps.loadSite as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await expect(runUpdateWebsiteOperator(deps, { siteId: 'abc', patch: { name: 'x' } })).rejects.toMatchObject({ code: 'not-found' });
  });
});
