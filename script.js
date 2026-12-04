/* =====================================================================
   ASAD HOOKAH HOUSE – a webcam + hand tracking demo  (version 6)

   How it works (simple version):
   1. The webcam video is shown full screen (mirrored).
   2. MediaPipe finds your HAND and your FACE in every video frame.
   3. We draw a hookah on a canvas on top of the video.
   4. A "state machine" moves through the steps:
        pick -> mouth -> inhale -> blow -> done -> (back to pick)

   What is new in version 6:
   - New hookah design: glass vase with water, brass stem, tray,
     ceramic bowl with glowing coals, braided hose, metal mouthpiece.
   - New smoke: soft textured "sprite" clouds instead of plain circles.
   - Much less ash (a few small embers, not a storm).
   - The pipe snaps onto your lips from further away.
   ===================================================================== */

import {
  FilesetResolver,
  HandLandmarker,
  FaceLandmarker,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

/* ---------------------------------------------------------------
   1. SETTINGS – change these numbers to tune the game
   (distances are a fraction of the screen height)
---------------------------------------------------------------- */
const CONFIG = {
  inhaleSeconds: 1.5,        // how long you must suck in with round lips
  blowSeconds: 2.2,          // how long smoke comes out of your mouth
  grabSeconds: 0.4,          // how long your hand must stay on the HOLD mark
  lostHandSeconds: 1.2,      // if the hand disappears this long, the pipe goes back
  autoExhaleSeconds: 3,      // if you forget to open your mouth, smoke comes out anyway

  grabDistance: 0.11,        // size of the HOLD circle (your hand must be inside it)
  snapDistance: 0.17,        // pipe closer than this to your lips = it snaps on (bigger = easier)
  detachDistance: 0.30,      // move your hand this far from your mouth = pipe comes off

  roundLipsThreshold: 0.30,  // how round the lips must be (0 to 1). Lower = easier
  blowOpenThreshold: 0.10,   // how open the mouth must be to blow (0 to 1)
  smokeDensity: 38,          // smoke puffs per second when you blow (more = thicker cloud)
  smokeRings: true,          // blow smoke RINGS when your lips are round (false = off)
  ashPerSecond: 14,          // ash + embers per second while inhaling (0 = none)

  wasmUrl: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
  handModelUrl:
    "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
  faceModelUrl:
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
};

// Colours for each flavour (body = bowl + hose + glass tint, smoke = [r, g, b])
const FLAVOURS = {
  Mint:       { body: "#2f9e8f", smoke: [232, 250, 245] },
  Strawberry: { body: "#c2395f", smoke: [255, 232, 238] },
  Grape:      { body: "#7a4ac9", smoke: [242, 234, 255] },
};

// The text shown for each step
const STEPS = {
  pick:   { n: 1, text: "Place your hand on the HOLD mark to pick up the pipe" },
  mouth:  { n: 2, text: "Bring the pipe up to your mouth" },
  inhale: { n: 2, text: "Nice. Keep breathing in to fill up with smoke" },
  blow:   { n: 3, text: "Move the pipe away from your mouth, then blow" },
  done:   { n: 3, text: "Smooth! Put your hand on the HOLD mark for another round" },
};

/* ---------------------------------------------------------------
   2. PAGE ELEMENTS
---------------------------------------------------------------- */
const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const stepLabel = $("stepLabel");
const stepText = $("stepText");
const barFill = $("barFill");
const roundsText = $("rounds");
const meter = $("meter");
const meterFill = $("meterFill");
const startScreen = $("start");
const startBtn = $("startBtn");
const msg = $("msg");

/* ---------------------------------------------------------------
   3. GAME DATA (everything that changes while playing)
---------------------------------------------------------------- */
const game = {
  state: "pick",     // which step we are on
  holdTime: 0,       // seconds the hand has been on the HOLD mark
  inhaleTime: 0,     // seconds spent sucking in
  blowTime: 0,       // seconds spent blowing smoke
  awayTime: 0,       // seconds the pipe has been away from the mouth (blow step)
  doneTime: 0,       // seconds on the "done" screen
  lostTime: 0,       // seconds the hand (or mouth) has been missing
  cooldown: 0,       // short pause after the pipe comes off (stops flickering)
  ringTimer: 0,      // time until the next smoke ring
  gurgleTimer: 0,    // time until the next "gurr" sound
  coal: 0.35,        // coal glow strength (0 to 1)
  bubbleLevel: 0,    // how strongly the water bubbles (0 to 1)
  rounds: 0,         // completed rounds
};

const smoke = [];    // smoke puffs on the screen
const ash = [];      // embers and ash flying up from the coal
const bubbles = [];  // bubbles inside the water vase
const pipe = { x: 0, y: 0 };  // where the mouthpiece tip is now

let hand = null;       // {x, y} of the fist in screen pixels, or null
let mouth = null;      // {x, y} of the mouth in screen pixels, or null
let jawOpen = 0;       // 0 = mouth closed, 1 = wide open
let lipsValue = 0;     // 0 = lips relaxed, 1 = very round (like "O")
let lipsRound = false; // true when the lips are round enough

let W = 0, H = 0;                // screen size in pixels
let videoW = 1280, videoH = 720; // camera size in pixels
let flavour = "Mint";

/* ---------------------------------------------------------------
   4. SMALL HELPER FUNCTIONS
---------------------------------------------------------------- */
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);   // distance between two points
const lerp = (a, b, t) => a + (b - a) * t;                 // move a bit from a towards b

// "#rrggbb" -> [r, g, b]
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Make a colour lighter (amt > 0) or darker (amt < 0). Returns a css colour.
// Example: tint("#2f9e8f", -0.4) = a darker teal, tint("#2f9e8f", 0.5, 0.8) = lighter, a bit see-through
function tint(hex, amt, alpha = 1) {
  const [r, g, b] = hexToRgb(hex);
  const target = amt < 0 ? 0 : 255;
  const p = Math.abs(amt);
  const mix = (c) => Math.round(c + (target - c) * p);
  return `rgba(${mix(r)},${mix(g)},${mix(b)},${alpha})`;
}

// Turn a MediaPipe point (0 to 1 inside the video) into a screen pixel.
// We copy what "object-fit: cover" does, and flip x because the video is mirrored.
function toScreen(p) {
  const scale = Math.max(W / videoW, H / videoH);
  const dw = videoW * scale;
  const dh = videoH * scale;
  const offsetX = (W - dw) / 2;
  const offsetY = (H - dh) / 2;
  return { x: offsetX + (1 - p.x) * dw, y: offsetY + p.y * dh };
}

