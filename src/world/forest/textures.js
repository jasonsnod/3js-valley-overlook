import * as THREE from 'three';

/** Small seeded random generator, so every run builds the same forest. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A clump of broadleaf foliage on a transparent background: a few twigs
 * with ~150 overlapping leaves, denser toward the middle. Drawn onto leaf
 * cards; per-tree tint comes from instance colors.
 */
export function createLeafTexture(size = 512) {
  const rnd = seededRandom(7);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const mid = size / 2;

  // twigs
  g.strokeStyle = 'rgba(70, 58, 42, 1)';
  g.lineCap = 'round';
  for (let i = 0; i < 7; i++) {
    const a = rnd() * Math.PI * 2;
    g.lineWidth = 2 + rnd() * 2;
    g.beginPath();
    g.moveTo(mid, mid);
    g.quadraticCurveTo(
      mid + Math.cos(a + 0.4) * size * 0.2, mid + Math.sin(a + 0.4) * size * 0.2,
      mid + Math.cos(a) * size * 0.42, mid + Math.sin(a) * size * 0.42,
    );
    g.stroke();
  }

  // leaves, back to front: darker (shaded, inner) first, lighter on top
  const leaves = 150;
  for (let i = 0; i < leaves; i++) {
    const t = i / leaves;
    const r = Math.sqrt(rnd()) * size * 0.43;
    const a = rnd() * Math.PI * 2;
    const x = mid + Math.cos(a) * r, y = mid + Math.sin(a) * r;
    const len = size * (0.035 + rnd() * 0.03);
    const wid = len * (0.38 + rnd() * 0.15);
    const hue = 78 + rnd() * 22;
    const sat = 32 + rnd() * 22;
    const light = 14 + t * 18 + rnd() * 8;
    g.save();
    g.translate(x, y);
    g.rotate(a + (rnd() - 0.5) * 1.2);
    g.fillStyle = `hsl(${hue}, ${sat}%, ${light}%)`;
    g.beginPath();
    g.moveTo(-len, 0);
    g.quadraticCurveTo(0, -wid * 1.3, len, 0);
    g.quadraticCurveTo(0, wid * 1.3, -len, 0);
    g.fill();
    g.strokeStyle = `hsla(${hue}, ${sat}%, ${light + 10}%, 0.6)`; // midrib
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(-len * 0.9, 0);
    g.lineTo(len * 0.9, 0);
    g.stroke();
    g.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Grey-brown furrowed bark (oak/hickory-like), tiling. */
export function createBarkTexture() {
  const rnd = seededRandom(11);
  const w = 128, h = 512;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#5c544b';
  g.fillRect(0, 0, w, h);
  // vertical ridges and furrows
  for (let i = 0; i < 70; i++) {
    const x = rnd() * w;
    const dark = rnd() < 0.55;
    g.strokeStyle = dark ? `rgba(30, 26, 22, ${0.35 + rnd() * 0.4})` : `rgba(140, 132, 120, ${0.15 + rnd() * 0.25})`;
    g.lineWidth = 1 + rnd() * (dark ? 4 : 3);
    g.beginPath();
    let y = rnd() * h * 0.3 - 40;
    g.moveTo(x, y);
    let xx = x;
    while (y < h + 40) {
      y += 20 + rnd() * 40;
      xx += (rnd() - 0.5) * 8;
      g.lineTo(xx, y);
    }
    g.stroke();
  }
  // a little lichen/moss
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(${90 + rnd() * 30}, ${100 + rnd() * 30}, ${70 + rnd() * 20}, ${0.15 + rnd() * 0.2})`;
    g.beginPath();
    g.ellipse(rnd() * w, rnd() * h, 3 + rnd() * 8, 5 + rnd() * 14, 0, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}
