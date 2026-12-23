import { describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';

import { DRAWING_INLINE_IMAGES_MAX_BYTES, DRAWING_INLINE_MAX_PICTURES } from '@okr/instruments-vectordraw-util';

const world = vi.hoisted(() => ({
  drawing: undefined as Record<string, unknown> | undefined,
  download: vi.fn<(opts?: unknown) => Promise<Buffer[]>>(async () => [Buffer.from('<svg/>')]),
  getMetadata: vi.fn(async () => [{ size: 1000, generation: '7' } as { size: number; generation?: string; contentEncoding?: string }]),
  fileOptions: [] as unknown[],
}));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => ({
    collection: () => ({ doc: () => ({ get: async () => ({ exists: !!world.drawing, data: () => world.drawing }) }) }),
  }),
}));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({
    name: 'okr-bucket',
    file: (_path: string, options?: unknown) => {
      world.fileOptions.push(options);
      return { getMetadata: world.getMetadata, download: world.download };
    },
  }) }),
}));

import {
  assertDocumentRequestMode, assertDrawingReadable, buildDrawingPdfHtml, buildDrawingPdfJob, checkDrawingPdf,
  DRAWING_PDF_MIN_INTERVAL_MS, DRAWING_STORAGE_UNAVAILABLE, DrawingPdfPhase, drawingPageOrientation, drawingPdfSvgPath,
  inlineDrawingImages, readBoundedObject, refundsDrawingPdfSlot, withDrawingPdfRateLimit,
} from './drawing-pdf';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

describe('assertDocumentRequestMode', () => {
  it('rejects drawingKey together with html or templateId', () => {
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', html: '<p/>' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', templateId: 't1' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', templateId: 't1', html: '<p/>' }))).toBe('invalid-argument');
  });

  it('rejects templateId together with html, and a request with none of them', () => {
    expect(codeOf(() => assertDocumentRequestMode({ templateId: 't1', html: '<p/>' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({}))).toBe('invalid-argument');
  });

  it('rejects a drawingKey that is no plain document id', () => {
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'a/b' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 42 as unknown as string }))).toBe('invalid-argument');
  });

  it('names the mode of a valid request', () => {
    expect(assertDocumentRequestMode({ drawingKey: 'd1' })).toBe('drawing');
    expect(assertDocumentRequestMode({ templateId: 't1' })).toBe('template');
    expect(assertDocumentRequestMode({ html: '<p/>' })).toBe('html');
  });
});

describe('assertDrawingReadable', () => {
  const drawing = (roleNeeded: string | undefined, tenants = ['scs']) => ({ roleNeeded, tenants }) as never;

  it('denies a caller without the drawing roleNeeded', () => {
    expect(codeOf(() => assertDrawingReadable(drawing('treasurer'), { registered: true }, 'scs'))).toBe('permission-denied');
    expect(codeOf(() => assertDrawingReadable(drawing('registered'), undefined, 'scs'))).toBe('permission-denied');
  });

  it('denies a drawing of another tenant', () => {
    expect(codeOf(() => assertDrawingReadable(drawing('public', ['other']), { admin: true }, 'scs'))).toBe('permission-denied');
    expect(codeOf(() => assertDrawingReadable(drawing('registered', []), { registered: true }, 'scs'))).toBe('permission-denied');
  });

  it('allows the drawing role, a public role and a content manager', () => {
    expect(() => assertDrawingReadable(drawing('treasurer'), { treasurer: true }, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('public'), undefined, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('none'), {}, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('anonymous'), { registered: true }, 'scs')).not.toThrow();
    for (const cm of ['contentAdmin', 'privileged', 'admin']) {
      expect(() => assertDrawingReadable(drawing('treasurer'), { [cm]: true }, 'scs')).not.toThrow();
    }
  });

  it('an absent roleNeeded means registered', () => {
    expect(() => assertDrawingReadable(drawing(undefined), { registered: true }, 'scs')).not.toThrow();
    expect(codeOf(() => assertDrawingReadable(drawing(undefined), {}, 'scs'))).toBe('permission-denied');
  });
});

describe('drawingPdfSvgPath', () => {
  const base = { okey: 'd1', documentKey: 'v1', updatedAt: '2026-12-22T10:11:12.345Z', isArchived: false };

  it('is the stored SVG of the current version', () => {
    expect(drawingPdfSvgPath(base as never, 'scs')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z.svg');
  });

  it('an archived drawing is not found', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, isArchived: true } as never, 'scs'))).toBe('not-found');
  });

  it('a drawing without a version is a failed precondition', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, documentKey: '' } as never, 'scs'))).toBe('failed-precondition');
    expect(codeOf(() => drawingPdfSvgPath({ ...base, updatedAt: '' } as never, 'scs'))).toBe('failed-precondition');
  });

  it('refuses an updatedAt that is no save time', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, updatedAt: '../../x' } as never, 'scs'))).toBe('failed-precondition');
  });
});

