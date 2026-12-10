import * as THREE from 'three';
import { buildLegBoneMask, isLegSkinnedVertex } from './character-rig';
import type { CharacterRig, LegSide } from './types';

export const DEFAULT_STOCKING_COLS = 44;
export const DEFAULT_STOCKING_ROWS = 68;
const COLLIDER_AXIAL_BINS = 36;
const COLLIDER_ANGLE_BINS = 44;

export interface SkinTriangle {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  nx: number;
  ny: number;
  nz: number;
  minY: number;
  maxY: number;
  side: LegSide;
  // 각 꼭짓점의 스키닝 데이터 (최대 4개 본)
  jA: [number, number, number, number];
  wA: [number, number, number, number];
  jB: [number, number, number, number];
  wB: [number, number, number, number];
  jC: [number, number, number, number];
  wC: [number, number, number, number];
}

export interface PolarSegmentTable {
  bone: THREE.Bone;
  boneInvWorld: THREE.Matrix4;
  originLocal: THREE.Vector3;
  axisLocal: THREE.Vector3;
  tangentLocal: THREE.Vector3;
  bitangentLocal: THREE.Vector3;
  length: number;
  axialBins: number;
  angleBins: number;
  radii: Float32Array; // [axialBins * angleBins]
}

export interface PolarLegCollider {
  side: LegSide;
  scale: number;
  thigh: PolarSegmentTable;
  shin: PolarSegmentTable;
}

export interface FittedLegSleeveData {
  side: LegSide;
  cols: number;
  rows: number;
  /** 물리 파티클 수 = rows * cols */
  particleCount: number;
  /** 렌더 정점 수 = rows * (cols + 1) (마지막 열은 u=1.0 UV 심 복제) */
  renderVertexCount: number;
  /** 스켈레톤 바인드 로컬 좌표 (LBS 기준점, len = particleCount * 3) */
  bindPositions: Float32Array;
  /** 스켈레톤 바인드 로컬 법선 (len = particleCount * 3) */
  bindNormals: Float32Array;
  /** 피팅 시점 월드 피부 표면 좌표 (len = particleCount * 3) */
  skinWorldPositions: Float32Array;
  /** 피팅 시점 월드 피부 법선 (len = particleCount * 3) */
  skinWorldNormals: Float32Array;
  /** 파티클별 스킨 본 인덱스 (4개/정점) */
  skinIndices: Uint16Array;
  /** 파티클별 스킨 본 가중치 (4개/정점) */
  skinWeights: Float32Array;
  /** 스켈레톤 참조 */
  skeleton: THREE.Skeleton | null;
  /** 렌더 정점 -> 물리 파티클 매핑 (len = renderVertexCount) */
  renderToParticle: Int32Array;
  /** 렌더 정점 UV (len = renderVertexCount * 2) */
  renderUvs: Float32Array;
  /** 렌더 삼각형 인덱스 (len = (rows - 1) * cols * 6) */
  renderIndices: Uint32Array;
  /** 피팅 오프셋(m) */
  restOffset: number;
  /** 각 행의 다리 중심선 [cx, cz] (len = rows * 2) */
  rowCenters: Float32Array;
  /** 파티클별 해부학적 연부조직 유연도 0..1 (len = particleCount) */
  particleSoftness: Float32Array;
  /** 자동 생성된 해부학적 극좌표 콜라이더 */
  collider: PolarLegCollider;
}

/**
 * 모델 독립적인 다리 해부학적 연부조직 유연도(0=뼈/이음매, 1=부드러운 허벅지 살).
 * 피부 셰이더(aLegSoftness)와 스타킹 솔버가 완전히 동일한 함수를 공유해
 * 압박·경계 눌림·올나감 솟음이 1mm 오차 없이 맞물리게 한다.
 */
export function evalLegSoftness(legV: number, radialDx: number, radialDz: number): number {
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  // 발목(0.02 이하) 및 골반 경계(1.12 이상)에서는 0으로 감쇠해 인접 서브메시 이음매 틈 방지
  const ankleFade = smoothstep(0.02, 0.11, legV);
  const pelvisFade = 1 - smoothstep(1.04, 1.15, legV);
  const endMask = ankleFade * pelvisFade;
  if (endMask <= 1e-4) return 0;

  const front = Math.max(0, radialDz);
  const back = Math.max(0, -radialDz);
  const side = Math.abs(radialDx);

  // 허벅지(0.56~1.05): 앞쪽도 통통하고 뒤·안·바깥쪽은 더 부드러움
  const thighRegion = smoothstep(0.49, 0.66, legV);
  const thighSoft = 0.80 + 0.18 * Math.min(1, back * 0.9 + side * 0.75);

  // 무릎(0.42~0.55): 앞 무릎뼈는 단단(0.16), 무릎 뒤는 중간(0.44)
  const kneeBell = Math.exp(-Math.pow((legV - 0.485) / 0.065, 2));
  const kneeSoft = 0.16 * front + 0.44 * (1 - front);

  // 종아리(0.10~0.42): 앞 정강이뼈는 단단(0.13), 뒤 종아리 알은 탄력적(0.58)
  const calfSoft = 0.13 * Math.pow(front, 1.3) + 0.58 * Math.min(1, back * 0.95 + side * 0.65);

  let base = calfSoft * (1 - thighRegion) + thighSoft * thighRegion;
  base = base * (1 - kneeBell * 0.72) + kneeSoft * (kneeBell * 0.72);
  return Math.max(0, Math.min(1, base * endMask));
}

export interface FittedStockingSet {
  left: FittedLegSleeveData;
  right: FittedLegSleeveData;
  briefCap: THREE.SkinnedMesh | THREE.Mesh | null;
  footCap: THREE.SkinnedMesh | THREE.Mesh | null;
  briefCaps: Array<THREE.SkinnedMesh | THREE.Mesh>;
  footCaps: Array<THREE.SkinnedMesh | THREE.Mesh>;
  coverageRatio: { left: number; right: number };
}