// Positions of every hookah part, based on screen size (so it fits any screen)
function layout() {
  const hh = H * 0.5;                          // total hookah height
  const bx = Math.max(W * 0.16, hh * 0.35);    // x centre
  const by = H * 0.9;                          // y of the bottom
  return {
    hh, bx, by,
    anchor: { x: bx + hh * 0.115, y: by - hh * 0.34 },   // where the hose leaves the hookah
    // The pipe waits here, at a comfortable height so your hand can reach it
    rest:   { x: bx + hh * 0.72, y: by - hh * 0.42 },
  };
}

function resetRound() {
  Object.assign(game, {
    state: "pick", holdTime: 0, inhaleTime: 0, blowTime: 0,
    awayTime: 0, doneTime: 0, lostTime: 0, cooldown: 0, ringTimer: 0, gurgleTimer: 0,
  });
  const L = layout();
  pipe.x = L.rest.x;
  pipe.y = L.rest.y;
}

/* ---------------------------------------------------------------
   5. SOUND (bubbles + gurgle while inhaling, whoosh while blowing)
---------------------------------------------------------------- */
let audioCtx = null;
let soundOn = true;

function playBubble() {
  if (!soundOn || !audioCtx) return;
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = "sine";
  // pitch quickly goes up = a "blup" sound
  osc.frequency.setValueAtTime(180 + Math.random() * 120, t);
  osc.frequency.exponentialRampToValueAtTime(500 + Math.random() * 300, t + 0.12);
  // volume goes up and quickly down
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.1, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + 0.16);
}

// The hookah "gurr gurr" sound: a low wobbly blub plus a little watery noise.
// We play one every ~0.1-0.25 seconds while you inhale.
let gurgleNoise = null;   // a short bit of noise, made once and reused
function playGurgle() {
  if (!soundOn || !audioCtx) return;
  const t = audioCtx.currentTime;
  const dur = 0.24;

  // 1) The low "blub": a sine wave whose pitch swoops up and down and wobbles
  const osc = audioCtx.createOscillator();
  osc.type = "sine";
  const base = 85 + Math.random() * 60;
  osc.frequency.setValueAtTime(base, t);
  osc.frequency.exponentialRampToValueAtTime(base * 2.3, t + 0.09);
  osc.frequency.exponentialRampToValueAtTime(base * 1.3, t + dur);
  const wobble = audioCtx.createOscillator();         // makes the pitch tremble = "gurrr"
  wobble.frequency.value = 26 + Math.random() * 14;
  const wobbleAmount = audioCtx.createGain();
  wobbleAmount.gain.value = 22;
  wobble.connect(wobbleAmount).connect(osc.frequency);
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.3, t + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t); wobble.start(t);
  osc.stop(t + dur + 0.02); wobble.stop(t + dur + 0.02);

  // 2) Watery noise on top (low-pass filtered so it sounds like bubbling water)
  if (!gurgleNoise) {
    gurgleNoise = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * 0.3), audioCtx.sampleRate);
    const d = gurgleNoise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const noise = audioCtx.createBufferSource();
  noise.buffer = gurgleNoise;
  const lowpass = audioCtx.createBiquadFilter();
  lowpass.type = "lowpass";
  lowpass.frequency.value = 450 + Math.random() * 350;
  const noiseGain = audioCtx.createGain();
  noiseGain.gain.setValueAtTime(0.0001, t);
  noiseGain.gain.exponentialRampToValueAtTime(0.1, t + 0.03);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  noise.connect(lowpass).connect(noiseGain).connect(audioCtx.destination);
  noise.start(t);
  noise.stop(t + dur);
}

// A soft "whooosh" (filtered noise) when you start blowing smoke out
function playExhale() {
  if (!soundOn || !audioCtx) return;
  const t = audioCtx.currentTime;
  const dur = 1.2;
  const buffer = audioCtx.createBuffer(1, Math.floor(audioCtx.sampleRate * dur), audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;   // white noise
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  const filter = audioCtx.createBiquadFilter();    // keeps only the "air" sounds
  filter.type = "bandpass";
  filter.frequency.value = 1800;
  filter.Q.value = 0.6;
  const gain = audioCtx.createGain();              // fade in, then fade out
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12, t + 0.15);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  source.connect(filter).connect(gain).connect(audioCtx.destination);
  source.start(t);
}

/* ---------------------------------------------------------------
   6. SMOKE SPRITES – soft, cloudy textures (this is what makes the
   smoke look good). We paint a few cloud pictures ONCE with noise,
   then every smoke puff just draws one of them, rotated and scaled.
---------------------------------------------------------------- */
const spriteCache = {};   // one set of sprites per flavour

// Random number from a grid point (always the same answer for the same input)
function hash2(ix, iy, seed) {
  const s = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453;
  return s - Math.floor(s);
}

// Smooth value noise (blurry random blobs)
function valueNoise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
}

