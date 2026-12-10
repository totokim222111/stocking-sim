import * as THREE from 'three';
import type { LadderRunSimulator } from './ladder-run';
import {
  type FittedLegSleeveData,
  queryPolarLegCollision,
  updatePolarColliderTransforms,
} from './stocking-fit';
import type { LegSide, PullDeformInfo, SnapImpactEvent, StockingStyleMode } from './types';

interface ConstraintEdge {
  a: number;
  b: number;
  restLen: number;
  compliance: number;
  kind: 0 | 1 | 2 | 3; // 0: weft(가로), 1: warp(세로), 2: shear(대각), 3: bend(굽힘)
  weakness: number;
}

export interface SolverStepParams {
  dt: number;
  substeps: number;
  elasticity: number; // 0.4 ~ 1.5
  denier: number; // 10 ~ 80
  tearMode: boolean;
}

export interface StyleCuffSpec {
  defaultCuffV: number;
  minCuffV: number;
  maxCuffV: number;
  slidable: boolean;
  tearable: boolean;
}

export function getStyleCuffSpec(style: StockingStyleMode): StyleCuffSpec {
  switch (style) {
    case 'overknee':
      return { defaultCuffV: 0.84, minCuffV: 0.36, maxCuffV: 0.89, slidable: true, tearable: true };
    case 'tech_overknee':
      return { defaultCuffV: 0.86, minCuffV: 0.36, maxCuffV: 0.90, slidable: true, tearable: true };
    case 'kneehigh':
      return { defaultCuffV: 0.72, minCuffV: 0.28, maxCuffV: 0.76, slidable: true, tearable: false };
    case 'pantyhose':
    default:
      return { defaultCuffV: 1.0, minCuffV: 1.0, maxCuffV: 1.0, slidable: false, tearable: true };
  }
}

/**
 * 피부 셰이더(Body__stockings)와 스타킹 솔버가 공유하는 압박/경계 눌림 진폭(m).
 */
export function computeSkinCompressionAmps(
  styleMode: StockingStyleMode,
  elasticity: number,
  denier: number,
  scale: number,
): { compAmp: number; bandIndentAmp: number; bandBulgeAmp: number } {
  const elastNorm = Math.max(0, Math.min(1.4, (elasticity - 0.35) / 1.15));
  const denNorm = Math.max(0, Math.min(1, (denier - 10) / 70));
  const isKneehigh = styleMode === 'kneehigh';
  const styleMult = isKneehigh ? 1.32 : 1.0;

  return {
    compAmp: (0.0012 + 0.0016 * elastNorm + 0.0009 * denNorm) * styleMult * scale,
    bandIndentAmp: (0.0020 + 0.0017 * elastNorm) * (isKneehigh ? 1.24 : 1.0) * scale,
    bandBulgeAmp: (0.0016 + 0.0014 * elastNorm) * (isKneehigh ? 1.18 : 1.0) * scale,
  };
}

type PinchIntent = 'undecided' | 'tent' | 'cuff_slide';

export interface PinchState {
  active: boolean;
  grabParticle: number;
  grabBaseWorld: THREE.Vector3;
  currentTargetWorld: THREE.Vector3;
  currentPullNorm: number; // 0..1
  maxPullNorm: number;
  speedWorld: number;
  cuffEligible: boolean;
  intent: PinchIntent;
  grabStartCuffV: number;
  cuffSlideSpeed: number;
}

/**
 * 한쪽 다리의 이방성 XPBD 탄성 스타킹 솔버 + 3종 스타일(오버니/팬티/니하이) +
 * 무릎 흘러내림(Slouch) 주름 물리 + 픽셀 정밀 찢김/올나감 연동 엔진.
 */
export class StockingLegSolver {
  readonly side: LegSide;
  readonly data: FittedLegSleeveData;
  readonly ladder: LadderRunSimulator;
  readonly geometry: THREE.BufferGeometry;
  readonly meshBack: THREE.Mesh;
  readonly meshFront: THREE.Mesh;

  readonly particleCount: number;
  readonly renderVertCount: number;
  readonly triCount: number;

  // 물리 파티클 SoA 버퍼
  readonly pos: Float32Array;
  readonly prevPos: Float32Array;
  readonly baseSkinWorld: Float32Array;
  readonly baseSkinNorm: Float32Array;
  readonly restWorld: Float32Array;
  readonly prevRestWorld: Float32Array;
  readonly restNorm: Float32Array;
  readonly bindPos: Float32Array;
  readonly bindNorm: Float32Array;
  readonly skinIndices: Uint16Array;
  readonly skinWeights: Float32Array;
  readonly invMass: Float32Array;
  readonly particleUv: Float32Array;
  readonly particleLegV: Float32Array;
  readonly particleStretch: Float32Array;
  readonly particleFold: Float32Array;
  readonly particleSoftness: Float32Array;
  readonly particleClearanceMod: Float32Array;
  readonly airborneFlags: Uint8Array;
  readonly grabWeights: Float32Array;

  // 렌더 정점 버퍼
  readonly renderPos: Float32Array;
  readonly renderNorm: Float32Array;
  readonly renderUv: Float32Array;
  readonly renderStretch: Float32Array;
  readonly renderFold: Float32Array;
  readonly renderToParticle: Int32Array;
  readonly triRenderIndices: Uint32Array;
  readonly triParticleIndices: Int32Array;

  private edges: ConstraintEdge[] = [];
  private styleMode: StockingStyleMode = 'overknee';
  private cuffV = 0.84;
  private targetCuffV = 0.84;
  private lastElasticity = 1.0;
  private lastDenier = 22;

  private pinch: PinchState = {
    active: false,
    grabParticle: -1,
    grabBaseWorld: new THREE.Vector3(),
    currentTargetWorld: new THREE.Vector3(),
    currentPullNorm: 0,
    maxPullNorm: 0,
    speedWorld: 0,
    cuffEligible: false,
    intent: 'tent',
    grabStartCuffV: 0.84,
    cuffSlideSpeed: 0,
  };
  private grabNormal = new THREE.Vector3();
  private legUpAxis = new THREE.Vector3(0, 1, 0);
  private lastTargetWorld = new THREE.Vector3();
  private tearCooldown = 0;

  // 실제 당김 후 놓았을 때만 피부 타격을 발동해 정지 시 팬텀 움찔을 100% 차단
  private releaseArmedTimer = 0;
  private releasePeakPull = 0;
  private releaseGrabParticle = -1;
  private releaseElapsed = 0;

  // 피부 셰이더 전달용 라이브 당김 상태
  private pullOriginOut = new THREE.Vector3();
  private pullDirOut = new THREE.Vector3();
  private skinDispSampler: ((legV: number) => number) | null = null;

  setSkinDispSampler(fn: ((legV: number) => number) | null): void {
    this.skinDispSampler = fn;
  }

  getActivePullLegV(): number {
    if (!this.pinch.active || this.pinch.intent !== 'tent' || this.pinch.grabParticle < 0) return -1;
    return this.particleLegV[this.pinch.grabParticle] ?? -1;
  }

