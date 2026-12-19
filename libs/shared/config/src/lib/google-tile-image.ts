/**
 * One Google map tile as an image, requested with headers (iOS apps name their bundle id, which an `<img src>` cannot).
 * The answer is the image, or a failure Leaflet reports as `tileerror`.
 */
export function googleTileImage(url: string, headers: () => Promise<Record<string, string>>, done: (error?: Error) => void): HTMLImageElement {
  const img = document.createElement('img');
  img.alt = '';
  const load = async (): Promise<void> => {
    const res = await fetch(url, { headers: await headers() });
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const src = URL.createObjectURL(await res.blob());
    const finish = (error?: Error): void => { URL.revokeObjectURL(src); done(error); };
    img.onload = () => finish();
    img.onerror = () => finish(new Error('tile not readable'));
    img.src = src;
  };
  load().catch((e: unknown) => done(e instanceof Error ? e : new Error('tile failed')));
  return img;
}