// Several layers of noise added together = cloud-like detail
function fbm(x, y, seed) {
  let sum = 0, amp = 0.5, freq = 1;
  for (let o = 0; o < 4; o++) {
    sum += valueNoise(x * freq, y * freq, seed + o * 11) * amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum;   // about 0 to 0.94
}

function makeSmokeSprite(seed, rgb) {
  const size = 160;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / size - 0.5) * 2;
      const ny = (y / size - 0.5) * 2;
      const d = Math.hypot(nx, ny);                       // 0 centre, 1 edge
      const edge = Math.max(0, 1 - d);
      const falloff = edge * edge * (3 - 2 * edge);       // smooth fade to nothing at the edge
      const n = fbm(x / size * 3.2, y / size * 3.2, seed);
      const density = Math.min(1, falloff * (0.35 + n * 1.5));
      const shade = 0.74 + 0.26 * n * 1.4;                // darker pockets = depth
      const i = (y * size + x) * 4;
      img.data[i]     = Math.min(255, rgb[0] * shade);
      img.data[i + 1] = Math.min(255, rgb[1] * shade);
      img.data[i + 2] = Math.min(255, rgb[2] * shade * 1.02);
      img.data[i + 3] = density * 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function getSprites() {
  if (!spriteCache[flavour]) {
    const rgb = FLAVOURS[flavour].smoke;
    spriteCache[flavour] = [1, 2, 3, 4, 5].map((s) => makeSmokeSprite(s * 3.7, rgb));
  }
  return spriteCache[flavour];
}

/* ---------------------------------------------------------------
   7. TRACKING – turn MediaPipe results into hand and mouth data
---------------------------------------------------------------- */
function readTracking(handResult, faceResult) {
  // Hand: use the middle between the palm and the index fingertip
  hand = null;
  if (handResult?.landmarks.length) {
    const lm = handResult.landmarks[0];
    const palmPoints = [0, 5, 9, 13, 17];            // wrist + knuckles
    const palm = { x: 0, y: 0 };
    for (const i of palmPoints) {
      palm.x += lm[i].x / palmPoints.length;
      palm.y += lm[i].y / palmPoints.length;
    }
    const tip = lm[8];                               // index fingertip
    hand = toScreen({ x: (palm.x + tip.x) / 2, y: (palm.y + tip.y) / 2 });
  }

  // Face: mouth centre + how the mouth is shaped
  mouth = null;
  let rawLips = 0;
  jawOpen = 0;
  if (faceResult?.faceLandmarks.length) {
    const f = faceResult.faceLandmarks[0];
    mouth = toScreen({ x: (f[13].x + f[14].x) / 2, y: (f[13].y + f[14].y) / 2 });

    // "Blendshapes" are scores (0 to 1) for facial expressions
    const shapes = {};
    for (const c of faceResult.faceBlendshapes?.[0]?.categories ?? []) {
      shapes[c.categoryName] = c.score;
    }
    jawOpen = shapes.jawOpen ?? 0;
    // "Round lips" = pucker (kiss lips) or funnel (the "O" shape)
    rawLips = Math.max(shapes.mouthPucker ?? 0, shapes.mouthFunnel ?? 0);
  }
  // Smooth the value so the game doesn't flicker
  lipsValue = lerp(lipsValue, rawLips, 0.5);
  lipsRound = lipsValue > CONFIG.roundLipsThreshold;
}

/* ---------------------------------------------------------------
   8. GAME LOGIC – runs every frame (dt = seconds since last frame)
---------------------------------------------------------------- */
function update(dt) {
  const L = layout();
  const snap = H * CONFIG.snapDistance;
  game.cooldown = Math.max(0, game.cooldown - dt);

  // --- Lost tracking? Put the pipe back after a short time.
  // (While the pipe is on the mouth the hand is often hidden, so we only check the mouth then.)
  if (game.state === "mouth" || game.state === "blow") {
    game.lostTime = hand ? 0 : game.lostTime + dt;
    if (game.lostTime > CONFIG.lostHandSeconds) resetRound();
  } else if (game.state === "inhale") {
    game.lostTime = mouth ? 0 : game.lostTime + dt;
    if (game.lostTime > 1.5) resetRound();
  }

  // --- Where should the pipe go this frame?
  let target = L.rest;                                           // default: wait at the rest spot
  if ((game.state === "mouth" || game.state === "blow") && hand) target = hand;   // follow the hand
  if ((game.state === "mouth" || game.state === "blow") && !hand) target = { x: pipe.x, y: pipe.y };
  if (game.state === "inhale" && mouth) target = mouth;          // SNAPPED onto the lips

  // Move the pipe smoothly (faster when snapping onto the mouth)
  const speed = game.state === "inhale" ? 0.00001 : 0.0005;
  const follow = 1 - Math.pow(speed, dt);
  pipe.x = lerp(pipe.x, target.x, follow);
  pipe.y = lerp(pipe.y, target.y, follow);

  let glowTarget = 0.35;
  let bubbleTarget = 0;

  switch (game.state) {
    case "pick": {
      // Step 1: keep your hand on the HOLD mark until the ring is full
      const handNear = hand && dist(hand, L.rest) < H * CONFIG.grabDistance;
      game.holdTime = handNear ? game.holdTime + dt : Math.max(0, game.holdTime - dt);
      if (game.holdTime > CONFIG.grabSeconds) {
        game.state = "mouth";
        game.lostTime = 0;
      }
      break;
    }

    case "mouth": {
      // Step 2: bring the pipe to your lips. When the pipe OR your hand is close, it snaps on.
      if (mouth && game.cooldown <= 0) {
        const pipeClose = dist(pipe, mouth);
        const handClose = hand ? dist(hand, mouth) * 0.9 : Infinity;
        if (Math.min(pipeClose, handClose) < snap) {
          game.state = "inhale";
          game.inhaleTime = 0;
          game.lostTime = 0;
        }
      }
      break;
    }

    case "inhale": {
      // Step 2b: the pipe is on your lips. Make your lips round to start!
      if (lipsRound) {
        game.inhaleTime += dt;
        glowTarget = 1;          // coal glows bright
        bubbleTarget = 1;        // water bubbles a lot

        // a small amount of ash and a few embers from the bowl
        const ashCount = Math.floor(dt * CONFIG.ashPerSecond + Math.random());
        for (let i = 0; i < ashCount; i++) addAsh(L.bx, L.by - L.hh, L.hh);

        // "gurr gurr" sound, repeated while you inhale
        game.gurgleTimer -= dt;
        if (game.gurgleTimer <= 0) {
          playGurgle();
          game.gurgleTimer = 0.1 + Math.random() * 0.15;   // seconds until the next one
        }
        if (Math.random() < dt * 4) playBubble();          // plus a few small "blup" bubbles
      } else {
        game.inhaleTime = Math.max(0, game.inhaleTime - dt);   // lose progress slowly
        glowTarget = 0.6;
        bubbleTarget = 0.1;
      }

      // Move your hand far away from your mouth = take the pipe off
      if (hand && mouth && dist(hand, mouth) > H * CONFIG.detachDistance) {
        game.state = "mouth";
        game.inhaleTime = 0;
        game.cooldown = 0.7;
      }

      if (game.inhaleTime >= CONFIG.inhaleSeconds) {
        game.state = "blow";
        game.blowTime = 0;
        game.ringTimer = 0;
        game.awayTime = 0;
        game.lostTime = 0;
        game.cooldown = 0;
      }
      break;
    }

    case "blow": {
      // Step 3: move the pipe away, then smoke comes out of your mouth
      glowTarget = 0.6;
      const pipeAway = mouth && dist(pipe, mouth) > snap * 0.9;
      game.awayTime = pipeAway ? game.awayTime + dt : 0;

      const mouthOpen = jawOpen > CONFIG.blowOpenThreshold || lipsValue > CONFIG.roundLipsThreshold;
      const autoExhale = game.awayTime > CONFIG.autoExhaleSeconds;   // backup if mouth is not detected

      if (pipeAway && (mouthOpen || autoExhale)) {
        // whoosh sound at the very start of the blow
        if (game.blowTime === 0) playExhale();
        game.blowTime += dt;

        // Thick cloud: a strong burst at the start, then a steady stream.
        // A wider open mouth (or rounder lips) pushes out more smoke.
        const burst = game.blowTime < 0.4 ? 1.8 : 1;
        const strength = 0.6 + Math.min(0.8, jawOpen * 2 + lipsValue);
        const count = Math.floor(dt * CONFIG.smokeDensity * burst * strength + Math.random());
        for (let i = 0; i < count; i++) addExhale(mouth.x, mouth.y, strength);

        // Thin fast wisps that trail away from the main cloud
        if (Math.random() < dt * 22 * strength) addWisp(mouth.x, mouth.y);

        // Round lips while blowing = an occasional smoke RING
        game.ringTimer -= dt;
        if (CONFIG.smokeRings && lipsRound && game.ringTimer <= 0) {
          addSmokeRing(mouth.x, mouth.y);
          game.ringTimer = 1.6;   // seconds between smoke rings (bigger = fewer rings)
        }
      }

      if (game.blowTime >= CONFIG.blowSeconds) {
        game.state = "done";
        game.doneTime = 0;
        game.rounds += 1;
        if (roundsText) roundsText.textContent = `Rounds completed: ${game.rounds}`;
      }
      break;
    }

    case "done": {
      game.doneTime += dt;
      if (game.doneTime > 3) resetRound();
      break;
    }
  }

  // Coal glow and water bubbling slowly move towards their targets
  game.coal = lerp(game.coal, glowTarget, 1 - Math.pow(0.02, dt));
  game.bubbleLevel = lerp(game.bubbleLevel, bubbleTarget, 1 - Math.pow(0.05, dt));

  // Bubbles: more water bubbling = more bubbles
  const bubbleCount = Math.floor(dt * (3 + 70 * game.bubbleLevel) + Math.random());
  for (let i = 0; i < bubbleCount && bubbles.length < 90; i++) {
    bubbles.push({
      x: (Math.random() - 0.5) * 0.4,          // starts at the tip of the stem
      y: 0,                                    // 0 = stem tip, 1 = water surface
      r: 1.8 + Math.random() * (1.5 + 3.5 * game.bubbleLevel),
      speed: 0.45 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
    });
  }

  // A thin wisp of smoke from the bowl when the coal is hot
  if (game.coal > 0.5 && Math.random() < dt * 6) {
    addPuff(L.bx + (Math.random() - 0.5) * 10, L.by - L.hh, 0.4);
  }

  // Never keep too many puffs (keeps the game smooth)
  if (smoke.length > 260) smoke.splice(0, smoke.length - 260);

  // Move smoke puffs and remove old ones
  const u = H / 800;
  const now = performance.now() / 1000;
  for (let i = smoke.length - 1; i >= 0; i--) {
    const s = smoke[i];
    s.age += dt;
    if (s.buoy) s.vy += s.buoy * dt;                         // smoke floats up
    if (s.swirl) {                                           // and curls in the air
      s.vx += Math.sin(now * 2.2 + s.phase + s.y * 0.012) * s.swirl * dt;
      s.vy += Math.cos(now * 1.7 + s.phase + s.x * 0.012) * s.swirl * 0.5 * dt;
    }
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vx *= 0.985;
    s.vy *= 0.99;
    if (s.age > s.life) smoke.splice(i, 1);
  }

  if (ash.length > 70) ash.splice(0, ash.length - 70);

  // Move ash: it flies up a little, then slowly drifts down
  for (let i = ash.length - 1; i >= 0; i--) {
    const a = ash[i];
    a.age += dt;
    a.vy += (a.ember ? 70 : 130) * u * dt;                // gravity pulls it back down
    a.vx += Math.sin(now * 6 + a.phase) * 70 * u * dt;    // flutters in the air
    a.rot += a.spin * dt;
    a.x += a.vx * dt;
    a.y += a.vy * dt;
    if (a.age > a.life) ash.splice(i, 1);
  }

  // Move bubbles up and remove them at the top
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const b = bubbles[i];
    b.y += dt * b.speed;
    b.x += Math.sin(now * 7 + b.phase) * 0.3 * dt;         // wobble side to side
    if (b.y > 1) bubbles.splice(i, 1);                     // pops at the water surface
  }

  updateText();
}

