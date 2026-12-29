/**
 * The script inside a celebration card (spec 1.251 §6): opens the envelope, moves the background, plays the melody.
 * It runs in the browser of the reader, in a sandboxed frame or from a shared file, so it is plain JavaScript in a
 * string and uses nothing from outside. `CARD` (design, sound) is defined before it by `buildCardHtml`.
 */
export const CARD_RUNTIME = String.raw`
(function () {
  var doc = document, body = doc.body, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canvas = doc.getElementById('sky'), g = canvas.getContext('2d');
  var W = 0, H = 0, bits = [], opened = false, last = 0;
  var COLORS = ['#ff4d6d', '#ffb703', '#06d6a0', '#3a86ff', '#c77dff', '#ff8fab', '#fff3b0'];
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

  function size() {
    var r = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    canvas.width = W * r; canvas.height = H * r;
    g.setTransform(r, 0, 0, r, 0, 0);
  }

  function heart(x, y, s, color) {
    g.fillStyle = color; g.beginPath(); g.moveTo(x, y + s * 0.35);
    g.bezierCurveTo(x - s, y - s * 0.35, x - s * 0.45, y - s, x, y - s * 0.4);
    g.bezierCurveTo(x + s * 0.45, y - s, x + s, y - s * 0.35, x, y + s * 0.35); g.fill();
  }
  function balloon(b) {
    g.strokeStyle = 'rgba(255,255,255,.65)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(b.x, b.y + b.s * 1.25);
    g.quadraticCurveTo(b.x + Math.sin(b.t * 2) * 12, b.y + b.s * 2.2, b.x, b.y + b.s * 3.2); g.stroke();
    var shade = g.createRadialGradient(b.x - b.s * 0.35, b.y - b.s * 0.45, b.s * 0.1, b.x, b.y, b.s * 1.3);
    shade.addColorStop(0, '#ffffffd9'); shade.addColorStop(0.25, b.c); shade.addColorStop(1, b.c);
    g.fillStyle = shade; g.beginPath(); g.ellipse(b.x, b.y, b.s, b.s * 1.2, 0, 0, 7); g.fill();
    g.beginPath(); g.moveTo(b.x - 5, b.y + b.s * 1.32); g.lineTo(b.x + 5, b.y + b.s * 1.32); g.lineTo(b.x, b.y + b.s * 1.15); g.fill();
  }
  function star(x, y, s) {
    g.beginPath();
    for (var i = 0; i < 8; i++) {
      var r = i % 2 ? s * 0.35 : s, a = i * Math.PI / 4;
      g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    }
    g.fill();
  }

  function burst(x, y, n, speed) {
    var c = pick(COLORS);
    for (var i = 0; i < n; i++) {
      var a = rnd(0, 7), v = rnd(0.2, 1) * speed;
      bits.push({ k: 'spark', x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: rnd(1.5, 3.4), c: Math.random() < 0.3 ? '#fff' : c, life: rnd(0.9, 1.7), t: 0 });
    }
  }
  function spawn(anywhere) {
    var y;
    switch (CARD.design) {
      case 'confetti':
        y = anywhere ? rnd(0, H) : -20;
        return { k: 'paper', x: rnd(0, W), y: y, vx: rnd(-20, 20), vy: rnd(60, 150), s: rnd(6, 12), c: pick(COLORS), t: rnd(0, 7), spin: rnd(2, 6) };
      case 'balloons':
        y = anywhere ? rnd(0, H) : H + 80;
        return { k: 'balloon', x: rnd(0, W), y: y, vx: 0, vy: -rnd(25, 60), s: rnd(20, 38), c: pick(COLORS), t: rnd(0, 7) };
      case 'hearts':
        y = anywhere ? rnd(0, H) : H + 40;
        return { k: 'heart', x: rnd(0, W), y: y, vx: 0, vy: -rnd(25, 75), s: rnd(9, 26), c: pick(['#ff4d6d', '#ff8fab', '#ffc2d1', '#ffffff', '#c9184a']), t: rnd(0, 7) };
      case 'snow':
        y = anywhere ? rnd(0, H) : -10;
        return { k: 'snow', x: rnd(0, W), y: y, vx: 0, vy: rnd(18, 60), s: rnd(1.5, 5), c: '#fff', t: rnd(0, 7) };
      case 'stars':
        return { k: 'star', x: rnd(0, W), y: rnd(0, H), vx: 0, vy: 0, s: rnd(2, 8), c: pick(['#fff', '#ffe8a3', '#bde0fe']), t: rnd(0, 7) };
    }
    return null;
  }
  var COUNT = { confetti: 90, balloons: 14, hearts: 28, snow: 110, stars: 90 };
  function fill() {
    bits = [];
    var n = Math.round((COUNT[CARD.design] || 0) * Math.min(1.4, Math.max(0.6, W / 700)));
    for (var i = 0; i < n; i++) bits.push(spawn(true));
  }

  var nextRocket = 0;
  function frame(now) {
    var dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
    g.clearRect(0, 0, W, H);
    if (CARD.design === 'fireworks' && opened && !still && now > nextRocket) {
      burst(rnd(W * 0.1, W * 0.9), rnd(H * 0.08, H * 0.5), 70, rnd(110, 230)); nextRocket = now + rnd(450, 1200);
    }
    for (var i = bits.length - 1; i >= 0; i--) {
      var b = bits[i]; b.t += dt; b.x += b.vx * dt; b.y += b.vy * dt;
      g.globalAlpha = 1; g.fillStyle = b.c;
      if (b.k === 'spark') {
        b.vy += 90 * dt; b.vx *= 0.985;
        if (b.t > b.life) { bits.splice(i, 1); continue; }
        g.globalAlpha = 1 - b.t / b.life; g.beginPath(); g.arc(b.x, b.y, b.s, 0, 7); g.fill();
      } else if (b.k === 'paper') {
        b.x += Math.sin(b.t * 2) * 25 * dt;
        g.save(); g.translate(b.x, b.y); g.rotate(b.t * b.spin * 0.4); g.scale(1, Math.cos(b.t * b.spin));
        g.fillRect(-b.s / 2, -b.s / 3, b.s, b.s * 0.66); g.restore();
        if (b.y > H + 20) bits[i] = spawn();
      } else if (b.k === 'balloon') {
        b.x += Math.sin(b.t) * 12 * dt; balloon(b); if (b.y < -b.s * 4) bits[i] = spawn();
      } else if (b.k === 'heart') {
        b.x += Math.sin(b.t * 1.5) * 20 * dt; g.globalAlpha = 0.85; heart(b.x, b.y, b.s, b.c); if (b.y < -40) bits[i] = spawn();
      } else if (b.k === 'snow') {
        b.x += Math.sin(b.t) * 14 * dt; g.globalAlpha = 0.9; g.beginPath(); g.arc(b.x, b.y, b.s, 0, 7); g.fill(); if (b.y > H + 10) bits[i] = spawn();
      } else {
        g.globalAlpha = 0.35 + 0.65 * Math.abs(Math.sin(b.t)); star(b.x, b.y, b.s);
      }
    }
    g.globalAlpha = 1;
    if (!still) requestAnimationFrame(frame);
  }

  // ---- melody: [semitones from C4, beats] ----
  var SONGS = {
    birthday: { bpm: 112, wave: 'triangle', notes: [[7, .75], [7, .25], [9, 1], [7, 1], [12, 1], [11, 2], [7, .75], [7, .25], [9, 1], [7, 1], [14, 1], [12, 2],
      [7, .75], [7, .25], [19, 1], [16, 1], [12, 1], [11, 1], [9, 1.5], [17, .75], [17, .25], [16, 1], [12, 1], [14, 1], [12, 2.5]] },
    musicbox: { bpm: 126, wave: 'sine', up: 12, notes: [[4, 1], [4, 1], [5, 1], [7, 1], [7, 1], [5, 1], [4, 1], [2, 1], [0, 1], [0, 1], [2, 1], [4, 1], [4, 1.5], [2, .5], [2, 2],
      [4, 1], [4, 1], [5, 1], [7, 1], [7, 1], [5, 1], [4, 1], [2, 1], [0, 1], [0, 1], [2, 1], [4, 1], [2, 1.5], [0, .5], [0, 2.5]] },
    fanfare: { bpm: 138, wave: 'sawtooth', notes: [[0, .5], [0, .25], [0, .25], [4, .5], [0, .5], [4, .5], [7, 1.5], [4, .5], [7, .5], [12, 2], [11, .33], [12, .33], [14, .34], [16, 3]] }
  };
  var audio = null, speaker = doc.getElementById('speaker'), endTimer = 0;
  function stop() {
    if (audio) { audio.close(); audio = null; }
    clearTimeout(endTimer); speaker.classList.remove('on');
  }
  function play() {
    stop();
    var song = SONGS[CARD.sound], Ctx = window.AudioContext || window.webkitAudioContext;
    if (!song || !Ctx) return;
    audio = new Ctx();
    var out = audio.createGain(); out.gain.value = song.wave === 'sawtooth' ? 0.1 : 0.32; out.connect(audio.destination);
    var at = audio.currentTime + 0.25, beat = 60 / song.bpm;
    song.notes.forEach(function (n) {
      var f = 261.63 * Math.pow(2, (n[0] + (song.up || 0)) / 12), len = n[1] * beat;
      [[f, song.wave, 1], [f * 2, 'sine', 0.35], [f * 3, 'sine', 0.12]].forEach(function (v) {
        var o = audio.createOscillator(), e = audio.createGain();
        o.type = v[1]; o.frequency.value = v[0];
        e.gain.setValueAtTime(0.0001, at); e.gain.exponentialRampToValueAtTime(v[2], at + 0.015);
        e.gain.exponentialRampToValueAtTime(0.0008, at + len * 1.15 + 0.25);
        o.connect(e); e.connect(out); o.start(at); o.stop(at + len * 1.15 + 0.3);
      });
      at += len;
    });
    speaker.classList.add('on');
    endTimer = setTimeout(stop, (at - audio.currentTime + 1) * 1000);
  }
  speaker.addEventListener('click', function () { if (audio) stop(); else play(); });
  addEventListener('pagehide', stop);

  // ---- envelope ----
  var envelope = doc.getElementById('envelope'), card = doc.getElementById('card');
  function open() {
    if (opened) return;
    opened = true;
    play(); // inside the tap: only then may a browser play sound
    envelope.classList.add('open');
    if (!still) { burst(W / 2, H / 2, 120, 380); burst(W / 2, H / 2, 90, 260); }
    setTimeout(function () {
      doc.getElementById('stage').hidden = true; card.hidden = false; body.classList.add('opened');
      // an animation starts when it is seen, not behind the envelope
      var show = doc.getElementById('show');
      if (show) show.srcdoc = show.getAttribute('data-html');
      doc.getElementById('title').focus({ preventScroll: true });
    }, still ? 0 : 1500);
  }
  envelope.addEventListener('click', open);
  addEventListener('pointerdown', function (e) { // a balloon bursts under the finger
    if (CARD.design !== 'balloons') return;
    for (var i = bits.length - 1; i >= 0; i--) {
      var b = bits[i];
      if (b.k === 'balloon' && Math.hypot(b.x - e.clientX, b.y - e.clientY) < b.s * 1.3) { burst(b.x, b.y, 24, 160); bits[i] = spawn(); return; }
    }
  });

  addEventListener('resize', function () { size(); if (still) { fill(); frame(0); } });
  size(); fill(); requestAnimationFrame(frame);
})();
`;
