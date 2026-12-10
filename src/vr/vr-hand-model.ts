import * as THREE from 'three';
import { QUEST2_BASE_HAND_POS, QUEST2_BASE_HAND_ROT_DEG, type VrHandSide } from './vr-hand-calibration';

export interface VrHandVisual {
  side: VrHandSide;
  /** Quest 2 표준 기준 마운트 노드 */
  baseMount: THREE.Group;
  /** 사용자 트리거 보정 오프셋이 적용되는 노드 */
  calibratedNode: THREE.Group;
  /** 실제 손 지오메트리 루트 */
  handGroup: THREE.Group;
  /** 분무기 모드 시 손에 쥐는 3D 분무기 루트 */
  sprayBottle: VrSprayBottleVisual;
  /** 트리거/그립 압력(0..1)에 따라 검지·나머지 손가락 및 분무기 레버 애니메이션 갱신 */
  setPose(trigger: number, grip: number, sprayActive: boolean, calibrating: boolean): void;
  /** 엄지·검지 핀치 월드 좌표 반환 */
  getPinchWorldPosition(out: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}

export interface VrSprayBottleVisual {
  root: THREE.Group;
  setTriggerPull(amount: number): void;
  getNozzleWorldRay(originOut: THREE.Vector3, dirOut: THREE.Vector3): void;
  dispose(): void;
}

/**
 * Quest 2 72Hz 예산을 지키는 세미리얼 3D 분무기(반투명 아쿠아 PET 병 + 수위 코어 + 건메탈/화이트 노즐 트리거).
 * 총 4 draw calls(분무기 모드일 때만 표시).
 */
export function createVrSprayBottle(): VrSprayBottleVisual {
  const root = new THREE.Group();
  root.name = 'vr_spray_bottle';
  root.visible = false;

  // 병 몸통 (LatheGeometry로 부드러운 곡면 베벨 구현)
  const bottlePts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.028, 0.0),
    new THREE.Vector2(0.032, 0.006),
    new THREE.Vector2(0.033, 0.088),
    new THREE.Vector2(0.026, 0.118),
    new THREE.Vector2(0.014, 0.138),
    new THREE.Vector2(0.014, 0.152),
  ];
  const bottleGeom = new THREE.LatheGeometry(bottlePts, 18);
  const bottleMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c9ecff'),
    roughness: 0.14,
    metalness: 0.06,
    transparent: true,
    opacity: 0.62,
    envMapIntensity: 1.8,
  });
  const bottleMesh = new THREE.Mesh(bottleGeom, bottleMat);
  bottleMesh.position.set(0, -0.105, -0.02);
  root.add(bottleMesh);

  // 병 내부 푸른 물 기둥
  const waterGeom = new THREE.CylinderGeometry(0.028, 0.029, 0.072, 16);
  const waterMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#38b6ff'),
    roughness: 0.08,
    metalness: 0.08,
    transparent: true,
    opacity: 0.52,
    emissive: new THREE.Color('#0f4e78'),
    emissiveIntensity: 0.35,
  });
  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.position.set(0, -0.064, -0.02);
  root.add(waterMesh);

  // 상단 분사 헤드 (무광 화이트/건메탈 조합)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.052, -0.02);
  root.add(headGroup);

  const headGeom = new THREE.CylinderGeometry(0.016, 0.017, 0.028, 14);
  const headMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dde6ee'),
    roughness: 0.34,
    metalness: 0.18,
  });
  const neckMesh = new THREE.Mesh(headGeom, headMat);
  headGroup.add(neckMesh);

  const barrelGeom = new THREE.BoxGeometry(0.024, 0.026, 0.072);
  const barrelMesh = new THREE.Mesh(barrelGeom, headMat);
  barrelMesh.position.set(0, 0.018, -0.022);
  headGroup.add(barrelMesh);

  // 앞쪽 건메탈 노즐 팁
  const nozzleGeom = new THREE.CylinderGeometry(0.0065, 0.009, 0.016, 12);
  nozzleGeom.rotateX(Math.PI * 0.5);
  const nozzleMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#23323e'),
    roughness: 0.25,
    metalness: 0.78,
  });
  const nozzleMesh = new THREE.Mesh(nozzleGeom, nozzleMat);
  nozzleMesh.position.set(0, 0.018, -0.063);
  headGroup.add(nozzleMesh);

  // 가동 트리거 레버
  const leverPivot = new THREE.Group();
  leverPivot.position.set(0, 0.012, -0.036);
  headGroup.add(leverPivot);

  const leverGeom = new THREE.BoxGeometry(0.010, 0.044, 0.012);
  const leverMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1d84ff'),
    roughness: 0.28,
    metalness: 0.32,
  });
  const leverMesh = new THREE.Mesh(leverGeom, leverMat);
  leverMesh.position.set(0, -0.022, -0.008);
  leverMesh.rotation.x = 0.28;
  leverPivot.add(leverMesh);

  const nozzleTip = new THREE.Object3D();
  nozzleTip.position.set(0, 0.018, -0.075);
  headGroup.add(nozzleTip);

  const nozzleForward = new THREE.Object3D();
  nozzleForward.position.set(0, 0.018, -0.35);
  headGroup.add(nozzleForward);

  const tmpFwd = new THREE.Vector3();

  return {
    root,
    setTriggerPull(amount: number) {
      leverPivot.rotation.x = Math.max(0, Math.min(1, amount)) * 0.44;
    },
    getNozzleWorldRay(originOut: THREE.Vector3, dirOut: THREE.Vector3) {
      root.updateMatrixWorld(true);
      nozzleTip.getWorldPosition(originOut);
      nozzleForward.getWorldPosition(tmpFwd);
      dirOut.subVectors(tmpFwd, originOut).normalize();
    },
    dispose() {
      bottleGeom.dispose();
      bottleMat.dispose();
      waterGeom.dispose();
      waterMat.dispose();
      headGeom.dispose();
      headMat.dispose();
      barrelGeom.dispose();
      nozzleGeom.dispose();
      nozzleMat.dispose();
      leverGeom.dispose();
      leverMat.dispose();
    },
  };
}