// Create one smoke puff. Every puff draws one of the cloud sprites.
function spawnSmoke(p) {
  smoke.push({
    sp: Math.floor(Math.random() * 5),     // which cloud picture to use
    rot: Math.random() * Math.PI * 2,      // starting angle
    spin: (Math.random() - 0.5) * 0.8,     // slow turning
    swirl: 0, buoy: 0, phase: Math.random() * Math.PI * 2,
    age: 0,
    ...p,
  });
}

// A small wisp of smoke from the coal bowl
function addPuff(x, y, size) {
  const u = H / 800;
  spawnSmoke({
    x, y,
    vx: (Math.random() - 0.5) * 40 * u * size,
    vy: -(30 + Math.random() * 50) * u * size,
    buoy: -(20 + Math.random() * 20) * u,
    swirl: (40 + Math.random() * 40) * u,
    r: (16 + Math.random() * 12) * u * size,
    grow: (30 + Math.random() * 25) * u * size,
    alpha: 0.16,
    life: 1.4 + Math.random() * 1.0,
  });
}

// One puff of EXHALED smoke: big, soft clouds that grow, swirl and float up.
function addExhale(x, y, strength) {
  const u = H / 800;
  spawnSmoke({
    x: x + (Math.random() - 0.5) * 14 * u,
    y: y + (Math.random() - 0.3) * 10 * u,
    vx: (Math.random() - 0.5) * 140 * u * strength,
    vy: (-10 + Math.random() * 110) * u * strength,   // starts out and down a bit...
    buoy: -(35 + Math.random() * 35) * u,             // ...then floats up
    swirl: (60 + Math.random() * 60) * u,             // curls and twists in the air
    r: (20 + Math.random() * 16) * u,
    grow: (45 + Math.random() * 40) * u,
    alpha: 0.28 + Math.random() * 0.14,
    life: 1.6 + Math.random() * 1.3,
  });
}

