import { World } from './World.js';
import { OUTLOOK } from './beats/outlook.js';

const canvas = document.querySelector('#scene');
const params = new URLSearchParams(window.location.search);
const debug = params.has('debug');
// Start time: ?t=30, or ?pov to jump straight to the view over the valley.
const startAt = params.has('pov') ? OUTLOOK.start + 4 : parseFloat(params.get('t')) || 0;
const clearAir = params.has('clearair'); // debug: no haze/fog

const world = new World(canvas, { debug, startAt, clearAir });
if (debug) window.world = world; // for inspecting/scripting from the browser console
world.start(); // renders (black) while everything loads

world
  .build()
  .then(() => {
    // Playback starts once everything is loaded. `?paused` holds it (handy
    // for screenshots and for inspecting a single moment).
    if (!params.has('paused')) world.play();
    document.body.dataset.ready = 'true';
  })
  .catch((err) => console.error('Failed to build world:', err));
