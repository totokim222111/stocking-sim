import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildQuest2BaseMatrix,
  computeAnchoredCalibrationOffset,
  eulerCmToHandOffset,
  handOffsetToEulerCm,
  mirrorHandOffset,
} from '../src/vr/vr-hand-calibration';

describe('VR Quest 2 Hand Calibration', () => {
  it('keeps Quest 2 standard base hand orientation upright and forward-facing (never inverted)', () => {
    const base = buildQuest2BaseMatrix();
    const rot = new THREE.Quaternion().setFromRotationMatrix(base);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(rot);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(rot);

    // 손등/엄지 위쪽(+Y) 성분이 양수(뒤집어지지 않음), 손가락 앞쪽(-Z) 성분이 전방(-Z)
    expect(up.y).toBeGreaterThan(0.8);
    expect(forward.z).toBeLessThan(-0.8);
  });

  it('computes exact trigger-anchored local offset so gripWorld * base * offset === anchorWorld', () => {
    const base = buildQuest2BaseMatrix();

    // 사용자가 트리거를 누른 순간 가상 손의 고정 월드 자세(anchorWorld)
    const anchorPos = new THREE.Vector3(0.22, 1.05, 0.44);
    const anchorQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, 0.25, -0.15, 'YXZ'));
    const anchorWorld = new THREE.Matrix4().compose(anchorPos, anchorQuat, new THREE.Vector3(1, 1, 1));

    // 사용자가 실제 Quest 2 조이스틱을 살짝 틀고 이동시켜 손 위치에 맞춘 상태(gripWorld)
    const gripPos = new THREE.Vector3(0.25, 1.01, 0.48);
    const gripQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.18, 0.12, 0.22, 'YXZ'));
    const gripWorld = new THREE.Matrix4().compose(gripPos, gripQuat, new THREE.Vector3(1, 1, 1));

    const offset = computeAnchoredCalibrationOffset(gripWorld, anchorWorld, base);
    const offsetMat = new THREE.Matrix4().compose(
      new THREE.Vector3(...offset.pos),
      new THREE.Quaternion(...offset.quat),
      new THREE.Vector3(1, 1, 1),
    );

    const reconstructed = new THREE.Matrix4()
      .multiplyMatrices(gripWorld, base)
      .multiply(offsetMat);

    const outPos = new THREE.Vector3();
    const outQuat = new THREE.Quaternion();
    const outScale = new THREE.Vector3();
    reconstructed.decompose(outPos, outQuat, outScale);

    expect(outPos.distanceTo(anchorPos)).toBeLessThan(0.0005);
    expect(Math.abs(outQuat.dot(anchorQuat))).toBeGreaterThan(0.9999);
  });

  it('clamps extreme tracking offsets within ergonomic 16cm safety radius', () => {
    const base = buildQuest2BaseMatrix();
    const gripWorld = new THREE.Matrix4().makeTranslation(0, 1.0, 0);
    const farAnchor = new THREE.Matrix4().makeTranslation(1.5, 1.0, 0);

    const offset = computeAnchoredCalibrationOffset(gripWorld, farAnchor, base);
    const len = Math.hypot(offset.pos[0], offset.pos[1], offset.pos[2]);
    expect(len).toBeLessThanOrEqual(0.1605);
  });

  it('mirrors right-to-left hand offset symmetrically across YZ plane and round-trips Euler/cm', () => {
    const right = eulerCmToHandOffset([2.5, -1.5, 3.0], [-14, 18, -9]);
    const left = mirrorHandOffset(right);

    expect(left.pos[0]).toBeCloseTo(-right.pos[0], 4);
    expect(left.pos[1]).toBeCloseTo(right.pos[1], 4);
    expect(left.pos[2]).toBeCloseTo(right.pos[2], 4);

    // 이중 대칭 반사는 원상태 복원
    const back = mirrorHandOffset(left);
    expect(back.pos[0]).toBeCloseTo(right.pos[0], 4);
    expect(back.quat[1]).toBeCloseTo(right.quat[1], 5);

    const decoded = handOffsetToEulerCm(right);
    expect(decoded.posCm[0]).toBeCloseTo(2.5, 1);
    expect(decoded.posCm[1]).toBeCloseTo(-1.5, 1);
    expect(decoded.posCm[2]).toBeCloseTo(3.0, 1);
    expect(decoded.rotDeg[0]).toBeCloseTo(-14, 0);
    expect(decoded.rotDeg[1]).toBeCloseTo(18, 0);
  });
});