/**
 * Quest 2 표준 손 방향(절대 뒤집히지 않는 명시적 좌/우 대칭 해부학 구조) 세미리얼 프로시저럴 손 모델.
 * - 오른손(side='right'): 엄지가 안쪽(-X), 손등이 바깥/위(+X/+Y), 손가락이 앞(-Z).
 * - 왼손(side='left'): 엄지가 안쪽(+X), 음수 스케일 반전을 쓰지 않아 법선·와인딩 100% 정상.
 */
export function createVrHandVisual(side: VrHandSide): VrHandVisual {
  const s = side === 'right' ? 1 : -1;
  const DEG = Math.PI / 180;

  const baseMount = new THREE.Group();
  baseMount.name = `vr_hand_base_${side}`;
  baseMount.position.set(...QUEST2_BASE_HAND_POS);
  baseMount.rotation.set(
    QUEST2_BASE_HAND_ROT_DEG[0] * DEG,
    QUEST2_BASE_HAND_ROT_DEG[1] * DEG,
    QUEST2_BASE_HAND_ROT_DEG[2] * DEG,
    'XYZ',
  );

  const calibratedNode = new THREE.Group();
  calibratedNode.name = `vr_hand_cal_${side}`;
  baseMount.add(calibratedNode);

  const handGroup = new THREE.Group();
  handGroup.name = `vr_hand_mesh_${side}`;
  calibratedNode.add(handGroup);

  const gloveMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#27323c'),
    roughness: 0.44,
    metalness: 0.08,
    envMapIntensity: 1.25,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#162028'),
    roughness: 0.26,
    metalness: 0.72,
    envMapIntensity: 1.5,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#44b2ff'),
    roughness: 0.22,
    metalness: 0.35,
    emissive: new THREE.Color('#1b7be0'),
    emissiveIntensity: 0.55,
  });

  const disposables: THREE.BufferGeometry[] = [];
  const track = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  // 1. 손바닥(라운드 캡슐/타원형으로 단색 직육면체 탈피)
  const palmGeom = track(new THREE.CapsuleGeometry(0.026, 0.044, 6, 12));
  palmGeom.scale(0.58, 1.0, 1.18);
  palmGeom.rotateX(Math.PI * 0.5);
  const palmMesh = new THREE.Mesh(palmGeom, gloveMat);
  palmMesh.position.set(0, 0.0, -0.016);
  handGroup.add(palmMesh);

  // 2. 건메탈 손목 커프 + 시안 상태 링
  const cuffGeom = track(new THREE.CylinderGeometry(0.024, 0.028, 0.036, 14));
  cuffGeom.rotateX(Math.PI * 0.5);
  const cuffMesh = new THREE.Mesh(cuffGeom, trimMat);
  cuffMesh.position.set(0, -0.002, 0.036);
  handGroup.add(cuffMesh);

  const ringGeom = track(new THREE.TorusGeometry(0.0255, 0.0028, 8, 20));
  const ringMesh = new THREE.Mesh(ringGeom, accentMat);
  ringMesh.position.set(0, -0.002, 0.024);
  handGroup.add(ringMesh);

  // 3. 엄지 (안쪽 -s*X, 위쪽 +Y 방향으로 자연스럽게 배치 -> 뒤집힘 판별 기준)
  const thumbPivot = new THREE.Group();
  thumbPivot.position.set(-s * 0.018, 0.015, -0.016);
  thumbPivot.rotation.set(-0.22, s * 0.42, -s * 0.28);
  handGroup.add(thumbPivot);

  const thumbGeom = track(new THREE.CapsuleGeometry(0.009, 0.036, 5, 10));
  thumbGeom.rotateX(Math.PI * 0.5);
  const thumbMesh = new THREE.Mesh(thumbGeom, gloveMat);
  thumbMesh.position.set(0, 0, -0.024);
  thumbPivot.add(thumbMesh);

  // 4. 검지 (트리거 연동 가동 피벗)
  const indexPivot = new THREE.Group();
  indexPivot.position.set(-s * 0.008, 0.021, -0.052);
  handGroup.add(indexPivot);

  const indexGeom = track(new THREE.CapsuleGeometry(0.0076, 0.048, 5, 10));
  indexGeom.rotateX(Math.PI * 0.5);
  const indexMesh = new THREE.Mesh(indexGeom, gloveMat);
  indexMesh.position.set(0, 0, -0.028);
  indexPivot.add(indexMesh);

  // 핀치 포인터(검지 끝 하이라이트)
  const tipGeom = track(new THREE.SphereGeometry(0.0065, 10, 8));
  const tipMesh = new THREE.Mesh(tipGeom, accentMat);
  tipMesh.position.set(0, 0, -0.056);
  indexPivot.add(tipMesh);

  // 5. 중지·약지·소지 그룹 (그립 연동 가동 피벗)
  const gripFingersPivot = new THREE.Group();
  gripFingersPivot.position.set(s * 0.004, -0.002, -0.052);
  handGroup.add(gripFingersPivot);

  const fingerSpecs: Array<[number, number, number]> = [
    [0.008, 0.052, 0.0074], // 중지
    [-0.009, 0.047, 0.0070], // 약지
    [-0.024, 0.038, 0.0062], // 소지
  ];
  for (const [yOff, len, rad] of fingerSpecs) {
    const fg = track(new THREE.CapsuleGeometry(rad, len, 4, 8));
    fg.rotateX(Math.PI * 0.5);
    const fm = new THREE.Mesh(fg, gloveMat);
    fm.position.set(0, yOff, -len * 0.56);
    gripFingersPivot.add(fm);
  }

  const pinchAnchor = new THREE.Object3D();
  pinchAnchor.position.set(-s * 0.012, 0.014, -0.095);
  handGroup.add(pinchAnchor);

  // 분무기 3D 부착 (분무기 모드일 때만 보임)
  const sprayBottle = createVrSprayBottle();
  sprayBottle.root.position.set(-s * 0.012, 0.004, -0.034);
  calibratedNode.add(sprayBottle.root);

  return {
    side,
    baseMount,
    calibratedNode,
    handGroup,
    sprayBottle,
    setPose(trigger: number, grip: number, sprayActive: boolean, calibrating: boolean) {
      const t = Math.max(0, Math.min(1, trigger));
      const g = Math.max(0, Math.min(1, grip));
      // 검지가 안쪽(-s*X) 손바닥 방향으로 자연스럽게 오므라듦
      indexPivot.rotation.y = s * (0.14 + t * 0.72);
      indexPivot.rotation.x = -0.08 - t * 0.25;
      gripFingersPivot.rotation.y = s * (0.28 + Math.max(g, sprayActive ? 0.65 : 0) * 0.85);
      thumbPivot.rotation.y = s * (0.42 - t * 0.26);

      sprayBottle.root.visible = sprayActive && !calibrating;
      if (sprayActive) {
        sprayBottle.setTriggerPull(t);
      }

      if (calibrating) {
        accentMat.color.set('#ffd166');
        accentMat.emissive.set('#e59819');
      } else if (sprayActive) {
        accentMat.color.set('#55e0ff');
        accentMat.emissive.set('#1496cc');
      } else {
        accentMat.color.set('#44b2ff');
        accentMat.emissive.set('#1b7be0');
      }
    },
    getPinchWorldPosition(out: THREE.Vector3): THREE.Vector3 {
      calibratedNode.updateMatrixWorld(true);
      return pinchAnchor.getWorldPosition(out);
    },
    dispose() {
      sprayBottle.dispose();
      disposables.forEach((g) => g.dispose());
      gloveMat.dispose();
      trimMat.dispose();
      accentMat.dispose();
    },
  };
}