function rayIntersectTriangleHorizontal(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dz: number,
  tri: SkinTriangle,
): { t: number; u: number; v: number; w: number } | null {
  const e1x = tri.bx - tri.ax;
  const e1y = tri.by - tri.ay;
  const e1z = tri.bz - tri.az;
  const e2x = tri.cx - tri.ax;
  const e2y = tri.cy - tri.ay;
  const e2z = tri.cz - tri.az;

  // D = (dx, 0, dz)
  const px = -dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y;

  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return null;

  const invDet = 1 / det;
  const tx = ox - tri.ax;
  const ty = oy - tri.ay;
  const tz = oz - tri.az;

  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-4 || u > 1 + 1e-4) return null;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;

  const v = (dx * qx + dz * qz) * invDet;
  if (v < -1e-4 || u + v > 1 + 1e-4) return null;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t <= 1e-4) return null;

  const cu = Math.max(0, Math.min(1, u));
  const cv = Math.max(0, Math.min(1 - cu, v));
  const cw = Math.max(0, 1 - cu - cv);
  return { t, u: cu, v: cv, w: cw };
}

function blendVertexSkinWeights(
  jA: [number, number, number, number],
  wA: [number, number, number, number],
  jB: [number, number, number, number],
  wB: [number, number, number, number],
  jC: [number, number, number, number],
  wC: [number, number, number, number],
  wa: number,
  wb: number,
  wc: number,
): { joints: [number, number, number, number]; weights: [number, number, number, number] } {
  const acc = new Map<number, number>();
  const add = (js: [number, number, number, number], ws: [number, number, number, number], factor: number) => {
    for (let k = 0; k < 4; k++) {
      const weight = ws[k] * factor;
      if (weight > 1e-6) {
        acc.set(js[k], (acc.get(js[k]) ?? 0) + weight);
      }
    }
  };
  add(jA, wA, wa);
  add(jB, wB, wb);
  add(jC, wC, wc);

  const top4 = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top4.reduce((s, [, v]) => s + v, 0) || 1;
  return {
    joints: [top4[0]?.[0] ?? 0, top4[1]?.[0] ?? 0, top4[2]?.[0] ?? 0, top4[3]?.[0] ?? 0],
    weights: [
      (top4[0]?.[1] ?? 0) / sum,
      (top4[1]?.[1] ?? 0) / sum,
      (top4[2]?.[1] ?? 0) / sum,
      (top4[3]?.[1] ?? 0) / sum,
    ],
  };
}

/**
 * 스키닝 메시의 현재 포즈 월드 정점과 바인드 공간 정점 매핑을 함께 추출한다.
 */
function extractLegSkinTriangles(
  rig: CharacterRig,
  yMin: number,
  yMax: number,
): {
  triangles: SkinTriangle[];
  worldVertsBySide: { L: Array<[number, number, number]>; R: Array<[number, number, number]> };
  primarySkeleton: THREE.Skeleton | null;
} {
  rig.root.updateMatrixWorld(true);
  const triangles: SkinTriangle[] = [];
  const worldVertsBySide: { L: Array<[number, number, number]>; R: Array<[number, number, number]> } = {
    L: [],
    R: [],
  };
  let primarySkeleton: THREE.Skeleton | null = null;
  const primaryBoneIndexByName = new Map<string, number>();

  const tmpPos = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const fn = new THREE.Vector3();
  const maxLegHalfSpanX = 0.28 * rig.metrics.scale;

  for (const mesh of rig.legSkinMeshes) {
    if (!primarySkeleton && mesh.skeleton) {
      primarySkeleton = mesh.skeleton;
      primarySkeleton.bones.forEach((b, idx) => primaryBoneIndexByName.set(b.name, idx));
    }
    mesh.skeleton?.update();

    // 멀티 스킨 메시일 경우 primarySkeleton 본 인덱스로 안전 리매핑
    let boneRemap: Int32Array | null = null;
    if (primarySkeleton && mesh.skeleton && mesh.skeleton !== primarySkeleton) {
      boneRemap = new Int32Array(mesh.skeleton.bones.length);
      mesh.skeleton.bones.forEach((b, idx) => {
        boneRemap![idx] = primaryBoneIndexByName.get(b.name) ?? 0;
      });
    }

    const geom = mesh.geometry;
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
    const jAttr = geom.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const wAttr = geom.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (!posAttr) continue;

    const legMask = buildLegBoneMask(mesh);
    const vCount = posAttr.count;
    const worldPts = new Float32Array(vCount * 3);
    const isLegVert = new Uint8Array(vCount);
    for (let i = 0; i < vCount; i++) {
      mesh.getVertexPosition(i, tmpPos);
      tmpPos.applyMatrix4(mesh.matrixWorld);
      worldPts[i * 3] = tmpPos.x;
      worldPts[i * 3 + 1] = tmpPos.y;
      worldPts[i * 3 + 2] = tmpPos.z;
      const inLeg =
        isLegSkinnedVertex(mesh, legMask, i) && Math.abs(tmpPos.x - rig.metrics.centerX) <= maxLegHalfSpanX;
      isLegVert[i] = inLeg ? 1 : 0;
      if (inLeg && tmpPos.y >= yMin && tmpPos.y <= yMax) {
        if (tmpPos.x >= rig.metrics.centerX) {
          worldVertsBySide.L.push([tmpPos.x, tmpPos.y, tmpPos.z]);
        } else {
          worldVertsBySide.R.push([tmpPos.x, tmpPos.y, tmpPos.z]);
        }
      }
    }

    const mapJ = (idx: number) => (boneRemap ? (boneRemap[idx] ?? 0) : idx);
    const readJ = (i: number): [number, number, number, number] =>
      jAttr
        ? [mapJ(jAttr.getX(i)), mapJ(jAttr.getY(i)), mapJ(jAttr.getZ(i)), mapJ(jAttr.getW(i))]
        : [0, 0, 0, 0];
    const readW = (i: number): [number, number, number, number] =>
      wAttr ? [wAttr.getX(i), wAttr.getY(i), wAttr.getZ(i), wAttr.getW(i)] : [1, 0, 0, 0];

    const idxAttr = geom.getIndex();
    const triCount = idxAttr ? idxAttr.count / 3 : vCount / 3;
    for (let t = 0; t < triCount; t++) {
      const ia = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      const ib = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      const ic = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
      if (!isLegVert[ia] || !isLegVert[ib] || !isLegVert[ic]) continue;

      const ax = worldPts[ia * 3];
      const ay = worldPts[ia * 3 + 1];
      const az = worldPts[ia * 3 + 2];
      const bx = worldPts[ib * 3];
      const by = worldPts[ib * 3 + 1];
      const bz = worldPts[ib * 3 + 2];
      const cx = worldPts[ic * 3];
      const cy = worldPts[ic * 3 + 1];
      const cz = worldPts[ic * 3 + 2];

      const triMinY = Math.min(ay, by, cy);
      const triMaxY = Math.max(ay, by, cy);
      if (triMaxY < yMin || triMinY > yMax) continue;

      ab.set(bx - ax, by - ay, bz - az);
      ac.set(cx - ax, cy - ay, cz - az);
      fn.crossVectors(ab, ac);
      const len = fn.length();
      if (len < 1e-10) continue;
      fn.divideScalar(len);

      const centX = (ax + bx + cx) / 3;
      const side: LegSide = centX >= rig.metrics.centerX ? 'L' : 'R';

      triangles.push({
        ax,
        ay,
        az,
        bx,
        by,
        bz,
        cx,
        cy,
        cz,
        nx: fn.x,
        ny: fn.y,
        nz: fn.z,
        minY: triMinY,
        maxY: triMaxY,
        side,
        jA: readJ(ia),
        wA: readW(ia),
        jB: readJ(ib),
        wB: readW(ib),
        jC: readJ(ic),
        wC: readW(ic),
      });
    }
  }

  return { triangles, worldVertsBySide, primarySkeleton };
}

