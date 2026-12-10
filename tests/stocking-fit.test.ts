import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { inspectCharacterRig, rescaleCharacterRig, subdivideLegSkinSafe } from '../src/engine/character-rig';
import { buildFittedStockings, queryPolarLegCollision } from '../src/engine/stocking-fit';

function createSyntheticLegCharacter() {
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = 'J_Bip_C_Hips';
  hips.position.set(0, 0.88, 0);

  const upperL = new THREE.Bone();
  upperL.name = 'J_Bip_L_UpperLeg';
  upperL.position.set(0.085, 0, 0);
  const lowerL = new THREE.Bone();
  lowerL.name = 'J_Bip_L_LowerLeg';
  lowerL.position.set(0, -0.34, 0);
  const footL = new THREE.Bone();
  footL.name = 'J_Bip_L_Foot';
  footL.position.set(0, -0.43, 0);
  const toeL = new THREE.Bone();
  toeL.name = 'J_Bip_L_ToeBase';
  toeL.position.set(0, -0.08, 0.1);
  hips.add(upperL);
  upperL.add(lowerL);
  lowerL.add(footL);
  footL.add(toeL);

  const upperR = new THREE.Bone();
  upperR.name = 'J_Bip_R_UpperLeg';
  upperR.position.set(-0.085, 0, 0);
  const lowerR = new THREE.Bone();
  lowerR.name = 'J_Bip_R_LowerLeg';
  lowerR.position.set(0, -0.34, 0);
  const footR = new THREE.Bone();
  footR.name = 'J_Bip_R_Foot';
  footR.position.set(0, -0.43, 0);
  const toeR = new THREE.Bone();
  toeR.name = 'J_Bip_R_ToeBase';
  toeR.position.set(0, -0.08, 0.1);
  hips.add(upperR);
  upperR.add(lowerR);
  lowerR.add(footR);
  footR.add(toeR);

  const head = new THREE.Bone();
  head.name = 'J_Bip_C_Head';
  head.position.set(0, 0.68, 0);
  hips.add(head);
  root.add(hips);

  const bones = [hips, upperL, lowerL, footL, toeL, upperR, lowerR, footR, toeR, head];
  const skeleton = new THREE.Skeleton(bones);

  // 양쪽 다리를 하나의 Body__stockings 스키닝 메시로 구성
  const makeLegCyl = (cx: number, upperIdx: number, lowerIdx: number) => {
    const geom = new THREE.CylinderGeometry(0.068, 0.042, 0.78, 24, 18, true);
    geom.translate(cx, 0.48, 0);
    const pos = geom.getAttribute('position');
    const joints = new Uint16Array(pos.count * 4);
    const weights = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = Math.max(0, Math.min(1, (y - 0.35) / 0.35));
      joints[i * 4] = upperIdx;
      joints[i * 4 + 1] = lowerIdx;
      weights[i * 4] = t;
      weights[i * 4 + 1] = 1 - t;
    }
    geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
    geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    return geom;
  };

  const legL = makeLegCyl(0.09, 1, 2);
  const legR = makeLegCyl(-0.09, 5, 6);
  // 두 다리 결합
  const merged = new THREE.BufferGeometry();
  const pL = legL.getAttribute('position');
  const pR = legR.getAttribute('position');
  const nL = legL.getAttribute('normal');
  const nR = legR.getAttribute('normal');
  const uL = legL.getAttribute('uv');
  const uR = legR.getAttribute('uv');
  const jL = legL.getAttribute('skinIndex');
  const jR = legR.getAttribute('skinIndex');
  const wL = legL.getAttribute('skinWeight');
  const wR = legR.getAttribute('skinWeight');
  const iL = legL.getIndex()!;
  const iR = legR.getIndex()!;

  const posArr = new Float32Array((pL.count + pR.count) * 3);
  posArr.set(pL.array as Float32Array, 0);
  posArr.set(pR.array as Float32Array, pL.count * 3);

  const normArr = new Float32Array((nL.count + nR.count) * 3);
  normArr.set(nL.array as Float32Array, 0);
  normArr.set(nR.array as Float32Array, nL.count * 3);

  const uvArr = new Float32Array((uL.count + uR.count) * 2);
  uvArr.set(uL.array as Float32Array, 0);
  uvArr.set(uR.array as Float32Array, uL.count * 2);

  const jArr = new Uint16Array((jL.count + jR.count) * 4);
  jArr.set(jL.array as Uint16Array, 0);
  jArr.set(jR.array as Uint16Array, jL.count * 4);

  const wArr = new Float32Array((wL.count + wR.count) * 4);
  wArr.set(wL.array as Float32Array, 0);
  wArr.set(wR.array as Float32Array, wL.count * 4);

  const idxArr = new Uint32Array(iL.count + iR.count);
  for (let i = 0; i < iL.count; i++) idxArr[i] = iL.getX(i);
  for (let i = 0; i < iR.count; i++) idxArr[iL.count + i] = iR.getX(i) + pL.count;

  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  merged.setAttribute('skinIndex', new THREE.BufferAttribute(jArr, 4));
  merged.setAttribute('skinWeight', new THREE.BufferAttribute(wArr, 4));
  merged.setIndex(new THREE.BufferAttribute(idxArr, 1));

  const bodyMesh = new THREE.SkinnedMesh(merged, new THREE.MeshStandardMaterial());
  bodyMesh.name = 'Body__stockings';
  root.add(bodyMesh);
  root.updateMatrixWorld(true);
  bodyMesh.bind(skeleton, new THREE.Matrix4());
  skeleton.calculateInverses();

  // 전체 신장을 측정하기 위한 머리 마커 메시
  const headBox = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.2, 0.16), new THREE.MeshStandardMaterial());
  headBox.name = 'Face';
  headBox.position.set(0, 1.46, 0);
  root.add(headBox);

  return root;
}

