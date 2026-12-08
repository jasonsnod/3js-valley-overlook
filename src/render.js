import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { World, DURATION } from './World.js';

/**
 * Offline renderer: steps the timeline at an exact frame rate (never real
 * time), so the video is perfectly smooth however slow each frame is to draw.
 * Frames are encoded in the browser (WebCodecs H.264) and saved as numbered
 * MP4 parts, so a render can stop at any part boundary and resume later.
 *
 * Open /render.html (dev server). URL options:
 *   ?width=1920&height=1080&fps=60   output format
 *   ?part=20                         seconds of video per part
 *   ?msaa=8&shadow=4096              quality extras (offline only)
 *   ?bitrate=24                      Mbit/s
 */
const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) ? parseFloat(params.get(k)) : d);
const CFG = {
  width: num('width', 1920),
  height: num('height', 1080),
  fps: num('fps', 60),
  partSeconds: num('part', 20),
  msaa: num('msaa', 8),
  shadow: num('shadow', 4096),
  bitrate: num('bitrate', 24) * 1e6,
};
const totalFrames = Math.round(DURATION * CFG.fps);
const framesPerPart = Math.round(CFG.partSeconds * CFG.fps);
const partCount = Math.ceil(totalFrames / framesPerPart);

const $ = (id) => document.getElementById(id);
const startBtn = $('start');
const stopBtn = $('stop');
const statusEl = $('status');
$('toPart').value = partCount;
$('fromPart').max = $('toPart').max = partCount;
const log = (msg) => (statusEl.textContent = msg);

// ---- scene, at a fixed output size -------------------------------------------
const canvas = $('scene');
const world = new World(canvas, { startAt: 0 });
const { renderer, camera, composer } = world;

// Higher-quality anti-aliasing on the HDR targets (must be set before they
// are (re)allocated by setSize below).
composer.renderTarget1.samples = CFG.msaa;
composer.renderTarget2.samples = CFG.msaa;

function applySize() {
  renderer.setPixelRatio(1);
  renderer.setSize(CFG.width, CFG.height, false);
  composer.setPixelRatio(1);
  composer.setSize(CFG.width, CFG.height);
  camera.aspect = CFG.width / CFG.height;
  camera.updateProjectionMatrix();
}
applySize();
// World listens for window resizes (live mode); undo that here.
window.addEventListener('resize', () => applySize());

await world.build();
world.env.sun.shadow.mapSize.set(CFG.shadow, CFG.shadow);
world.env.sun.shadow.map?.dispose();
world.env.sun.shadow.map = null;

function renderAt(t) {
  world.timeline.seek(t);
  world.update(0);
  composer.render();
}
renderAt(0);

// ---- encoding --------------------------------------------------------------
const codecConfig = {
  codec: 'avc1.640033', // H.264 High, level 5.1
  width: CFG.width,
  height: CFG.height,
  bitrate: CFG.bitrate,
  framerate: CFG.fps,
  latencyMode: 'quality',
  avc: { format: 'avc' },
};
const support = await VideoEncoder.isConfigSupported(codecConfig).catch((e) => ({ supported: false, e }));
if (!support.supported) {
  log('This browser cannot encode H.264 at this size via WebCodecs. Use a current Chrome or Edge.');
  throw new Error('VideoEncoder config unsupported');
}

const fileName = (p) => {
  const a = (p * framesPerPart) / CFG.fps;
  const b = Math.min(totalFrames, (p + 1) * framesPerPart) / CFG.fps;
  const pad = (s) => String(Math.round(s)).padStart(3, '0');
  return `valley-overlook_${CFG.height}p${CFG.fps}_part${String(p + 1).padStart(2, '0')}_${pad(a)}-${pad(b)}s.mp4`;
};