/**
 * 스켈레톤의 본 행렬을 역산하여 월드 좌표/법선을 바인드 로컬 공간으로 변환한다.
 * (바인드 T포즈와 기본 A포즈가 달라도 정밀 정합을 보장)
 */
function worldToBindLocal(
  skeleton: THREE.Skeleton | null,
  meshMatrixWorld: THREE.Matrix4,
  worldPos: THREE.Vector3,
  worldNormal: THREE.Vector3,
  joints: [number, number, number, number],
  weights: [number, number, number, number],
  outBindPos: THREE.Vector3,
  outBindNorm: THREE.Vector3,
): void {
  if (!skeleton || !skeleton.boneMatrices) {
    const inv = meshMatrixWorld.clone().invert();
    outBindPos.copy(worldPos).applyMatrix4(inv);
    outBindNorm.copy(worldNormal).transformDirection(inv).normalize();
    return;
  }

  const bm = skeleton.boneMatrices;
  const mSkin = new THREE.Matrix4();
  const me = mSkin.elements;
  me.fill(0);

  for (let k = 0; k < 4; k++) {
    const w = weights[k];
    if (w <= 1e-6) continue;
    const off = joints[k] * 16;
    for (let j = 0; j < 16; j++) {
      me[j] += bm[off + j] * w;
    }
  }

  // skeleton.boneMatrices[i] = bones[i].matrixWorld * boneInverses[i] 이므로
  // mSkin 이 이미 바인드 공간 -> 현재 월드 공간 변환(root.scale 포함)이다.
  const det = mSkin.determinant();
  if (Math.abs(det) < 1e-10) {
    outBindPos.copy(worldPos);
    outBindNorm.copy(worldNormal);
    return;
  }
  const inv = mSkin.invert();
  outBindPos.copy(worldPos).applyMatrix4(inv);
  outBindNorm.copy(worldNormal).transformDirection(inv).normalize();
}