// A thin, fast wisp of smoke: small, faint, and it lives longer
function addWisp(x, y) {
  const u = H / 800;
  spawnSmoke({
    x, y,
    vx: (Math.random() - 0.5) * 240 * u,
    vy: (-50 + Math.random() * 130) * u,
    buoy: -(55 + Math.random() * 45) * u,
    swirl: (110 + Math.random() * 90) * u,
    r: (9 + Math.random() * 8) * u,
    grow: (22 + Math.random() * 20) * u,
    alpha: 0.2 + Math.random() * 0.1,
    life: 1.9 + Math.random() * 1.4,
  });
}

// A smoke RING: a circle of small puffs that all fly outward together
function addSmokeRing(x, y) {
  const u = H / 800;
  const pieces = 20;
  for (let i = 0; i < pieces; i++) {
    const angle = (i / pieces) * Math.PI * 2;
    spawnSmoke({
      x: x + Math.cos(angle) * 8 * u,
      y: y + Math.sin(angle) * 8 * u,
      vx: Math.cos(angle) * 95 * u,        // every piece moves away from the centre
      vy: Math.sin(angle) * 95 * u - 25 * u,
      buoy: -(15 * u),
      r: 11 * u, grow: 11 * u, alpha: 0.4,
      spin: 0, life: 1.5,
    });
  }
}

// One tiny piece of ash or one glowing ember flying up from the coal.
// About half are orange embers, the rest are small grey flakes.
function addAsh(x, y, hh) {
  const u = H / 800;
  const ember = Math.random() < 0.55;
  ash.push({
    x: x + (Math.random() - 0.5) * hh * 0.12,
    y: y + (Math.random() - 0.5) * 4 * u,
    vx: (Math.random() - 0.5) * 70 * u,
    vy: -(70 + Math.random() * 110) * u,
    ember,
    size: ember ? (1 + Math.random() * 1.6) * u : (1.4 + Math.random() * 2) * u,
    rot: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 8,
    phase: Math.random() * Math.PI * 2,
    age: 0,
    life: 0.6 + Math.random() * 0.9,
  });
}

// Update the step text, progress bar and lips meter
function updateText() {
  const step = STEPS[game.state];
  if (stepLabel) stepLabel.textContent = `STEP ${step.n} OF 3`;
  if (stepText) stepText.textContent = step.text;

  let progress = 0;
  if (game.state === "inhale") progress = game.inhaleTime / CONFIG.inhaleSeconds;
  if (game.state === "blow") progress = game.blowTime / CONFIG.blowSeconds;
  if (game.state === "done") progress = 1;
  if (barFill) barFill.style.width = `${Math.round(progress * 100)}%`;

  // Lips meter: only visible while the pipe is on your mouth
  if (meter && meterFill) {
    meter.style.opacity = game.state === "inhale" ? "1" : "0";
    meterFill.style.width = `${Math.min(100, Math.round((lipsValue / CONFIG.roundLipsThreshold) * 100))}%`;
    meterFill.style.background = lipsRound ? "#7ee787" : "#ffb454";
  }
}

/* ---------------------------------------------------------------
   9. DRAWING
---------------------------------------------------------------- */
function draw() {
  ctx.clearRect(0, 0, W, H);
  const L = layout();
  const u = H / 800;                       // scale unit
  const time = performance.now() / 1000;   // seconds (used for pulsing animations)
  const color = FLAVOURS[flavour].body;

  drawHookah(L, u, color, time);
  drawHose(L, u, color);
  drawAsh();
  drawSmoke();
  drawMarkers(L, u, time);
}

// A sideways metal gradient (brass look) between two x positions
function brassGradient(x0, x1) {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  g.addColorStop(0, "#6b4a14");
  g.addColorStop(0.25, "#d9b25a");
  g.addColorStop(0.45, "#fff1be");
  g.addColorStop(0.7, "#c49a38");
  g.addColorStop(1, "#5c3f10");
  return g;
}

