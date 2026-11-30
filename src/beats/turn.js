import * as THREE from 'three';
import { PULLOUT } from './pullout.js';
import { lerp, smoothstep, progress } from '../timeline/curves.js';
import { setClipping } from '../core/camera.js';
import { EYE_LEVEL } from '../world/head.js';

/**
 * Beat 3 — turn from the face into the person's point of view.
 *
 * Swivel: the camera stays where the pull-out left it, in front of the face,
 * and turns in place through 180° — as if mounted on a pole — until it looks
 * the way the person is looking. The face slides out of frame, the forest
 * sweeps past, and the valley swings in.
 * Settle: a short, subtle drift back into the face's own position, so the
 * view becomes theirs.
 *
 * Yaw is the compass of the camera's look direction in world space:
 * 180° = looking back at the face, 0° = straight out over the valley.
 * The person's right is -X (yaw -90°).
 */
export const TURN = {
  start: 80,
  end: 108,
  swivelEnd: 0.8, // fraction of the beat by which the swivel is complete
  settleStart: 0.7, // the drift back begins as the swivel eases to a stop
  swivelDirection: 1, // +1 = turn toward the person's right (the sunlit side); -1 = their left
  povOffset: new THREE.Vector3(0, 0, 0.07), // where it ends: just in front of the eyes
  povPitch: -3, // degrees, looking slightly down into the valley
  povFov: 55,
};

const smoother = (u) => u * u * u * (u * (u * 6 - 15) + 10);
const rad = THREE.MathUtils.degToRad;

/** The point-of-view pose: the turn's end and the outlook's resting pose. */
export function povPose() {
  return {
    position: new THREE.Vector3(0, EYE_LEVEL, 0).add(TURN.povOffset),
    yaw: 0,
    pitch: TURN.povPitch,
    fov: TURN.povFov,
  };
}

export class TurnBeat {
  constructor({ head, catchlights, pullout }) {
    this.catchlights = catchlights;
    this.eyes = head.localToWorld(new THREE.Vector3()); // between the eyes
    this.start = pullout.endPose();
    const look = this.start.target.clone().sub(this.start.position);
    this.startPitch = Math.atan2(look.y, Math.hypot(look.x, look.z));
    this.pos = new THREE.Vector3();
  }

  /** 0..1 through the whole beat (linear; each phase eases itself). */
  progress(t) {
    return progress(t, TURN.start, TURN.end - TURN.start);
  }

  swivel(u) {
    return smoother(Math.min(1, u / TURN.swivelEnd));
  }

  ownsCamera(t) {
    return t >= TURN.start;
  }

  poseCamera(camera, t) {
    const u = this.progress(t);
    const s = this.swivel(u);
    const settle = smoother(smoothstep(TURN.settleStart, 1, u));
    const pov = povPose();

    // Position: fixed on the "pole" during the swivel, then the subtle
    // drift back into the face.
    this.pos.copy(this.start.position).lerp(pov.position, settle);

    // Look direction: 180° → 0° around the chosen side.
    const yaw = Math.PI + TURN.swivelDirection * Math.PI * s;
    const pitch = lerp(this.startPitch, rad(pov.pitch), s);
    // The lens opens from portrait to a natural field of view as it comes
    // around, mostly once the face has left the frame.
    const fov = lerp(this.start.fov, pov.fov, smoothstep(0.25, 1, s));

    camera.position.copy(this.pos);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, yaw + Math.PI, 0); // three.js cameras look down -Z
    camera.fov = fov;
    // Near plane close while the face is in view; pushed out once the head
    // is behind the camera, for crisp depth across the valley.
    const faceDist = this.pos.distanceTo(this.start.target);
    setClipping(camera, lerp(faceDist, 1000, smoothstep(0.35, 0.6, s)));
    camera.updateProjectionMatrix();
  }

  lightLevel(t) {
    return t >= TURN.start ? 1 : 0;
  }

  backdropLevel(t) {
    return this.lightLevel(t);
  }

  /** Shadows widen from the face to the forest as the view opens up. */
  shadowFrame(t) {
    const w = smoothstep(0.2, 0.7, this.swivel(this.progress(t)));
    return {
      target: this.eyes.clone().add(new THREE.Vector3(0, -0.03, -0.04)).lerp(new THREE.Vector3(0, -8, 30), w),
      extent: Math.exp(lerp(Math.log(0.3), Math.log(65), w)),
    };
  }

  update(t) {
    if (t < TURN.start) return;
    // The glow fades as the face turns out of view.
    const fade = 1 - smoothstep(0, 0.25, this.swivel(this.progress(t)));
    this.catchlights.set(PULLOUT.glowEndLevel * fade, PULLOUT.glowEndSize);
  }
}