function buildPolarSegmentTable(
  bone: THREE.Bone,
  endBone: THREE.Bone | null,
  skinWorldPts: Float32Array,
  particleCount: number,
  scale: number,
): PolarSegmentTable {
  bone.updateMatrixWorld(true);
  const boneInvWorld = bone.matrixWorld.clone().invert();

  const aWorld = new THREE.Vector3();
  bone.getWorldPosition(aWorld);
  const bWorld = new THREE.Vector3();
  if (endBone) {
    endBone.updateMatrixWorld(true);
    endBone.getWorldPosition(bWorld);
  } else {
    bWorld.copy(aWorld).add(new THREE.Vector3(0, -0.35 * scale, 0));
  }

  const originLocal = aWorld.clone().applyMatrix4(boneInvWorld);
  const endLocal = bWorld.clone().applyMatrix4(boneInvWorld);
  const axisVec = endLocal.clone().sub(originLocal);
  const length = Math.max(0.05 * scale, axisVec.length());
  const axisLocal = axisVec.clone().divideScalar(length);

  const ref = Math.abs(axisLocal.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const tangentLocal = new THREE.Vector3().crossVectors(axisLocal, ref).normalize();
  const bitangentLocal = new THREE.Vector3().crossVectors(axisLocal, tangentLocal).normalize();

  const axialBins = COLLIDER_AXIAL_BINS;
  const angleBins = COLLIDER_ANGLE_BINS;
  const radii = new Float32Array(axialBins * angleBins);
  const counts = new Uint16Array(axialBins * angleBins);

  const pLocal = new THREE.Vector3();
  const rel = new THREE.Vector3();
  for (let i = 0; i < particleCount; i++) {
    pLocal.set(skinWorldPts[i * 3], skinWorldPts[i * 3 + 1], skinWorldPts[i * 3 + 2]).applyMatrix4(boneInvWorld);
    rel.subVectors(pLocal, originLocal);
    const t = rel.dot(axisLocal) / length;
    if (t < -0.15 || t > 1.15) continue;

    const u = rel.dot(tangentLocal);
    const v = rel.dot(bitangentLocal);
    const r = Math.hypot(u, v);
    let ang = Math.atan2(v, u);
    if (ang < 0) ang += Math.PI * 2;

    const ai = Math.max(0, Math.min(axialBins - 1, Math.round(t * (axialBins - 1))));
    const ci = Math.floor((ang / (Math.PI * 2)) * angleBins) % angleBins;
    const idx = ai * angleBins + ci;
    radii[idx] += r;
    counts[idx]++;
  }

  for (let i = 0; i < radii.length; i++) {
    if (counts[i] > 0) radii[i] /= counts[i];
  }

  // 빈 셀 이웃 보간 (각도 → 축 방향 순서로 2회 패스)
  for (let pass = 0; pass < 6; pass++) {
    for (let ai = 0; ai < axialBins; ai++) {
      for (let ci = 0; ci < angleBins; ci++) {
        const idx = ai * angleBins + ci;
        if (radii[idx] > 0) continue;
        let sum = 0;
        let n = 0;
        const left = ai * angleBins + ((ci - 1 + angleBins) % angleBins);
        const right = ai * angleBins + ((ci + 1) % angleBins);
        if (radii[left] > 0) {
          sum += radii[left];
          n++;
        }
        if (radii[right] > 0) {
          sum += radii[right];
          n++;
        }
        if (ai > 0 && radii[(ai - 1) * angleBins + ci] > 0) {
          sum += radii[(ai - 1) * angleBins + ci];
          n++;
        }
        if (ai < axialBins - 1 && radii[(ai + 1) * angleBins + ci] > 0) {
          sum += radii[(ai + 1) * angleBins + ci];
          n++;
        }
        if (n > 0) radii[idx] = sum / n;
      }
    }
  }

  for (let i = 0; i < radii.length; i++) {
    if (radii[i] <= 0) radii[i] = 0.045 * scale;
  }

  return {
    bone,
    boneInvWorld,
    originLocal,
    axisLocal,
    tangentLocal,
    bitangentLocal,
    length,
    axialBins,
    angleBins,
    radii,
  };
}

function fitSingleLegSleeve(
  rig: CharacterRig,
  side: LegSide,
  triangles: SkinTriangle[],
  sliceVerts: Array<[number, number, number]>,
  primarySkeleton: THREE.Skeleton | null,
  cols: number,
  rows: number,
): { data: FittedLegSleeveData; coverageRatio: number } {
  const { topBandY, ankleBandY, scale } = rig.metrics;
  const sideTris = triangles.filter((t) => t.side === side);
  const restOffset = 0.0024 * scale;
  const particleCount = rows * cols;
  const renderVertexCount = rows * (cols + 1);

  const skinWorldPositions = new Float32Array(particleCount * 3);
  const skinWorldNormals = new Float32Array(particleCount * 3);
  const bindPositions = new Float32Array(particleCount * 3);
  const bindNormals = new Float32Array(particleCount * 3);
  const skinIndices = new Uint16Array(particleCount * 4);
  const skinWeights = new Float32Array(particleCount * 4);
  const hitMask = new Uint8Array(particleCount);
  const rowCenters = new Float32Array(rows * 2);
  const particleSoftness = new Float32Array(particleCount);

  const maxRayDist = 0.22 * scale;
  let totalHits = 0;

  for (let r = 0; r < rows; r++) {
    const vNorm = r / (rows - 1);
    const y = ankleBandY + vNorm * (topBandY - ankleBandY);

    // 해당 높이 슬라이스 중심 (cx, cz) 계산
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let halfH = 0.025 * scale;
    let count = 0;
    for (let attempt = 0; attempt < 3 && count < 6; attempt++) {
      minX = Infinity;
      maxX = -Infinity;
      minZ = Infinity;
      maxZ = -Infinity;
      count = 0;
      for (const [vx, vy, vz] of sliceVerts) {
        if (Math.abs(vy - y) <= halfH) {
          if (vx < minX) minX = vx;
          if (vx > maxX) maxX = vx;
          if (vz < minZ) minZ = vz;
          if (vz > maxZ) maxZ = vz;
          count++;
        }
      }
      halfH *= 2;
    }

    const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : (side === 'L' ? 0.09 : -0.09) * scale;
    const cz = Number.isFinite(minZ) ? (minZ + maxZ) * 0.5 : rig.metrics.centerZ;
    rowCenters[r * 2] = cx;
    rowCenters[r * 2 + 1] = cz;
    const bandTris = sideTris.filter((t) => t.minY <= y + 0.004 * scale && t.maxY >= y - 0.004 * scale);

    for (let c = 0; c < cols; c++) {
      const pIdx = r * cols + c;
      // 심(u=0/1)을 다리 뒤쪽 안쪽(-Z 방향)에 배치
      const theta = -Math.PI * 0.5 + (c / cols) * Math.PI * 2;
      const dx = Math.cos(theta);
      const dz = Math.sin(theta);
      particleSoftness[pIdx] = evalLegSoftness(vNorm, dx, dz);

      let bestT = -1;
      let bestTri: SkinTriangle | null = null;
      let bestBary = { u: 0, v: 0, w: 1 };

      for (const tri of bandTris) {
        // 외향 법선이 광선과 같은 방향을 향하는 삼각형 우선
        if (tri.nx * dx + tri.nz * dz < -0.1) continue;
        const hit = rayIntersectTriangleHorizontal(cx, y, cz, dx, dz, tri);
        if (!hit || hit.t > maxRayDist) continue;
        if (hit.t > bestT) {
          bestT = hit.t;
          bestTri = tri;
          bestBary = hit;
        }
      }

      if (bestTri && bestT > 0) {
        const px = cx + dx * bestT;
        const pz = cz + dz * bestT;
        skinWorldPositions[pIdx * 3] = px;
        skinWorldPositions[pIdx * 3 + 1] = y;
        skinWorldPositions[pIdx * 3 + 2] = pz;

        // 방사형 + 삼각형 법선 블렌드로 매끄러운 외향 법선 생성
        const nx = bestTri.nx * 0.65 + dx * 0.35;
        const ny = bestTri.ny * 0.65;
        const nz = bestTri.nz * 0.65 + dz * 0.35;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        skinWorldNormals[pIdx * 3] = nx / nLen;
        skinWorldNormals[pIdx * 3 + 1] = ny / nLen;
        skinWorldNormals[pIdx * 3 + 2] = nz / nLen;

        const sw = blendVertexSkinWeights(
          bestTri.jA,
          bestTri.wA,
          bestTri.jB,
          bestTri.wB,
          bestTri.jC,
          bestTri.wC,
          bestBary.w,
          bestBary.u,
          bestBary.v,
        );
        for (let k = 0; k < 4; k++) {
          skinIndices[pIdx * 4 + k] = sw.joints[k];
          skinWeights[pIdx * 4 + k] = sw.weights[k];
        }
        hitMask[pIdx] = 1;
        totalHits++;
      } else {
        skinWorldPositions[pIdx * 3] = cx + dx * 0.045 * scale;
        skinWorldPositions[pIdx * 3 + 1] = y;
        skinWorldPositions[pIdx * 3 + 2] = cz + dz * 0.045 * scale;
        skinWorldNormals[pIdx * 3] = dx;
        skinWorldNormals[pIdx * 3 + 1] = 0;
        skinWorldNormals[pIdx * 3 + 2] = dz;
        skinWeights[pIdx * 4] = 1;
      }
    }
  }

  // 누락된 광선 포인트는 같은 링의 인접 유효 각도에서 보간 복구
  for (let pass = 0; pass < 4; pass++) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const pIdx = r * cols + c;
        if (hitMask[pIdx]) continue;
        const cL = r * cols + ((c - 1 + cols) % cols);
        const cR = r * cols + ((c + 1) % cols);
        const rD = r > 0 ? (r - 1) * cols + c : -1;
        const rU = r < rows - 1 ? (r + 1) * cols + c : -1;
        const neighbors = [cL, cR, rD, rU].filter((idx) => idx >= 0 && hitMask[idx]);
        if (neighbors.length === 0) continue;

        let sx = 0;
        let sy = 0;
        let sz = 0;
        let nx = 0;
        let ny = 0;
        let nz = 0;
        for (const ni of neighbors) {
          sx += skinWorldPositions[ni * 3];
          sy += skinWorldPositions[ni * 3 + 1];
          sz += skinWorldPositions[ni * 3 + 2];
          nx += skinWorldNormals[ni * 3];
          ny += skinWorldNormals[ni * 3 + 1];
          nz += skinWorldNormals[ni * 3 + 2];
        }
        const inv = 1 / neighbors.length;
        skinWorldPositions[pIdx * 3] = sx * inv;
        skinWorldPositions[pIdx * 3 + 1] = sy * inv;
        skinWorldPositions[pIdx * 3 + 2] = sz * inv;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        skinWorldNormals[pIdx * 3] = nx / nLen;
        skinWorldNormals[pIdx * 3 + 1] = ny / nLen;
        skinWorldNormals[pIdx * 3 + 2] = nz / nLen;

        const firstN = neighbors[0];
        for (let k = 0; k < 4; k++) {
          skinIndices[pIdx * 4 + k] = skinIndices[firstN * 4 + k];
          skinWeights[pIdx * 4 + k] = skinWeights[firstN * 4 + k];
        }
        hitMask[pIdx] = 1;
      }
    }
  }

  // 2회 무수축 Taubin 스무딩(둘레+세로 방향)으로 저폴리곤 다리 메시의 대각 패싯 단차 제거
  const scratch = new Float32Array(skinWorldPositions.length);
  const taubinStep = (lambda: number) => {
    for (let r = 0; r < rows; r++) {
      const hasDown = r > 0;
      const hasUp = r < rows - 1;
      for (let c = 0; c < cols; c++) {
        const pIdx = r * cols + c;
        const cPrev = r * cols + ((c - 1 + cols) % cols);
        const cNext = r * cols + ((c + 1) % cols);

        let ax = (skinWorldPositions[cPrev * 3] + skinWorldPositions[cNext * 3]) * 0.5;
        let az = (skinWorldPositions[cPrev * 3 + 2] + skinWorldPositions[cNext * 3 + 2]) * 0.5;
        if (hasDown && hasUp) {
          const rPrev = (r - 1) * cols + c;
          const rNext = (r + 1) * cols + c;
          ax = ax * 0.62 + (skinWorldPositions[rPrev * 3] + skinWorldPositions[rNext * 3]) * 0.19;
          az = az * 0.62 + (skinWorldPositions[rPrev * 3 + 2] + skinWorldPositions[rNext * 3 + 2]) * 0.19;
        }
        scratch[pIdx * 3] = skinWorldPositions[pIdx * 3] + lambda * (ax - skinWorldPositions[pIdx * 3]);
        scratch[pIdx * 3 + 1] = skinWorldPositions[pIdx * 3 + 1];
        scratch[pIdx * 3 + 2] = skinWorldPositions[pIdx * 3 + 2] + lambda * (az - skinWorldPositions[pIdx * 3 + 2]);
      }
    }
    skinWorldPositions.set(scratch);
  };
  for (let pass = 0; pass < 2; pass++) {
    taubinStep(0.42);
    taubinStep(-0.36);
  }

  // 바인드 포즈 로컬 좌표로 변환 (오프셋 포함)
  const meshWorld = rig.legSkinMeshes[0]?.matrixWorld ?? new THREE.Matrix4();
  const tmpWorld = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();
  const outPos = new THREE.Vector3();
  const outNorm = new THREE.Vector3();

  for (let i = 0; i < particleCount; i++) {
    tmpNorm.set(skinWorldNormals[i * 3], skinWorldNormals[i * 3 + 1], skinWorldNormals[i * 3 + 2]);
    tmpWorld
      .set(skinWorldPositions[i * 3], skinWorldPositions[i * 3 + 1], skinWorldPositions[i * 3 + 2])
      .addScaledVector(tmpNorm, restOffset);
    worldToBindLocal(
      primarySkeleton,
      meshWorld,
      tmpWorld,
      tmpNorm,
      [skinIndices[i * 4], skinIndices[i * 4 + 1], skinIndices[i * 4 + 2], skinIndices[i * 4 + 3]],
      [skinWeights[i * 4], skinWeights[i * 4 + 1], skinWeights[i * 4 + 2], skinWeights[i * 4 + 3]],
      outPos,
      outNorm,
    );
    bindPositions[i * 3] = outPos.x;
    bindPositions[i * 3 + 1] = outPos.y;
    bindPositions[i * 3 + 2] = outPos.z;
    bindNormals[i * 3] = outNorm.x;
    bindNormals[i * 3 + 1] = outNorm.y;
    bindNormals[i * 3 + 2] = outNorm.z;
  }

  // 렌더 정점(COLS + 1 UV 심 포함) 및 삼각형 인덱스 생성
  const renderToParticle = new Int32Array(renderVertexCount);
  const renderUvs = new Float32Array(renderVertexCount * 2);
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c <= cols; c++) {
      const rvIdx = r * (cols + 1) + c;
      renderToParticle[rvIdx] = r * cols + (c % cols);
      renderUvs[rvIdx * 2] = c / cols;
      renderUvs[rvIdx * 2 + 1] = v;
    }
  }

  // 와인딩이 바깥쪽(+normal)을 향하도록 확인
  const renderIndices = new Uint32Array((rows - 1) * cols * 6);
  let write = 0;
  // c가 -PI/2에서 +2PI 반시계방향 증가(X-Z 평면 위에서 봤을 때 +theta = +Z 쪽에서 반시계) ->
  // (r,c) -> (r,c+1) -> (r+1,c) 외적 방향 검증:
  // theta=0 (+X): d/dc ~ +Z, d/dr ~ +Y. (+Z) x (+Y) = -X (안쪽). 따라서 (+Y) x (+Z) = +X (바깥쪽)!
  // 즉 a=(r,c), b=(r+1,c), c2=(r,c+1) 와인딩이 외향 법선!
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = (r + 1) * (cols + 1) + c;
      const d = r * (cols + 1) + (c + 1);
      const e = (r + 1) * (cols + 1) + (c + 1);
      renderIndices[write++] = a;
      renderIndices[write++] = b;
      renderIndices[write++] = d;
      renderIndices[write++] = d;
      renderIndices[write++] = b;
      renderIndices[write++] = e;
    }
  }

  // 첫 삼각형 와인딩 실측 검증 후 필요 시 뒤집기
  {
    const pA = renderToParticle[renderIndices[0]];
    const pB = renderToParticle[renderIndices[1]];
    const pC = renderToParticle[renderIndices[2]];
    const vAB = new THREE.Vector3(
      skinWorldPositions[pB * 3] - skinWorldPositions[pA * 3],
      skinWorldPositions[pB * 3 + 1] - skinWorldPositions[pA * 3 + 1],
      skinWorldPositions[pB * 3 + 2] - skinWorldPositions[pA * 3 + 2],
    );
    const vAC = new THREE.Vector3(
      skinWorldPositions[pC * 3] - skinWorldPositions[pA * 3],
      skinWorldPositions[pC * 3 + 1] - skinWorldPositions[pA * 3 + 1],
      skinWorldPositions[pC * 3 + 2] - skinWorldPositions[pA * 3 + 2],
    );
    const faceN = new THREE.Vector3().crossVectors(vAB, vAC);
    const refN = new THREE.Vector3(
      skinWorldNormals[pA * 3],
      skinWorldNormals[pA * 3 + 1],
      skinWorldNormals[pA * 3 + 2],
    );
    if (faceN.dot(refN) < 0) {
      for (let i = 0; i < renderIndices.length; i += 3) {
        const tmp = renderIndices[i + 1];
        renderIndices[i + 1] = renderIndices[i + 2];
        renderIndices[i + 2] = tmp;
      }
    }
  }

  const upperBone = side === 'L' ? rig.canonicalBones.upperLegL : rig.canonicalBones.upperLegR;
  const lowerBone = side === 'L' ? rig.canonicalBones.lowerLegL : rig.canonicalBones.lowerLegR;
  const footBone = side === 'L' ? rig.canonicalBones.footL : rig.canonicalBones.footR;
  const fallbackBone = upperBone ?? lowerBone ?? (rig.armature as THREE.Bone);

  const collider: PolarLegCollider = {
    side,
    scale,
    thigh: buildPolarSegmentTable(upperBone ?? fallbackBone, lowerBone, skinWorldPositions, particleCount, scale),
    shin: buildPolarSegmentTable(lowerBone ?? fallbackBone, footBone, skinWorldPositions, particleCount, scale),
  };

  return {
    data: {
      side,
      cols,
      rows,
      particleCount,
      renderVertexCount,
      bindPositions,
      bindNormals,
      skinWorldPositions,
      skinWorldNormals,
      skinIndices,
      skinWeights,
      skeleton: primarySkeleton,
      renderToParticle,
      renderUvs,
      renderIndices,
      restOffset,
      rowCenters,
      particleSoftness,
      collider,
    },
    coverageRatio: totalHits / particleCount,
  };
}

