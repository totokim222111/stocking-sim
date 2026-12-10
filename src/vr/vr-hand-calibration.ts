import * as THREE from 'three';
import type { VrQualityTier } from '../engine/types';

export type VrHandSide = 'left' | 'right';

export interface VrHandOffset {
  /** 보정 위치 오프셋(m), 컨트롤러 기본 마운트 로컬 공간 기준 */
  pos: [number, number, number];
  /** 보정 회전 오프셋(quaternion [x, y, z, w]) */
  quat: [number, number, number, number];
}

export interface VrCalibrationData {
  version: 1;
  left: VrHandOffset;
  right: VrHandOffset;
  mirrorSymmetry: boolean;
  qualityTier: VrQualityTier;
}

const STORAGE_KEY = 'stocking_sim_vr_hand_cal_v1';
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAX_OFFSET_DIST_M = 0.16;

/**
 * Quest 2 (Oculus Touch v3) WebXR gripSpace 표준 기준 마운트.
 * - WebXR gripSpace는 -Z가 손가락 앞쪽, +Y가 엄지/손등 방향, +X가 오른쪽.
 * - Quest 2 그립의 인체공학적 손목 각도(-28° 피치)를 기본 보정해 손이 절대 뒤집히거나 꺾이지 않게 배치한다.
 */
export const QUEST2_BASE_HAND_POS: Readonly<[number, number, number]> = [0, -0.012, 0.028];
export const QUEST2_BASE_HAND_ROT_DEG: Readonly<[number, number, number]> = [-28, 0, 0];

export function createIdentityHandOffset(): VrHandOffset {
  return {
    pos: [0, 0, 0],
    quat: [0, 0, 0, 1],
  };
}

export function createDefaultVrCalibration(): VrCalibrationData {
  return {
    version: 1,
    left: createIdentityHandOffset(),
    right: createIdentityHandOffset(),
    mirrorSymmetry: true,
    qualityTier: 'performance',
  };
}

/**
 * Quest 2 표준 기본 마운트 로컬 행렬(B)을 반환한다.
 */
export function buildQuest2BaseMatrix(out = new THREE.Matrix4()): THREE.Matrix4 {
  const pos = new THREE.Vector3(...QUEST2_BASE_HAND_POS);
  const quat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      QUEST2_BASE_HAND_ROT_DEG[0] * DEG2RAD,
      QUEST2_BASE_HAND_ROT_DEG[1] * DEG2RAD,
      QUEST2_BASE_HAND_ROT_DEG[2] * DEG2RAD,
      'XYZ',
    ),
  );
  return out.compose(pos, quat, new THREE.Vector3(1, 1, 1));
}

/**
 * 오른손 ↔ 왼손 간 YZ 대칭 평면 반사 오프셋을 계산한다.
 * (X 이동 부호 반전, 쿼터니언은 Pitch(X) 유지 · Yaw(Y)/Roll(Z) 부호 반전)
 */
export function mirrorHandOffset(offset: VrHandOffset): VrHandOffset {
  return {
    pos: [-offset.pos[0], offset.pos[1], offset.pos[2]],
    quat: [offset.quat[0], -offset.quat[1], -offset.quat[2], offset.quat[3]],
  };
}

/**
 * 트리거를 누른 채 가상 손을 월드 공간의 기준 자세(anchorWorldMatrix)에 고정해 두고,
 * 사용자가 실제 Quest 2 조이스틱(gripWorldMatrix)을 자기 손 위치·각도에 맞췄을 때의
 * 정확한 로컬 보정 오프셋 U = (G * B)^(-1) * A 를 산출한다.
 */
