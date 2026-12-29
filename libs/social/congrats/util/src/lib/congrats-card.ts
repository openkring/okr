import { CongratsDesign, CongratsModel, CongratsSound } from '@okr/shared-models';

import { CARD_RUNTIME } from './congrats-card.runtime';

/** The file of a card, as it goes into the document. */
export type CardFile =
  | { kind: 'image'; dataUrl: string }
  | { kind: 'animation'; html: string };

/** The few words of the card itself, in the language of the reader. */
export interface CardLabels {
  open: string;    // below the envelope
  from: string;    // before the author's name
  sound: string;   // accessible name of the sound button
  picture: string; // accessible name of the picture or animation
}

/** Sky colours per design: the mood of the card, independent of the app's theme. */
const SKIES: Record<CongratsDesign, string> = {
  confetti: 'linear-gradient(160deg,#5f2eea,#d6336c 55%,#ff922b)',
  balloons: 'linear-gradient(180deg,#1c7ed6,#74c0fc 60%,#ffe3e3)',
  fireworks: 'linear-gradient(180deg,#03045e,#240046 60%,#5a189a)',
  hearts: 'linear-gradient(160deg,#800f2f,#e0416a 60%,#ffb3c1)',
  snow: 'linear-gradient(180deg,#0b3954,#3a7ca5 55%,#d9f0ff)',
  stars: 'linear-gradient(180deg,#020024,#1b2a6b 60%,#6a4c93)',
  none: 'linear-gradient(160deg,#0f766e,#0e7490 60%,#f59e0b)',
};

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Only a web address becomes a link; everything else would run in the reader's browser. */
export function isCardLink(url: string): boolean {
  return /^https:\/\/[^\s"'<>]+$/i.test(url);
}

const linkHtml = (url: string, label: string, css = ''): string =>
  `<a${css ? ` class="${css}"` : ''} href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;

/** Plain text to HTML: paragraphs, line breaks and clickable web addresses. */
export function cardTextHtml(text: string): string {
  const withLinks = (part: string): string => part.split(/(https:\/\/[^\s"'<>]+[^\s"'<>.,;:!?)])/i)
    .map((piece, i) => (i % 2 === 1 ? linkHtml(piece, piece) : escapeHtml(piece).replace(/\n/g, '<br>')))
    .join('');
  return text.trim().split(/\n\s*\n/).filter(p => p !== '').map(p => `<p>${withLinks(p)}</p>`).join('');
}

/** The title, letter by letter, so that each one can bounce in; read aloud as one text. */
function titleHtml(title: string): string {
  let i = 0;
  const words = title.trim().split(/\s+/).map(word =>
    `<span class="word">${[...word].map(c => `<span style="--i:${i++}">${escapeHtml(c)}</span>`).join('')}</span>`);
  return `<h1 id="title" tabindex="-1" aria-label="${escapeHtml(title)}"><span aria-hidden="true">${words.join(' ')}</span></h1>`;
}

function fileHtml(file: CardFile | undefined, label: string): string {
  if (!file) return '';
  if (file.kind === 'image') return `<img class="picture" src="${escapeHtml(file.dataUrl)}" alt="${escapeHtml(label)}">`;
  // its own sandbox without same-origin: a foreign animation reaches neither the card nor the app
  return `<iframe id="show" class="show" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" allow="autoplay" title="${escapeHtml(label)}" data-html="${escapeHtml(file.html)}"></iframe>`;
}