/**
 * 원본 stockings 메시에서 상단 골반부(briefCap)와 하단 발부(footCap)를 추출해
 * 시뮬레이션 슬리브와 매끄럽게 이어지도록 준비한다.
 */
function buildStockingEndCaps(
  rig: CharacterRig,
  material: THREE.Material,
): {
  briefCap: THREE.SkinnedMesh | THREE.Mesh | null;
  footCap: THREE.SkinnedMesh | THREE.Mesh | null;
  briefCaps: Array<THREE.SkinnedMesh | THREE.Mesh>;
  footCaps: Array<THREE.SkinnedMesh | THREE.Mesh>;
} {
  const briefCaps: Array<THREE.SkinnedMesh | THREE.Mesh> = [];
  const footCaps: Array<THREE.SkinnedMesh | THREE.Mesh> = [];
  if (rig.originalStockingsMeshes.length === 0) {
    return { briefCap: null, footCap: null, briefCaps, footCaps };
  }

  const { topBandY, ankleBandY, scale } = rig.metrics;
  const overlap = 0.004 * scale;

  for (const orig of rig.originalStockingsMeshes) {
    orig.visible = false;
    const hideFootWithShoes = /__boot_[lr]$/i.test(orig.name);

    const cloneFiltered = (
      name: string,
      keepTri: (centY: number) => boolean,
    ): THREE.SkinnedMesh | THREE.Mesh | null => {
      const srcGeom = orig.geometry;
      const pos = srcGeom.getAttribute('position') as THREE.BufferAttribute;
      const idx = srcGeom.getIndex();
      const triCount = idx ? idx.count / 3 : pos.count / 3;

      const keptIndices: number[] = [];
      const tmpA = new THREE.Vector3();
      const tmpB = new THREE.Vector3();
      const tmpC = new THREE.Vector3();

      for (let t = 0; t < triCount; t++) {
        const ia = idx ? idx.getX(t * 3) : t * 3;
        const ib = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const ic = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

        if ((orig as THREE.SkinnedMesh).isSkinnedMesh) {
          const sm = orig as THREE.SkinnedMesh;
          sm.getVertexPosition(ia, tmpA).applyMatrix4(sm.matrixWorld);
          sm.getVertexPosition(ib, tmpB).applyMatrix4(sm.matrixWorld);
          sm.getVertexPosition(ic, tmpC).applyMatrix4(sm.matrixWorld);
        } else {
          tmpA.fromBufferAttribute(pos, ia).applyMatrix4(orig.matrixWorld);
          tmpB.fromBufferAttribute(pos, ib).applyMatrix4(orig.matrixWorld);
          tmpC.fromBufferAttribute(pos, ic).applyMatrix4(orig.matrixWorld);
        }

        const centY = (tmpA.y + tmpB.y + tmpC.y) / 3;
        if (keepTri(centY)) {
          keptIndices.push(ia, ib, ic);
        }
      }

      if (keptIndices.length === 0) return null;

      const clonedGeom = srcGeom.clone();
      clonedGeom.setIndex(keptIndices);
      clonedGeom.computeBoundingBox();
      clonedGeom.computeBoundingSphere();

      let cap: THREE.SkinnedMesh | THREE.Mesh;
      if ((orig as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = orig as THREE.SkinnedMesh;
        const newSm = new THREE.SkinnedMesh(clonedGeom, material);
        newSm.bind(sm.skeleton, sm.bindMatrix);
        cap = newSm;
      } else {
        cap = new THREE.Mesh(clonedGeom, material);
      }
      cap.name = name;
      cap.frustumCulled = false;
      cap.renderOrder = 2;
      cap.position.copy(orig.position);
      cap.quaternion.copy(orig.quaternion);
      cap.scale.copy(orig.scale);
      cap.userData.hideWithShoes = hideFootWithShoes;
      orig.parent?.add(cap);
      return cap;
    };

    const brief = cloneFiltered(`stocking_brief_cap_${orig.name}`, (cy) => cy >= topBandY - overlap);
    if (brief) briefCaps.push(brief);
    // 발목 삼각형 경계 틈 방지를 위해 overlap 여유를 넉넉히 포함하고 셰이더 seamFade로 자연스럽게 접합
    const foot = cloneFiltered(`stocking_foot_cap_${orig.name}`, (cy) => cy <= ankleBandY + 0.024 * scale);
    if (foot) footCaps.push(foot);
  }

  return {
    briefCap: briefCaps[0] ?? null,
    footCap: footCaps[0] ?? null,
    briefCaps,
    footCaps,
  };
}

/**
 * 다리 피부 메시(Body__stockings)의 각 정점에 스타킹과 1:1 정합되는
 * 원주 좌표(aLegCoord = [sideSign, legV, radialDx, radialDz])와 연부조직 유연도(aLegSoftness)를 베이크한다.
 */
function bakeLegSoftTissueAttributes(
  rig: CharacterRig,
  left: FittedLegSleeveData,
  right: FittedLegSleeveData,
): void {
  const { ankleBandY, topBandY, centerX } = rig.metrics;
  const spanY = Math.max(0.15, topBandY - ankleBandY);
  const tmpPos = new THREE.Vector3();

  const sampleCenter = (centers: Float32Array, rows: number, legV: number): [number, number] => {
    const t = Math.max(0, Math.min(1, legV)) * (rows - 1);
    const r0 = Math.floor(t);
    const r1 = Math.min(rows - 1, r0 + 1);
    const f = t - r0;
    return [
      centers[r0 * 2] * (1 - f) + centers[r1 * 2] * f,
      centers[r0 * 2 + 1] * (1 - f) + centers[r1 * 2 + 1] * f,
    ];
  };

  for (const mesh of rig.legSkinMeshes) {
    const geom = mesh.geometry;
    const posAttr = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!posAttr) continue;

    const vCount = posAttr.count;
    const legCoords = new Float32Array(vCount * 4);
    const legSoft = new Float32Array(vCount);
    const legMask = buildLegBoneMask(mesh);
    const maxLegRadius = 0.165 * rig.metrics.scale;

    mesh.skeleton?.update();

    for (let i = 0; i < vCount; i++) {
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        mesh.getVertexPosition(i, tmpPos);
      } else {
        tmpPos.fromBufferAttribute(posAttr, i);
      }
      tmpPos.applyMatrix4(mesh.matrixWorld);

      const legV = (tmpPos.y - ankleBandY) / spanY;
      if (legV < -0.04 || legV > 1.22 || !isLegSkinnedVertex(mesh, legMask, i)) {
        legCoords[i * 4] = 0;
        legCoords[i * 4 + 1] = 0;
        legCoords[i * 4 + 2] = 0;
        legCoords[i * 4 + 3] = 1;
        legSoft[i] = 0;
        continue;
      }

      const isLeft = tmpPos.x >= centerX;
      const sideSign = isLeft ? 1 : -1;
      const sleeve = isLeft ? left : right;
      const [cx, cz] = sampleCenter(sleeve.rowCenters, sleeve.rows, legV);
      const rx = tmpPos.x - cx;
      const rz = tmpPos.z - cz;
      const rLen = Math.hypot(rx, rz);
      if (rLen > maxLegRadius) {
        legCoords[i * 4] = 0;
        legCoords[i * 4 + 1] = 0;
        legCoords[i * 4 + 2] = 0;
        legCoords[i * 4 + 3] = 1;
        legSoft[i] = 0;
        continue;
      }
      const dx = rLen > 1e-6 ? rx / rLen : 0;
      const dz = rLen > 1e-6 ? rz / rLen : 1;

      legCoords[i * 4] = sideSign;
      legCoords[i * 4 + 1] = legV;
      legCoords[i * 4 + 2] = dx;
      legCoords[i * 4 + 3] = dz;
      legSoft[i] = evalLegSoftness(legV, dx, dz);
    }

    geom.setAttribute('aLegCoord', new THREE.Float32BufferAttribute(legCoords, 4));
    geom.setAttribute('aLegSoftness', new THREE.Float32BufferAttribute(legSoft, 1));
  }
}

