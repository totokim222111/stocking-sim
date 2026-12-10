import * as THREE from 'three';
import type {
  BoneRecord,
  CharacterMetrics,
  CharacterRig,
  DerivedBoneBinding,
  MorphBinding,
  SkinBlushUniforms,
} from './types';

const CANONICAL_FALLBACKS: Record<string, string[]> = {
  hips: ['J_Bip_C_Hips', 'Hips', 'mixamorigHips'],
  spine: ['J_Bip_C_Spine', 'Spine', 'mixamorigSpine'],
  chest: ['J_Bip_C_Chest', 'Chest', 'Spine1', 'mixamorigSpine1'],
  upperChest: ['J_Bip_C_UpperChest', 'UpperChest', 'Spine2', 'mixamorigSpine2'],
  neck: ['J_Bip_C_Neck', 'Neck', 'mixamorigNeck'],
  head: ['J_Bip_C_Head', 'Head', 'mixamorigHead'],
  upperLegL: ['J_Bip_L_UpperLeg', 'LeftUpperLeg', 'L_Thigh', 'mixamorigLeftUpLeg'],
  lowerLegL: ['J_Bip_L_LowerLeg', 'LeftLowerLeg', 'L_Calf', 'mixamorigLeftLeg'],
  footL: ['J_Bip_L_Foot', 'LeftFoot', 'L_Foot', 'mixamorigLeftFoot'],
  toeL: ['J_Bip_L_ToeBase', 'LeftToes', 'L_ToeBase', 'mixamorigLeftToeBase'],
  upperLegR: ['J_Bip_R_UpperLeg', 'RightUpperLeg', 'R_Thigh', 'mixamorigRightUpLeg'],
  lowerLegR: ['J_Bip_R_LowerLeg', 'RightLowerLeg', 'R_Calf', 'mixamorigRightLeg'],
  footR: ['J_Bip_R_Foot', 'RightFoot', 'R_Foot', 'mixamorigRightFoot'],
  toeR: ['J_Bip_R_ToeBase', 'RightToes', 'R_ToeBase', 'mixamorigRightToeBase'],
  upperArmL: ['J_Bip_L_UpperArm', 'LeftUpperArm', 'mixamorigLeftArm'],
  lowerArmL: ['J_Bip_L_LowerArm', 'LeftLowerArm', 'mixamorigLeftForeArm'],
  shoulderL: ['J_Bip_L_Shoulder', 'LeftShoulder', 'mixamorigLeftShoulder'],
  upperArmR: ['J_Bip_R_UpperArm', 'RightUpperArm', 'mixamorigRightArm'],
  lowerArmR: ['J_Bip_R_LowerArm', 'RightLowerArm', 'mixamorigRightForeArm'],
  shoulderR: ['J_Bip_R_Shoulder', 'RightShoulder', 'mixamorigRightShoulder'],
};

const MAX_BLUSH_SPOTS = 8;

function resolveBone(bones: Map<string, BoneRecord>, candidates: string[]): THREE.Bone | null {
  for (const name of candidates) {
    const rec = bones.get(name);
    if (rec) return rec.bone;
  }
  const lowerMap = new Map<string, THREE.Bone>();
  for (const [k, v] of bones) lowerMap.set(k.toLowerCase(), v.bone);
  for (const name of candidates) {
    const found = lowerMap.get(name.toLowerCase());
    if (found) return found;
  }
  for (const [k, v] of bones) {
    const lk = k.toLowerCase();
    for (const c of candidates) {
      if (lk.endsWith(c.toLowerCase())) return v.bone;
    }
  }
  return null;
}

/**
 * 경계(Open Boundary) 엣지 정점을 고정한 1단계 4분할 세분화.
 * 인접 서브메시(Body__exposed, Body__loafer_*)와의 이음매 틈을 0으로 유지하면서
 * 다리 피부 실루엣을 매끄럽게 만든다.
 */