describe('stocking-fit & character-rig scaling', () => {
  it('subdivides leg skin cleanly while keeping skin weights normalized to 1', () => {
    const geom = new THREE.CylinderGeometry(0.06, 0.04, 0.6, 12, 6, true);
    const pos = geom.getAttribute('position');
    const j = new Uint16Array(pos.count * 4);
    const w = new Float32Array(pos.count * 4);
    for (let i = 0; i < pos.count; i++) {
      j[i * 4] = 1;
      j[i * 4 + 1] = 2;
      w[i * 4] = 0.6;
      w[i * 4 + 1] = 0.4;
    }
    geom.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(j, 4));
    geom.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));

    const origTris = geom.getIndex()!.count / 3;
    const sub = subdivideLegSkinSafe(geom);
    expect(sub.getIndex()!.count / 3).toBe(origTris * 4);

    const subW = sub.getAttribute('skinWeight') as THREE.BufferAttribute;
    for (let i = 0; i < subW.count; i++) {
      const sum = subW.getX(i) + subW.getY(i) + subW.getZ(i) + subW.getW(i);
      expect(sum).toBeCloseTo(1.0, 4);
    }
  });

  it('auto-fits stockings and polar colliders accurately across 0.7x, 1.0x, and 1.35x model scales', () => {
    const root = createSyntheticLegCharacter();
    const rig = inspectCharacterRig(root);
    const baseScale = rig.metrics.scale;
    const mat = new THREE.MeshBasicMaterial();

    for (const factor of [0.7, 1.0, 1.35]) {
      const metrics = rescaleCharacterRig(rig, factor);
      expect(metrics.scale / baseScale).toBeCloseTo(factor, 3);

      const fitted = buildFittedStockings(rig, mat, 24, 32);
      expect(fitted.coverageRatio.left).toBeGreaterThan(0.85);
      expect(fitted.coverageRatio.right).toBeGreaterThan(0.85);

      // 콜라이더 중심(다리 내부)에서 질의하면 양의 관통(밀어냄 필요)이 나오는지 검증
      const midP = Math.floor(fitted.left.particleCount * 0.5);
      const sx = fitted.left.skinWorldPositions[midP * 3];
      const sy = fitted.left.skinWorldPositions[midP * 3 + 1];
      const sz = fitted.left.skinWorldPositions[midP * 3 + 2];
      const col = queryPolarLegCollision(fitted.left.collider, sx * 0.98, sy, sz, fitted.left.restOffset);
      expect(col).not.toBeNull();
      expect(col!.penetration).toBeGreaterThan(0);

      // UV 범위 검증 (0..1 연속)
      expect(fitted.left.renderUvs[0]).toBe(0);
      expect(fitted.left.renderUvs[24 * 2]).toBe(1);
    }
  });
});
