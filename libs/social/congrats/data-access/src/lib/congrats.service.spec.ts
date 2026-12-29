import { describe, expect, it } from 'vitest';

import { cardFileOf, fileToBase64 } from './congrats.service';

describe('files of a card', () => {
  it('survive the way to the server and back', async () => {
    const html = '<p>Grüsse 🎉</p>';
    expect(cardFileOf('text/html', await fileToBase64(new Blob([html])))).toEqual({ kind: 'animation', html });
  });
  it('shows a picture as a data url', () => expect(cardFileOf('image/png', 'AAAA')).toEqual({ kind: 'image', dataUrl: 'data:image/png;base64,AAAA' }));
});
