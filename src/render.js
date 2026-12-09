import { Muxer, ArrayBufferTarget, FileSystemWritableFileStreamTarget } from 'mp4-muxer';
import { World, DURATION } from './World.js';

/**
 * Offline renderer: steps the timeline at an exact frame rate (never real
 * time), so the video is perfectly smooth however slow each frame is to draw.
 * Frames are encoded in the browser (WebCodecs H.264) and streamed straight
 * into one MP4 file on disk, so even a long, high-bitrate video never has to
 * fit in memory.
 *
 * Open /render.html (dev server). URL options:
 *   ?width=1920&height=1080&fps=60   output format
 *   ?msaa=8&shadow=4096              quality extras (offline only)
 *   ?bitrate=24                      Mbit/s
 */
const params = new URLSearchParams(location.search);
const num = (k, d) => (params.has(k) ? parseFloat(params.get(k)) : d);
const CFG = {
  width: num('width', 1920),
  height: num('height', 1080),
  fps: num('fps', 60),
  msaa: num('msaa', 8),
  shadow: num('shadow', 4096),
  bitrate: num('bitrate', 24) * 1e6,
};
const totalFrames = Math.round(DURATION * CFG.fps);
const fileName = `valley-overlook_${CFG.height}p${CFG.fps}.mp4`;
const estimatedMB = Math.round((CFG.bitrate * DURATION) / 8 / 1e6);

const $ = (id) => document.getElementById(id);
const startBtn = $('start');
const stopBtn = $('stop');
const statusEl = $('status');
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

// MessageChannel yields without the 4 ms setTimeout clamp.
const channel = new MessageChannel();
const yieldToBrowser = () =>
  new Promise((r) => {
    channel.port1.onmessage = () => r();
    channel.port2.postMessage(0);
  });

/**
 * Renders and encodes every frame into `target`. Returns false if cancelled.
 * `fastStart: false` lets the muxer write as it goes (the index goes at the
 * end of the file, which every normal player handles).
 */
async function encodeAll(target, onProgress, cancelled) {
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: CFG.width, height: CFG.height, frameRate: CFG.fps },
    fastStart: false,
  });
  let error = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => (error = e),
  });
  encoder.configure(codecConfig);

  const usPerFrame = 1e6 / CFG.fps;
  for (let f = 0; f < totalFrames; f++) {
    if (error) throw error;
    if (cancelled()) {
      encoder.close();
      return false;
    }
    renderAt(f / CFG.fps);
    const frame = new VideoFrame(canvas, { timestamp: Math.round(f * usPerFrame), duration: Math.round(usPerFrame) });
    encoder.encode(frame, { keyFrame: f % (CFG.fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 1));
    onProgress(f + 1);
    await yieldToBrowser();
  }
  await encoder.flush();
  encoder.close();
  if (error) throw error;
  muxer.finalize();
  return true;
}

// ---- UI ---------------------------------------------------------------------
let cancelRequested = false;
startBtn.disabled = false;
startBtn.textContent = 'Choose file & start';
log(
  `Ready: ${CFG.width}×${CFG.height} @ ${CFG.fps} fps, ${totalFrames} frames (${DURATION}s) into one file, ~${estimatedMB} MB.\n` +
    `MSAA ${CFG.msaa}×, shadow map ${CFG.shadow}px, ${CFG.bitrate / 1e6} Mbit/s.\n` +
    `Keep this tab visible while rendering (hidden tabs are throttled).`,
);

stopBtn.onclick = () => {
  cancelRequested = true;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Cancelling…';
};

startBtn.onclick = async () => {
  // Stream to a file on disk (Chrome/Edge); otherwise build in memory and download.
  let fileStream = null;
  if (window.showSaveFilePicker) {
    try {
      const handle = await window.showSaveFilePicker({
        id: 'valley-render',
        suggestedName: fileName,
        types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
      });
      fileStream = await handle.createWritable();
    } catch {
      return; // picker cancelled
    }
  }
  const target = fileStream ? new FileSystemWritableFileStreamTarget(fileStream) : new ArrayBufferTarget();

  startBtn.disabled = true;
  stopBtn.disabled = false;
  cancelRequested = false;
  const t0 = performance.now();

  let finished = false;
  try {
    finished = await encodeAll(
      target,
      (i) => {
        if (i % 10 && i !== totalFrames) return;
        const elapsed = (performance.now() - t0) / 1000;
        const rate = i / elapsed;
        log(
          `Frame ${i}/${totalFrames}  (${((100 * i) / totalFrames).toFixed(1)}%, video time ${(i / CFG.fps).toFixed(1)}s)\n` +
            `${rate.toFixed(1)} frames/s · elapsed ${fmt(elapsed)} · remaining ~${fmt((totalFrames - i) / rate)}`,
        );
      },
      () => cancelRequested,
    );
  } catch (err) {
    console.error(err);
    log(`Render failed: ${err?.message ?? err}`);
  }

  const took = fmt((performance.now() - t0) / 1000);
  if (fileStream) {
    if (finished) await fileStream.close();
    else await fileStream.abort().catch(() => {}); // discard the partial file
  } else if (finished) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([target.buffer], { type: 'video/mp4' }));
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
  if (finished) log(`Done in ${took}: saved ${fileName} (${totalFrames} frames).`);
  else if (cancelRequested) log(`Cancelled after ${took}. No file was kept.`);

  startBtn.disabled = false;
  stopBtn.disabled = true;
  stopBtn.textContent = 'Cancel';
};

function fmt(s) {
  if (!isFinite(s)) return '…';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.round(s % 60)).padStart(2, '0');
  return h ? `${h}h ${String(m).padStart(2, '0')}m ${sec}s` : `${m}m ${sec}s`;
}