function drawHookah(L, u, color, time) {
  const { hh, bx, by } = L;

  const plateY = by - hh * 0.74;        // the tray
  const bowlTop = by - hh;              // top of the bowl
  const jarR = hh * 0.15;               // vase belly size
  const jarY = by - hh * 0.17;          // vase belly centre
  const neckHalf = hh * 0.05;           // half width of the vase neck
  const neckTop = by - hh * 0.40;       // top of the vase neck
  const jarX = bx + Math.sin(time * 45) * 1.2 * u * game.bubbleLevel;   // small shake when bubbling

  // --- Soft shadow under the hookah
  const sh = ctx.createRadialGradient(bx, by + 4 * u, 2, bx, by + 4 * u, hh * 0.24);
  sh.addColorStop(0, "rgba(0,0,0,0.38)");
  sh.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = sh;
  ctx.beginPath();
  ctx.ellipse(bx, by + 4 * u, hh * 0.24, hh * 0.04, 0, 0, Math.PI * 2);
  ctx.fill();

  // --- Steel base plate
  const baseG = ctx.createLinearGradient(bx - hh * 0.17, 0, bx + hh * 0.17, 0);
  baseG.addColorStop(0, "#4a4f5c");
  baseG.addColorStop(0.35, "#c9ced9");
  baseG.addColorStop(0.6, "#8e95a5");
  baseG.addColorStop(1, "#3b3f4a");
  ctx.fillStyle = baseG;
  ctx.beginPath();
  ctx.ellipse(bx, by, hh * 0.17, hh * 0.028, 0, 0, Math.PI * 2);
  ctx.fill();

  // --- Glass vase: neck + round belly drawn as one shape
  const dy = Math.sqrt(jarR * jarR - neckHalf * neckHalf);
  const a1 = Math.atan2(-dy, -neckHalf);   // where the neck meets the belly (left)
  const a2 = Math.atan2(-dy, neckHalf);    // (right)
  const vasePath = () => {
    ctx.beginPath();
    ctx.moveTo(jarX - neckHalf, neckTop);
    ctx.lineTo(jarX - neckHalf, jarY - dy);
    ctx.arc(jarX, jarY, jarR, a1, a2, true);   // the long way round, through the bottom
    ctx.lineTo(jarX + neckHalf, neckTop);
    ctx.closePath();
  };

  // glass body (tinted with the flavour colour)
  const glassG = ctx.createLinearGradient(jarX - jarR, 0, jarX + jarR, 0);
  glassG.addColorStop(0, tint(color, -0.35, 0.85));
  glassG.addColorStop(0.35, tint(color, 0.05, 0.55));
  glassG.addColorStop(0.7, tint(color, 0.35, 0.55));
  glassG.addColorStop(1, tint(color, -0.45, 0.9));
  vasePath();
  ctx.fillStyle = glassG;
  ctx.fill();

  // water + bubbles, kept inside the vase shape
  const waterTop = jarY - jarR * 0.3;
  const tipY = jarY + jarR * 0.55;              // bottom end of the stem (bubbles start here)
  ctx.save();
  vasePath();
  ctx.clip();

  const waterG = ctx.createLinearGradient(0, waterTop, 0, jarY + jarR);
  waterG.addColorStop(0, "rgba(200,235,255,0.50)");
  waterG.addColorStop(1, "rgba(90,160,210,0.55)");
  ctx.fillStyle = waterG;
  ctx.fillRect(jarX - jarR, waterTop, jarR * 2, jarR * 2);

  // the stem dips down into the water
  ctx.fillStyle = "rgba(235,215,160,0.85)";
  ctx.fillRect(jarX - hh * 0.012, neckTop, hh * 0.024, tipY - neckTop);
  ctx.fillStyle = "rgba(60,40,10,0.55)";
  ctx.fillRect(jarX - hh * 0.012, tipY - 3 * u, hh * 0.024, 3 * u);

  // water surface line
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.6 * u;
  ctx.beginPath();
  ctx.moveTo(jarX - jarR, waterTop);
  ctx.lineTo(jarX + jarR, waterTop);
  ctx.stroke();

  // bubbles rise from the stem tip to the surface
  for (const b of bubbles) {
    const bx2 = jarX + b.x * jarR * 1.3;
    const by2 = tipY - b.y * (tipY - waterTop);
    const br = b.r * u;
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.beginPath();
    ctx.arc(bx2, by2, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.85)";
    ctx.lineWidth = 1.1 * u;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";                  // tiny shine on each bubble
    ctx.beginPath();
    ctx.arc(bx2 - br * 0.35, by2 - br * 0.35, br * 0.22, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // glass edge + shine
  vasePath();
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 1.8 * u;
  ctx.stroke();

  ctx.save();
  ctx.translate(jarX - jarR * 0.52, jarY - jarR * 0.1);
  ctx.rotate(-0.15);
  const shineG = ctx.createLinearGradient(0, -jarR * 0.6, 0, jarR * 0.6);
  shineG.addColorStop(0, "rgba(255,255,255,0.55)");
  shineG.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = shineG;
  ctx.beginPath();
  ctx.ellipse(0, 0, jarR * 0.1, jarR * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // --- Brass stem from the vase up to the tray
  const stemHalf = hh * 0.026;
  ctx.fillStyle = brassGradient(bx - stemHalf, bx + stemHalf);
  ctx.fillRect(bx - stemHalf, plateY, stemHalf * 2, neckTop - plateY);

  // decorative beads on the stem
  const beadYs = [0.2, 0.5, 0.8].map((t) => lerp(plateY, neckTop, t));
  for (const y of beadYs) {
    ctx.fillStyle = brassGradient(bx - hh * 0.05, bx + hh * 0.05);
    ctx.beginPath();
    ctx.ellipse(bx, y, hh * 0.048, hh * 0.02, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // black rubber grommet where the stem enters the vase
  ctx.fillStyle = "#16161c";
  ctx.beginPath();
  ctx.ellipse(bx, neckTop, neckHalf * 1.35, 5 * u, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 1 * u;
  ctx.stroke();

  // --- Hose port: a brass nozzle on the side of the stem
  const port = L.anchor;
  ctx.lineCap = "round";
  ctx.strokeStyle = "#7a5716";
  ctx.lineWidth = 9 * u;
  ctx.beginPath(); ctx.moveTo(bx + stemHalf, port.y); ctx.lineTo(port.x, port.y); ctx.stroke();
  ctx.strokeStyle = "#e8c775";
  ctx.lineWidth = 5 * u;
  ctx.beginPath(); ctx.moveTo(bx + stemHalf, port.y - 1 * u); ctx.lineTo(port.x, port.y - 1 * u); ctx.stroke();

  // --- Tray (ash plate) made of brass
  ctx.fillStyle = "#5c3f10";
  ctx.beginPath();
  ctx.ellipse(bx, plateY + 4 * u, hh * 0.21, hh * 0.04, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = brassGradient(bx - hh * 0.21, bx + hh * 0.21);
  ctx.beginPath();
  ctx.ellipse(bx, plateY, hh * 0.21, hh * 0.04, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(40,25,5,0.55)";           // the hollow inside the tray
  ctx.beginPath();
  ctx.ellipse(bx, plateY, hh * 0.15, hh * 0.026, 0, 0, Math.PI * 2);
  ctx.fill();

  // --- Ceramic bowl (narrow foot, wide belly, wide mouth)
  const sw = hh * 0.03;
  const y1 = by - hh * 0.83;
  const topHalf = hh * 0.095;
  ctx.beginPath();
  ctx.moveTo(bx - sw, plateY);
  ctx.lineTo(bx - sw, y1);
  ctx.bezierCurveTo(bx - hh * 0.12, y1 - hh * 0.01, bx - hh * 0.125, bowlTop + hh * 0.07, bx - topHalf, bowlTop);
  ctx.lineTo(bx + topHalf, bowlTop);
  ctx.bezierCurveTo(bx + hh * 0.125, bowlTop + hh * 0.07, bx + hh * 0.12, y1 - hh * 0.01, bx + sw, y1);
  ctx.lineTo(bx + sw, plateY);
  ctx.closePath();
  const bowlG = ctx.createLinearGradient(bx - hh * 0.12, 0, bx + hh * 0.12, 0);
  bowlG.addColorStop(0, tint(color, -0.5));
  bowlG.addColorStop(0.3, tint(color, 0.0));
  bowlG.addColorStop(0.5, tint(color, 0.4));
  bowlG.addColorStop(0.75, tint(color, -0.1));
  bowlG.addColorStop(1, tint(color, -0.55));
  ctx.fillStyle = bowlG;
  ctx.fill();

  // gold band around the bowl
  ctx.save();
  ctx.clip();
  ctx.fillStyle = brassGradient(bx - hh * 0.12, bx + hh * 0.12);
  ctx.fillRect(bx - hh * 0.13, by - hh * 0.9, hh * 0.26, 3.5 * u);
  ctx.fillRect(bx - hh * 0.13, by - hh * 0.865, hh * 0.26, 1.6 * u);
  ctx.restore();

  // --- Coals in the bowl
  const rimRy = hh * 0.02;
  ctx.fillStyle = "#1d1410";
  ctx.beginPath();
  ctx.ellipse(bx, bowlTop, topHalf, rimRy, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = tint(color, 0.45);
  ctx.lineWidth = 2 * u;
  ctx.stroke();

  const coals = [[-0.048, -0.004], [0.003, -0.01], [0.05, -0.002], [-0.02, 0.008], [0.028, 0.008]];
  for (const [ox, oy] of coals) {
    const cx = bx + ox * hh;
    const cy = bowlTop + oy * hh;
    const cr = hh * 0.022;
    const hot = game.coal;                               // 0.35 (dim) to 1 (bright)
    const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    cg.addColorStop(0, `rgba(255,${Math.round(110 + 110 * hot)},${Math.round(40 * hot)},1)`);
    cg.addColorStop(0.6, `rgba(${Math.round(120 + 120 * hot)},${Math.round(40 * hot + 20)},10,1)`);
    cg.addColorStop(1, "rgba(40,20,12,1)");
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.ellipse(cx, cy, cr, cr * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // soft orange glow above the coals
  const glowR = hh * (0.1 + game.coal * 0.12);
  const glow = ctx.createRadialGradient(bx, bowlTop, 2, bx, bowlTop - 8 * u, glowR);
  glow.addColorStop(0, `rgba(255,140,50,${0.2 + game.coal * 0.5})`);
  glow.addColorStop(1, "rgba(255,90,0,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(bx, bowlTop - 6 * u, glowR, 0, Math.PI * 2);
  ctx.fill();
}

function drawHose(L, u, color) {
  const a = L.anchor;   // start of the hose (on the hookah)
  const t = pipe;       // end of the hose (mouthpiece tip)
  const d = dist(a, t);
  // Control point makes the hose sag down like a real one
  const c = { x: (a.x + t.x) / 2, y: Math.max(a.y, t.y) + d * 0.22 + 20 * u };

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // soft shadow under the hose
  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 11 * u;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y + 3 * u);
  ctx.quadraticCurveTo(c.x, c.y + 3 * u, t.x, t.y + 3 * u);
  ctx.stroke();

  // hose body (dark)
  ctx.strokeStyle = tint(color, -0.45);
  ctx.lineWidth = 10 * u;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(c.x, c.y, t.x, t.y);
  ctx.stroke();

  // braided look: short bright dashes across the hose
  ctx.save();
  ctx.setLineDash([2.5 * u, 4.5 * u]);
  ctx.strokeStyle = tint(color, 0.3, 0.9);
  ctx.lineWidth = 8 * u;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(c.x, c.y, t.x, t.y);
  ctx.stroke();
  ctx.restore();

  // thin highlight along the top
  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  ctx.lineWidth = 1.6 * u;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y - 3 * u);
  ctx.quadraticCurveTo(c.x, c.y - 3 * u, t.x, t.y - 3 * u);
  ctx.stroke();

  // brass ring where the hose joins the hookah
  ctx.strokeStyle = "#d9b25a";
  ctx.lineWidth = 12 * u;
  ctx.beginPath();
  ctx.moveTo(a.x - 2 * u, a.y);
  ctx.lineTo(a.x + 5 * u, a.y);
  ctx.stroke();

  // Mouthpiece: a straight piece along the end of the hose
  let dx = t.x - c.x;
  let dy = t.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  const at = (back) => ({ x: t.x - dx * back * u, y: t.y - dy * back * u });
  const seg = (from, to, width, style) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width * u;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  };
  seg(at(72), at(26), 14, "#23232b");        // black lacquered body
  seg(at(72), at(26), 4, "#3a3a46");         // subtle shine on the body
  seg(at(66), at(62), 17, "#d9b25a");        // gold ring
  seg(at(40), at(36), 17, "#d9b25a");        // gold ring
  seg(at(26), at(0), 11, "#e8e8ee");         // silver tip
  seg(at(26), at(0), 3, "#ffffff");          // shine on the tip
}

// Draw smoke using the cloud sprites
function drawSmoke() {
  const sprites = getSprites();
  for (const s of smoke) {
    const life = s.age / s.life;                              // 0 -> 1 during its life
    const radius = s.r + s.grow * s.age;                      // puff grows bigger
    const fadeIn = Math.min(1, s.age / 0.15);                 // appears softly (no popping)
    const fadeOut = Math.pow(1 - life, 1.3);                  // then fades away slowly
    const alpha = fadeIn * fadeOut * (s.alpha ?? 0.3);
    if (alpha <= 0.002) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot + s.spin * s.age);
    ctx.drawImage(sprites[s.sp], -radius, -radius, radius * 2, radius * 2);
    ctx.restore();
  }
}

// Embers glow orange and fade; ash flakes are small, grey and tumble as they fall
function drawAsh() {
  for (const a of ash) {
    const life = a.age / a.life;
    const fade = 1 - life;
    if (a.ember) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const r = a.size * 3;
      const g = ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, r);
      g.addColorStop(0, `rgba(255,210,110,${fade})`);
      g.addColorStop(0.4, `rgba(255,120,30,${fade * 0.55})`);
      g.addColorStop(1, "rgba(255,70,0,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      const c = Math.round(lerp(150, 210, life));
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.rot);
      ctx.fillStyle = `rgba(${c},${c},${c},${fade * 0.8})`;
      ctx.fillRect(-a.size, -a.size * 0.6, a.size * 2, a.size * 1.2);
      ctx.restore();
    }
  }
}

// Text with a dark shadow so it is easy to read on top of the video
function drawLabel(text, x, y, size, color) {
  ctx.save();
  ctx.font = `bold ${size}px Georgia, serif`;
  ctx.textAlign = "center";
  ctx.fillStyle = color;
  ctx.shadowColor = "#000c";
  ctx.shadowBlur = 6;
  ctx.fillText(text, x, y);
  ctx.restore();
}

// The guide marks: HOLD mark, your hand dot, and the mouth target
function drawMarkers(L, u, time) {
  const pulse = 0.5 + 0.5 * Math.sin(time * 4);   // goes 0 -> 1 -> 0 over and over
  const lime = "#d9f08a";

  // A small ring on your hand so you can see it is being tracked
  if (hand) {
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, 11 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(hand.x, hand.y, 3 * u, 0, Math.PI * 2);
    ctx.fill();
  }

  // Step 1: a big CIRCLE around the pipe. Put your hand inside it to pick the pipe up.
  if (game.state === "pick" || game.state === "done") {
    const p = L.rest;
    const radius = H * CONFIG.grabDistance;          // same size as the real grab area
    const wobble = 1 + 0.05 * pulse;                 // gentle pulse so it catches the eye

    ctx.fillStyle = "rgba(217,240,138,0.18)";
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * wobble, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.shadowColor = lime;
    ctx.shadowBlur = 18 * u;
    ctx.strokeStyle = lime;
    ctx.lineWidth = 5 * u;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius * wobble, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // white progress ring that fills while your hand is inside
    const fill = Math.min(1, game.holdTime / CONFIG.grabSeconds);
    if (fill > 0) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 8 * u;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * wobble, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fill);
      ctx.stroke();
    }
    drawLabel("✋ HOLD HERE", p.x, p.y - radius - 14 * u, 20 * u, lime);
  }

  // Step 2: a circle stays on the pipe so you can see you are holding it
  if (game.state === "mouth" || game.state === "blow") {
    ctx.strokeStyle = "#7ee787";
    ctx.lineWidth = 4 * u;
    ctx.beginPath();
    ctx.arc(pipe.x, pipe.y, H * 0.05, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Step 2: a dashed ring on your mouth shows where to bring the pipe.
  // It turns green when you are close enough to snap.
  if (game.state === "mouth" && mouth) {
    const closeEnough = Math.min(dist(pipe, mouth), hand ? dist(hand, mouth) * 0.9 : Infinity) < H * CONFIG.snapDistance * 1.6;
    ctx.save();
    ctx.strokeStyle = closeEnough ? "#7ee787" : lime;
    ctx.lineWidth = 3 * u;
    ctx.setLineDash([8 * u, 6 * u]);
    ctx.beginPath();
    ctx.arc(mouth.x, mouth.y, H * CONFIG.snapDistance * (0.9 + 0.1 * pulse), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    drawLabel("BRING HERE", mouth.x, mouth.y + H * CONFIG.snapDistance + 26 * u, 15 * u, lime);
  }

  // Step 2b: a solid ring shows the pipe is attached to your lips
  if (game.state === "inhale" && mouth) {
    ctx.strokeStyle = lipsRound ? "#7ee787" : "#ffb454";
    ctx.lineWidth = 4 * u;
    ctx.beginPath();
    ctx.arc(mouth.x, mouth.y, (30 + 4 * pulse) * u, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/* ---------------------------------------------------------------
   10. SETUP – canvas size, buttons, camera, AI models, main loop
---------------------------------------------------------------- */
function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;   // keeps the canvas sharp on HD screens
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (game.state === "pick") resetRound();
}
window.addEventListener("resize", resizeCanvas);

// Buttons
$("resetBtn").onclick = resetRound;

$("flavourBtn").onclick = (e) => {
  const names = Object.keys(FLAVOURS);
  flavour = names[(names.indexOf(flavour) + 1) % names.length];
  e.target.textContent = `Flavour: ${flavour}`;
};

$("soundBtn").onclick = (e) => {
  soundOn = !soundOn;
  e.target.textContent = `Sound: ${soundOn ? "On" : "Off"}`;
};

// If something goes wrong while playing, show a small red message on the screen
// (and in the browser console) instead of silently freezing.
let errorBox = null;
function showFrameError(err) {
  console.error(err);
  if (!errorBox) {
    errorBox = document.createElement("div");
    errorBox.style.cssText =
      "position:fixed;left:12px;bottom:12px;max-width:80vw;padding:8px 12px;border-radius:8px;" +
      "background:#7a1f1f;color:#fff;font:12px monospace;z-index:20;";
    document.body.appendChild(errorBox);
  }
  errorBox.textContent = `Error: ${err?.message || err}`;
}

// Turn a camera error into a message a human can understand
function friendlyError(err) {
  switch (err?.name) {
    case "NotAllowedError":
      return "Camera permission was blocked. Click the camera icon in the address bar, choose Allow, then reload.";
    case "NotFoundError":
      return "No camera was found on this device.";
    case "NotReadableError":
      return "The camera is being used by another app or tab. Close it (Zoom, Meet, OBS...) and try again.";
    default:
      return `Could not start: ${err?.message || err}. Open this page with Live Server (localhost) or https.`;
  }
}

// Ask for the camera. Try HD first, then simple settings if that fails.
async function openCamera() {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
  } catch (err) {
    if (err.name === "NotAllowedError" || err.name === "NotFoundError") throw err; // no point retrying
    return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}

startBtn.onclick = async () => {
  startBtn.disabled = true;
  msg.className = "";
  msg.textContent = "Starting camera…";

  try {
    // Sound must be created after a click (browser rule)
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();

    // 1) Camera
    video.srcObject = await openCamera();
    await video.play();
    videoW = video.videoWidth;
    videoH = video.videoHeight;

    // 2) Load the AI models (downloaded once, then cached by the browser)
    msg.textContent = "Loading hand and face tracking…";
    const files = await FilesetResolver.forVisionTasks(CONFIG.wasmUrl);

    const handModel = await HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: CONFIG.handModelUrl },
      runningMode: "VIDEO",
      numHands: 1,
    });
    const faceModel = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: CONFIG.faceModelUrl },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,   // needed to know if the lips are round / mouth is open
    });

    getSprites();   // paint the smoke clouds now, so the first puff doesn't stutter

    startScreen.style.display = "none";
    resizeCanvas();
    resetRound();

    // 3) Main loop – runs about 60 times per second
    let lastTime = performance.now();
    let lastVideoTime = -1;

    const loop = () => {
      // Ask for the next frame FIRST, so one error can never stop the game
      requestAnimationFrame(loop);

      const now = performance.now();
      const dt = Math.min(0.05, (now - lastTime) / 1000);   // seconds since last frame
      lastTime = now;

      try {
        // Only run the AI when the camera has a NEW frame
        if (video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          readTracking(
            handModel.detectForVideo(video, now),
            faceModel.detectForVideo(video, now)
          );
        }
        update(dt);
      } catch (err) {
        showFrameError(err);   // show the problem, but keep drawing
      }

      try {
        draw();
      } catch (err) {
        showFrameError(err);
      }
    };
    loop();
  } catch (err) {
    console.error(err);
    startBtn.disabled = false;
    msg.className = "error";
    msg.textContent = friendlyError(err);
  }
};

resizeCanvas();