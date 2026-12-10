import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { PolarLegCollider } from '../src/engine/stocking-fit';
import type { CharacterMetrics } from '../src/engine/types';
import { WaterSpraySystem } from '../src/engine/water-spray';

function createSyntheticCollider(side: 'L' | 'R', centerX: number): PolarLegCollider {
  const bone = new THREE.Bone();
  bone.position.set(centerX, 0.85, 0);
  bone.updateMatrixWorld(true);
  const segRadii = new Float32Array(36 * 44).fill(0.062);
  return {
    side,
    scale: 1,
    thigh: {
      bone,
      boneInvWorld: bone.matrixWorld.clone().invert(),
      originLocal: new THREE.Vector3(0, 0, 0),
      axisLocal: new THREE.Vector3(0, -1, 0),
      tangentLocal: new THREE.Vector3(1, 0, 0),
      bitangentLocal: new THREE.Vector3(0, 0, 1),
      length: 0.42,
      axialBins: 36,
      angleBins: 44,
      radii: segRadii,
    },
    shin: {
      bone,
      boneInvWorld: bone.matrixWorld.clone().invert(),
      originLocal: new THREE.Vector3(0, -0.42, 0),
      axisLocal: new THREE.Vector3(0, -1, 0),
      tangentLocal: new THREE.Vector3(1, 0, 0),
      bitangentLocal: new THREE.Vector3(0, 0, 1),
      length: 0.34,
      axialBins: 36,
      angleBins: 44,
      radii: segRadii,
    },
  };
}

const METRICS: CharacterMetrics = {
  heightM: 1.68,
  scale: 1.07,
  crotchY: 0.88,
  ankleY: 0.11,
  topBandY: 0.86,
  ankleBandY: 0.10,
  skirtHemY: 0.78,
  hipY: 0.94,
  kneeY: 0.56,
  legLength: 0.76,
  centerX: 0,
  centerZ: 0,
  minY: 0,
  maxY: 1.68,
};