export function subdivideLegSkinSafe(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!posAttr) return geometry;

  const indexAttr = geometry.getIndex();
  const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;
  if (triCount >= 6500) return geometry;

  // 정점 중복 병합 없이 기존 인덱스 기반으로 경계 엣지 계산
  const srcIndex = indexAttr
    ? Array.from(indexAttr.array as ArrayLike<number>)
    : Array.from({ length: posAttr.count }, (_, i) => i);

  const vCount = posAttr.count;
  const edgeTriCount = new Map<string, number>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

  for (let i = 0; i < srcIndex.length; i += 3) {
    const a = srcIndex[i];
    const b = srcIndex[i + 1];
    const c = srcIndex[i + 2];
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const k = edgeKey(u, v);
      edgeTriCount.set(k, (edgeTriCount.get(k) ?? 0) + 1);
    }
  }

  // 위치 기반 동일 경계점 판별 (비인덱스 메시 또는 UV 심으로 복제된 정점 대응)
  const posHashCount = new Map<string, number>();
  const qPos = (idx: number) =>
    `${Math.round(posAttr.getX(idx) * 2000)}_${Math.round(posAttr.getY(idx) * 2000)}_${Math.round(posAttr.getZ(idx) * 2000)}`;

  const boundaryVert = new Uint8Array(vCount);
  for (let i = 0; i < srcIndex.length; i += 3) {
    const a = srcIndex[i];
    const b = srcIndex[i + 1];
    const c = srcIndex[i + 2];
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if ((edgeTriCount.get(edgeKey(u, v)) ?? 0) === 1) {
        const hk = [qPos(u), qPos(v)].sort().join('|');
        posHashCount.set(hk, (posHashCount.get(hk) ?? 0) + 1);
      }
    }
  }
  for (let i = 0; i < srcIndex.length; i += 3) {
    const a = srcIndex[i];
    const b = srcIndex[i + 1];
    const c = srcIndex[i + 2];
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if ((edgeTriCount.get(edgeKey(u, v)) ?? 0) === 1) {
        const hk = [qPos(u), qPos(v)].sort().join('|');
        if ((posHashCount.get(hk) ?? 0) === 1) {
          boundaryVert[u] = 1;
          boundaryVert[v] = 1;
        }
      }
    }
  }

  const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const uvAttr = geometry.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const uv1Attr = geometry.getAttribute('uv1') as THREE.BufferAttribute | undefined;
  const jointsAttr = geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
  const weightsAttr = geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;

  const morphPosTargets = (geometry.morphAttributes.position ?? []) as THREE.BufferAttribute[];
  const morphNormTargets = (geometry.morphAttributes.normal ?? []) as THREE.BufferAttribute[];

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const uv1s: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const morphPosArrs: number[][] = morphPosTargets.map(() => []);
  const morphNormArrs: number[][] = morphNormTargets.map(() => []);

  for (let i = 0; i < vCount; i++) {
    positions.push(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    if (normAttr) normals.push(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
    if (uvAttr) uvs.push(uvAttr.getX(i), uvAttr.getY(i));
    if (uv1Attr) uv1s.push(uv1Attr.getX(i), uv1Attr.getY(i));
    if (jointsAttr) joints.push(jointsAttr.getX(i), jointsAttr.getY(i), jointsAttr.getZ(i), jointsAttr.getW(i));
    if (weightsAttr) weights.push(weightsAttr.getX(i), weightsAttr.getY(i), weightsAttr.getZ(i), weightsAttr.getW(i));
    for (let m = 0; m < morphPosTargets.length; m++) {
      const mp = morphPosTargets[m];
      morphPosArrs[m].push(mp.getX(i), mp.getY(i), mp.getZ(i));
    }
    for (let m = 0; m < morphNormTargets.length; m++) {
      const mn = morphNormTargets[m];
      morphNormArrs[m].push(mn.getX(i), mn.getY(i), mn.getZ(i));
    }
  }

  const midpointMap = new Map<string, number>();
  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const na = new THREE.Vector3();
  const nb = new THREE.Vector3();
  const edgeVec = new THREE.Vector3();
  const midPos = new THREE.Vector3();
  const midNorm = new THREE.Vector3();

  const getMidpoint = (ia: number, ib: number): number => {
    const key = edgeKey(ia, ib);
    const existing = midpointMap.get(key);
    if (existing !== undefined) return existing;

    const newIdx = positions.length / 3;
    midpointMap.set(key, newIdx);

    pa.set(positions[ia * 3], positions[ia * 3 + 1], positions[ia * 3 + 2]);
    pb.set(positions[ib * 3], positions[ib * 3 + 1], positions[ib * 3 + 2]);
    midPos.addVectors(pa, pb).multiplyScalar(0.5);

    // 내부 엣지에만 아주 부드러운 PN-곡면 보정(두 끝점 법선 투영 차이 활용)
    const onBoundary = boundaryVert[ia] && boundaryVert[ib];
    if (normAttr && !onBoundary) {
      na.set(normals[ia * 3], normals[ia * 3 + 1], normals[ia * 3 + 2]).normalize();
      nb.set(normals[ib * 3], normals[ib * 3 + 1], normals[ib * 3 + 2]).normalize();
      edgeVec.subVectors(pb, pa);
      const liftA = -edgeVec.dot(na);
      const liftB = edgeVec.dot(nb);
      midNorm.addVectors(na, nb);
      if (midNorm.lengthSq() > 1e-8) {
        midNorm.normalize();
        const curvatureOffset = (liftA + liftB) * 0.12;
        midPos.addScaledVector(midNorm, curvatureOffset);
      }
    }

    positions.push(midPos.x, midPos.y, midPos.z);

    if (normAttr) {
      na.set(normals[ia * 3], normals[ia * 3 + 1], normals[ia * 3 + 2]);
      nb.set(normals[ib * 3], normals[ib * 3 + 1], normals[ib * 3 + 2]);
      midNorm.addVectors(na, nb);
      if (midNorm.lengthSq() > 1e-8) midNorm.normalize();
      else midNorm.set(0, 1, 0);
      normals.push(midNorm.x, midNorm.y, midNorm.z);
    }

    if (uvAttr) {
      uvs.push((uvs[ia * 2] + uvs[ib * 2]) * 0.5, (uvs[ia * 2 + 1] + uvs[ib * 2 + 1]) * 0.5);
    }
    if (uv1Attr) {
      uv1s.push((uv1s[ia * 2] + uv1s[ib * 2]) * 0.5, (uv1s[ia * 2 + 1] + uv1s[ib * 2 + 1]) * 0.5);
    }

    if (jointsAttr && weightsAttr) {
      // 가중치 병합 및 정규화 (최대 4본)
      const acc = new Map<number, number>();
      for (const [vi, scale] of [
        [ia, 0.5],
        [ib, 0.5],
      ] as const) {
        for (let k = 0; k < 4; k++) {
          const j = joints[vi * 4 + k];
          const w = weights[vi * 4 + k] * scale;
          if (w > 1e-6) acc.set(j, (acc.get(j) ?? 0) + w);
        }
      }
      const sorted = [...acc.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4);
      const sum = sorted.reduce((s, [, w]) => s + w, 0) || 1;
      for (let k = 0; k < 4; k++) {
        joints.push(sorted[k]?.[0] ?? 0);
        weights.push((sorted[k]?.[1] ?? 0) / sum);
      }
    }

    for (let m = 0; m < morphPosTargets.length; m++) {
      const arr = morphPosArrs[m];
      arr.push(
        (arr[ia * 3] + arr[ib * 3]) * 0.5,
        (arr[ia * 3 + 1] + arr[ib * 3 + 1]) * 0.5,
        (arr[ia * 3 + 2] + arr[ib * 3 + 2]) * 0.5,
      );
    }
    for (let m = 0; m < morphNormTargets.length; m++) {
      const arr = morphNormArrs[m];
      arr.push(
        (arr[ia * 3] + arr[ib * 3]) * 0.5,
        (arr[ia * 3 + 1] + arr[ib * 3 + 1]) * 0.5,
        (arr[ia * 3 + 2] + arr[ib * 3 + 2]) * 0.5,
      );
    }

    return newIdx;
  };

  const newIndices: number[] = [];
  for (let i = 0; i < srcIndex.length; i += 3) {
    const a = srcIndex[i];
    const b = srcIndex[i + 1];
    const c = srcIndex[i + 2];
    const ab = getMidpoint(a, b);
    const bc = getMidpoint(b, c);
    const ca = getMidpoint(c, a);
    newIndices.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (normAttr) out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  if (uvAttr) out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  if (uv1Attr) out.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1s, 2));
  if (jointsAttr) out.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  if (weightsAttr) out.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  out.setIndex(newIndices);

  if (morphPosTargets.length > 0) {
    out.morphTargetsRelative = geometry.morphTargetsRelative;
    out.morphAttributes.position = morphPosArrs.map((arr) => new THREE.Float32BufferAttribute(arr, 3));
    if (morphNormTargets.length > 0) {
      out.morphAttributes.normal = morphNormArrs.map((arr) => new THREE.Float32BufferAttribute(arr, 3));
    }
  }
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

function createEmptyRunTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function createNeutralTissueTexture(): THREE.DataTexture {
  const halfZero = THREE.DataUtils.toHalfFloat(0);
  const tex = new THREE.DataTexture(
    new Uint16Array([halfZero, halfZero, halfZero, halfZero]),
    1,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createSkinBlushUniforms(): SkinBlushUniforms {
  const emptyTex = createEmptyRunTexture();
  const neutralTissue = createNeutralTissueTexture();
  return {
    uBlushPos: {
      value: Array.from({ length: MAX_BLUSH_SPOTS }, () => new THREE.Vector3(0, -10, 0)),
    },
    uBlushInfo: {
      value: Array.from({ length: MAX_BLUSH_SPOTS }, () => new THREE.Vector4(0, 0.055, 0.5, 0)),
    },
    uSkinMicroScale: { value: 1.0 },
    uStyleMode: { value: 1.0 },
    uElasticity: { value: 1.0 },
    uDenier: { value: 22.0 },
    uCuffV: { value: new THREE.Vector2(0.84, 0.84) },
    uSlouch: { value: new THREE.Vector2(0, 0) },
    uRunMapL: { value: emptyTex },
    uRunMapR: { value: emptyTex },
    uWetMapL: { value: emptyTex },
    uWetMapR: { value: emptyTex },
    uTissueMap: { value: neutralTissue },
    uPullPos: { value: new THREE.Vector3(0, -10, 0) },
    uPullDir: { value: new THREE.Vector3(0, 0, 1) },
    uPullInfo: { value: new THREE.Vector4(0, 0.08, 0, 1.0) },
    uImpactPos: { value: new THREE.Vector3(0, -10, 0) },
    uImpactInfo: { value: new THREE.Vector4(0, 0.05, 0, 0) },
  };
}

/**
 * 신체 피부 재질에 연부조직 물리 변형(스타킹 압박·오버니/니하이 경계 눌림·당김 방향 눌림·
 * 올나감/구멍 부위 피부 솟음·타격 리플·동적 홍조)과 픽셀 정밀 법선 음영을 주입한다.
 */
export function enhanceSkinMaterial(
  material: THREE.MeshStandardMaterial,
  skinUniforms: SkinBlushUniforms,
): void {
  if (material.userData.__stockingSkinEnhanced) return;
  material.userData.__stockingSkinEnhanced = true;
  material.roughness = Math.min(material.roughness, 0.52);

  const prevCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);
    shader.uniforms.uBlushPos = skinUniforms.uBlushPos;
    shader.uniforms.uBlushInfo = skinUniforms.uBlushInfo;
    shader.uniforms.uSkinMicroScale = skinUniforms.uSkinMicroScale;
    shader.uniforms.uStyleMode = skinUniforms.uStyleMode;
    shader.uniforms.uElasticity = skinUniforms.uElasticity;
    shader.uniforms.uDenier = skinUniforms.uDenier;
    shader.uniforms.uCuffV = skinUniforms.uCuffV;
    shader.uniforms.uSlouch = skinUniforms.uSlouch;
    shader.uniforms.uRunMapL = skinUniforms.uRunMapL;
    shader.uniforms.uRunMapR = skinUniforms.uRunMapR;
    shader.uniforms.uWetMapL = skinUniforms.uWetMapL;
    shader.uniforms.uWetMapR = skinUniforms.uWetMapR;
    shader.uniforms.uTissueMap = skinUniforms.uTissueMap;
    shader.uniforms.uPullPos = skinUniforms.uPullPos;
    shader.uniforms.uPullDir = skinUniforms.uPullDir;
    shader.uniforms.uPullInfo = skinUniforms.uPullInfo;
    shader.uniforms.uImpactPos = skinUniforms.uImpactPos;
    shader.uniforms.uImpactInfo = skinUniforms.uImpactInfo;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aLegCoord;
        attribute float aLegSoftness;
        uniform float uSkinMicroScale;
        uniform float uStyleMode;
        uniform float uElasticity;
        uniform float uDenier;
        uniform vec2 uCuffV;
        uniform vec2 uSlouch;
        uniform sampler2D uRunMapL;
        uniform sampler2D uRunMapR;
        uniform sampler2D uWetMapL;
        uniform sampler2D uWetMapR;
        uniform sampler2D uTissueMap;
        uniform vec3 uPullPos;
        uniform vec3 uPullDir;
        uniform vec4 uPullInfo;
        uniform vec3 uImpactPos;
        uniform vec4 uImpactInfo;
        varying vec3 vSkinWorldPos;
        varying vec3 vSkinLocalPos;
        varying vec4 vLegCoord;
        varying float vLegSoftness;
        varying float vCuffGroove;
        varying float vPullIndent;`,
      )
      .replace(
        '#include <skinning_vertex>',
        `#include <skinning_vertex>
        vLegCoord = aLegCoord;
        vLegSoftness = aLegSoftness;
        vCuffGroove = 0.0;
        vPullIndent = 0.0;

        if (abs(aLegCoord.x) > 0.5 && aLegSoftness > 0.001) {
          float sideSign = aLegCoord.x;
          float legV = aLegCoord.y;
          float legU = fract((atan(aLegCoord.w, aLegCoord.z) + 1.5707963268) / 6.2831853072);
          float soft = aLegSoftness;
          float cuffV = sideSign > 0.0 ? uCuffV.x : uCuffV.y;
          float slouch = sideSign > 0.0 ? uSlouch.x : uSlouch.y;
          float isBandStyle = step(0.5, uStyleMode);
          float isKneehigh = step(2.5, uStyleMode);

          float elastNorm = clamp((uElasticity - 0.35) / 1.15, 0.0, 1.4);
          float denNorm = clamp((uDenier - 10.0) / 70.0, 0.0, 1.0);
          float styleMult = mix(1.0, 1.32, isKneehigh);
          float compAmp = (0.0012 + 0.0016 * elastNorm + 0.0009 * denNorm) * styleMult * uSkinMicroScale;

          // 1 & 3. 실시간 "단단한 푸딩" 64링 HalfFloat 연부조직 탄성 스프링 샘플링
          // (스타킹 압박·경계 눌림·내릴 때 안 닿는 부위 즉각 탄성 복원·타격/움찔 파동 통합)
          vec2 tissueUv = vec2(clamp(legV / 1.16, 0.0, 1.0), sideSign > 0.0 ? 0.25 : 0.75);
          vec4 tissue = texture2D(uTissueMap, tissueUv);
          float ringDisp = tissue.r * 0.001 * uSkinMicroScale;
          float covered = tissue.b;
          float dispR = ringDisp * (0.22 + 0.78 * soft);
          vCuffGroove = tissue.g * (0.24 + 0.76 * soft);

          // 2. 올나감/구멍 부위 압박 해제 -> 피부가 살짝 올라옴(솟음)
          if (isKneehigh < 0.5 && covered > 0.05) {
            float ratioV = clamp(legV / max(0.24, cuffV), 0.0, 1.0);
            float stV = slouch > 0.001 ? pow(ratioV, 1.0 / max(0.62, 1.0 - 0.34 * slouch)) : ratioV;
            vec4 runV = sideSign > 0.0
              ? texture2D(uRunMapL, vec2(legU, stV))
              : texture2D(uRunMapR, vec2(legU, stV));
            float releaseMask = clamp(runV.r * 1.05 + runV.b * 0.48, 0.0, 1.0) * covered;
            dispR += (compAmp * 1.52 + 0.0021 * uSkinMicroScale) * releaseMask * (0.35 + 0.65 * soft);
          }

          vec3 skinWorld0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
          float rootScale = max(0.001, length(modelMatrix[0].xyz));
          vec3 skinWorldN = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);
          vec3 worldDisp = vec3(0.0);

          // 4. 당기는 동안 해당 허벅지 피부만 당기는 쪽으로 선명하게 눌리고 따라오는 연부조직 변형
          if (uPullInfo.x > 0.001 && sideSign * uPullInfo.z > 0.5) {
            vec3 toVert = skinWorld0 - uPullPos;
            float dPull = length(toVert);
            float pullRad = max(0.028, uPullInfo.y * 1.18);
            float pullStr = uPullInfo.x;
            float pullElast = 0.78 + 0.52 * clamp((uPullInfo.w - 0.35) / 1.15, 0.0, 1.4);
            float nearMask = exp(-(dPull * dPull) / (pullRad * pullRad * 0.95));
            float ringMask = exp(-pow((dPull - pullRad * 0.52) / (pullRad * 0.44), 2.0));
            float facingPull = max(0.0, dot(skinWorldN, uPullDir));

            float indentTerm = (ringMask * 0.92 + nearMask * 0.62 * (1.0 - facingPull * 0.25)) * pullStr * pullElast * soft;
            dispR -= 0.0068 * uSkinMicroScale * indentTerm;
            worldDisp += uPullDir * (0.0062 * uSkinMicroScale * pullStr * pullElast * nearMask * (0.38 + 0.62 * facingPull) * soft);
            vPullIndent = clamp(indentTerm * 1.2, 0.0, 1.0);
          }

          // 5. 찰싹 타격 순간 짧은 피부 탄성 파동
          if (abs(uImpactInfo.x) > 0.00005 && sideSign * uImpactInfo.z > 0.5) {
            float dImp = distance(skinWorld0, uImpactPos);
            float impMask = exp(-(dImp * dImp) / max(0.0004, uImpactInfo.y * uImpactInfo.y * 0.65));
            dispR += uImpactInfo.x * impMask * (0.30 + 0.70 * soft);
          }

          worldDisp += skinWorldN * dispR;
          float invScale2 = 1.0 / (rootScale * rootScale);
          vec3 localDisp = vec3(
            dot(modelMatrix[0].xyz, worldDisp),
            dot(modelMatrix[1].xyz, worldDisp),
            dot(modelMatrix[2].xyz, worldDisp)
          ) * invScale2;
          transformed += localDisp;
        }`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vSkinLocalPos = transformed;
        vSkinWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uBlushPos[${MAX_BLUSH_SPOTS}];
        uniform vec4 uBlushInfo[${MAX_BLUSH_SPOTS}];
        uniform float uSkinMicroScale;
        uniform float uStyleMode;
        uniform float uElasticity;
        uniform float uDenier;
        uniform vec2 uCuffV;
        uniform vec2 uSlouch;
        uniform sampler2D uRunMapL;
        uniform sampler2D uRunMapR;
        uniform sampler2D uWetMapL;
        uniform sampler2D uWetMapR;
        uniform sampler2D uTissueMap;
        uniform vec3 uPullPos;
        uniform vec4 uPullInfo;
        varying vec3 vSkinWorldPos;
        varying vec3 vSkinLocalPos;
        varying vec4 vLegCoord;
        varying float vLegSoftness;
        varying float vCuffGroove;
        varying float vPullIndent;

        float skinHash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        // C2-연속 4탭 큐빅 B-스플라인 샘플러: 64링 HalfFloat 텍스처에서 가로 띠 0%의 매끈한 기울기 산출
        vec4 sampleTissueCubic(float legV, float sideSign) {
          float vRow = sideSign > 0.0 ? 0.25 : 0.75;
          float x = clamp(legV / 1.16, 0.0, 1.0) * 63.0;
          float i = floor(x);
          float f = x - i;
          float f2 = f * f;
          float f3 = f2 * f;
          float w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
          float w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
          float w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
          float w3 = f3 / 6.0;

          float u0 = (clamp(i - 1.0, 0.0, 63.0) + 0.5) / 64.0;
          float u1 = (clamp(i, 0.0, 63.0) + 0.5) / 64.0;
          float u2 = (clamp(i + 1.0, 0.0, 63.0) + 0.5) / 64.0;
          float u3 = (clamp(i + 2.0, 0.0, 63.0) + 0.5) / 64.0;
          return texture2D(uTissueMap, vec2(u0, vRow)) * w0
               + texture2D(uTissueMap, vec2(u1, vRow)) * w1
               + texture2D(uTissueMap, vec2(u2, vRow)) * w2
               + texture2D(uTissueMap, vec2(u3, vRow)) * w3;
        }

        float evalFragSkinHeight(out float outTearRimAO, out vec3 outWetInfo, out vec2 outRivGrad) {
          outTearRimAO = 0.0;
          outWetInfo = vec3(0.0);
          outRivGrad = vec2(0.0);
          if (abs(vLegCoord.x) < 0.5 || vLegSoftness < 0.001) return 0.0;
          float sideSign = vLegCoord.x;
          float legV = vLegCoord.y;
          float legU = fract((atan(vLegCoord.w, vLegCoord.z) + 1.5707963268) / 6.2831853072);
          float soft = vLegSoftness;
          float cuffV = sideSign > 0.0 ? uCuffV.x : uCuffV.y;
          float slouch = sideSign > 0.0 ? uSlouch.x : uSlouch.y;
          float isKneehigh = step(2.5, uStyleMode);

          vec4 tissueF = sampleTissueCubic(legV, sideSign);
          float h = tissueF.r * 0.00085 * uSkinMicroScale * (0.22 + 0.78 * soft);

          // 5탭 부드러운 필터링으로 WetMap 샘플링 (피부 자체 굴곡 h는 절대 변형하지 않아 피부병변 느낌 0%)
          vec2 wetUv = vec2(legU, clamp(legV / 1.16, 0.0, 1.0));
          vec2 texel = vec2(1.0 / 256.0);
          vec4 wC = sideSign > 0.0 ? texture2D(uWetMapL, wetUv) : texture2D(uWetMapR, wetUv);
          vec4 wL = sideSign > 0.0 ? texture2D(uWetMapL, wetUv - vec2(texel.x, 0.0)) : texture2D(uWetMapR, wetUv - vec2(texel.x, 0.0));
          vec4 wR = sideSign > 0.0 ? texture2D(uWetMapL, wetUv + vec2(texel.x, 0.0)) : texture2D(uWetMapR, wetUv + vec2(texel.x, 0.0));
          vec4 wD = sideSign > 0.0 ? texture2D(uWetMapL, wetUv - vec2(0.0, texel.y)) : texture2D(uWetMapR, wetUv - vec2(0.0, texel.y));
          vec4 wU = sideSign > 0.0 ? texture2D(uWetMapL, wetUv + vec2(0.0, texel.y)) : texture2D(uWetMapR, wetUv + vec2(0.0, texel.y));
          vec4 wetF = wC * 0.40 + (wL + wR + wD + wU) * 0.15;
          // x=skinSheen(은은한 피부 광택), y=rivuletFlow(스르륵 흘러내리는 순간 물줄기), z=freshFilm(직후 수막)
          outWetInfo = vec3(wetF.g, wetF.b, wetF.a);
          // 물줄기 스페큘러 전용 해석적 기울기 (피부 디퓨즈 노멀에는 일절 적용하지 않음!)
          outRivGrad = vec2(wR.b - wL.b, wU.b - wD.b);

          if (isKneehigh < 0.5) {
            float covered = tissueF.b;
            if (covered > 0.05) {
              float ratioV = clamp(legV / max(0.24, cuffV), 0.0, 1.0);
              float stV = slouch > 0.001 ? pow(ratioV, 1.0 / max(0.62, 1.0 - 0.34 * slouch)) : ratioV;
              vec4 runF = sideSign > 0.0
                ? texture2D(uRunMapL, vec2(legU, stV))
                : texture2D(uRunMapR, vec2(legU, stV));
              float puff = clamp(runF.r + runF.b * 0.45, 0.0, 1.0) * covered;
              // 구멍 중앙이 둥글게 솟아오르는 돔 프로파일
              h += 0.0030 * uSkinMicroScale * smoothstep(0.05, 0.85, puff) * (0.35 + 0.65 * soft);
              outTearRimAO = runF.g * covered;
            }
          }

          if (uPullInfo.x > 0.001 && sideSign * uPullInfo.z > 0.5) {
            float dPull = distance(vSkinWorldPos, uPullPos);
            float pullRad = max(0.025, uPullInfo.y);
            float ringMask = exp(-pow((dPull - pullRad * 0.55) / (pullRad * 0.40), 2.0));
            h -= 0.0036 * uSkinMicroScale * uPullInfo.x * ringMask * soft;
          }

          return h;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // 근접 클로즈업용 미세 피부결 및 모공 톤 변화
        vec2 poreUv = vSkinLocalPos.xy * (420.0 / max(uSkinMicroScale, 0.2));
        float poreA = skinHash21(floor(poreUv));
        float poreB = skinHash21(floor(poreUv + vec2(0.5, 0.5)));
        float poreDetail = (poreA * 0.6 + poreB * 0.4 - 0.5) * 0.022;
        float skinFw = clamp(1.0 - fwidth(vSkinLocalPos.y) * 95.0, 0.0, 1.0);
        diffuseColor.rgb *= (1.0 - poreDetail * skinFw);

        // 오버니/니하이 경계 눌림 미세 음영(Skindentation AO) + 당김 눌림 음영 + 올나감 테두리 그림자
        float tearRimAO = 0.0;
        vec3 skinWetInfo = vec3(0.0);
        vec2 skinRivGrad = vec2(0.0);
        float skinBumpH = evalFragSkinHeight(tearRimAO, skinWetInfo, skinRivGrad);
        float creaseAO = clamp(vCuffGroove * 0.22 + vPullIndent * 0.14 + tearRimAO * 0.16, 0.0, 0.36);
        diffuseColor.rgb *= (1.0 - creaseAO * vec3(0.55, 0.72, 0.80));
        // 맑은 물은 피부색을 얼룩지게 어둡히거나 반점 테두리를 남기지 않는다 (순수 피부 톤 100% 보존)

        // 타격 직후 피부 홍조(Hit-Blush: 니하이삭스 강타 시 더 선명하고 붉은 자국)
        float totalBlush = 0.0;
        float weightedRedness = 0.0;
        for (int i = 0; i < ${MAX_BLUSH_SPOTS}; i++) {
          float bInt = uBlushInfo[i].x;
          if (bInt > 0.002) {
            float radius = max(uBlushInfo[i].y, 0.015);
            float d = distance(vSkinWorldPos, uBlushPos[i]);
            float falloff = exp(- (d * d) / (radius * radius * 0.62));
            float contrib = bInt * falloff;
            totalBlush += contrib;
            weightedRedness += contrib * uBlushInfo[i].z;
          }
        }
        float avgRed = totalBlush > 0.001 ? clamp(weightedRedness / totalBlush, 0.0, 1.0) : 0.5;
        totalBlush = clamp(totalBlush, 0.0, 0.88);
        vec3 softPink = diffuseColor.rgb * vec3(1.06, 0.66, 0.64) + vec3(0.95, 0.42, 0.44) * 0.14;
        vec3 vividSlapRed = diffuseColor.rgb * vec3(1.12, 0.42, 0.40) + vec3(0.92, 0.18, 0.22) * 0.28;
        vec3 targetBlushCol = mix(softPink, vividSlapRed, avgRed);
        diffuseColor.rgb = mix(diffuseColor.rgb, targetBlushCol, totalBlush);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // 촉촉하게 젖은 피부 광택: 과도한 플라스틱/오일 반사 없이 자연스럽게 은은한 수분 광택만 유지
        float wetSheenRough = clamp(skinWetInfo.x * 0.88 + skinWetInfo.z * 0.55 + skinWetInfo.y * 0.50, 0.0, 1.0);
        roughnessFactor = mix(roughnessFactor, 0.145, smoothstep(0.02, 0.90, wetSheenRough));`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // 경계 눌림·올나감 솟음·당김 눌림의 스크린 공간 기울기 (물방울 돌기는 절대 피부 노멀에 넣지 않음!)
        if (abs(vLegCoord.x) > 0.5 && vLegSoftness > 0.001) {
          vec3 surfPos = -vViewPosition;
          vec3 dPosX = dFdx(surfPos);
          vec3 dPosY = dFdy(surfPos);
          float dHx = dFdx(skinBumpH);
          float dHy = dFdy(skinBumpH);
          vec3 r1 = cross(dPosY, normal);
          vec3 r2 = cross(normal, dPosX);
          float det = dot(dPosX, r1);
          if (abs(det) > 1e-8) {
            vec3 surfGrad = sign(det) * (dHx * r1 + dHy * r2);
            normal = normalize(abs(det) * normal - surfGrad * 1.45);
          }
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // 부드러운 피하산란(SSS) 랩 음영 + 피부 위 투명 수막 광택 & 스르륵 흐르는 물줄기 클리어코트 반사
        vec3 skinN = normalize(normal);
        vec3 skinViewV = normalize(vViewPosition);
        float skinNdv = clamp(abs(dot(skinN, skinViewV)), 0.0, 1.0);
        float skinRim = pow(1.0 - skinNdv, 2.1);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.24, 0.11, 0.09) * skinRim * 0.32;

        float sheenMask = smoothstep(0.04, 0.92, clamp(skinWetInfo.x * 0.82 + skinWetInfo.z * 0.42, 0.0, 1.0));
        if (sheenMask > 0.005 || skinWetInfo.y > 0.03) {
          vec3 keyHalf = normalize(normalize(vec3(0.42, 0.68, 0.58)) + skinViewV);
          vec3 fillHalf = normalize(normalize(vec3(-0.58, 0.44, 0.68)) + skinViewV);

          // 1) 매끄러운 피부 곡면을 따라 은은하게 유지되다 천천히 사라지는 촉촉한 수분 광택 (하얗게 뜨지 않게 절제)
          if (sheenMask > 0.005) {
            float broadSheen = pow(max(0.0, dot(skinN, keyHalf)), 28.0) * 0.11
                             + pow(max(0.0, dot(skinN, fillHalf)), 24.0) * 0.06;
            float crispSheen = pow(max(0.0, dot(skinN, keyHalf)), 96.0) * 0.28
                             + pow(max(0.0, dot(skinN, fillHalf)), 78.0) * 0.13;
            float fresSheen = pow(1.0 - skinNdv, 3.4) * 0.055;
            totalEmissiveRadiance += vec3(0.98, 0.97, 0.99) * (broadSheen + crispSheen + fresSheen) * sheenMask;
          }

          // 2) 스르륵 흘러내리다 <1초 만에 사라지는 투명 물줄기 전용 클리어코트 반사선 (피부 디퓨즈·굴곡 미접촉!)
          if (skinWetInfo.y > 0.03) {
            vec3 upRef = abs(skinN.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
            vec3 tangU = normalize(cross(upRef, skinN));
            vec3 tangV = normalize(cross(skinN, tangU));
            vec3 waterN = normalize(skinN - tangU * (skinRivGrad.x * 1.45) - tangV * (skinRivGrad.y * 1.45));
            float rivSpec = pow(max(0.0, dot(waterN, keyHalf)), 108.0) * 0.95
                          + pow(max(0.0, dot(waterN, fillHalf)), 82.0) * 0.48;
            float rivEdge = clamp(length(skinRivGrad) * 1.65, 0.0, 1.0);
            float rivSilky = smoothstep(0.05, 0.85, skinWetInfo.y);
            totalEmissiveRadiance += vec3(0.94, 0.98, 1.0) * (rivSpec + rivEdge * 0.12 * (0.4 + 0.6 * (1.0 - skinNdv))) * rivSilky;
          }
        }`,
      );
  };
  material.customProgramCacheKey = () => 'stocking-sim-skin-v10';
  material.needsUpdate = true;
}

export function buildLegBoneMask(mesh: THREE.SkinnedMesh): Uint8Array | null {
  const bones = mesh.skeleton?.bones;
  if (!bones || bones.length === 0) return null;
  const mask = new Uint8Array(bones.length);
  let hits = 0;
  for (let i = 0; i < bones.length; i++) {
    const n = bones[i].name.toLowerCase();
    if (
      n.includes('upperleg') ||
      n.includes('lowerleg') ||
      n.includes('thigh') ||
      n.includes('calf') ||
      n.includes('foot') ||
      n.includes('toe') ||
      n.includes('hips')
    ) {
      mask[i] = 1;
      hits++;
    }
  }
  return hits > 0 ? mask : null;
}

export function isLegSkinnedVertex(
  mesh: THREE.SkinnedMesh,
  legMask: Uint8Array | null,
  vertexIndex: number,
): boolean {
  if (!legMask) return true;
  const jAttr = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
  const wAttr = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
  if (!jAttr || !wAttr) return true;
  let legW = 0;
  if (legMask[jAttr.getX(vertexIndex)]) legW += wAttr.getX(vertexIndex);
  if (legMask[jAttr.getY(vertexIndex)]) legW += wAttr.getY(vertexIndex);
  if (legMask[jAttr.getZ(vertexIndex)]) legW += wAttr.getZ(vertexIndex);
  if (legMask[jAttr.getW(vertexIndex)]) legW += wAttr.getW(vertexIndex);
  return legW >= 0.45;
}

export function measureCharacterMetrics(
  root: THREE.Object3D,
  canonicalBones: CharacterRig['canonicalBones'],
  legSkinMeshes: THREE.SkinnedMesh[],
  skirtMeshes: THREE.Object3D[],
): CharacterMetrics {
  root.updateMatrixWorld(true);

  const fullBox = new THREE.Box3();
  const tmpSkinBox = new THREE.Box3();
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj.visible) {
      const m = obj as THREE.Mesh;
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = m as THREE.SkinnedMesh;
        sm.computeBoundingBox();
        if (sm.boundingBox) {
          tmpSkinBox.copy(sm.boundingBox).applyMatrix4(sm.matrixWorld);
          fullBox.union(tmpSkinBox);
        }
      } else {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        if (m.geometry.boundingBox) {
          tmpSkinBox.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
          fullBox.union(tmpSkinBox);
        }
      }
    }
  });

  const minY = Number.isFinite(fullBox.min.y) ? fullBox.min.y : 0;
  const maxY = Number.isFinite(fullBox.max.y) ? fullBox.max.y : 1.56;
  const heightM = Math.max(0.4, maxY - minY);
  const scale = heightM / 1.56;
  const center = new THREE.Vector3();
  fullBox.getCenter(center);

  const boneWorldY = (b: THREE.Bone | null, fallback: number): number => {
    if (!b) return fallback;
    const v = new THREE.Vector3();
    b.getWorldPosition(v);
    return v.y;
  };

  const hipY = boneWorldY(canonicalBones.hips, minY + heightM * 0.56);
  const kneeY = boneWorldY(canonicalBones.lowerLegL ?? canonicalBones.lowerLegR, minY + heightM * 0.34);
  const ankleY = boneWorldY(canonicalBones.footL ?? canonicalBones.footR, minY + heightM * 0.07);

  let skirtHemY = hipY - 0.12 * scale;
  if (skirtMeshes.length > 0) {
    const skirtBox = new THREE.Box3();
    for (const s of skirtMeshes) {
      s.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          const m = o as THREE.Mesh;
          if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
          if (m.geometry.boundingBox) {
            skirtBox.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
          }
        }
      });
    }
    if (Number.isFinite(skirtBox.min.y)) skirtHemY = skirtBox.min.y;
  }

  // 다리 피부 메시에서 좌/우 내측 간격이 좁아지는 가랑이 높이(crotchY) 자동 검출
  let crotchY = hipY - 0.075 * scale;
  if (legSkinMeshes.length > 0) {
    const legVerts: Array<[number, number]> = [];
    const tmp = new THREE.Vector3();
    for (const mesh of legSkinMeshes) {
      const pos = mesh.geometry.getAttribute('position');
      if (!pos) continue;
      const legMask = buildLegBoneMask(mesh);
      for (let i = 0; i < pos.count; i++) {
        if (!isLegSkinnedVertex(mesh, legMask, i)) continue;
        tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        if (Math.abs(tmp.x - center.x) > 0.28 * scale) continue;
        legVerts.push([tmp.x, tmp.y]);
      }
    }
    if (legVerts.length > 0) {
      const steps = 40;
      const yLo = kneeY + 0.04 * scale;
      const yHi = hipY + 0.02 * scale;
      const stepH = (yHi - yLo) / steps;
      const innerThreshold = 0.005 * heightM;
      for (let s = 0; s < steps; s++) {
        const y0 = yLo + s * stepH;
        const y1 = y0 + stepH;
        let minPosX = Infinity;
        let maxNegX = -Infinity;
        for (const [vx, vy] of legVerts) {
          if (vy >= y0 && vy < y1) {
            if (vx >= 0 && vx < minPosX) minPosX = vx;
            if (vx < 0 && vx > maxNegX) maxNegX = vx;
          }
        }
        if (Number.isFinite(minPosX) && Number.isFinite(maxNegX)) {
          if (minPosX - maxNegX < innerThreshold) {
            crotchY = y0;
            break;
          }
        }
      }
    }
  }

  const topBandY = Math.min(crotchY - 0.012 * scale, hipY - 0.055 * scale);
  const ankleBandY = Math.max(minY + 0.045 * scale, ankleY - 0.015 * scale);

  return {
    heightM,
    scale,
    crotchY,
    ankleY,
    topBandY,
    ankleBandY,
    skirtHemY,
    hipY,
    kneeY,
    legLength: Math.max(0.2, topBandY - ankleBandY),
    centerX: center.x,
    centerZ: center.z,
    minY,
    maxY,
  };
}

export function inspectCharacterRig(root: THREE.Object3D, manifest?: Record<string, any>): CharacterRig {
  const bones = new Map<string, BoneRecord>();
  const meshesByName = new Map<string, THREE.Mesh>();
  const allMeshes: THREE.Mesh[] = [];
  let armature: THREE.Object3D = root;

  root.traverse((object) => {
    if ((object as THREE.Bone).isBone) {
      const bone = object as THREE.Bone;
      bones.set(bone.name, {
        bone,
        restQuat: bone.quaternion.clone(),
        restPos: bone.position.clone(),
      });
    }
    if ((object as THREE.Mesh).isMesh) {
      const mesh = object as THREE.Mesh;
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      // GLTFLoader relative morph target normal 누락 보정 (gemhwang_v2 규약)
      const { attributes, morphAttributes, morphTargetsRelative } = mesh.geometry;
      if (morphTargetsRelative && morphAttributes.normal?.includes(attributes.normal)) {
        const zero = new THREE.BufferAttribute(new Float32Array(attributes.normal.count * 3), 3);
        morphAttributes.normal = morphAttributes.normal.map((n) => (n === attributes.normal ? zero : n));
      }

      meshesByName.set(mesh.name, mesh);
      allMeshes.push(mesh);
    }
  });

  const canonicalBones: CharacterRig['canonicalBones'] = {
    hips: resolveBone(bones, CANONICAL_FALLBACKS.hips),
    spine: resolveBone(bones, CANONICAL_FALLBACKS.spine),
    chest: resolveBone(bones, CANONICAL_FALLBACKS.chest),
    upperChest: resolveBone(bones, CANONICAL_FALLBACKS.upperChest),
    neck: resolveBone(bones, CANONICAL_FALLBACKS.neck),
    head: resolveBone(bones, CANONICAL_FALLBACKS.head),
    upperLegL: resolveBone(bones, CANONICAL_FALLBACKS.upperLegL),
    lowerLegL: resolveBone(bones, CANONICAL_FALLBACKS.lowerLegL),
    footL: resolveBone(bones, CANONICAL_FALLBACKS.footL),
    toeL: resolveBone(bones, CANONICAL_FALLBACKS.toeL),
    upperLegR: resolveBone(bones, CANONICAL_FALLBACKS.upperLegR),
    lowerLegR: resolveBone(bones, CANONICAL_FALLBACKS.lowerLegR),
    footR: resolveBone(bones, CANONICAL_FALLBACKS.footR),
    toeR: resolveBone(bones, CANONICAL_FALLBACKS.toeR),
    upperArmL: resolveBone(bones, CANONICAL_FALLBACKS.upperArmL),
    lowerArmL: resolveBone(bones, CANONICAL_FALLBACKS.lowerArmL),
    shoulderL: resolveBone(bones, CANONICAL_FALLBACKS.shoulderL),
    upperArmR: resolveBone(bones, CANONICAL_FALLBACKS.upperArmR),
    lowerArmR: resolveBone(bones, CANONICAL_FALLBACKS.lowerArmR),
    shoulderR: resolveBone(bones, CANONICAL_FALLBACKS.shoulderR),
  };

  if (canonicalBones.hips) {
    let cur: THREE.Object3D = canonicalBones.hips;
    while (cur.parent && (cur.parent as THREE.Bone).isBone) cur = cur.parent;
    armature = cur.parent ?? root;
  }

  // derived_bones (Fan50/75) 자동 수집
  const derivedBones: DerivedBoneBinding[] = [];
  if (Array.isArray(manifest?.derived_bones)) {
    for (const item of manifest.derived_bones) {
      const fan = bones.get(item.bone);
      const src = bones.get(item.source);
      if (fan && src) {
        derivedBones.push({
          bone: fan.bone,
          source: src.bone,
          sourceRest: src.restQuat.clone(),
          fraction: Number(item.fraction ?? 0.5),
        });
      }
    }
  } else {
    for (const [name, rec] of bones) {
      const match = /^J_Adj_([LR])_(UpperLeg|LowerLeg)Fan(\d+)$/.exec(name);
      if (!match) continue;
      const src = bones.get(`J_Bip_${match[1]}_${match[2]}`);
      if (src) {
        derivedBones.push({
          bone: rec.bone,
          source: src.bone,
          sourceRest: src.restQuat.clone(),
          fraction: Number(match[3]) / 100,
        });
      }
    }
  }

  // 치마/헤어 2차 본 체인 수집
  const collectChains = (pattern: RegExp): THREE.Bone[][] => {
    const groups = new Map<string, Array<{ idx: number; bone: THREE.Bone }>>();
    for (const [name, rec] of bones) {
      const m = pattern.exec(name);
      if (!m) continue;
      const key = m[1];
      const idx = Number(m[2]);
      const list = groups.get(key) ?? [];
      list.push({ idx, bone: rec.bone });
      groups.set(key, list);
    }
    return [...groups.values()].map((list) => list.sort((a, b) => a.idx - b.idx).map((x) => x.bone));
  };
  const skirtChains = collectChains(/^(J_Sec_Skirt_\d+)_(\d+)$/);
  const hairChains = collectChains(/^(J_Sec_(?:Hair|Side|Bang)_[LCR])_(\d+)$/);

  // 표정 모프 바인딩 수집
  const morphBindings = new Map<string, MorphBinding[]>();
  for (const mesh of allMeshes) {
    if (!mesh.morphTargetDictionary) continue;
    for (const [key, index] of Object.entries(mesh.morphTargetDictionary)) {
      const list = morphBindings.get(key) ?? [];
      list.push({ mesh, index });
      morphBindings.set(key, list);
    }
  }
  if (Array.isArray(manifest?.morphs)) {
    for (const m of manifest.morphs) {
      if (!m?.name || !m?.original) continue;
      const orig = morphBindings.get(m.original);
      if (orig && !morphBindings.has(m.name)) {
        morphBindings.set(m.name, orig);
      }
    }
  }

  // 마스크 파츠 가시성 정리 (항상 의상/헤어 아래 겹치는 내부 바디 마스크는 숨기고, 맨다리 피부는 보존)
  const hideNodes = [
    'Body__shirt',
    'Body__shirt_stockings',
    'Body__hair',
    'Face__scalp',
    'Body__gloves',
    'Body__gloves_jacket',
    'Body__halter',
    'Body__halter_jacket',
    'Body__jacket_shorts',
    'Body__shorts',
    'bust_detail',
  ];
  for (const nm of hideNodes) {
    const m = meshesByName.get(nm);
    if (m) m.visible = false;
  }

  // 엉덩이 높이 추정 (Body__exposed가 허벅지 맨살을 포함하는지 판별하기 위함 — 지피짱 v1 대응)
  root.updateMatrixWorld(true);
  const hipWorldPos = new THREE.Vector3();
  const hasHipBone = Boolean(canonicalBones.hips);
  if (canonicalBones.hips) canonicalBones.hips.getWorldPosition(hipWorldPos);

  const legSkinMeshes: THREE.SkinnedMesh[] = [];
  const pushLegMesh = (mesh: THREE.Mesh | undefined, subdivide = true) => {
    if (!mesh || !(mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (subdivide) {
      mesh.geometry = subdivideLegSkinSafe(mesh.geometry);
    }
    legSkinMeshes.push(mesh as THREE.SkinnedMesh);
  };

  const bodyStockings = meshesByName.get('Body__stockings');
  if (bodyStockings && (bodyStockings as THREE.SkinnedMesh).isSkinnedMesh) {
    bodyStockings.visible = true;
    pushLegMesh(bodyStockings, true);

    // 지피짱 v1처럼 Body__exposed가 허벅지 상단 맨살을 포함하면 세분화 후 legSkinMeshes에 포함
    const bodyExposed = meshesByName.get('Body__exposed');
    if (bodyExposed && (bodyExposed as THREE.SkinnedMesh).isSkinnedMesh) {
      bodyExposed.visible = true;
      bodyExposed.geometry.computeBoundingBox();
      const exposedBox = bodyExposed.geometry.boundingBox?.clone().applyMatrix4(bodyExposed.matrixWorld);
      const hipCutoff = hasHipBone ? hipWorldPos.y + 0.04 : 1.02;
      if (exposedBox && exposedBox.min.y < hipCutoff) {
        pushLegMesh(bodyExposed, true);
      }
    }

    // 부츠/로퍼 아래 발목·정강이·발 피부 메시도 세분화 후 피팅에 포함 (발목 이음매 0mm 정합)
    for (const footMaskName of [
      'Body__boot_l_stockings',
      'Body__boot_r_stockings',
      'Body__loafer_l_stockings',
      'Body__loafer_r_stockings',
    ]) {
      const fm = meshesByName.get(footMaskName);
      if (fm) pushLegMesh(fm, true);
    }
  } else {
    // 커스텀 GLB 폴백: 다리 본 가중치를 가진 Body 메시 탐색
    for (const mesh of allMeshes) {
      if (!(mesh as THREE.SkinnedMesh).isSkinnedMesh) continue;
      const lname = mesh.name.toLowerCase();
      if (lname.includes('stocking')) continue;
      if (lname.includes('body') || lname.includes('leg')) {
        mesh.visible = true;
        legSkinMeshes.push(mesh as THREE.SkinnedMesh);
      }
    }
  }

  const matchesPart = (mesh: THREE.Mesh, pattern: RegExp): boolean =>
    pattern.test(mesh.name) || (mesh.parent ? pattern.test(mesh.parent.name) : false);

  const originalStockingsMeshes = allMeshes.filter((m) => matchesPart(m, /^stockings(__boot_[lr])?(_\d+)?$/i));
  const shoeMeshes = {
    left: allMeshes.filter((m) => matchesPart(m, /^(loafer_l|shoe_l|boot_l)(_\d+)?$/i)),
    right: allMeshes.filter((m) => matchesPart(m, /^(loafer_r|shoe_r|boot_r)(_\d+)?$/i)),
  };
  const bareFootMeshes = {
    left: allMeshes.filter((m) => matchesPart(m, /^Body__(loafer|boot)_l_stockings(_\d+)?$/i)),
    right: allMeshes.filter((m) => matchesPart(m, /^Body__(loafer|boot)_r_stockings(_\d+)?$/i)),
  };
  const skirtMeshes = allMeshes.filter((m) => matchesPart(m, /^skirt(_\d+)?$/i));
  const jacketMeshes = allMeshes.filter((m) => matchesPart(m, /^jacket(_\d+)?$/i));
  const jacketHiddenBodyMasks = allMeshes.filter((m) => matchesPart(m, /^Body__jacket(_\d+)?$/i));
  const pouchMeshes = allMeshes.filter((m) => matchesPart(m, /^(pouch|cable)(_\d+)?$/i));

  const capabilities = {
    hasShoes: shoeMeshes.left.length + shoeMeshes.right.length > 0,
    hasSkirt: skirtMeshes.length > 0,
    hasJacket: jacketMeshes.length > 0,
    hasPouch: pouchMeshes.length > 0,
    shoeLabel: shoeMeshes.left.some((m) => /boot/i.test(m.name)) ? '부츠' : '구두',
  };

  // 피부 셰이더 향상 (공유 피부 재질의 정점 속성 안전성 확보를 위해 기본 0 속성 먼저 부여)
  const skinUniforms = createSkinBlushUniforms();
  for (const mesh of allMeshes) {
    if (!/^Body/i.test(mesh.name)) continue;
    const posAttr = mesh.geometry.getAttribute('position');
    if (posAttr) {
      if (!mesh.geometry.getAttribute('aLegCoord')) {
        mesh.geometry.setAttribute('aLegCoord', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count * 4), 4));
      }
      if (!mesh.geometry.getAttribute('aLegSoftness')) {
        mesh.geometry.setAttribute('aLegSoftness', new THREE.Float32BufferAttribute(new Float32Array(posAttr.count), 1));
      }
    }
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (mat && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        enhanceSkinMaterial(mat as THREE.MeshStandardMaterial, skinUniforms);
      }
    }
  }

  const metrics = measureCharacterMetrics(root, canonicalBones, legSkinMeshes, skirtMeshes);
  skinUniforms.uSkinMicroScale.value = metrics.scale;

  return {
    root,
    armature,
    bones,
    canonicalBones,
    derivedBones,
    skirtChains,
    hairChains,
    morphBindings,
    meshesByName,
    allMeshes,
    legSkinMeshes,
    originalStockingsMeshes,
    shoeMeshes,
    bareFootMeshes,
    skirtMeshes,
    jacketMeshes,
    jacketHiddenBodyMasks,
    pouchMeshes,
    capabilities,
    skinUniforms,
    metrics,
    baseRootScale: root.scale.x,
  };
}

const _derivedTurn = new THREE.Quaternion();
const _derivedPart = new THREE.Quaternion();

export function applyDerivedBones(rig: CharacterRig): void {
  for (const item of rig.derivedBones) {
    item.bone.position.copy(item.source.position);
    _derivedTurn.copy(item.sourceRest).invert().multiply(item.source.quaternion);
    _derivedPart.identity().slerp(_derivedTurn, item.fraction);
    item.bone.quaternion.copy(item.sourceRest).multiply(_derivedPart);
  }
}

export function setCharacterWearables(
  rig: CharacterRig,
  opts: {
    showLoafers: boolean;
    showSkirt: boolean;
    showJacket?: boolean;
    showPouch?: boolean;
    footCaps?: THREE.Object3D[];
  },
): void {
  for (const m of rig.shoeMeshes.left) m.visible = opts.showLoafers;
  for (const m of rig.shoeMeshes.right) m.visible = opts.showLoafers;
  for (const m of rig.bareFootMeshes.left) m.visible = !opts.showLoafers;
  for (const m of rig.bareFootMeshes.right) m.visible = !opts.showLoafers;
  for (const m of rig.skirtMeshes) m.visible = opts.showSkirt;

  const showJacket = opts.showJacket ?? true;
  for (const m of rig.jacketMeshes) m.visible = showJacket;
  if (rig.jacketMeshes.length > 0) {
    for (const m of rig.jacketHiddenBodyMasks) m.visible = !showJacket;
  }

  const showPouch = opts.showPouch ?? true;
  for (const m of rig.pouchMeshes) m.visible = showPouch;

  if (opts.footCaps) {
    for (const cap of opts.footCaps) {
      cap.visible = cap.userData?.hideWithShoes ? !opts.showLoafers : true;
    }
  }
}

export function rescaleCharacterRig(rig: CharacterRig, factor: number): CharacterMetrics {
  rig.root.scale.setScalar(rig.baseRootScale * factor);
  rig.metrics = measureCharacterMetrics(rig.root, rig.canonicalBones, rig.legSkinMeshes, rig.skirtMeshes);
  rig.skinUniforms.uSkinMicroScale.value = rig.metrics.scale;
  return rig.metrics;
}