export function buildFittedStockings(
  rig: CharacterRig,
  capMaterial: THREE.Material,
  cols = DEFAULT_STOCKING_COLS,
  rows = DEFAULT_STOCKING_ROWS,
): FittedStockingSet {
  const yMin = rig.metrics.ankleBandY - 0.05 * rig.metrics.scale;
  const yMax = rig.metrics.topBandY + 0.06 * rig.metrics.scale;
  const { triangles, worldVertsBySide, primarySkeleton } = extractLegSkinTriangles(rig, yMin, yMax);

  const left = fitSingleLegSleeve(rig, 'L', triangles, worldVertsBySide.L, primarySkeleton, cols, rows);
  const right = fitSingleLegSleeve(rig, 'R', triangles, worldVertsBySide.R, primarySkeleton, cols, rows);
  bakeLegSoftTissueAttributes(rig, left.data, right.data);
  const { briefCap, footCap, briefCaps, footCaps } = buildStockingEndCaps(rig, capMaterial);

  return {
    left: left.data,
    right: right.data,
    briefCap,
    footCap,
    briefCaps,
    footCaps,
    coverageRatio: {
      left: left.coverageRatio,
      right: right.coverageRatio,
    },
  };
}

/**
 * PolarLegCollider로 월드 공간 점 p가 다리 피부 안쪽으로 파고들었는지 판정하고
 * 밀어낼 피부 표면 좌표 및 외향 법선을 계산한다.
 */
