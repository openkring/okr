import { describe, expect, it, vi } from 'vitest';

import { ExtractError } from './extract-error';
import { readSite } from './read-site';

type Answer = string | ExtractError;
function setup(answers: Record<string, Answer>, contentType = 'text/html; charset=utf-8') {
  return { fetch: vi.fn(async (url: string) => {
    const answer = answers[url] ?? new ExtractError('gone');
    if (answer instanceof ExtractError) throw answer;
    return { url, movedTo: '', contentType, body: Buffer.from(answer) };
  }) };
}

describe('readSite', () => {
  it('skips an extra page that fails', async () => {
    const fetcher = setup({ 'https://a.org': '<a href="/team">Team</a><a href="/kontakt">Kontakt</a>', 'https://a.org/team': '<p>Anna</p>' });
    expect((await readSite('a.org', fetcher)).pages.map((p) => p.text)).toEqual(['TeamKontakt', 'Anna']);
  });
  it('falls back to http only for a stored http address', async () => {
    const answers = { 'https://a.org': new ExtractError('insecure'), 'http://a.org': '<p>x</p>' };
    expect((await readSite('http://a.org', setup(answers))).pages).toHaveLength(1);
    await expect(readSite('https://a.org', setup(answers))).rejects.toMatchObject({ code: 'insecure' });
  });
  it('does not work around a refusal over http', async () => {
    const fetcher = setup({ 'https://a.org': new ExtractError('refused'), 'http://a.org': '<p>x</p>' });
    await expect(readSite('http://a.org', fetcher)).rejects.toMatchObject({ code: 'refused' });
    expect(fetcher.fetch).toHaveBeenCalledTimes(1);
  });
  it('reports a page without text or of another type', async () => {
    await expect(readSite('a.org', setup({ 'https://a.org': '<div></div>' }))).rejects.toMatchObject({ code: 'noText' });
    await expect(readSite('a.org', setup({ 'https://a.org': '%PDF' }, 'application/pdf'))).rejects.toMatchObject({ code: 'noText' });
    await expect(readSite('  ', setup({}))).rejects.toMatchObject({ code: 'invalid' });
  });
});
