import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { createRenderer } from './core/renderer.js';
import { createCamera } from './core/camera.js';
import { createComposer } from './core/post.js';
import { Loop } from './core/Loop.js';
import { handleResize } from './core/resize.js';

import { Timeline } from './timeline/Timeline.js';
import { OpeningBeat } from './beats/opening.js';
import { PullOutBeat } from './beats/pullout.js';
import { TurnBeat } from './beats/turn.js';
import { OutlookBeat } from './beats/outlook.js';
import { DebugPanel } from './debug/DebugPanel.js';

import { createEnvironment } from './world/environment.js';
import { createSkyEnvironment } from './world/skyEnvironment.js';
import { createSky } from './world/sky.js';
import { loadTerrain } from './world/terrain.js';
import { atmosphereUniforms } from './world/atmosphere.js';
import { createForest } from './world/forest/forest.js';
import { loadHead } from './world/head.js';
import { Catchlights, sunDirection } from './world/catchlights.js';

export const DURATION = 180; // seconds — the whole piece; it cuts to black here

/**
 * Owns the renderer/scene/camera, assembles the world, and runs the
 * timeline: each frame the beats pose the scene for `timeline.time`.
 *
 * Beats, in order: opening (light in darkness) → pull-out (eye to face) →
 * turn (into the person's point of view) → outlook (the valley).
 */
export class World {
  constructor(canvas, { debug = false, startAt = 0, clearAir = false } = {}) {
    this.debug = debug;
    this.clearAir = clearAir;
    this.renderer = createRenderer(canvas);
    this.scene = new THREE.Scene();
    this.camera = createCamera();

    const post = createComposer(this.renderer, this.scene, this.camera);
    this.composer = post.composer;
    this.loop = new Loop(this.renderer, () => this.composer.render());
    handleResize(this.renderer, this.camera, post.resize);

    this.timeline = new Timeline({ duration: DURATION });
    this.timeline.seek(startAt);
    this.beats = [];
    this.freeCamera = false;
    this.forceLights = false;

    if (debug) {
      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.enableDamping = true;
      this.controls.enabled = false;
      this.panel = new DebugPanel(this.timeline, {
        onFreeCamera: (on) => this.setFreeCamera(on),
        onLights: (on) => (this.forceLights = on),
      });
    }

    this.loop.add({ update: (delta) => this.update(delta) });
  }

  async build() {
    const sunDir = sunDirection(); // the real sun at the real place and moment
    this.sunDir = sunDir;

    this.env = createEnvironment(this.scene);
    this.env.setLevel(0); // the piece opens in total darkness

    // Outdoor sky for skin and eyes to reflect.
    this.scene.environment = createSkyEnvironment(this.renderer);

    // One shared set of air/light values for sky, terrain and trees.
    this.atm = atmosphereUniforms(sunDir);
    this.env.backdropTargets.push(this.atm.uLevel);
    if (this.clearAir) {
      // Debug (?clearair): no haze or fog, to inspect the land itself.
      this.atm.uFogDensity.value = 0;
      this.atm.uHazeDistance.value = 1e9;
    }

    const [head, terrain] = await Promise.all([loadHead(), loadTerrain(this.atm)]);

    this.sky = createSky(this.atm);
    this.terrain = terrain;
    this.forest = createForest(terrain, this.atm);
    this.scene.add(this.sky, this.terrain, this.forest);
    if (this.debug) console.info('forest trees', JSON.stringify(this.forest.userData.counts));

    this.head = head;
    this.scene.add(this.head);
    this.head.updateMatrixWorld(true);
    this.headShadowTarget = this.head.localToWorld(new THREE.Vector3(0, -0.03, -0.04));

    this.catchlights = new Catchlights(this.scene, this.head);
    const ctx = { scene: this.scene, head: this.head, catchlights: this.catchlights };
    const pullout = new PullOutBeat(ctx);
    this.beats.push(new OpeningBeat(ctx), pullout, new TurnBeat({ ...ctx, pullout }), new OutlookBeat());
  }

  update(delta) {
    this.timeline.update(delta);
    const t = this.timeline.time;
    const ended = t >= DURATION; // hold on the valley, then straight to black

    // The beat that most recently started is in charge of the camera.
    const active = this.beats.findLast((b) => b.ownsCamera(t));

    // Light on the person and the landscape behind/around them.
    const light = ended ? 0 : Math.max(0, ...this.beats.map((b) => b.lightLevel(t)));
    const backdrop = ended ? 0 : Math.max(0, ...this.beats.map((b) => b.backdropLevel(t)));
    this.env?.setLevel(this.forceLights ? 1 : light, this.forceLights ? 1 : backdrop);

    // Shadows fitted to what's on screen: the face, or the forest.
    if (this.headShadowTarget) {
      const frame = active?.shadowFrame?.(t) ?? { target: this.headShadowTarget, extent: 0.3 };
      this.env.aimSun(frame.target, this.sunDir, frame.extent);
    }

    if (!this.freeCamera) active?.poseCamera(this.camera, t);
    for (const beat of this.beats) beat.update(t);
    if (ended) this.catchlights?.set(0, 0.001);
    this.catchlights?.faceCamera(this.camera);

    if (this.controls?.enabled) this.controls.update();
    this.panel?.update();
  }

  setFreeCamera(on) {
    this.freeCamera = on;
    if (!this.controls) return;
    this.controls.enabled = on;
    if (on) {
      // Start orbiting from where the timeline camera is, at a normal lens.
      const target = new THREE.Vector3();
      this.camera.getWorldDirection(target).multiplyScalar(0.3).add(this.camera.position);
      this.controls.target.copy(target);
      this.camera.fov = 50;
      this.camera.updateProjectionMatrix();
    }
  }

  start() {
    this.loop.start();
  }

  play() {
    this.timeline.play();
  }
}