export function computeAnchoredCalibrationOffset(
  gripWorldMatrix: THREE.Matrix4,
  anchorWorldMatrix: THREE.Matrix4,
  baseLocalMatrix = buildQuest2BaseMatrix(),
): VrHandOffset {
  const gb = new THREE.Matrix4().multiplyMatrices(gripWorldMatrix, baseLocalMatrix);
  const invGb = gb.clone().invert();
  const localDelta = new THREE.Matrix4().multiplyMatrices(invGb, anchorWorldMatrix);

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  localDelta.decompose(pos, quat, scale);

  // 트래킹 튐으로 손이 멀리 날아가지 않도록 인체공학적 ±16cm 범위 클램프
  if (pos.length() > MAX_OFFSET_DIST_M) {
    pos.setLength(MAX_OFFSET_DIST_M);
  }
  quat.normalize();

  return {
    pos: [Number(pos.x.toFixed(5)), Number(pos.y.toFixed(5)), Number(pos.z.toFixed(5))],
    quat: [
      Number(quat.x.toFixed(6)),
      Number(quat.y.toFixed(6)),
      Number(quat.z.toFixed(6)),
      Number(quat.w.toFixed(6)),
    ],
  };
}

export function handOffsetToEulerCm(offset: VrHandOffset): {
  posCm: [number, number, number];
  rotDeg: [number, number, number];
} {
  const q = new THREE.Quaternion(...offset.quat).normalize();
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  return {
    posCm: [
      Number((offset.pos[0] * 100).toFixed(1)),
      Number((offset.pos[1] * 100).toFixed(1)),
      Number((offset.pos[2] * 100).toFixed(1)),
    ],
    rotDeg: [
      Number((e.x * RAD2DEG).toFixed(1)),
      Number((e.y * RAD2DEG).toFixed(1)),
      Number((e.z * RAD2DEG).toFixed(1)),
    ],
  };
}

export function eulerCmToHandOffset(
  posCm: [number, number, number],
  rotDeg: [number, number, number],
): VrHandOffset {
  const pos = new THREE.Vector3(posCm[0] / 100, posCm[1] / 100, posCm[2] / 100);
  if (pos.length() > MAX_OFFSET_DIST_M) pos.setLength(MAX_OFFSET_DIST_M);
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(rotDeg[0] * DEG2RAD, rotDeg[1] * DEG2RAD, rotDeg[2] * DEG2RAD, 'YXZ'),
  );
  return {
    pos: [Number(pos.x.toFixed(5)), Number(pos.y.toFixed(5)), Number(pos.z.toFixed(5))],
    quat: [Number(q.x.toFixed(6)), Number(q.y.toFixed(6)), Number(q.z.toFixed(6)), Number(q.w.toFixed(6))],
  };
}

export function applyOffsetToObject(obj: THREE.Object3D, offset: VrHandOffset): void {
  obj.position.set(offset.pos[0], offset.pos[1], offset.pos[2]);
  obj.quaternion.set(offset.quat[0], offset.quat[1], offset.quat[2], offset.quat[3]).normalize();
}

export function loadVrCalibration(): VrCalibrationData {
  const def = createDefaultVrCalibration();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return def;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return def;
    const parsed = JSON.parse(raw) as Partial<VrCalibrationData>;
    const validVec3 = (a: unknown): a is [number, number, number] =>
      Array.isArray(a) && a.length === 3 && a.every((v) => typeof v === 'number' && Number.isFinite(v));
    const validVec4 = (a: unknown): a is [number, number, number, number] =>
      Array.isArray(a) && a.length === 4 && a.every((v) => typeof v === 'number' && Number.isFinite(v));

    if (parsed.left && validVec3(parsed.left.pos) && validVec4(parsed.left.quat)) {
      def.left = { pos: [...parsed.left.pos], quat: [...parsed.left.quat] };
    }
    if (parsed.right && validVec3(parsed.right.pos) && validVec4(parsed.right.quat)) {
      def.right = { pos: [...parsed.right.pos], quat: [...parsed.right.quat] };
    }
    if (typeof parsed.mirrorSymmetry === 'boolean') def.mirrorSymmetry = parsed.mirrorSymmetry;
    if (parsed.qualityTier === 'performance' || parsed.qualityTier === 'balanced') {
      def.qualityTier = parsed.qualityTier;
    }
  } catch {
    // 저장 데이터 오류 시 안전 기본값 복원
  }
  return def;
}

export function saveVrCalibration(cal: VrCalibrationData): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cal));
  } catch {
    // 시크릿 모드 등 저장 불가 환경 무시
  }
}
