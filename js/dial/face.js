// Dial face geometry and material.
//
// Machined metal in SVG is a lighting problem, not a colour problem. Two things
// do all the work:
//   1. ANISOTROPY — a turned (lathe) face reflects a light band that sweeps
//      around a circle, not across it. SVG has no conic gradients, so we build
//      the ring out of small arc segments whose luminance follows the angle of
//      the light. 120 segments is cheap and reads as real metal.
//   2. LAYERED RINGS — a real dial is several machined parts at different
//      heights, each with its own dark separation and its own highlight edge.
//      Without those separations a dial looks like one printed disc.

const NS = 'http://www.w3.org/2000/svg';
// Key light from the upper LEFT. In SVG, y grows downward, so upper-left is
// -135°, not -45° (which is upper-right and contradicts every other highlight
// in the design system).
const LIGHT = (-3 * Math.PI) / 4;

const TAU = Math.PI * 2;
const at = (cx, cy, r, a) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];

function svg(tag, attrs = {}) {
  const node = document.createElementNS(NS, tag);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  return node;
}

/** Interpolate a hex colour, used to build the anisotropic ramp. */
function mix(a, b, t) {
  const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(',')})`;
}

/**
 * A ring of arc segments whose brightness tracks the angle to the key light.
 * @param {object} o
 * @param {number} o.r        mid radius
 * @param {number} o.w        ring thickness
 * @param {number} o.segments segment count
 * @param {string} o.dark     colour facing away from the light
 * @param {string} o.light    colour facing the light
 * @param {number} [o.power]  falloff sharpness
 * @param {number} [o.min]    floor brightness 0..1
 */
function anisoRing({ r, w, segments = 120, dark, light, power = 1.6, min = 0.08, cx = 200, cy = 200 }) {
  const g = svg('g');
  const step = TAU / segments;
  for (let i = 0; i < segments; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 1.02;
    // Brightness of a metal surface at angle a under a directional light.
    const facing = Math.cos(a0 - LIGHT);
    const t = Math.max(0, facing) ** power;
    const color = mix(dark, light, min + (1 - min) * t);
    const p0 = at(cx, cy, r, a0);
    const p1 = at(cx, cy, r, a1);
    const p2 = at(cx, cy, r - w, a1);
    const p3 = at(cx, cy, r - w, a0);
    g.appendChild(svg('path', {
      d: `M${p0[0].toFixed(2)} ${p0[1].toFixed(2)} A${r} ${r} 0 0 1 ${p1[0].toFixed(2)} ${p1[1].toFixed(2)}
          L${p2[0].toFixed(2)} ${p2[1].toFixed(2)} A${r - w} ${r - w} 0 0 0 ${p3[0].toFixed(2)} ${p3[1].toFixed(2)} Z`,
      fill: color,
    }));
  }
  return g;
}

/** A hairline groove: a dark ring with a lit edge one pixel below it. */
function groove({ r, w = 1.2, dark = '#0b0d0f', lit = '#8b939c', lift = 1, cx = 200, cy = 200 }) {
  const g = svg('g');
  g.appendChild(svg('circle', { cx, cy, r: r - lift / 2, fill: 'none', stroke: lit, 'stroke-opacity': '.20', 'stroke-width': w }));
  g.appendChild(svg('circle', { cx, cy, r: r + lift / 2, fill: 'none', stroke: dark, 'stroke-opacity': '.85', 'stroke-width': w }));
  return g;
}

export function buildDialFace(svgRoot, { interactive = true } = {}) {
  const defs = svg('defs');

  // Concentric turned finish: fine alternating rings, kept very low contrast so
  // they read as a surface texture rather than as stripes.
  defs.innerHTML = `
    <radialGradient id="faceBase" cx="42%" cy="34%" r="72%">
      <stop offset="0%" stop-color="#33383e"/>
      <stop offset="46%" stop-color="#262a2f"/>
      <stop offset="78%" stop-color="#1c1f23"/>
      <stop offset="100%" stop-color="#141619"/>
    </radialGradient>
    <radialGradient id="bossBase" cx="38%" cy="30%" r="78%">
      <stop offset="0%" stop-color="#4c5259"/>
      <stop offset="40%" stop-color="#343940"/>
      <stop offset="72%" stop-color="#22262b"/>
      <stop offset="100%" stop-color="#15171a"/>
    </radialGradient>
    <radialGradient id="boreBase" cx="50%" cy="45%" r="60%">
      <stop offset="0%" stop-color="#0a0b0d"/>
      <stop offset="70%" stop-color="#111316"/>
      <stop offset="100%" stop-color="#070809"/>
    </radialGradient>
    <linearGradient id="pointerGold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f0d3a0"/>
      <stop offset="38%" stop-color="#c69a5c"/>
      <stop offset="100%" stop-color="#8a6633"/>
    </linearGradient>
    <filter id="plateShadow" x="-25%" y="-25%" width="150%" height="150%">
      <feDropShadow dx="0" dy="6" stdDeviation="8" flood-color="#000" flood-opacity=".85"/>
    </filter>
    <filter id="engraveDeep" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="1" stdDeviation=".35" flood-color="#c9d1da" flood-opacity=".28"/>
    </filter>`;
  svgRoot.appendChild(defs);

  // ---------------------------------------------------------------- bezel ----
  // Outer machined bezel. Wide ring, strong anisotropic sweep: this is the part
  // that catches the light as the whole assembly moves.
  const bezel = svg('g', { filter: 'url(#plateShadow)' });
  bezel.appendChild(svg('circle', { cx: 200, cy: 200, r: 198, fill: '#0a0b0d' }));
  bezel.appendChild(anisoRing({ r: 198, w: 30, dark: '#23272c', light: '#848c95', power: 1.5, min: 0.03, segments: 144 }));
  // A second, tighter sweep on the inner half of the bezel: two reflections at
  // different radii is what makes a curved metal edge look curved.
  bezel.appendChild(anisoRing({ r: 175, w: 9, dark: '#2e3339', light: '#a4acb5', power: 2.6, min: 0.03, segments: 144 }));
  bezel.appendChild(groove({ r: 169, w: 1.6 }));
  svgRoot.appendChild(bezel);

  // ---------------------------------------------------------------- face -----
  const face = svg('g');
  face.appendChild(svg('circle', { cx: 200, cy: 200, r: 168, fill: 'url(#faceBase)' }));

  // Turned finish: 3 concentric hairlines, barely visible, but they give the
  // surface a lathe history instead of a flat fill.
  for (const r of [158, 142, 126]) {
    face.appendChild(svg('circle', {
      cx: 200, cy: 200, r, fill: 'none', stroke: '#000', 'stroke-opacity': '.18', 'stroke-width': .8,
    }));
    face.appendChild(svg('circle', {
      cx: 200, cy: 200, r: r - 1, fill: 'none', stroke: '#aab2bb', 'stroke-opacity': '.05', 'stroke-width': .8,
    }));
  }

  // Graduation. Major ticks every 5, minor every 1; numerals every 10.
  const ticks = svg('g');
  const numerals = svg('g');
  for (let i = 0; i < 100; i++) {
    const a = (i / 100) * TAU - Math.PI / 2;
    const major = i % 5 === 0;
    const dec = i % 10 === 0;
    const outer = 150;
    const inner = dec ? 136 : major ? 141 : 145;
    const p0 = at(200, 200, outer, a);
    const p1 = at(200, 200, inner, a);
    ticks.appendChild(svg('line', {
      x1: p0[0].toFixed(2), y1: p0[1].toFixed(2),
      x2: p1[0].toFixed(2), y2: p1[1].toFixed(2),
      stroke: dec ? '#e2e8ee' : major ? '#b6bec6' : '#79818a',
      'stroke-opacity': dec ? '.88' : major ? '.62' : '.42',
      'stroke-width': dec ? 2.4 : major ? 1.7 : 1,
      'stroke-linecap': 'butt',
    }));
  }

  for (let i = 0; i < 100; i += 10) {
    const a = (i / 100) * TAU - Math.PI / 2;
    const [x, y] = at(200, 200, 118, a);
    const label = String(i).padStart(2, '0');
    // Engraved: a dark incised core with a light lower edge.
    const t = svg('text', {
      x: x.toFixed(2), y: y.toFixed(2),
      'text-anchor': 'middle', 'dominant-baseline': 'central',
      class: 'dial-numeral',
    });
    t.textContent = label;
    numerals.appendChild(t);
  }

  // Face edge: a bevelled step down into the bezel, lit from above-left.
  face.appendChild(ticks);
  face.appendChild(numerals);
  svgRoot.appendChild(face);

  // --------------------------------------------------------------- rotor -----
  // The part the user turns: a knurled ring with a machined notch. Rotates.
  const rotor = svg('g');
  rotor.setAttribute('class', 'dial-rotor');

  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 103, fill: 'none', stroke: '#000', 'stroke-opacity': '.5', 'stroke-width': 3 }));
  rotor.appendChild(anisoRing({ r: 101, w: 7, dark: '#1e2226', light: '#8b939c', power: 1.8, min: 0.05, segments: 96 }));
  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 92, fill: 'url(#bossBase)' }));

  // Rim knurling on the rotor.
  for (let i = 0; i < 96; i++) {
    const a = (i / 96) * TAU;
    const facing = Math.max(0, Math.cos(a - LIGHT));
    const p0 = at(200, 200, 101, a);
    const p1 = at(200, 200, 93, a);
    rotor.appendChild(svg('line', {
      x1: p0[0].toFixed(2), y1: p0[1].toFixed(2),
      x2: p1[0].toFixed(2), y2: p1[1].toFixed(2),
      stroke: i % 2 ? '#0f1114' : '#aeb6bf',
      'stroke-opacity': i % 2 ? '.55' : (0.04 + facing * 0.16).toFixed(3),
      'stroke-width': 1.3,
    }));
  }

  rotor.appendChild(groove({ r: 86, w: 1.4 }));
  rotor.appendChild(anisoRing({ r: 84, w: 4, dark: '#272b31', light: '#9aa2ab', power: 2.4, min: 0.04, segments: 96 }));

  // Centre boss with a bore. A crisp specular wedge instead of a soft blob —
  // soft radial blobs are what make SVG metal look like plastic.
  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 56, fill: 'url(#boreBase)' }));
  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 56, fill: 'none', stroke: '#000', 'stroke-opacity': '.75', 'stroke-width': 2 }));
  const wedge = svg('path', { fill: 'none', stroke: '#e8eef4', 'stroke-opacity': '.16', 'stroke-width': 4, 'stroke-linecap': 'round' });
  wedge.setAttribute('d', `M ${at(200, 200, 50, -2.5)[0].toFixed(2)} ${at(200, 200, 50, -2.5)[1].toFixed(2)}
    A 50 50 0 0 1 ${at(200, 200, 50, -0.9)[0].toFixed(2)} ${at(200, 200, 50, -0.9)[1].toFixed(2)}`);
  rotor.appendChild(wedge);
  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 30, fill: '#0b0c0e' }));
  rotor.appendChild(svg('circle', { cx: 200, cy: 200, r: 30, fill: 'none', stroke: '#565d66', 'stroke-opacity': '.45', 'stroke-width': 1.4 }));

  // Rotor index: a machined scribe line and a small bore, not an arrow. It has
  // to read as a mark ON the metal when it rotates away from 12 o'clock — an
  // arrow shape reads as a second pointer, which is confusing.
  rotor.appendChild(svg('rect', { x: 199.1, y: 90, width: 1.8, height: 15, rx: .9, fill: '#0b0d0f' }));
  rotor.appendChild(svg('rect', { x: 199.1, y: 91, width: 1.8, height: 1, rx: .5, fill: '#c2cad2', 'fill-opacity': '.30' }));
  rotor.appendChild(svg('circle', { cx: 200, cy: 100, r: 2.1, fill: '#c8d0d8', 'fill-opacity': '.22' }));

  svgRoot.appendChild(rotor);

  // Fixed indicator: the machined pointer the user reads against.
  const pointer = svg('g', { 'aria-hidden': 'true' });
  pointer.appendChild(svg('path', {
    d: 'M200 40 L212 68 L188 68 Z',
    fill: 'url(#pointerGold)',
    stroke: '#4a3517',
    'stroke-opacity': '.8',
    'stroke-width': .8,
  }));
  pointer.appendChild(svg('path', { d: 'M200 46 L206 62 L194 62 Z', fill: '#f6e4c2', opacity: '.35' }));
  svgRoot.appendChild(pointer);

  return { rotor, ticks, numerals };
}
