import * as THREE from 'three';
import type { LegSide, StockingStyleMode } from './types';

export const TISSUE_RINGS = 64;
export const TISSUE_MAX_V = 1.16;
export const TISSUE_MAX_DISP_MM = 10.0;

export interface LegTissueInput {
  styleMode: StockingStyleMode;
  cuffV: number;
  slouch: number;
  elasticity: number;
  denier: number;
  /** 당김으로 들뜬 중심 높이 (없으면 -1) */
  pullLegV?: number;
  pullStrength?: number;
}

interface SingleLegTissueState {
  disp: Float32Array; // mm (positive = outward, negative = inward)
  vel: Float32Array; // mm/s
  target: Float32Array; // mm
  grooveVis: Float32Array; // 0..1
  coveredMask: Float32Array; // 0..1
  prevCuffV: number;
  initialized: boolean;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function createLegState(): SingleLegTissueState {
  return {
    disp: new Float32Array(TISSUE_RINGS),
    vel: new Float32Array(TISSUE_RINGS),
    target: new Float32Array(TISSUE_RINGS),
    grooveVis: new Float32Array(TISSUE_RINGS),
    coveredMask: new Float32Array(TISSUE_RINGS),
    prevCuffV: 0.84,
    initialized: false,
  };
}

/**
 * 다리 축을 32개 링으로 분할해 2차 Kelvin-Voigt 탄성 스프링("단단한 푸딩" 질감)으로
 * 실시간 허벅지 연부조직 복원·경계 눌림·타격 파동을 시뮬레이션한다.
 *
 * - 니하이/오버니 윗단을 아래로 내리면 스타킹이 안 닿게 된 피부 링의 목표 변위가
 *   즉시 0mm(원래 볼륨)로 전환되며, 단단한 푸딩처럼 탄력 있게 1.5~2회 살짝 튀어오른 뒤 안착한다.
 * - 찰싹 타격 시 비압축성 연부조직 파동(중앙 눌림 + 인접 부위 미세 팽창)이 허벅지를 따라 전파된다.
 * - 정지 상태에서는 미세 속도 슬립 게이트로 0.000mm 완전 정숙을 유지한다.
 */
export class ThighSoftTissueSolver {
  readonly texture: THREE.DataTexture;
  private readonly data: Uint16Array;
  private readonly left = createLegState();
  private readonly right = createLegState();

  // 단단한 푸딩 물성: 약 7.4Hz의 탄탄한 복원 진동수 + 0.25 감쇠비 (1.5~2회 짧은 탄성 리바운드)
  private readonly omega = 2 * Math.PI * 7.4;
  private readonly zeta = 0.25;
  private readonly axialCoupling = 0.32;

