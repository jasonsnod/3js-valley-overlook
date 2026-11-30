import * as THREE from 'three';
import { TURN, povPose } from './turn.js';
import { setClipping } from '../core/camera.js';

/**
 * Beat 4 — the outlook. Seeing through the person's eyes: across the gap in
 * the trees, over the fog-filled valley to the layered ridges. The view
 * drifts very slightly, like someone standing and breathing, then cuts to
 * black at the end of the piece.
 */
export const OUTLOOK = {
  start: TURN.end, // 108
};

export class OutlookBeat {
  ownsCamera(t) {
    return t >= OUTLOOK.start;
  }

  poseCamera(camera, t) {
    const pov = povPose();
    const s = t - OUTLOOK.start;
    // Breathing (≈ 12 per minute) and a slow, slight sway of the gaze.
    // Both ease in from zero so the hand-off from the turn is seamless.
    const ease = Math.min(1, s / 6);
    const breathe = Math.sin(s * 1.25) * 0.004 * ease;
    const swayYaw = (Math.sin(s * 0.13) * 0.5 + Math.sin(s * 0.071 + 1.3) * 0.3) * ease;
    const swayPitch = Math.sin(s * 0.09 + 0.7) * 0.25 * ease;

    camera.position.copy(pov.position);
    camera.position.y += breathe;
    camera.rotation.order = 'YXZ';
    camera.rotation.set(0, 0, 0);
    camera.rotation.y = THREE.MathUtils.degToRad(pov.yaw + swayYaw) + Math.PI;
    camera.rotation.x = THREE.MathUtils.degToRad(pov.pitch + swayPitch);
    camera.fov = pov.fov;
    setClipping(camera, 1000);
    camera.updateProjectionMatrix();
  }

  lightLevel(t) {
    return t >= OUTLOOK.start ? 1 : 0;
  }

  backdropLevel(t) {
    return this.lightLevel(t);
  }

  shadowFrame() {
    return { target: new THREE.Vector3(0, -8, 30), extent: 65 };
  }

  update() {}
}