const _tmpLocal = new THREE.Vector3();
const _tmpRel = new THREE.Vector3();
const _tmpPushLocal = new THREE.Vector3();
const _tmpPushWorld = new THREE.Vector3();

function evalSegmentCollision(
  seg: PolarSegmentTable,
  worldX: number,
  worldY: number,
  worldZ: number,
  minClearance: number,
): {
  valid: boolean;
  penetration: number;
  surfX: number;
  surfY: number;
  surfZ: number;
  normX: number;
  normY: number;
  normZ: number;
  weight: number;
} | null {
  _tmpLocal.set(worldX, worldY, worldZ).applyMatrix4(seg.boneInvWorld);
  _tmpRel.subVectors(_tmpLocal, seg.originLocal);
  const along = _tmpRel.dot(seg.axisLocal);
  const t = along / seg.length;
  if (t < -0.06 || t > 1.06) return null;

  const u = _tmpRel.dot(seg.tangentLocal);
  const v = _tmpRel.dot(seg.bitangentLocal);
  const r = Math.hypot(u, v);
  if (r < 1e-6) return null;

  let ang = Math.atan2(v, u);
  if (ang < 0) ang += Math.PI * 2;

  const tClamped = Math.max(0, Math.min(1, t));
  const af = tClamped * (seg.axialBins - 1);
  const a0 = Math.floor(af);
  const a1 = Math.min(seg.axialBins - 1, a0 + 1);
  const fa = af - a0;

  const cf = (ang / (Math.PI * 2)) * seg.angleBins;
  const c0 = Math.floor(cf) % seg.angleBins;
  const c1 = (c0 + 1) % seg.angleBins;
  const fc = cf - Math.floor(cf);

  const r00 = seg.radii[a0 * seg.angleBins + c0];
  const r10 = seg.radii[a0 * seg.angleBins + c1];
  const r01 = seg.radii[a1 * seg.angleBins + c0];
  const r11 = seg.radii[a1 * seg.angleBins + c1];
  const skinR = (r00 * (1 - fc) + r10 * fc) * (1 - fa) + (r01 * (1 - fc) + r11 * fc) * fa;
  const targetR = skinR + minClearance;

  const dirU = u / r;
  const dirV = v / r;

  // 끝단(t < 0 또는 t > 1) 부드러운 페이드 가중치
  let weight = 1;
  if (t < 0) weight = Math.max(0, 1 + t / 0.06);
  else if (t > 1) weight = Math.max(0, 1 - (t - 1) / 0.06);

  _tmpPushLocal
    .copy(seg.originLocal)
    .addScaledVector(seg.axisLocal, along)
    .addScaledVector(seg.tangentLocal, dirU * targetR)
    .addScaledVector(seg.bitangentLocal, dirV * targetR);
  _tmpPushWorld.copy(_tmpPushLocal).applyMatrix4(seg.bone.matrixWorld);

  const normLocal = _tmpRel
    .copy(seg.tangentLocal)
    .multiplyScalar(dirU)
    .addScaledVector(seg.bitangentLocal, dirV);
  const normWorld = normLocal.transformDirection(seg.bone.matrixWorld).normalize();

  return {
    valid: true,
    penetration: targetR - r,
    surfX: _tmpPushWorld.x,
    surfY: _tmpPushWorld.y,
    surfZ: _tmpPushWorld.z,
    normX: normWorld.x,
    normY: normWorld.y,
    normZ: normWorld.z,
    weight,
  };
}

export function updatePolarColliderTransforms(collider: PolarLegCollider): void {
  collider.thigh.bone.updateMatrixWorld(false);
  collider.thigh.boneInvWorld.copy(collider.thigh.bone.matrixWorld).invert();
  collider.shin.bone.updateMatrixWorld(false);
  collider.shin.boneInvWorld.copy(collider.shin.bone.matrixWorld).invert();
}

export function queryPolarLegCollision(
  collider: PolarLegCollider,
  wx: number,
  wy: number,
  wz: number,
  minClearance: number,
): {
  penetration: number;
  surfX: number;
  surfY: number;
  surfZ: number;
  normX: number;
  normY: number;
  normZ: number;
} | null {
  const c1 = evalSegmentCollision(collider.thigh, wx, wy, wz, minClearance);
  const c2 = evalSegmentCollision(collider.shin, wx, wy, wz, minClearance);
  if (!c1 && !c2) return null;
  if (c1 && (!c2 || c1.penetration * c1.weight >= c2.penetration * c2.weight)) {
    return c1;
  }
  return c2;
}