/**
 * 트리거 보정 중 월드 공간에 고정되어 기준 자세를 보여주는 반투명 고스트 손 가이드.
 */
export function createCalibrationGhostHand(side: VrHandSide): {
  root: THREE.Group;
  dispose: () => void;
} {
  const s = side === 'right' ? 1 : -1;
  const root = new THREE.Group();
  root.name = `vr_cal_ghost_${side}`;
  root.visible = false;

  const ghostMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#66e3ff'),
    transparent: true,
    opacity: 0.34,
    wireframe: true,
    depthWrite: false,
  });

  const palm = new THREE.CapsuleGeometry(0.027, 0.044, 5, 10);
  palm.scale(0.58, 1.0, 1.18);
  palm.rotateX(Math.PI * 0.5);
  const palmMesh = new THREE.Mesh(palm, ghostMat);
  palmMesh.position.set(0, 0, -0.016);
  root.add(palmMesh);

  const thumb = new THREE.CapsuleGeometry(0.009, 0.036, 4, 8);
  thumb.rotateX(Math.PI * 0.5);
  const thumbMesh = new THREE.Mesh(thumb, ghostMat);
  thumbMesh.position.set(-s * 0.024, 0.020, -0.034);
  thumbMesh.rotation.set(-0.22, s * 0.42, -s * 0.28);
  root.add(thumbMesh);

  const index = new THREE.CapsuleGeometry(0.008, 0.050, 4, 8);
  index.rotateX(Math.PI * 0.5);
  const indexMesh = new THREE.Mesh(index, ghostMat);
  indexMesh.position.set(-s * 0.008, 0.021, -0.080);
  root.add(indexMesh);

  return {
    root,
    dispose() {
      palm.dispose();
      thumb.dispose();
      index.dispose();
      ghostMat.dispose();
    },
  };
}