async function encodePart(p, onProgress) {
  const first = p * framesPerPart;
  const last = Math.min(totalFrames, first + framesPerPart); // exclusive
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: CFG.width, height: CFG.height, frameRate: CFG.fps },
    fastStart: 'in-memory',
  });
  let error = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (error = e),
  });
  encoder.configure(codecConfig);

  const usPerFrame = 1e6 / CFG.fps;
  for (let f = first; f < last; f++) {
    if (error) throw error;
    renderAt(f / CFG.fps);
    // Timestamps restart at 0 in each part, so parts join cleanly.
    const frame = new VideoFrame(canvas, { timestamp: Math.round((f - first) * usPerFrame), duration: Math.round(usPerFrame) });
    encoder.encode(frame, { keyFrame: (f - first) % (CFG.fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
    onProgress(f - first + 1, last - first);
    await yieldToBrowser();
  }
  await encoder.flush();
  encoder.close();
  if (error) throw error;
  muxer.finalize();
  return new Blob([target.buffer], { type: 'video/mp4' });
}

// MessageChannel yields without the 4 ms setTimeout clamp.
const channel = new MessageChannel();
const yieldToBrowser = () =>
  new Promise((r) => {
    channel.port1.onmessage = () => r();
    channel.port2.postMessage(0);
  });

// ---- saving: straight into a chosen folder (Chrome/Edge), else downloads -----
let dir = null;
async function save(blob, name) {
  if (dir) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// ---- UI ---------------------------------------------------------------------
let stopRequested = false;
startBtn.disabled = false;
startBtn.textContent = 'Choose folder & start';
log(
  `Ready: ${CFG.width}×${CFG.height} @ ${CFG.fps} fps, ${totalFrames} frames in ${partCount} parts of ${CFG.partSeconds}s.\n` +
    `MSAA ${CFG.msaa}×, shadow map ${CFG.shadow}px, ${CFG.bitrate / 1e6} Mbit/s.\n` +
    `Keep this tab visible while rendering (hidden tabs are throttled).`,
);

stopBtn.onclick = () => {
  stopRequested = true;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Stopping after this part…';
};

startBtn.onclick = async () => {
  const from = Math.max(1, Math.min(partCount, parseInt($('fromPart').value) || 1)) - 1;
  const to = Math.max(from + 1, Math.min(partCount, parseInt($('toPart').value) || partCount)) - 1;
  if (window.showDirectoryPicker) {
    try {
      dir = await window.showDirectoryPicker({ id: 'valley-render', mode: 'readwrite' });
    } catch {
      return; // picker cancelled
    }
  }
  startBtn.disabled = true;
  stopBtn.disabled = false;
  const t0 = performance.now();
  let framesDone = 0;
  const framesToDo = Math.min(totalFrames, (to + 1) * framesPerPart) - from * framesPerPart;
  const done = [];

  for (let p = from; p <= to; p++) {
    const name = fileName(p);
    const blob = await encodePart(p, (i, n) => {
      if (i % 10 && i !== n) return;
      const elapsed = (performance.now() - t0) / 1000;
      const rate = (framesDone + i) / elapsed;
      const eta = (framesToDo - framesDone - i) / rate;
      log(
        `Part ${p + 1}/${partCount}  frame ${i}/${n}   (${rate.toFixed(1)} frames/s)\n` +
          `Overall ${framesDone + i}/${framesToDo} frames · elapsed ${fmt(elapsed)} · remaining ~${fmt(eta)}\n` +
          (done.length ? `Saved: ${done.join(', ')}` : ''),
      );
    });
    framesDone += Math.min(totalFrames, (p + 1) * framesPerPart) - p * framesPerPart;
    await save(blob, name);
    done.push(name);
    console.info('saved', name, (blob.size / 1e6).toFixed(1) + ' MB');
    if (stopRequested) break;
  }

  const next = from + done.length + 1;
  log(
    `Finished ${done.length} part(s) in ${fmt((performance.now() - t0) / 1000)}.\nSaved: ${done.join(', ')}\n` +
      (next <= partCount ? `To resume later: start at part ${next}.` : 'All parts rendered.'),
  );
  startBtn.disabled = false;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Stop after this part';
  stopRequested = false;
};

function fmt(s) {
  if (!isFinite(s)) return '…';
  const m = Math.floor(s / 60);
  return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
}