  getActivePinchSample(): {
    pos: THREE.Vector3;
    normal: THREE.Vector3;
    u: number;
    legV: number;
    speed: number;
  } | null {
    if (!this.pinch.active || this.pinch.intent !== 'tent' || this.pinch.grabParticle < 0) return null;
    const gp = this.pinch.grabParticle;
    const p3 = gp * 3;
    this.pullOriginOut.set(this.pos[p3], this.pos[p3 + 1], this.pos[p3 + 2]);
    this.pullDirOut.set(this.restNorm[p3], this.restNorm[p3 + 1], this.restNorm[p3 + 2]);
    return {
      pos: this.pullOriginOut,
      normal: this.pullDirOut,
      u: this.particleUv[gp * 2],
      legV: this.particleLegV[gp] ?? 0.5,
      speed: this.pinch.speedWorld,
    };
  }

  constructor(
    data: FittedLegSleeveData,
    ladder: LadderRunSimulator,
    backMaterial: THREE.Material,
    frontMaterial: THREE.Material,
    initialStyle: StockingStyleMode = 'overknee',
  ) {
    this.side = data.side;
    this.data = data;
    this.ladder = ladder;
    this.styleMode = initialStyle;
    const spec = getStyleCuffSpec(initialStyle);
    this.cuffV = spec.defaultCuffV;
    this.targetCuffV = spec.defaultCuffV;

    const baseP = data.particleCount;
    const baseR = data.renderVertexCount;
    this.particleCount = baseP;
    this.renderVertCount = baseR;
    this.triCount = data.renderIndices.length / 3;

    this.pos = new Float32Array(baseP * 3);
    this.prevPos = new Float32Array(baseP * 3);
    this.baseSkinWorld = new Float32Array(baseP * 3);
    this.baseSkinNorm = new Float32Array(baseP * 3);
    this.restWorld = new Float32Array(baseP * 3);
    this.prevRestWorld = new Float32Array(baseP * 3);
    this.restNorm = new Float32Array(baseP * 3);
    this.bindPos = new Float32Array(baseP * 3);
    this.bindNorm = new Float32Array(baseP * 3);
    this.skinIndices = new Uint16Array(baseP * 4);
    this.skinWeights = new Float32Array(baseP * 4);
    this.invMass = new Float32Array(baseP);
    this.particleUv = new Float32Array(baseP * 2);
    this.particleLegV = new Float32Array(baseP);
    this.particleStretch = new Float32Array(baseP);
    this.particleFold = new Float32Array(baseP);
    this.particleSoftness = new Float32Array(baseP);
    this.particleClearanceMod = new Float32Array(baseP);
    this.airborneFlags = new Uint8Array(baseP);
    this.grabWeights = new Float32Array(baseP);

    this.renderPos = new Float32Array(baseR * 3);
    this.renderNorm = new Float32Array(baseR * 3);
    this.renderUv = new Float32Array(baseR * 2);
    this.renderStretch = new Float32Array(baseR);
    this.renderFold = new Float32Array(baseR);
    this.renderToParticle = new Int32Array(baseR);
    this.triRenderIndices = new Uint32Array(data.renderIndices.length);
    this.triParticleIndices = new Int32Array(data.renderIndices.length);

    this.geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.renderPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const normAttr = new THREE.BufferAttribute(this.renderNorm, 3);
    normAttr.setUsage(THREE.DynamicDrawUsage);
    const uvAttr = new THREE.BufferAttribute(this.renderUv, 2);
    const stretchAttr = new THREE.BufferAttribute(this.renderStretch, 1);
    stretchAttr.setUsage(THREE.DynamicDrawUsage);
    const foldAttr = new THREE.BufferAttribute(this.renderFold, 1);
    foldAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('position', posAttr);
    this.geometry.setAttribute('normal', normAttr);
    this.geometry.setAttribute('uv', uvAttr);
    this.geometry.setAttribute('aStretch', stretchAttr);
    this.geometry.setAttribute('aFold', foldAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(this.triRenderIndices, 1));

    this.meshBack = new THREE.Mesh(this.geometry, backMaterial);
    this.meshBack.name = `stocking_sleeve_${data.side}_back`;
    this.meshBack.frustumCulled = false;
    this.meshBack.receiveShadow = true;
    this.meshBack.renderOrder = 2;

    this.meshFront = new THREE.Mesh(this.geometry, frontMaterial);
    this.meshFront.name = `stocking_sleeve_${data.side}_front`;
    this.meshFront.frustumCulled = false;
    this.meshFront.receiveShadow = true;
    this.meshFront.renderOrder = 3;

    this.reset();
  }

  private edgeKey(a: number, b: number): string {
    return a < b ? `${a}_${b}` : `${b}_${a}`;
  }

  get currentStyleMode(): StockingStyleMode {
    return this.styleMode;
  }

  get currentCuffV(): number {
    return this.cuffV;
  }

  get slouchRatio(): number {
    const spec = getStyleCuffSpec(this.styleMode);
    if (!spec.slidable || spec.defaultCuffV <= spec.minCuffV) return 0;
    return Math.max(0, Math.min(1, (spec.defaultCuffV - this.cuffV) / (spec.defaultCuffV - spec.minCuffV)));
  }

  get isCuffSliding(): boolean {
    return this.pinch.active && this.pinch.intent === 'cuff_slide';
  }

  get cuffSlideSpeed(): number {
    return this.pinch.cuffSlideSpeed;
  }

  setStyleMode(style: StockingStyleMode, snapImmediate = true): void {
    const changed = this.styleMode !== style;
    this.styleMode = style;
    const spec = getStyleCuffSpec(style);
    if (changed) {
      this.cuffV = spec.defaultCuffV;
      this.targetCuffV = spec.defaultCuffV;
      this.updateInvMassForStyle();
      if (style === 'kneehigh') {
        this.ladder.reset();
        for (const e of this.edges) e.weakness = 0;
      }
      this.computeLiveRestState();
      this.updateConstraintRestLengths();
      if (snapImmediate) {
        this.snapToLiveRest();
      }
    }
  }

  /**
   * 오버니/니하이 윗단 높이(cuffV)를 직접 설정한다(슬라우치 QA·UI 연동).
   */
  setCuffV(v: number, immediate = false): void {
    const spec = getStyleCuffSpec(this.styleMode);
    if (!spec.slidable) return;
    const clamped = Math.max(spec.minCuffV, Math.min(spec.maxCuffV, v));
    this.targetCuffV = clamped;
    if (immediate) {
      this.cuffV = clamped;
      this.computeLiveRestState();
      this.updateConstraintRestLengths();
      this.snapToLiveRest();
    }
  }