describe('WaterSpraySystem', () => {
  it('wets fabric and skin on spray burst, spawns gravity drips, and clears cleanly', () => {
    const sys = new WaterSpraySystem();
    const cam = new THREE.PerspectiveCamera();
    const colL = createSyntheticCollider('L', 0.09);
    const colR = createSyntheticCollider('R', -0.09);

    const origin = new THREE.Vector3(0.25, 0.70, 0.55);
    const hit = new THREE.Vector3(-0.09, 0.62, 0.065);

    for (let i = 0; i < 4; i++) {
      sys.emitSprayBurst(origin, hit, 'R', 0.5, 0.68, 0.84, 1.0, 1.1);
    }

    const wet = sys.sampleWetness('R', 0.5, 0.68);
    expect(wet.fabricWet).toBeGreaterThan(0.5);
    expect(wet.skinWet).toBeGreaterThan(0.4);

    sys.step(1 / 60, cam, METRICS, [
      { side: 'L', cuffV: 0.84, collider: colL },
      { side: 'R', cuffV: 0.84, collider: colR },
    ]);

    const diag = sys.getDiagnostics();
    expect(diag.activeMistPuffs).toBeGreaterThan(0);
    expect(diag.activeDroplets).toBeGreaterThan(0);
    expect(diag.activeDrips).toBeGreaterThan(0);

    sys.clearAll();
    const afterClear = sys.getDiagnostics();
    expect(afterClear.maxWetR).toBe(0);
    expect(afterClear.activeDroplets).toBe(0);
    expect(afterClear.activeDrips).toBe(0);
    sys.dispose();
  });

  it('emits ballistic splash droplets on wet snap impact and splatters adjacent leg skin', () => {
    const sys = new WaterSpraySystem();
    const cam = new THREE.PerspectiveCamera();
    const colL = createSyntheticCollider('L', 0.09);
    const colR = createSyntheticCollider('R', -0.09);

    const hitPos = new THREE.Vector3(-0.09, 0.65, 0.065);
    const hitNorm = new THREE.Vector3(0, 0, 1);

    const spawned = sys.emitSnapSplash(hitPos, hitNorm, 'R', 0.5, 0.72, 0.95, 0.88, 1.0);
    expect(spawned).toBeGreaterThanOrEqual(20);

    for (let f = 0; f < 25; f++) {
      sys.step(1 / 60, cam, METRICS, [
        { side: 'L', cuffV: 0.84, collider: colL },
        { side: 'R', cuffV: 0.84, collider: colR },
      ]);
    }

    const diag = sys.getDiagnostics();
    expect(diag.totalSplashesEmitted).toBe(spawned);
    expect(diag.maxWetR).toBeGreaterThan(0.2);
    // 일부 물방울이 반대쪽 다리 또는 인접 피부에 충돌 스플래터됨
    expect(diag.totalSkinSplatters + (diag.maxWetL > 0 ? 1 : 0)).toBeGreaterThan(0);
    sys.dispose();
  });

  it('slides bare-skin rivulets away quickly while keeping silky skin sheen that slowly evaporates', () => {
    const sys = new WaterSpraySystem();
    const cam = new THREE.PerspectiveCamera();
    const colR = createSyntheticCollider('R', -0.09);
    const origin = new THREE.Vector3(0.2, 0.85, 0.5);
    const hit = new THREE.Vector3(-0.09, 0.82, 0.065);

    // 맨살 허벅지(legV=0.92 > cuffV=0.84)에 분무
    for (let i = 0; i < 3; i++) {
      sys.emitSprayBurst(origin, hit, 'R', 0.5, 0.92, 0.84, 1.0, 1.0);
    }

    // 0.3초 경과: 물줄기가 스르륵 흘러내리는 중이고 피부 광택(skinWet)도 높음
    for (let f = 0; f < 18; f++) {
      sys.step(1 / 60, cam, METRICS, [{ side: 'R', cuffV: 0.84, collider: colR }]);
    }
    const mid = sys.sampleWetness('R', 0.5, 0.92);
    expect(mid.skinWet).toBeGreaterThan(0.45);
    expect(mid.fabricWet).toBe(0);

    // 3.5초 경과: 흘러내리던 물줄기는 완전히 사라졌지만, 피부 광택(skinWet)은 아직 은은히 유지됨
    for (let f = 0; f < 210; f++) {
      sys.step(1 / 60, cam, METRICS, [{ side: 'R', cuffV: 0.84, collider: colR }]);
    }
    const afterRunoff = sys.sampleWetness('R', 0.5, 0.92);
    expect(sys.getDiagnostics().activeDrips).toBe(0);
    expect(afterRunoff.bead).toBeLessThan(0.02);
    expect(afterRunoff.skinWet).toBeGreaterThan(0.18);
    expect(afterRunoff.skinWet).toBeLessThan(mid.skinWet);

    // 25초 추가 경과: 피부 광택까지 깨끗하게 천천히 증발 완료
    for (let f = 0; f < 1500; f++) {
      sys.step(1 / 60, cam, METRICS, [{ side: 'R', cuffV: 0.84, collider: colR }]);
    }
    const afterDry = sys.sampleWetness('R', 0.5, 0.92);
    expect(afterDry.skinWet).toBeLessThan(0.01);
    sys.dispose();
  });

  it('respects Quest 2 VR performance droplet budget cap', () => {
    const sys = new WaterSpraySystem();
    sys.setQualityBudget(true);
    const cam = new THREE.PerspectiveCamera();
    const hitPos = new THREE.Vector3(0, 0.6, 0.06);
    const hitNorm = new THREE.Vector3(0, 0, 1);

    for (let i = 0; i < 12; i++) {
      sys.emitSnapSplash(hitPos, hitNorm, 'R', 0.5, 0.65, 1.0, 1.0, 1.0);
    }
    sys.step(1 / 60, cam, METRICS, []);
    const diag = sys.getDiagnostics();
    expect(diag.activeDroplets).toBeLessThanOrEqual(180);
    expect(diag.activeMistPuffs).toBeLessThanOrEqual(110);
    sys.dispose();
  });
});