  constructor() {
    // 64 (height rings) x 2 (row 0 = L, row 1 = R) RGBA HalfFloat DataTexture (양자화 띠 0%)
    this.data = new Uint16Array(TISSUE_RINGS * 2 * 4);
    const halfZero = THREE.DataUtils.toHalfFloat(0);
    for (let i = 0; i < TISSUE_RINGS * 2 * 4; i++) {
      this.data[i] = halfZero;
    }
    this.texture = new THREE.DataTexture(
      this.data,
      TISSUE_RINGS,
      2,
      THREE.RGBAFormat,
      THREE.HalfFloatType,
    );
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  private getState(side: LegSide): SingleLegTissueState {
    return side === 'L' ? this.left : this.right;
  }

  private computeTargets(st: SingleLegTissueState, input: LegTissueInput): void {
    const elastNorm = Math.max(0, Math.min(1.4, (input.elasticity - 0.35) / 1.15));
    const denNorm = Math.max(0, Math.min(1, (input.denier - 10) / 70));
    const isKneehigh = input.styleMode === 'kneehigh';
    const isBandStyle = input.styleMode !== 'pantyhose';

    const compMm = (1.2 + 1.6 * elastNorm + 0.9 * denNorm) * (isKneehigh ? 1.32 : 1.0);
    const bandIndentMm = (2.1 + 1.75 * elastNorm) * (isKneehigh ? 1.25 : 1.0);
    const bandBulgeMm = (1.65 + 1.45 * elastNorm) * (isKneehigh ? 1.20 : 1.0);
    // 무릎 쪽으로 흘러내릴수록 고무단 조임이 빠르게 풀리며, 안 닿는 윗부분은 완전히 0mm로 즉각 복원
    const bandTight = isBandStyle ? Math.max(0.08, 1 - input.slouch * 0.72) : 0;

    for (let r = 0; r < TISSUE_RINGS; r++) {
      const v = (r / (TISSUE_RINGS - 1)) * TISSUE_MAX_V;
      let covered = 0;
      let groove = 0;
      let bulge = 0;

      if (isBandStyle) {
        // 스타킹이 닿는 구간(v <= cuffV)과 안 닿는 맨살(v > cuffV)의 부드럽고 즉각적인 전환
        covered = 1 - smoothstep(input.cuffV - 0.018, input.cuffV + 0.012, v);
        const dv = v - input.cuffV;
        groove = Math.exp(-Math.pow((dv + 0.022) / 0.026, 2)) * covered;
        bulge = Math.exp(-Math.pow((dv - 0.030) / 0.036, 2)) * smoothstep(-0.008, 0.022, dv);
      } else {
        covered = 1 - smoothstep(0.98, 1.04, v);
      }

      // 당김으로 스타킹이 피부에서 살짝 떨어질 때는 해당 부위 압박 해제
      let pullRelief = 0;
      if (input.pullLegV !== undefined && input.pullLegV >= 0 && (input.pullStrength ?? 0) > 0.04) {
        const dPullV = v - input.pullLegV;
        pullRelief = Math.exp(-(dPullV * dPullV) / (0.065 * 0.065)) * Math.min(1, input.pullStrength ?? 0) * covered;
      }

      const effCovered = Math.max(0, covered * (1 - pullRelief * 0.65));
      const basePress = -compMm * (1 - input.slouch * 0.50) * effCovered;
      const targetMm = basePress - bandIndentMm * bandTight * groove + bandBulgeMm * bandTight * bulge;

      st.target[r] = targetMm;
      st.grooveVis[r] = groove * bandTight;
      st.coveredMask[r] = covered;
    }
  }

  /**
   * 초기 로드·스타일 전환·리셋 시 진동 없이 즉시 균형 위치로 안착시킨다.
   */
  snapToEquilibrium(leftInput: LegTissueInput, rightInput: LegTissueInput): void {
    for (const [st, inp] of [
      [this.left, leftInput],
      [this.right, rightInput],
    ] as const) {
      this.computeTargets(st, inp);
      st.disp.set(st.target);
      st.vel.fill(0);
      st.prevCuffV = inp.cuffV;
      st.initialized = true;
    }
    this.uploadTexture();
  }

  /**
   * 찰싹 타격 시 비압축성 단단한 푸딩 파동(중앙 내향 눌림 + 위아래 미세 반발 팽창)을 주입한다.
   */
  injectSlapImpulse(side: LegSide, hitLegV: number, intensity: number, isKneehigh: boolean): void {
    const st = this.getState(side);
    const p = Math.max(0.15, Math.min(1.3, intensity));
    const kick = (135 + p * 175) * (isKneehigh ? 1.32 : 1.0);
    for (let r = 0; r < TISSUE_RINGS; r++) {
      const v = (r / (TISSUE_RINGS - 1)) * TISSUE_MAX_V;
      const dv = v - hitLegV;
      const centerHit = Math.exp(-(dv * dv) / (0.088 * 0.088));
      const volumeHalo = Math.exp(-Math.pow((Math.abs(dv) - 0.115) / 0.055, 2));
      st.vel[r] += (-centerHit + 0.34 * volumeHalo) * kick;
    }
  }

  /**
   * "앗 따거!" 움찔 반사 시 허벅지 살의 미세한 관성 푸딩 출렁임을 주입한다.
   */
  injectFlinchImpulse(side: LegSide, magnitude: number): void {
    const st = this.getState(side);
    const m = Math.max(0, Math.min(1.2, magnitude));
    for (let r = 0; r < TISSUE_RINGS; r++) {
      const v = (r / (TISSUE_RINGS - 1)) * TISSUE_MAX_V;
      const thighMask = smoothstep(0.50, 0.68, v) * (1 - smoothstep(0.98, 1.12, v));
      if (thighMask > 1e-3) {
        st.vel[r] += (26 + m * 38) * thighMask;
      }
    }
  }

  private stepSingleLeg(st: SingleLegTissueState, input: LegTissueInput, dt: number): void {
    if (!st.initialized) {
      this.computeTargets(st, input);
      st.disp.set(st.target);
      st.vel.fill(0);
      st.prevCuffV = input.cuffV;
      st.initialized = true;
      return;
    }

    this.computeTargets(st, input);

    // 니하이/오버니 윗단이 아래로 내려가며 스타킹이 떨어져 나간 구간:
    // 눌려 있던 피부가 즉각 튕겨 올라오는 "단단한 푸딩" 복원 킥 부여!
    const drop = st.prevCuffV - input.cuffV;
    if (input.styleMode !== 'pantyhose' && drop > 0.0015) {
      const popKick = Math.min(110, 32 + drop * 620);
      for (let r = 0; r < TISSUE_RINGS; r++) {
        const v = (r / (TISSUE_RINGS - 1)) * TISSUE_MAX_V;
        if (v >= input.cuffV - 0.015 && v <= st.prevCuffV + 0.045) {
          st.vel[r] += popKick;
        }
      }
    }
    st.prevCuffV = input.cuffV;

    // 4-substep 안정 적분 (고주파 7.4Hz 스프링에서도 수치 발산 0)
    const substeps = 4;
    const h = dt / substeps;
    const w2 = this.omega * this.omega;
    const twoZetaW = 2 * this.zeta * this.omega;
    const coupleW2 = this.axialCoupling * w2;

    for (let s = 0; s < substeps; s++) {
      for (let r = 0; r < TISSUE_RINGS; r++) {
        const err = st.target[r] - st.disp[r];
        let acc = w2 * err - twoZetaW * st.vel[r];

        // 인접 링 탄성 결합 -> 허벅지를 따라 부드럽게 번지는 푸딩 파동
        if (r > 0 && r < TISSUE_RINGS - 1) {
          const lap =
            (st.disp[r - 1] - st.target[r - 1]) +
            (st.disp[r + 1] - st.target[r + 1]) -
            2 * (st.disp[r] - st.target[r]);
          acc += coupleW2 * lap;
        }

        st.vel[r] += acc * h;
        // 과도한 속도 클램프 (푸딩 탄성 한계)
        if (st.vel[r] > 260) st.vel[r] = 260;
        else if (st.vel[r] < -260) st.vel[r] = -260;

        st.disp[r] += st.vel[r] * h;
        if (st.disp[r] > TISSUE_MAX_DISP_MM) {
          st.disp[r] = TISSUE_MAX_DISP_MM;
          st.vel[r] *= -0.25;
        } else if (st.disp[r] < -TISSUE_MAX_DISP_MM) {
          st.disp[r] = -TISSUE_MAX_DISP_MM;
          st.vel[r] *= -0.25;
        }
      }
    }

    // 정지 슬립 게이트: 미소 잔여 진동을 깨끗이 0으로 안착
    for (let r = 0; r < TISSUE_RINGS; r++) {
      if (Math.abs(st.target[r] - st.disp[r]) < 0.005 && Math.abs(st.vel[r]) < 0.04) {
        st.disp[r] = st.target[r];
        st.vel[r] = 0;
      }
    }
  }

  step(dt: number, leftInput: LegTissueInput, rightInput: LegTissueInput): void {
    const safeDt = Math.min(0.033, Math.max(0.001, dt));
    this.stepSingleLeg(this.left, leftInput, safeDt);
    this.stepSingleLeg(this.right, rightInput, safeDt);
    this.uploadTexture();
  }

  private uploadTexture(): void {
    const toHalf = THREE.DataUtils.toHalfFloat;
    const writeRow = (st: SingleLegTissueState, row: number) => {
      const base = row * TISSUE_RINGS * 4;
      for (let r = 0; r < TISSUE_RINGS; r++) {
        const idx = base + r * 4;
        // R: 실제 mm 단위 부호 있는 변위(정밀 HalfFloat), G: 경계 눌림 AO, B: 스타킹 접촉 마스크, A: 푸딩 속도
        this.data[idx] = toHalf(st.disp[r]);
        this.data[idx + 1] = toHalf(Math.max(0, Math.min(1, st.grooveVis[r])));
        this.data[idx + 2] = toHalf(Math.max(0, Math.min(1, st.coveredMask[r])));
        this.data[idx + 3] = toHalf(Math.max(0, Math.min(1, Math.abs(st.vel[r]) / 120)));
      }
    };
    writeRow(this.left, 0);
    writeRow(this.right, 1);
    this.texture.needsUpdate = true;
  }

  /**
   * 스타킹 솔버가 실시간 푸딩 피부 표면에 1mm 오차 없이 밀착할 수 있도록 현재 변위(m)를 샘플링한다.
   */
  sampleDispMeters(side: LegSide, legV: number, scale: number): number {
    const st = this.getState(side);
    const f = Math.max(0, Math.min(1, legV / TISSUE_MAX_V)) * (TISSUE_RINGS - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(TISSUE_RINGS - 1, i0 + 1);
    const t = f - i0;
    const dispMm = st.disp[i0] * (1 - t) + st.disp[i1] * t;
    return (dispMm / 1000) * scale;
  }

  getDiagnostics(side: LegSide): { maxAbsDispMm: number; maxAbsVelMmS: number; upperThighDispMm: number } {
    const st = this.getState(side);
    let maxD = 0;
    let maxV = 0;
    for (let r = 0; r < TISSUE_RINGS; r++) {
      maxD = Math.max(maxD, Math.abs(st.disp[r]));
      maxV = Math.max(maxV, Math.abs(st.vel[r]));
    }
    // legV ≈ 0.76 (허벅지 중상부)
    const idx = Math.min(TISSUE_RINGS - 1, Math.round((0.76 / TISSUE_MAX_V) * (TISSUE_RINGS - 1)));
    return {
      maxAbsDispMm: Number(maxD.toFixed(3)),
      maxAbsVelMmS: Number(maxV.toFixed(2)),
      upperThighDispMm: Number(st.disp[idx].toFixed(3)),
    };
  }

  dispose(): void {
    this.texture.dispose();
  }
}