  private updateInvMassForStyle(): void {
    const { cols, rows } = this.data;
    const lockTop = this.styleMode === 'pantyhose';
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const p = r * cols + c;
        if (r === 0) this.invMass[p] = 0;
        else if (r === rows - 1) this.invMass[p] = lockTop ? 0 : 1;
        else this.invMass[p] = 1;
      }
    }
  }

  reset(): void {
    this.tearCooldown = 0;
    this.releaseArmedTimer = 0;
    this.releasePeakPull = 0;
    this.releaseGrabParticle = -1;
    this.releaseElapsed = 0;

    const spec = getStyleCuffSpec(this.styleMode);
    this.cuffV = spec.defaultCuffV;
    this.targetCuffV = spec.defaultCuffV;

    this.bindPos.set(this.data.bindPositions, 0);
    this.bindNorm.set(this.data.bindNormals, 0);
    this.skinIndices.set(this.data.skinIndices, 0);
    this.skinWeights.set(this.data.skinWeights, 0);
    this.particleSoftness.set(this.data.particleSoftness, 0);

    this.renderToParticle.set(this.data.renderToParticle, 0);
    this.renderUv.set(this.data.renderUvs, 0);
    this.triRenderIndices.set(this.data.renderIndices, 0);

    for (let i = 0; i < this.triRenderIndices.length; i++) {
      this.triParticleIndices[i] = this.renderToParticle[this.triRenderIndices[i]];
    }

    const { cols, rows } = this.data;
    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      for (let c = 0; c < cols; c++) {
        const p = r * cols + c;
        this.particleUv[p * 2] = c / cols;
        this.particleUv[p * 2 + 1] = v;
        this.particleStretch[p] = 1;
        this.particleFold[p] = 0;
        this.airborneFlags[p] = 0;
        this.grabWeights[p] = 0;
      }
    }
    this.updateInvMassForStyle();

    this.computeLiveRestState();
    this.prevRestWorld.set(this.restWorld, 0);
    this.pos.set(this.restWorld, 0);
    this.prevPos.set(this.restWorld, 0);

    this.buildConstraints();
    const idxAttr = this.geometry.getIndex();
    if (idxAttr) idxAttr.needsUpdate = true;
    this.endPinch(false);
    this.ladder.reset();
    this.syncGeometry();
    const s = this.data.collider.scale;
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.7 * s, 0), 3.5 * s);
  }

  private buildConstraints(): void {
    const { cols, rows } = this.data;
    this.edges = [];
    const seen = new Set<string>();

    const dist = (a: number, b: number) => {
      const dx = this.restWorld[a * 3] - this.restWorld[b * 3];
      const dy = this.restWorld[a * 3 + 1] - this.restWorld[b * 3 + 1];
      const dz = this.restWorld[a * 3 + 2] - this.restWorld[b * 3 + 2];
      return Math.hypot(dx, dy, dz);
    };

    const addEdge = (a: number, b: number, preTension: number, compliance: number, kind: 0 | 1 | 2 | 3) => {
      if (a === b) return;
      const key = this.edgeKey(a, b);
      if (seen.has(key)) return;
      seen.add(key);
      const d = dist(a, b);
      if (d < 1e-6) return;
      this.edges.push({
        a,
        b,
        restLen: d * (1 - preTension),
        compliance,
        kind,
        weakness: 0,
      });
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const p = r * cols + c;
        const pRight = r * cols + ((c + 1) % cols);
        addEdge(p, pRight, 0.032, 0.00002, 0);

        if (r < rows - 1) {
          const pUp = (r + 1) * cols + c;
          const pUpRight = (r + 1) * cols + ((c + 1) % cols);
          addEdge(p, pUp, 0.014, 0.000036, 1);
          addEdge(p, pUpRight, 0.01, 0.000072, 2);
          addEdge(pRight, pUp, 0.01, 0.000072, 2);
        }

        const pRight2 = r * cols + ((c + 2) % cols);
        addEdge(p, pRight2, 0, 0.0012, 3);
        if (r < rows - 2) {
          addEdge(p, (r + 2) * cols + c, 0, 0.0013, 3);
        }
      }
    }
  }

  /**
   * 현재 cuffV/스타일 기준의 라이브 restWorld 둘레·간격에 맞춰 모든 XPBD 엣지 restLen을 정밀 재보정한다.
   * (오버니/니하이가 허벅지보다 가는 구간에 내려왔을 때 과잉 원주로 주름이 찌그러지는 현상 원천 차단)
   */
  private updateConstraintRestLengths(): void {
    const slouch = this.slouchRatio;
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      const a3 = e.a * 3;
      const b3 = e.b * 3;
      const d = Math.hypot(
        this.restWorld[b3] - this.restWorld[a3],
        this.restWorld[b3 + 1] - this.restWorld[a3 + 1],
        this.restWorld[b3 + 2] - this.restWorld[a3 + 2],
      );
      if (d < 1e-6) continue;
      if (e.kind === 0) {
        // 흘러내릴수록 가로 프리텐션을 풀어 자연스럽게 헐렁한 핏 유지
        const pre = 0.032 * (1 - slouch * 0.85);
        e.restLen = d * (1 - pre);
      } else if (e.kind === 1) {
        e.restLen = d * (1 - 0.014 * (1 - slouch));
      } else if (e.kind === 2) {
        e.restLen = d * (1 - 0.01 * (1 - slouch));
      } else {
        e.restLen = d;
      }
    }
  }

  snapToLiveRest(): void {
    this.computeLiveRestState();
    if (this.edges.length > 0) {
      this.updateConstraintRestLengths();
    }
    this.prevRestWorld.set(this.restWorld, 0);
    this.pos.set(this.restWorld, 0);
    this.prevPos.set(this.restWorld, 0);
    this.airborneFlags.fill(0);
    this.releaseArmedTimer = 0;
    this.updateStretchAndNormals();
    this.syncGeometry();
  }

  /**
   * 1) 스켈레톤 LBS로 전체 다리 기준 표면(baseSkinWorld)을 계산하고,
   * 2) 현재 스타일의 윗단 높이(cuffV)·무릎 흘러내림 주름(slouch)·피부 압박 오프셋을 반영한
   *    실시간 목표 레스트 위치(restWorld)를 산출한다.
   */
  computeLiveRestState(): void {
    const skeleton = this.data.skeleton;
    if (!skeleton) return;
    skeleton.update();
    const bm = skeleton.boneMatrices;
    if (!bm) return;

    const { cols, rows } = this.data;
    const count = this.particleCount;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const i4 = i * 4;
      const bx = this.bindPos[i3];
      const by = this.bindPos[i3 + 1];
      const bz = this.bindPos[i3 + 2];
      const bnx = this.bindNorm[i3];
      const bny = this.bindNorm[i3 + 1];
      const bnz = this.bindNorm[i3 + 2];

      let wx = 0;
      let wy = 0;
      let wz = 0;
      let wnx = 0;
      let wny = 0;
      let wnz = 0;

      for (let k = 0; k < 4; k++) {
        const w = this.skinWeights[i4 + k];
        if (w <= 1e-6) continue;
        const off = this.skinIndices[i4 + k] * 16;

        const m0 = bm[off];
        const m1 = bm[off + 1];
        const m2 = bm[off + 2];
        const m4 = bm[off + 4];
        const m5 = bm[off + 5];
        const m6 = bm[off + 6];
        const m8 = bm[off + 8];
        const m9 = bm[off + 9];
        const m10 = bm[off + 10];
        const m12 = bm[off + 12];
        const m13 = bm[off + 13];
        const m14 = bm[off + 14];

        wx += (m0 * bx + m4 * by + m8 * bz + m12) * w;
        wy += (m1 * bx + m5 * by + m9 * bz + m13) * w;
        wz += (m2 * bx + m6 * by + m10 * bz + m14) * w;

        wnx += (m0 * bnx + m4 * bny + m8 * bnz) * w;
        wny += (m1 * bnx + m5 * bny + m9 * bnz) * w;
        wnz += (m2 * bnx + m6 * bny + m10 * bnz) * w;
      }

      this.baseSkinWorld[i3] = wx;
      this.baseSkinWorld[i3 + 1] = wy;
      this.baseSkinWorld[i3 + 2] = wz;

      const nLen = Math.hypot(wnx, wny, wnz) || 1;
      this.baseSkinNorm[i3] = wnx / nLen;
      this.baseSkinNorm[i3 + 1] = wny / nLen;
      this.baseSkinNorm[i3 + 2] = wnz / nLen;
    }

    // 다리 상향 축 갱신 (슬라이드 드래그 방향 판별용)
    const botIdx = Math.floor(rows * 0.25) * cols;
    const topIdx = Math.floor(rows * 0.85) * cols;
    this.legUpAxis
      .set(
        this.baseSkinWorld[topIdx * 3] - this.baseSkinWorld[botIdx * 3],
        this.baseSkinWorld[topIdx * 3 + 1] - this.baseSkinWorld[botIdx * 3 + 1],
        this.baseSkinWorld[topIdx * 3 + 2] - this.baseSkinWorld[botIdx * 3 + 2],
      )
      .normalize();

    const scale = this.data.collider.scale;
    const isBandStyle = this.styleMode !== 'pantyhose';
    const isKneehigh = this.styleMode === 'kneehigh';
    const slouch = this.slouchRatio;
    const { compAmp, bandIndentAmp, bandBulgeAmp } = computeSkinCompressionAmps(
      this.styleMode,
      this.lastElasticity,
      this.lastDenier,
      scale,
    );
    const bandTight = (1 - slouch * 0.55) * (isBandStyle ? 1 : 0);
    // 니하이삭스는 원단 자체가 두꺼워 약간의 외측 두께감을 더해준다
    const fabricThick = isKneehigh ? 0.0014 * scale : 0;

    for (let r = 0; r < rows; r++) {
      const tFab = r / (rows - 1);
      // 흘러내림(slouch) 시 하단은 유지되고 상단~무릎 부근 행들이 비선형으로 밀집
      const bunchedT = slouch > 1e-4 ? Math.pow(tFab, 1 - 0.34 * slouch) : tFab;
      const legV = Math.max(0, Math.min(1, bunchedT * this.cuffV));

      const fRow = legV * (rows - 1);
      const r0 = Math.floor(fRow);
      const r1 = Math.min(rows - 1, r0 + 1);
      const fr = fRow - r0;

      // 무릎 흘러내림 주름 가중치 (상단 35~100% 구간)
      const bunchMask =
        slouch > 1e-4 ? Math.max(0, Math.min(1, (tFab - 0.28) / 0.52)) : 0;
      const bunchSmooth = bunchMask * bunchMask * (3 - 2 * bunchMask);

      // 윗단 밴드 눌림 + 최상단 바로 아래의 부드러운 살 전환(피부 셰이더와 완전 동기화)
      let groove = 0;
      let bulgeSync = 0;
      if (isBandStyle) {
        const dv = legV - this.cuffV;
        groove = Math.exp(-Math.pow((dv + 0.016) / 0.022, 2));
        const bT = Math.max(0, Math.min(1, (dv + 0.006) / 0.03));
        const bSmooth = bT * bT * (3 - 2 * bT);
        bulgeSync = Math.exp(-Math.pow((dv - 0.032) / 0.036, 2)) * bSmooth;
      }
      // 니하이 상단 웰트 커프의 부드러운 입체감(맨 위 3행)
      const cuffWeltRim = isKneehigh && r >= rows - 4 ? Math.sin(((r - (rows - 4)) / 3) * Math.PI * 0.5) * 0.0018 * scale : 0;

      for (let c = 0; c < cols; c++) {
        const p = r * cols + c;
        const p3 = p * 3;
        const a = (r0 * cols + c) * 3;
        const b = (r1 * cols + c) * 3;
        const aP = r0 * cols + c;
        const bP = r1 * cols + c;

        const sx = this.baseSkinWorld[a] * (1 - fr) + this.baseSkinWorld[b] * fr;
        const sy = this.baseSkinWorld[a + 1] * (1 - fr) + this.baseSkinWorld[b + 1] * fr;
        const sz = this.baseSkinWorld[a + 2] * (1 - fr) + this.baseSkinWorld[b + 2] * fr;

        let nx = this.baseSkinNorm[a] * (1 - fr) + this.baseSkinNorm[b] * fr;
        let ny = this.baseSkinNorm[a + 1] * (1 - fr) + this.baseSkinNorm[b + 1] * fr;
        let nz = this.baseSkinNorm[a + 2] * (1 - fr) + this.baseSkinNorm[b + 2] * fr;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;

        const soft = this.data.particleSoftness[aP] * (1 - fr) + this.data.particleSoftness[bP] * fr;
        this.particleSoftness[p] = soft;
        this.particleLegV[p] = legV;

        // 1. 실시간 "단단한 푸딩" 피부 표면(또는 기본 압박)과 1:1 동기화된 내향 오프셋 (+1.4mm 여유)
        const skinCompressionDelta = this.skinDispSampler
          ? this.skinDispSampler(legV) * (0.22 + 0.78 * soft) + 0.0014 * scale
          : -compAmp * soft -
            bandIndentAmp * bandTight * groove * (0.25 + 0.75 * soft) +
            bandBulgeAmp * bandTight * bulgeSync * (0.20 + 0.80 * soft) +
            0.0014 * scale;

        // 2. 무릎 흘러내림 시 헐렁해짐 + 부드럽고 유기적인 원단 아코디언 주름 링 (맨 윗단은 깔끔한 롤 마감)
        let slouchRadial = 0;
        let slouchSagY = 0;
        let foldValley = 0;
        if (bunchSmooth > 1e-4) {
          const u = c / cols;
          // 맨 윗단(r=rows-1)에서 톱니 굴곡을 부드럽게 감쇠해 깔끔한 천 테두리 유지
          const rimSmooth = 1 - Math.max(0, (tFab - 0.92) / 0.08) * 0.65;
          const phase =
            tFab * (isKneehigh ? 28.0 : 24.0) +
            Math.sin(u * Math.PI * 2 + 0.5) * 0.55 +
            Math.cos(u * Math.PI * 4 - 0.4) * 0.22;
          const wave = 0.5 + 0.5 * Math.sin(phase);
          const loosen = (isKneehigh ? 0.0052 : 0.0036) * scale;
          const foldHeight = (isKneehigh ? 0.0062 : 0.0040) * scale * rimSmooth;
          slouchRadial = (loosen + wave * foldHeight) * slouch * bunchSmooth;
          slouchSagY = -(isKneehigh ? 0.0032 : 0.0020) * scale * slouch * bunchSmooth * (0.35 + 0.65 * wave);
          foldValley = Math.max(0, Math.min(1, (1 - wave) * slouch * bunchSmooth * rimSmooth));
        }

        const totalRadialDelta = skinCompressionDelta + fabricThick + cuffWeltRim + slouchRadial;
        this.particleClearanceMod[p] = skinCompressionDelta + fabricThick + cuffWeltRim + (slouchRadial > 0 ? slouchRadial * 0.35 : 0);
        this.particleFold[p] = foldValley;

        this.restWorld[p3] = sx + nx * totalRadialDelta;
        this.restWorld[p3 + 1] = sy + ny * totalRadialDelta + slouchSagY;
        this.restWorld[p3 + 2] = sz + nz * totalRadialDelta;
        this.restNorm[p3] = nx;
        this.restNorm[p3 + 1] = ny;
        this.restNorm[p3 + 2] = nz;
      }
    }
  }

  get isPinching(): boolean {
    return this.pinch.active;
  }

  get currentStrainRatio(): number {
    if (!this.pinch.active || this.pinch.intent === 'cuff_slide') return 0;
    return this.pinch.currentPullNorm;
  }

  get grabSpeed(): number {
    return this.pinch.speedWorld;
  }

  get totalTears(): number {
    return this.ladder.holes.length;
  }

  /**
   * 당기는 동안 허벅지 피부 셰이더에 전달할 실시간 당김 눌림(Indent/Tug) 상태.
   */
  getActivePullDeform(): PullDeformInfo | null {
    if (!this.pinch.active || this.pinch.intent !== 'tent' || this.pinch.grabParticle < 0) {
      return null;
    }
    const gp = this.pinch.grabParticle;
    const bx = this.restWorld[gp * 3];
    const by = this.restWorld[gp * 3 + 1];
    const bz = this.restWorld[gp * 3 + 2];
    this.pullOriginOut.set(bx, by, bz);

    this.pullDirOut.set(
      this.pinch.currentTargetWorld.x - bx,
      this.pinch.currentTargetWorld.y - by,
      this.pinch.currentTargetWorld.z - bz,
    );
    const len = this.pullDirOut.length();
    if (len < 1e-4) return null;
    this.pullDirOut.divideScalar(len);

    return {
      active: true,
      side: this.side,
      originWorld: this.pullOriginOut,
      pullDirWorld: this.pullDirOut,
      strength: Math.min(1, this.pinch.currentPullNorm),
      radius: (this.styleMode === 'kneehigh' ? 0.095 : 0.082) * this.data.collider.scale,
    };
  }

  beginPinch(worldPoint: THREE.Vector3, worldNormal: THREE.Vector3, tearMode: boolean): void {
    const count = this.particleCount;
    let bestIdx = -1;
    let bestDist2 = Infinity;

    for (let i = 0; i < count; i++) {
      if (this.invMass[i] === 0) continue;
      const dx = this.pos[i * 3] - worldPoint.x;
      const dy = this.pos[i * 3 + 1] - worldPoint.y;
      const dz = this.pos[i * 3 + 2] - worldPoint.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return;

    const scale = this.data.collider.scale;
    const radius = (tearMode ? 0.052 : 0.084) * scale;
    const sigma2 = 2 * radius * radius * 0.36;
    this.grabWeights.fill(0);
    this.grabNormal.copy(worldNormal).normalize();

    const gx = this.pos[bestIdx * 3];
    const gy = this.pos[bestIdx * 3 + 1];
    const gz = this.pos[bestIdx * 3 + 2];

    for (let i = 0; i < count; i++) {
      if (this.invMass[i] === 0) continue;
      const ndot =
        this.restNorm[i * 3] * this.grabNormal.x +
        this.restNorm[i * 3 + 1] * this.grabNormal.y +
        this.restNorm[i * 3 + 2] * this.grabNormal.z;
      if (ndot < 0.02) continue;

      const dx = this.pos[i * 3] - gx;
      const dy = this.pos[i * 3 + 1] - gy;
      const dz = this.pos[i * 3 + 2] - gz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= radius * radius) {
        const w = Math.exp(-d2 / sigma2);
        if (w > 0.03) {
          this.grabWeights[i] = w;
        }
      }
    }

    const spec = getStyleCuffSpec(this.styleMode);
    const grabFabricV = this.particleUv[bestIdx * 2 + 1];
    const cuffEligible = spec.slidable && !tearMode && grabFabricV >= 0.78;

    this.pinch.active = true;
    this.pinch.grabParticle = bestIdx;
    this.pinch.grabBaseWorld.set(gx, gy, gz);
    this.pinch.currentTargetWorld.copy(worldPoint);
    this.lastTargetWorld.copy(worldPoint);
    this.pinch.currentPullNorm = 0;
    this.pinch.maxPullNorm = 0;
    this.pinch.speedWorld = 0;
    this.pinch.cuffEligible = cuffEligible;
    this.pinch.intent = cuffEligible ? 'undecided' : 'tent';
    this.pinch.grabStartCuffV = this.cuffV;
    this.pinch.cuffSlideSpeed = 0;
    this.releaseArmedTimer = 0;
  }

  movePinch(targetWorld: THREE.Vector3): void {
    if (!this.pinch.active) return;
    this.pinch.currentTargetWorld.copy(targetWorld);

    if (this.pinch.cuffEligible) {
      const scale = this.data.collider.scale;
      const dx = targetWorld.x - this.pinch.grabBaseWorld.x;
      const dy = targetWorld.y - this.pinch.grabBaseWorld.y;
      const dz = targetWorld.z - this.pinch.grabBaseWorld.z;
      const dist = Math.hypot(dx, dy, dz);
      const axial = dx * this.legUpAxis.x + dy * this.legUpAxis.y + dz * this.legUpAxis.z;
      const radial = dx * this.grabNormal.x + dy * this.grabNormal.y + dz * this.grabNormal.z;

      if (this.pinch.intent === 'undecided' && dist > 0.009 * scale) {
        // 위/아래 축 이동이 바깥쪽 당김보다 크면 윗단 내리기/올리기 슬라이드로 전환
        if (Math.abs(axial) > Math.max(0.007 * scale, radial * 0.85)) {
          this.pinch.intent = 'cuff_slide';
        } else {
          this.pinch.intent = 'tent';
        }
      }

      if (this.pinch.intent === 'cuff_slide') {
        const spec = getStyleCuffSpec(this.styleMode);
        const legLenEst = Math.max(0.35, 0.72 * scale);
        const prevTarget = this.targetCuffV;
        this.targetCuffV = Math.max(
          spec.minCuffV,
          Math.min(spec.maxCuffV, this.pinch.grabStartCuffV + (axial / legLenEst) * 1.15),
        );
        this.pinch.cuffSlideSpeed = Math.abs(this.targetCuffV - prevTarget) * 45;
      }
    }
  }

  endPinch(armRelease = true): void {
    if (
      armRelease &&
      this.pinch.active &&
      this.pinch.intent === 'tent' &&
      this.pinch.maxPullNorm > 0.08 &&
      this.pinch.grabParticle >= 0
    ) {
      this.releaseArmedTimer = 0.85;
      this.releasePeakPull = this.pinch.maxPullNorm;
      this.releaseGrabParticle = this.pinch.grabParticle;
      this.releaseElapsed = 0;
    }

    this.pinch.active = false;
    this.pinch.grabParticle = -1;
    this.pinch.currentPullNorm = 0;
    this.pinch.maxPullNorm = 0;
    this.pinch.speedWorld = 0;
    this.pinch.cuffEligible = false;
    this.pinch.intent = 'tent';
    this.pinch.cuffSlideSpeed = 0;
    this.grabWeights.fill(0);
  }

  step(params: SolverStepParams): {
    impact: SnapImpactEvent | null;
    newTears: number;
    ladderTicks: number;
  } {
    const dt = Math.min(0.033, Math.max(0.001, params.dt));
    const substeps = Math.max(1, params.substeps);
    const subDt = dt / substeps;
    const scale = this.data.collider.scale;

    this.lastElasticity = params.elasticity;
    this.lastDenier = params.denier;
    if (this.tearCooldown > 0) this.tearCooldown = Math.max(0, this.tearCooldown - dt);

    // 윗단 슬라이드 목표치 즉각 추종 & 실시간 엣지 원주 재보정 (안 닿는 피부 즉각 복원 연동)
    const cuffDiff = this.targetCuffV - this.cuffV;
    const cuffMoving = Math.abs(cuffDiff) > 1e-4;
    if (cuffMoving) {
      const rate = this.pinch.active && this.pinch.intent === 'cuff_slide' ? 54 : 32;
      this.cuffV += cuffDiff * Math.min(1, rate * dt);
      if (Math.abs(this.targetCuffV - this.cuffV) < 1e-4) this.cuffV = this.targetCuffV;
    }

    this.prevRestWorld.set(this.restWorld, 0);
    this.computeLiveRestState();
    if (cuffMoving) {
      this.updateConstraintRestLengths();
    }
    updatePolarColliderTransforms(this.data.collider);

    // 뼈/슬라우치 이동(restDelta)을 정점에 동반 이동시켜 애니메이션·슬라이드 시 관통 차단
    for (let i = 0; i < this.particleCount; i++) {
      if (this.invMass[i] === 0) continue;
      const gw = this.pinch.active && this.pinch.intent === 'tent' ? this.grabWeights[i] : 0;
      const carry = this.airborneFlags[i] ? 0.55 * (1 - gw) : 1.0 - gw;
      if (carry <= 0) continue;
      const i3 = i * 3;
      const rdx = (this.restWorld[i3] - this.prevRestWorld[i3]) * carry;
      const rdy = (this.restWorld[i3 + 1] - this.prevRestWorld[i3 + 1]) * carry;
      const rdz = (this.restWorld[i3 + 2] - this.prevRestWorld[i3 + 2]) * carry;
      this.pos[i3] += rdx;
      this.pos[i3 + 1] += rdy;
      this.pos[i3 + 2] += rdz;
      this.prevPos[i3] += rdx;
      this.prevPos[i3 + 1] += rdy;
      this.prevPos[i3 + 2] += rdz;
    }

    const isKneehigh = this.styleMode === 'kneehigh';
    const isTentPull = this.pinch.active && this.pinch.intent === 'tent' && this.pinch.grabParticle >= 0;

    let clampedTargetX = 0;
    let clampedTargetY = 0;
    let clampedTargetZ = 0;
    let grabBaseX = 0;
    let grabBaseY = 0;
    let grabBaseZ = 0;

    if (isTentPull) {
      const gp = this.pinch.grabParticle;
      grabBaseX = this.restWorld[gp * 3];
      grabBaseY = this.restWorld[gp * 3 + 1];
      grabBaseZ = this.restWorld[gp * 3 + 2];

      const dx = this.pinch.currentTargetWorld.x - grabBaseX;
      const dy = this.pinch.currentTargetWorld.y - grabBaseY;
      const dz = this.pinch.currentTargetWorld.z - grabBaseZ;
      const rawDist = Math.hypot(dx, dy, dz);
      const maxPull = ((isKneehigh ? 0.115 : 0.13) + 0.075 * params.elasticity) * scale;
      const softDist = maxPull * Math.tanh(rawDist / maxPull);
      const k = rawDist > 1e-6 ? softDist / rawDist : 0;

      clampedTargetX = grabBaseX + dx * k;
      clampedTargetY = grabBaseY + dy * k;
      clampedTargetZ = grabBaseZ + dz * k;

      this.pinch.currentPullNorm = Math.min(1, softDist / maxPull);
      if (this.pinch.currentPullNorm > this.pinch.maxPullNorm) {
        this.pinch.maxPullNorm = this.pinch.currentPullNorm;
      }
      const moveDelta = this.pinch.currentTargetWorld.distanceTo(this.lastTargetWorld);
      this.pinch.speedWorld = moveDelta / dt;
      this.lastTargetWorld.copy(this.pinch.currentTargetWorld);
    } else if (this.pinch.active) {
      const moveDelta = this.pinch.currentTargetWorld.distanceTo(this.lastTargetWorld);
      this.pinch.speedWorld = moveDelta / dt;
      this.lastTargetWorld.copy(this.pinch.currentTargetWorld);
    }

    const activeRelease = this.releaseArmedTimer > 0;
    if (activeRelease) {
      this.releaseArmedTimer = Math.max(0, this.releaseArmedTimer - dt);
      this.releaseElapsed += dt;
    }

    const isQuietIdle = !this.pinch.active && !activeRelease && !cuffMoving;
    const slouch = this.slouchRatio;
    const stiffnessScale =
      Math.max(0.35, params.elasticity) *
      (0.75 + (params.denier / 80) * 0.55) *
      (isKneehigh ? 1.32 : 1.0) *
      (1 - slouch * 0.25);
    const invDt2 = 1 / (subDt * subDt);
    const damping = isQuietIdle ? 0.80 : activeRelease ? 0.972 : 0.952;
    const baseClearance = this.data.restOffset;

    let bestImpactSpeed = 0;
    let bestImpactParticle = -1;
    let newTears = 0;
    const count = this.particleCount;
    const { rows, cols } = this.data;

    for (let step = 0; step < substeps; step++) {
      // 1. 예측 위치 적분 + 핀치/복원
      for (let i = 0; i < count; i++) {
        const i3 = i * 3;
        if (this.invMass[i] === 0) {
          this.pos[i3] = this.restWorld[i3];
          this.pos[i3 + 1] = this.restWorld[i3 + 1];
          this.pos[i3 + 2] = this.restWorld[i3 + 2];
          this.prevPos[i3] = this.pos[i3];
          this.prevPos[i3 + 1] = this.pos[i3 + 1];
          this.prevPos[i3 + 2] = this.pos[i3 + 2];
          continue;
        }

        const vx = (this.pos[i3] - this.prevPos[i3]) * damping;
        const vy = (this.pos[i3 + 1] - this.prevPos[i3 + 1]) * damping;
        const vz = (this.pos[i3 + 2] - this.prevPos[i3 + 2]) * damping;

        this.prevPos[i3] = this.pos[i3];
        this.prevPos[i3 + 1] = this.pos[i3 + 1];
        this.prevPos[i3 + 2] = this.pos[i3 + 2];

        const grav = isQuietIdle ? 0 : 0.85 * scale * subDt * subDt;
        let nx = this.pos[i3] + vx;
        let ny = this.pos[i3 + 1] + vy - grav;
        let nz = this.pos[i3 + 2] + vz;

        const gw = this.grabWeights[i];
        if (isTentPull && gw > 0) {
          const pullDx = clampedTargetX - grabBaseX;
          const pullDy = clampedTargetY - grabBaseY;
          const pullDz = clampedTargetZ - grabBaseZ;
          const goalX = this.restWorld[i3] + pullDx * gw;
          const goalY = this.restWorld[i3 + 1] + pullDy * gw;
          const goalZ = this.restWorld[i3 + 2] + pullDz * gw;
          const blend = 0.58 * gw;
          nx += (goalX - nx) * blend;
          ny += (goalY - ny) * blend;
          nz += (goalZ - nz) * blend;
        } else {
          // 윗단 실리콘/리브 밴드는 탄력 고정, 흘러내렸을 땐 부드럽게 헐렁해짐
          const isTopBand = i >= (rows - 3) * cols;
          let skinPull = isQuietIdle ? 0.24 : activeRelease ? (isKneehigh ? 0.16 : 0.115) : 0.065;
          if (isTopBand && this.styleMode !== 'pantyhose') {
            skinPull = Math.max(skinPull, (1 - slouch * 0.55) * 0.20);
          }
          nx += (this.restWorld[i3] - nx) * skinPull;
          ny += (this.restWorld[i3 + 1] - ny) * skinPull;
          nz += (this.restWorld[i3 + 2] - nz) * skinPull;
        }

        this.pos[i3] = nx;
        this.pos[i3 + 1] = ny;
        this.pos[i3 + 2] = nz;
      }

      // 2. XPBD 이방성 거리 제약 해소 (정지 안정 시 경량 수렴, 당김/스냅 시 풀 강성)
      const maxCorrection = 0.032 * scale;
      for (let eIdx = 0; eIdx < this.edges.length; eIdx++) {
        const e = this.edges[eIdx];
        const wA = this.invMass[e.a];
        const wB = this.invMass[e.b];
        const wSum = wA + wB;
        if (wSum <= 0) continue;

        const a3 = e.a * 3;
        const b3 = e.b * 3;
        const dx = this.pos[b3] - this.pos[a3];
        const dy = this.pos[b3 + 1] - this.pos[a3 + 1];
        const dz = this.pos[b3 + 2] - this.pos[a3 + 2];
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-7) continue;

        const C = len - e.restLen;
        const alpha = ((e.compliance * (1 + e.weakness * 2.4)) / stiffnessScale) * invDt2;
        let lambda = -C / (wSum + alpha);
        if (lambda > maxCorrection) lambda = maxCorrection;
        else if (lambda < -maxCorrection) lambda = -maxCorrection;

        const corrX = (dx / len) * lambda;
        const corrY = (dy / len) * lambda;
        const corrZ = (dz / len) * lambda;

        if (wA > 0) {
          this.pos[a3] -= corrX * wA;
          this.pos[a3 + 1] -= corrY * wA;
          this.pos[a3 + 2] -= corrZ * wA;
        }
        if (wB > 0) {
          this.pos[b3] += corrX * wB;
          this.pos[b3 + 1] += corrY * wB;
          this.pos[b3 + 2] += corrZ * wB;
        }
      }

      // 3. 극좌표 콜라이더 충돌 (피부 압박 오프셋과 동기화) & 타격 속도 계측
      for (let i = 0; i < count; i++) {
        if (this.invMass[i] === 0) continue;
        const i3 = i * 3;
        const localClearance = baseClearance + this.particleClearanceMod[i];
        const col = queryPolarLegCollision(
          this.data.collider,
          this.pos[i3],
          this.pos[i3 + 1],
          this.pos[i3 + 2],
          localClearance,
        );
        if (!col) continue;

        if (col.penetration > 0) {
          if (activeRelease && this.airborneFlags[i]) {
            const vx = (this.pos[i3] - this.prevPos[i3]) / subDt;
            const vy = (this.pos[i3 + 1] - this.prevPos[i3 + 1]) / subDt;
            const vz = (this.pos[i3 + 2] - this.prevPos[i3 + 2]) / subDt;
            const vInward = -(vx * col.normX + vy * col.normY + vz * col.normZ);
            if (vInward > bestImpactSpeed) {
              bestImpactSpeed = vInward;
              bestImpactParticle = i;
            }
          }

          this.pos[i3] = col.surfX;
          this.pos[i3 + 1] = col.surfY;
          this.pos[i3 + 2] = col.surfZ;
          this.prevPos[i3] = col.surfX + (this.prevPos[i3] - col.surfX) * 0.25;
          this.prevPos[i3 + 1] = col.surfY + (this.prevPos[i3 + 1] - col.surfY) * 0.25;
          this.prevPos[i3 + 2] = col.surfZ + (this.prevPos[i3 + 2] - col.surfZ) * 0.25;
          this.airborneFlags[i] = 0;
        } else if (isTentPull || activeRelease) {
          if (-col.penetration > 0.005 * scale) {
            this.airborneFlags[i] = 1;
          } else {
            this.airborneFlags[i] = 0;
          }
        } else {
          this.airborneFlags[i] = 0;
        }
      }
    }

    // 4. 픽셀 정밀 찢김(아몬드 구멍 + 올나감): 니하이삭스는 당겨도 끊어지지 않음!
    if (isTentPull && getStyleCuffSpec(this.styleMode).tearable) {
      const gp = this.pinch.grabParticle;
      const u = this.particleUv[gp * 2];
      const v = this.particleUv[gp * 2 + 1];
      const denNorm = (params.denier - 10) / 70;
      const tearTrigger = params.tearMode ? 0.34 + denNorm * 0.14 : 0.90 + denNorm * 0.08;

      if (this.pinch.currentPullNorm > tearTrigger && this.tearCooldown <= 0) {
        const pullVec = this.pinch.currentTargetWorld.clone().sub(this.pinch.grabBaseWorld);
        const tilt = Math.atan2(pullVec.x, Math.max(0.05, Math.abs(pullVec.y) + 0.08)) * 0.35;
        const strength = Math.min(1, 0.45 + (1 - denNorm) * 0.4 + this.pinch.currentPullNorm * 0.25);
        const added = this.ladder.spawnOrGrowTear(u, v, strength, tilt);
        newTears += added;
        if (added > 0) {
          for (let eIdx = 0; eIdx < this.edges.length; eIdx++) {
            const e = this.edges[eIdx];
            if (e.kind === 3) continue;
            const mu = (this.particleUv[e.a * 2] + this.particleUv[e.b * 2]) * 0.5;
            const mv = (this.particleUv[e.a * 2 + 1] + this.particleUv[e.b * 2 + 1]) * 0.5;
            e.weakness = this.ladder.getTearWeaknessAt(mu, mv);
          }
        }
        this.tearCooldown = params.tearMode ? 0.065 : 0.18;
      } else if (this.pinch.currentPullNorm > 0.72 && Math.random() < 0.2) {
        this.ladder.addSnagStreak(u, v, this.pinch.currentPullNorm);
      }
    }

    // 5. 수직 올나감 스텝 진행 (니하이삭스는 실행 안 함)
    const ladderTicks = getStyleCuffSpec(this.styleMode).tearable
      ? this.ladder.step(dt, (u, v) => {
          const r = Math.max(0, Math.min(this.data.rows - 1, Math.round(v * (this.data.rows - 1))));
          const c = Math.max(0, Math.min(this.data.cols - 1, Math.round((((u % 1) + 1) % 1) * this.data.cols)));
          return this.particleStretch[r * this.data.cols + c] || 1;
        })
      : 0;

    // 6. 피부 타격 이벤트 발행 (실제 당겼다 놓은 경우에만 1회 정밀 발동!)
    let impact: SnapImpactEvent | null = null;
    if (activeRelease) {
      const minImpactVel = 0.24 * scale;
      let hitIdx = -1;
      let hitIntensity = 0;

      if (bestImpactParticle >= 0 && bestImpactSpeed > minImpactVel) {
        hitIdx = bestImpactParticle;
        const velIntensity = Math.min(1, (bestImpactSpeed - minImpactVel) / (2.1 * scale));
        hitIntensity = Math.min(1, Math.max(velIntensity, this.releasePeakPull * 0.85));
      } else if (this.releaseGrabParticle >= 0 && this.releaseElapsed >= 0.045) {
        // 고속 탄성 복귀로 1프레임 내 안착한 경우에도 강한 당김이면 찰싹 타격 누락 방지
        const gp = this.releaseGrabParticle;
        const distToRest = Math.hypot(
          this.pos[gp * 3] - this.restWorld[gp * 3],
          this.pos[gp * 3 + 1] - this.restWorld[gp * 3 + 1],
          this.pos[gp * 3 + 2] - this.restWorld[gp * 3 + 2],
        );
        if (distToRest < 0.008 * scale && this.releasePeakPull > 0.14) {
          hitIdx = gp;
          hitIntensity = Math.min(1, this.releasePeakPull * 0.92);
        }
      }

      if (hitIdx >= 0 && hitIntensity > 0.08) {
        const p3 = hitIdx * 3;
        const elastBoost = 0.72 + Math.min(0.65, params.elasticity * 0.36);
        impact = {
          side: this.side,
          uv: [this.particleUv[hitIdx * 2], this.particleUv[hitIdx * 2 + 1]],
          worldPos: [this.restWorld[p3], this.restWorld[p3 + 1], this.restWorld[p3 + 2]],
          worldNormal: [this.restNorm[p3], this.restNorm[p3 + 1], this.restNorm[p3 + 2]],
          intensity: Math.min(1, hitIntensity * elastBoost),
          styleMode: this.styleMode,
          slapStrength: isKneehigh ? 1.42 : 1.0,
        };
        this.releaseArmedTimer = 0;
        this.releasePeakPull = 0;
        this.releaseGrabParticle = -1;
      }
    }

    this.updateStretchAndNormals();
    this.syncGeometry();

    return { impact, newTears, ladderTicks };
  }

  private updateStretchAndNormals(): void {
    const count = this.particleCount;
    const stretchSum = new Float32Array(count);
    const stretchDeg = new Uint16Array(count);

    for (let eIdx = 0; eIdx < this.edges.length; eIdx++) {
      const e = this.edges[eIdx];
      if (e.kind === 3) continue;
      const a3 = e.a * 3;
      const b3 = e.b * 3;
      const len = Math.hypot(
        this.pos[b3] - this.pos[a3],
        this.pos[b3 + 1] - this.pos[a3 + 1],
        this.pos[b3 + 2] - this.pos[a3 + 2],
      );
      const ratio = len / Math.max(1e-5, e.restLen);
      stretchSum[e.a] += ratio;
      stretchDeg[e.a]++;
      stretchSum[e.b] += ratio;
      stretchDeg[e.b]++;
    }

    for (let i = 0; i < count; i++) {
      this.particleStretch[i] = stretchDeg[i] > 0 ? Math.max(0.85, stretchSum[i] / stretchDeg[i]) : 1;
    }

    const normAccum = new Float32Array(count * 3);
    for (let t = 0; t < this.triCount; t++) {
      const ia = this.triParticleIndices[t * 3];
      const ib = this.triParticleIndices[t * 3 + 1];
      const ic = this.triParticleIndices[t * 3 + 2];
      const ax = this.pos[ia * 3];
      const ay = this.pos[ia * 3 + 1];
      const az = this.pos[ia * 3 + 2];
      const e1x = this.pos[ib * 3] - ax;
      const e1y = this.pos[ib * 3 + 1] - ay;
      const e1z = this.pos[ib * 3 + 2] - az;
      const e2x = this.pos[ic * 3] - ax;
      const e2y = this.pos[ic * 3 + 1] - ay;
      const e2z = this.pos[ic * 3 + 2] - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;

      for (const p of [ia, ib, ic]) {
        normAccum[p * 3] += nx;
        normAccum[p * 3 + 1] += ny;
        normAccum[p * 3 + 2] += nz;
      }
    }

    for (let rv = 0; rv < this.renderVertCount; rv++) {
      const p = this.renderToParticle[rv];
      const p3 = p * 3;
      const r3 = rv * 3;
      this.renderPos[r3] = this.pos[p3];
      this.renderPos[r3 + 1] = this.pos[p3 + 1];
      this.renderPos[r3 + 2] = this.pos[p3 + 2];

      const nx = normAccum[p3];
      const ny = normAccum[p3 + 1];
      const nz = normAccum[p3 + 2];
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-7) {
        this.renderNorm[r3] = nx / nLen;
        this.renderNorm[r3 + 1] = ny / nLen;
        this.renderNorm[r3 + 2] = nz / nLen;
      } else {
        this.renderNorm[r3] = this.restNorm[p3];
        this.renderNorm[r3 + 1] = this.restNorm[p3 + 1];
        this.renderNorm[r3 + 2] = this.restNorm[p3 + 2];
      }

      this.renderStretch[rv] = this.particleStretch[p];
      this.renderFold[rv] = this.particleFold[p];
    }
  }

  private syncGeometry(): void {
    (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aStretch') as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aFold') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}