const CSS = `
*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{font-family:ui-rounded,"SF Pro Rounded","Nunito","Trebuchet MS",system-ui,sans-serif;color:#2b2d42;overflow-x:hidden}
[hidden]{display:none!important}
#sky{position:fixed;inset:0;width:100%;height:100%}
#stage{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px}
#envelope{all:unset;position:relative;width:min(76vw,340px);aspect-ratio:3/2;cursor:pointer;perspective:900px;animation:sway 2.6s ease-in-out infinite;filter:drop-shadow(0 18px 30px #0006)}
#envelope:focus-visible{outline:3px solid #fff;outline-offset:14px;border-radius:12px}
.back,.front,.flap,.letter{position:absolute;inset:0;border-radius:12px}
.back{background:#e7b98a}
.letter{inset:6% 7%;background:#fffdf7;border-radius:8px;transition:transform .9s .45s cubic-bezier(.2,1.2,.4,1);display:grid;place-items:center;font-size:44px;color:#d6336c}
.front{background:#f8d9b0;clip-path:polygon(0 0,50% 58%,100% 0,100% 100%,0 100%)}
.name{position:absolute;inset:auto 0 7%;text-align:center;font-size:clamp(17px,5vw,22px);font-weight:700;color:#7a4a21;padding:0 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.flap{background:#f1c691;clip-path:polygon(0 0,100% 0,50% 64%);transform-origin:top;transition:transform .55s}
.seal{position:absolute;left:50%;top:56%;width:58px;height:58px;margin:-29px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#ff6b81,#b5122f);color:#fff;display:grid;place-items:center;font-size:27px;box-shadow:0 3px 8px #0005;transition:opacity .25s,transform .25s}
#envelope.open{animation:none}#envelope.open .flap{transform:rotateX(180deg)}#envelope.open .seal{opacity:0;transform:scale(1.7)}
#envelope.open .letter{transform:translateY(-62%) scale(1.04)}
.hint{color:#fff;font-size:18px;font-weight:600;text-shadow:0 1px 6px #0008}
#card{position:relative;max-width:820px;margin:0 auto;padding:clamp(14px,4vw,36px) clamp(10px,3vw,28px) 40px;animation:rise .8s cubic-bezier(.2,1.2,.4,1)}
h1{margin:4px 44px 18px;text-align:center;color:#fff;font-size:clamp(30px,8.5vw,60px);line-height:1.08;font-weight:800;text-shadow:0 3px 0 #0003,0 6px 22px #0006;outline:0}
.word{display:inline-block}.word span{display:inline-block;animation:pop .7s calc(var(--i)*45ms) both cubic-bezier(.3,1.7,.5,1)}
.paper{background:#fffdf7;border-radius:22px;overflow:hidden;box-shadow:0 18px 50px #0006}
.picture{display:block;width:100%;max-height:70vh;object-fit:contain;background:#0001}
.show{display:block;width:100%;height:min(66vh,620px);border:0;background:#cfeaf7}
.text{padding:clamp(18px,5vw,34px);font-size:clamp(17px,4.4vw,21px);line-height:1.55}
.text p{margin:0 0 .9em}.text a{color:#b5122f;overflow-wrap:anywhere}
.from{display:block;font-size:.68em;font-weight:500;opacity:.85;overflow:hidden;text-overflow:ellipsis}
.button{display:inline-block;margin:4px 0 18px;padding:12px 24px;border-radius:99px;background:linear-gradient(90deg,#d6336c,#c2410c);color:#fff!important;font-weight:700;text-decoration:none}
#speaker{all:unset;position:fixed;z-index:2;right:14px;top:14px;width:44px;height:44px;border-radius:50%;background:#fff;display:none;place-items:center;font-size:21px;cursor:pointer;box-shadow:0 3px 12px #0005}
#speaker:focus-visible{outline:3px solid #ffb703}.opened #speaker.has{display:grid}#speaker.on{animation:sway 1s infinite}
@keyframes sway{0%,100%{transform:rotate(-2.5deg)}50%{transform:rotate(2.5deg) scale(1.03)}}
@keyframes rise{from{transform:translateY(60px) scale(.94);opacity:0}}
@keyframes pop{from{transform:translateY(-40px) scale(.2) rotate(-25deg);opacity:0}}
@media (prefers-reduced-motion:reduce){*,*::before{animation:none!important;transition:none!important}}
`;

/**
 * A card as one self-contained HTML document: shown in the app inside a sandboxed frame, and handed out as a file
 * when its owner shares it. Every text of the author is escaped here; nothing is loaded from outside.
 */
export function buildCardHtml(card: CongratsModel, labels: CardLabels, file?: CardFile): string {
  const design = SKIES[card.design] ? card.design : 'none';
  const sound: CongratsSound = card.sound ?? 'none';
  const name = (card.recipientName ?? '').trim();
  const link = isCardLink(card.linkUrl ?? '') ? linkHtml(card.linkUrl, card.linkLabel?.trim() || card.linkUrl, 'button') : '';
  // on the envelope, not below the text: authors sign their text themselves
  const from = card.authorName ? `<span class="from">${escapeHtml(`${labels.from} ${card.authorName}`)}</span>` : '';
  // JSON inside a script element: `<` must not be able to close it
  const config = JSON.stringify({ design, sound }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(card.title)}</title><style>${CSS}body{background:${SKIES[design]} fixed}</style></head>
<body><canvas id="sky" aria-hidden="true"></canvas>
<button id="speaker" class="${sound === 'none' ? '' : 'has'}" type="button" aria-label="${escapeHtml(labels.sound)}"><svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path fill="#b5122f" d="M9 4l11-2v13.5a3.5 3 0 1 1-2-2.7V6.6l-7 1.3v10.6a3.5 3 0 1 1-2-2.7z"/></svg></button>
<div id="stage"><button id="envelope" type="button"><span class="back"></span><span class="letter">♥</span><span class="front"></span><span class="name">${escapeHtml(name)}${from}</span><span class="flap"></span><span class="seal">♥</span></button><div class="hint">${escapeHtml(labels.open)}</div></div>
<main id="card" hidden>${titleHtml(card.title ?? '')}<div class="paper">${fileHtml(file, labels.picture)}<div class="text">${cardTextHtml(card.text ?? '')}${link}</div></div></main>
<script>var CARD=${config};${CARD_RUNTIME}</script></body></html>`;
}