describe('drawingPageOrientation', () => {
  it('landscape for wide drawings, portrait otherwise', () => {
    expect(drawingPageOrientation(1600, 900)).toBe('landscape');
    expect(drawingPageOrientation(900, 1600)).toBe('portrait');
    expect(drawingPageOrientation(1000, 1000)).toBe('portrait');
    expect(drawingPageOrientation(0, 0)).toBe('portrait');
  });
});

describe('buildDrawingPdfHtml', () => {
  it('escapes the title in the HTML wrapper', () => {
    expect(buildDrawingPdfHtml('<svg/>', '<b>x</b>')).not.toContain('<b>x</b>');
    expect(buildDrawingPdfHtml('<svg/>', '<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('embeds the SVG as a data: image, never inline', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const html = buildDrawingPdfHtml(svg, 'T');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<script');
    expect(html).toContain(`<img src="data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}"`);
  });
});

describe('inlineDrawingImages (R20, versions saved before the SVG carried its pictures)', () => {
  const IMGIX = 'https://bkaiser.imgix.net';
  const SOURCES = { bases: [IMGIX], buckets: ['okr-bucket'] };
  const OWN = 'tenant/scs/document/drawing-image-abc.png';
  const store: Record<string, string> = {
    [OWN]: 'own-png',
    'tenant/other/document/drawing-image-abc.png': 'other-png',
    'tenant/scs/private/drawing-image-abc.png': 'private-png',
  };
  const read = vi.fn(async (path: string) => (path in store ? new TextEncoder().encode(store[path]) : Promise.reject(new Error('404'))));

  it('replaces only exact drawing-picture URLs of the caller\'s tenant, imgix and storage forms', async () => {
    const storageUrl = `https://firebasestorage.googleapis.com/v0/b/okr-bucket/o/${encodeURIComponent(OWN)}?alt=media&amp;token=t`;
    const svg = `<svg><image href="${IMGIX}/${OWN}"/><image xlink:href="${storageUrl}"/>`
      + `<image href="${IMGIX}/tenant/other/document/drawing-image-abc.png"/>`
      + `<image href="${IMGIX}/tenant/scs/private/drawing-image-abc.png"/>`
      + `<image href="https://bkaiser-private.imgix.net/${OWN}"/>`
      + `<image href="https://evil.example/${OWN}"/></svg>`;
    read.mockClear();

    const out = await inlineDrawingImages(svg, 'scs', SOURCES, read);

    const data = `data:image/png;base64,${btoa('own-png')}`;
    expect(out).toContain(`<image href="${data}"/><image xlink:href="${data}"/>`);
    expect(out).toContain(`${IMGIX}/tenant/other/document/drawing-image-abc.png`);
    expect(out).toContain(`${IMGIX}/tenant/scs/private/drawing-image-abc.png`);
    expect(out).toContain(`https://bkaiser-private.imgix.net/${OWN}`);
    expect(out).toContain(`https://evil.example/${OWN}`);
    expect(read.mock.calls.map(([path]) => path)).toEqual([OWN, OWN]);
  });

  it('leaves an SVG without such pictures as it is, and a picture that cannot be read as a URL', async () => {
    expect(await inlineDrawingImages('<svg/>', 'scs', SOURCES, read)).toBe('<svg/>');
    const missing = `<svg><image href="${IMGIX}/tenant/scs/document/drawing-image-gone.png"/></svg>`;
    expect(await inlineDrawingImages(missing, 'scs', SOURCES, read)).toBe(missing);
  });

  it('counts a picture at every place it is used: one small picture repeated many times is refused', async () => {
    const small = vi.fn(async () => new Uint8Array(1024 * 1024));   // 1 MB, far below the byte cap
    const once = `<svg><image href="${IMGIX}/${OWN}"/></svg>`;
    expect(await inlineDrawingImages(once, 'scs', SOURCES, small)).toContain('data:image/png;base64,');
    const repeated = `<svg>${`<image href="${IMGIX}/${OWN}"/>`.repeat(30)}</svg>`;
    small.mockClear();
    await expect(inlineDrawingImages(repeated, 'scs', SOURCES, small)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(small).toHaveBeenCalledTimes(1);
  });

  it('refuses more distinct pictures than the cap before reading any, unreadable ones included', async () => {
    const failing = vi.fn(async () => { throw new Error('404'); });
    const many = Array.from({ length: DRAWING_INLINE_MAX_PICTURES + 1 },
      (_, i) => `<image href="${IMGIX}/tenant/scs/document/drawing-image-p${i}.png"/>`).join('');
    await expect(inlineDrawingImages(`<svg>${many}</svg>`, 'scs', SOURCES, failing)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(failing).not.toHaveBeenCalled();
  });

  it('gives up once the reads take longer than the deadline', async () => {
    const hanging = vi.fn(() => new Promise<Uint8Array | undefined>(() => undefined));
    const svg = `<svg><image href="${IMGIX}/${OWN}"/></svg>`;
    await expect(inlineDrawingImages(svg, 'scs', SOURCES, hanging, 10)).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('refuses more picture bytes than the cap', async () => {
    const big = vi.fn(async (_path: string, max: number) => (max >= DRAWING_INLINE_IMAGES_MAX_BYTES ? new Uint8Array(10) : undefined));
    const svg = `<svg><image href="${IMGIX}/${OWN}"/></svg>`;
    await expect(inlineDrawingImages(svg, 'scs', SOURCES, async () => undefined)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(await inlineDrawingImages(svg, 'scs', SOURCES, big)).toContain('data:image/png;base64,');
    expect(big).toHaveBeenCalledWith(OWN, DRAWING_INLINE_IMAGES_MAX_BYTES);
  });
});

describe('withDrawingPdfRateLimit (R21)', () => {
  function reserveMock() {
    const release = vi.fn(async () => undefined);
    const reserve = vi.fn(async () => release);
    return { reserve, release };
  }

  it('takes a one-minute slot in the drawingPdf bucket for a member and keeps it after a successful render', async () => {
    const { reserve, release } = reserveMock();
    expect(await withDrawingPdfRateLimit('u1', { registered: true }, false, async () => 'pdf', reserve)).toBe('pdf');
    expect(reserve).toHaveBeenCalledWith('u1', 'drawingPdf', DRAWING_PDF_MIN_INTERVAL_MS);
    expect(DRAWING_PDF_MIN_INTERVAL_MS).toBe(60_000);
    expect(release).not.toHaveBeenCalled();
  });

  /** A `work` that reaches `phase` and then fails with `failure`. */
  const failingIn = (phase: DrawingPdfPhase | undefined, failure: unknown) => async (onPhase: (p: DrawingPdfPhase) => void) => {
    if (phase) onPhase(phase);
    throw failure;
  };

  it('keeps the slot for any failure while the content is in Puppeteer (timeout, crash), whatever its code', async () => {
    for (const failure of [new HttpsError('internal', 'Navigation timeout of 20000 ms exceeded'), new HttpsError('internal', 'Target closed'), new Error('x')]) {
      const { reserve, release } = reserveMock();
      await expect(withDrawingPdfRateLimit('u1', { registered: true }, false, failingIn('render', failure), reserve)).rejects.toBe(failure);
      expect(release).not.toHaveBeenCalled();
    }
  });

  it('gives the slot back for failures before rendering that cannot come from the drawing: browser launch, SVG download', async () => {
    const cases: [DrawingPdfPhase | undefined, unknown][] = [
      ['launch', new HttpsError('internal', 'Failed to launch the browser process')],
      [undefined, new HttpsError('unavailable', 'x', { reason: DRAWING_STORAGE_UNAVAILABLE })],
      ['upload', new HttpsError('internal', 'upload failed')],
    ];
    for (const [phase, failure] of cases) {
      const { reserve, release } = reserveMock();
      await expect(withDrawingPdfRateLimit('u1', { registered: true }, false, failingIn(phase, failure), reserve)).rejects.toBe(failure);
      expect(release).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the slot when the drawing caused the failure or the error is unknown', async () => {
    for (const failure of [
      new HttpsError('failed-precondition', 'too large', { reason: 'drawing-too-large' }),
      new HttpsError('internal', 'sanitize failed'),
      new TypeError('unknown'),
    ]) {
      const { reserve, release } = reserveMock();
      await expect(withDrawingPdfRateLimit('u1', { registered: true }, false, failingIn(undefined, failure), reserve)).rejects.toBe(failure);
      expect(release).not.toHaveBeenCalled();
    }
    expect(refundsDrawingPdfSlot('prepare', new HttpsError('unavailable', 'x'))).toBe(false);
    expect(refundsDrawingPdfSlot('render', new HttpsError('unavailable', 'x', { reason: DRAWING_STORAGE_UNAVAILABLE }))).toBe(false);
  });

  it('does not render when the slot is taken', async () => {
    const reserve = vi.fn(async () => { throw Object.assign(new Error('Rate limit exceeded'), { code: 'resource-exhausted' }); });
    const render = vi.fn(async () => 'pdf');
    await expect(withDrawingPdfRateLimit('u1', { registered: true }, false, render, reserve)).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(render).not.toHaveBeenCalled();
  });

  it('exempts content managers (contentAdmin, privileged, admin) and the admin claim', async () => {
    for (const roles of [{ contentAdmin: true }, { privileged: true }, { admin: true }]) {
      const { reserve } = reserveMock();
      expect(await withDrawingPdfRateLimit('u1', roles, false, async () => 'pdf', reserve)).toBe('pdf');
      expect(reserve).not.toHaveBeenCalled();
    }
    const { reserve } = reserveMock();
    await withDrawingPdfRateLimit('u1', {}, true, async () => 'pdf', reserve);
    expect(reserve).not.toHaveBeenCalled();
    await withDrawingPdfRateLimit('u1', { contentAdmin: false, registered: true }, false, async () => 'pdf', reserve);
    expect(reserve).toHaveBeenCalledTimes(1);
  });
});

describe('checkDrawingPdf (the cheap checks before the rate-limit slot)', () => {
  const readable = { tenants: ['scs'], roleNeeded: 'registered', documentKey: 'v1', updatedAt: '2026-12-23T10:00:00.000Z', name: 'Plan' };

  it('checks drawing, caller and version metadata without downloading anything', async () => {
    world.drawing = readable;
    world.download.mockClear();
    const checked = await checkDrawingPdf('d1', { registered: true }, 'scs');
    expect(checked.svgPath).toContain('tenant/scs/document/d1-');
    expect(world.getMetadata).toHaveBeenCalled();
    expect(world.download).not.toHaveBeenCalled();
  });

  it('refuses before any download: unreadable drawing, missing or oversized version', async () => {
    world.download.mockClear();
    world.drawing = { ...readable, roleNeeded: 'admin' };
    await expect(checkDrawingPdf('d1', { registered: true }, 'scs')).rejects.toMatchObject({ code: 'permission-denied' });
    world.drawing = readable;
    world.getMetadata.mockRejectedValueOnce(new Error('404'));
    await expect(checkDrawingPdf('d1', { registered: true }, 'scs')).rejects.toMatchObject({ details: { reason: 'drawing-version-missing' } });
    world.getMetadata.mockResolvedValueOnce([{ size: 26 * 1024 * 1024 }]);
    await expect(checkDrawingPdf('d1', { registered: true }, 'scs')).rejects.toMatchObject({ details: { reason: 'drawing-too-large' } });
    world.getMetadata.mockResolvedValueOnce([{ size: 100, contentEncoding: 'gzip' }]);
    await expect(checkDrawingPdf('d1', { registered: true }, 'scs')).rejects.toMatchObject({ details: { reason: 'drawing-version-invalid' } });
    expect(world.download).not.toHaveBeenCalled();
  });
});

describe('readBoundedObject / buildDrawingPdfJob (bounded Storage reads)', () => {
  const checked = { drawing: { name: 'Plan', width: 100, height: 50 } as never, svgPath: 'tenant/scs/document/d1-x.svg' };

  it('reads the generation the metadata named, undecompressed, at most max + 1 bytes', async () => {
    world.fileOptions = [];
    world.download.mockClear();
    expect((await readBoundedObject('p', 2000))?.toString()).toBe('<svg/>');
    expect(world.fileOptions).toContainEqual({ generation: '7' });
    expect(world.download).toHaveBeenCalledWith({ decompress: false, start: 0, end: 2000 });
    expect(await readBoundedObject('p', 999)).toBeUndefined();   // the metadata already says too large
  });

  it('refuses a compressed object and one that arrives larger than allowed', async () => {
    world.download.mockClear();
    world.getMetadata.mockResolvedValueOnce([{ size: 10, contentEncoding: 'gzip' }]);
    expect(await readBoundedObject('p', 2000)).toBeUndefined();
    expect(world.download).not.toHaveBeenCalled();
    world.download.mockResolvedValueOnce([Buffer.alloc(2001)]);   // the metadata said 1000
    expect(await readBoundedObject('p', 2000)).toBeUndefined();
    expect(world.download).toHaveBeenCalledTimes(1);
  });

  it('turns an oversized download into drawing-too-large and a Storage failure into the refundable reason', async () => {
    world.download.mockResolvedValueOnce([Buffer.alloc(26 * 1024 * 1024)]);
    await expect(buildDrawingPdfJob(checked, 'scs')).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'drawing-too-large' } });
    world.download.mockRejectedValueOnce(Object.assign(new Error('socket hang up'), { code: 503 }));
    await expect(buildDrawingPdfJob(checked, 'scs')).rejects.toMatchObject({ code: 'unavailable', details: { reason: DRAWING_STORAGE_UNAVAILABLE } });
    world.download.mockRejectedValueOnce(Object.assign(new Error('No such object'), { code: 404 }));
    await expect(buildDrawingPdfJob(checked, 'scs')).rejects.toMatchObject({ details: { reason: 'drawing-version-missing' } });
    expect((await buildDrawingPdfJob(checked, 'scs')).orientation).toBe('landscape');
  });
});
