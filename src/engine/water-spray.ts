import * as THREE from 'three';
import { type PolarLegCollider, queryPolarLegCollision } from './stocking-fit';
import type { CharacterMetrics, LegSide } from './types';

export const WET_MAP_SIZE = 256;
export const WET_MAX_V = 1.16;

interface SlidingRivulet {
  side: LegSide;
  u: number;
  v: number; // 0..WET_MAX_V
  speed: number;
  strength: number;
  wobblePhase: number;
  wobbleAmp: number;
  age: number;
  maxLife: number;
}

interface WaterDroplet {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  age: number;
  maxAge: number;
  canSplatter: boolean;
  originSide: LegSide;
  travelled: number;
}

interface MistPuff {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  size0: number;
  size1: number;
  age: number;
  maxAge: number;
  opacity: number;
}

export interface WetLegSurfaceTarget {
  side: LegSide;
  cuffV: number;
  collider: PolarLegCollider;
}

export interface WaterSprayDiagnostics {
  avgWetL: number;
  avgWetR: number;
  maxWetL: number;
  maxWetR: number;
  activeDroplets: number;
  activeMistPuffs: number;
  activeDrips: number;
  totalSplashesEmitted: number;
  totalSkinSplatters: number;
}

function createSoftMistTexture(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r2 = dx * dx + dy * dy;
      const falloff = r2 >= 1 ? 0 : Math.pow(1 - r2, 3.0);
      const idx = (y * size + x) * 4;
      data[idx] = 232;
      data[idx + 1] = 246;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(falloff * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 공중 비산/분무용 투명 굴절 물방울 셰이더.
 * 중심부는 맑게 비치고, 테두리 프레넬 굴절과 스튜디오 소프트박스 반사점만 또렷하게 빛난다.
 */
function createRefractiveDropletMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uKeyDir: { value: new THREE.Vector3(0.45, 0.72, 0.52).normalize() },
      uFillDir: { value: new THREE.Vector3(-0.62, 0.45, 0.64).normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        #ifdef USE_INSTANCING
          vec4 localPos = instanceMatrix * vec4(position, 1.0);
          mat3 instNormMat = mat3(instanceMatrix);
          vec3 objNormal = normalize(instNormMat * normal);
        #else
          vec4 localPos = vec4(position, 1.0);
          vec3 objNormal = normalize(normal);
        #endif

        vec4 worldPos = modelMatrix * localPos;
        vWorldNormal = normalize(mat3(modelMatrix) * objNormal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uKeyDir;
      uniform vec3 uFillDir;
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(vViewDir);
        float ndv = clamp(dot(N, V), 0.0, 1.0);

        float fresnel = pow(1.0 - ndv, 2.45);
        vec3 H1 = normalize(uKeyDir + V);
        vec3 H2 = normalize(uFillDir + V);
        float specKey = pow(max(0.0, dot(N, H1)), 90.0) * 1.9;
        float specFill = pow(max(0.0, dot(N, H2)), 56.0) * 0.85;
        float caustic = pow(max(0.0, dot(-N, uKeyDir)), 14.0) * (1.0 - ndv) * 0.5;

        vec3 coreTint = vec3(0.18, 0.28, 0.34);
        vec3 rimTint = vec3(0.80, 0.92, 0.99);
        vec3 col = mix(coreTint, rimTint, fresnel);
        col += vec3(0.96, 0.99, 1.0) * (specKey + specFill + caustic);

        float alpha = clamp(0.08 + fresnel * 0.58 + (specKey + specFill) * 0.72 + caustic * 0.32, 0.06, 0.92);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 다리별 연속 부동소수점 WetMap (Float32 내부 시뮬레이션 -> Uint8 GPU 업로드).
 *
 * 채널 의미:
 * - R (fabricWet): 스타킹/양말 천 스며듦(짙고 매끄러운 젖은 색감, 천천히 건조 ~35~45초)
 * - G (skinSheen): 피부 위 매끄러운 수분 광택(굴곡/반점 0%, 광택만 은은히 유지되다 ~14~18초에 걸쳐 서서히 증발)
 * - B (rivuletFlow): 맨살 위를 스르륵 흘러내리는 순간 물줄기 하이라이트(0.7초 내 빠르게 사라짐, 정지 반점 0%)
 * - A (freshFilm): 분무 직후 촉촉한 수막 블룸(~2.2초 내 흘러내리며 피부 광택으로 전환)
 */
class LegWetMap {
  readonly size: number;
  readonly floatData: Float32Array;
  readonly data: Uint8Array;
  readonly texture: THREE.DataTexture;
  dirty = false;
  hasActiveWater = false;

  constructor(size = WET_MAP_SIZE) {
    this.size = size;
    this.floatData = new Float32Array(size * size * 4);
    this.data = new Uint8Array(size * size * 4);
    this.texture = new THREE.DataTexture(this.data, size, size, THREE.RGBAFormat);
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  clear(): void {
    this.floatData.fill(0);
    this.data.fill(0);
    this.hasActiveWater = false;
    this.dirty = true;
    this.flush();
  }

  /**
   * 잡티·도트 노이즈 없이 완전 매끄러운 3차 가우시안 프로파일로 수분·광택·흐름을 기록한다.
   */
  stampSmooth(
    centerU: number,
    centerLegV: number,
    radiusU: number,
    radiusV: number,
    fabricAmount: number,
    skinSheenAmount: number,
    rivuletAmount = 0,
    freshFilmAmount = 0,
    maxFabricLegV = WET_MAX_V,
  ): void {
    const s = this.size;
    const vNorm = centerLegV / WET_MAX_V;
    if (vNorm < -0.05 || vNorm > 1.05) return;

    const rU = Math.max(1.2 / s, radiusU);
    const rV = Math.max(1.2 / s, radiusV / WET_MAX_V);
    const pyMin = Math.max(0, Math.floor((vNorm - rV) * s));
    const pyMax = Math.min(s - 1, Math.ceil((vNorm + rV) * s));
    const spanX = Math.min(Math.floor(s * 0.5), Math.ceil(rU * s));
    const cx = Math.floor((((centerU % 1) + 1) % 1) * s);

    for (let py = pyMin; py <= pyMax; py++) {
      const cellVNorm = (py + 0.5) / s;
      const cellLegV = cellVNorm * WET_MAX_V;
      const dv = cellVNorm - vNorm;
      const ny = dv / rV;
      const ny2 = ny * ny;
      if (ny2 >= 1) continue;

      const allowFabric = fabricAmount > 0 && cellLegV <= maxFabricLegV;

      for (let ox = -spanX; ox <= spanX; ox++) {
        const px = ((cx + ox) % s + s) % s;
        const nx = ox / Math.max(1, rU * s);
        const r2 = nx * nx + ny2;
        if (r2 >= 1) continue;

        const oneMinus = 1 - r2;
        // 부드러운 모세관 경계(거친 경계선·모공 노이즈 0%)
        const falloff = oneMinus * oneMinus * oneMinus;
        const idx = (py * s + px) * 4;

        if (allowFabric) {
          const cur = this.floatData[idx];
          const add = fabricAmount * falloff;
          this.floatData[idx] = Math.min(1, cur + (1 - cur) * add);
        }
        if (skinSheenAmount > 0) {
          const cur = this.floatData[idx + 1];
          const add = skinSheenAmount * falloff;
          this.floatData[idx + 1] = Math.min(1, cur + (1 - cur) * add);
        }
        if (rivuletAmount > 0) {
          // 물줄기는 얇고 부드러운 띠 프로파일 (누적 뭉침 없이 매끈한 광택 선만 유지)
          const rivFall = oneMinus * oneMinus;
          const val = rivuletAmount * rivFall;
          if (val > this.floatData[idx + 2]) {
            this.floatData[idx + 2] = Math.min(1, val);
          }
        }
        if (freshFilmAmount > 0) {
          const cur = this.floatData[idx + 3];
          const add = freshFilmAmount * falloff;
          this.floatData[idx + 3] = Math.min(1, cur + (1 - cur) * add);
        }
      }
    }
    this.hasActiveWater = true;
    this.dirty = true;
  }

  sample(u: number, legV: number): { fabricWet: number; skinWet: number; bead: number; drip: number } {
    const s = this.size;
    const nu = ((u % 1) + 1) % 1;
    const nv = Math.max(0, Math.min(1, legV / WET_MAX_V));
    const px = Math.min(s - 1, Math.floor(nu * s));
    const py = Math.min(s - 1, Math.floor(nv * s));
    const idx = (py * s + px) * 4;
    return {
      fabricWet: this.floatData[idx],
      skinWet: this.floatData[idx + 1],
      bead: this.floatData[idx + 2],
      drip: this.floatData[idx + 3],
    };
  }

  /**
   * 연속 부동소수점 증발·소멸 스텝.
   * - 물줄기(B): ~0.7초 내 스르륵 사라짐 (정지 반점 불가능)
   * - 직후 수막(A): ~2.2초 내 피부 광택으로 자연 전환
   * - 피부 광택(G): ~14~18초 동안 촉촉히 유지되다 천천히 사라짐
   * - 스타킹 젖음(R): ~35~45초에 걸쳐 천천히 건조
   */
  decayStep(dt: number): void {
    if (!this.hasActiveWater || dt <= 0) return;

    const f = this.floatData;
    const len = f.length;

    const fabricLin = 0.014 * dt;
    const fabricMul = Math.exp(-0.022 * dt);

    const sheenLin = 0.024 * dt;
    const sheenMul = Math.exp(-0.072 * dt);

    const rivLin = 0.09 * dt;
    const rivMul = Math.exp(-2.65 * dt);

    const filmLin = 0.055 * dt;
    const filmMul = Math.exp(-1.05 * dt);

    let anyNonZero = false;
    let changed = false;

    for (let i = 0; i < len; i += 4) {
      const r = f[i];
      if (r > 0) {
        const nr = r * fabricMul - fabricLin;
        f[i] = nr > 0.002 ? nr : 0;
        if (f[i] > 0) anyNonZero = true;
        changed = true;
      }

      const g = f[i + 1];
      if (g > 0) {
        const ng = g * sheenMul - sheenLin;
        f[i + 1] = ng > 0.002 ? ng : 0;
        if (f[i + 1] > 0) anyNonZero = true;
        changed = true;
      }

      const b = f[i + 2];
      if (b > 0) {
        const nb = b * rivMul - rivLin;
        f[i + 2] = nb > 0.003 ? nb : 0;
        if (f[i + 2] > 0) anyNonZero = true;
        changed = true;
      }

      const a = f[i + 3];
      if (a > 0) {
        const na = a * filmMul - filmLin;
        f[i + 3] = na > 0.003 ? na : 0;
        if (f[i + 3] > 0) anyNonZero = true;
        changed = true;
      }
    }

    this.hasActiveWater = anyNonZero;
    if (changed) this.dirty = true;
  }

  getStats(): { avgWet: number; maxWet: number } {
    let sum = 0;
    let maxV = 0;
    const n = this.size * this.size;
    const f = this.floatData;
    for (let i = 0; i < f.length; i += 4) {
      const v = Math.max(f[i], f[i + 1]);
      sum += v;
      if (v > maxV) maxV = v;
    }
    return {
      avgWet: Number((sum / n).toFixed(4)),
      maxWet: Number(maxV.toFixed(4)),
    };
  }

  flush(): void {
    if (!this.dirty) return;
    const f = this.floatData;
    const d = this.data;
    for (let i = 0; i < f.length; i++) {
      d[i] = (f[i] * 255 + 0.5) | 0;
    }
    this.texture.needsUpdate = true;
    this.dirty = false;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * 분무기 미스트 분사 + 스타킹 색감 스며듦 + 맨살 위 스르륵 흘러내리다 사라지는 물줄기·피부 광택 +
 * 젖은 스타킹 당김·튕김 시 3D 투명 탄도 물방울 비산 시뮬레이터.
 *
 * Quest 2 VR 72Hz 예산을 지키기 위해 전체 미스트(1 draw call) + 전체 물방울(1 draw call) = 총 2 draw calls로 동작.
 */
export class WaterSpraySystem {
  readonly group = new THREE.Group();
  readonly wetMapL = new LegWetMap(WET_MAP_SIZE);
  readonly wetMapR = new LegWetMap(WET_MAP_SIZE);

  private readonly maxDroplets = 360;
  private readonly maxMist = 220;
  private activeDropletLimit = 360;
  private activeMistLimit = 220;

  private readonly droplets: WaterDroplet[] = [];
  private readonly mistPuffs: MistPuff[] = [];
  private readonly rivulets: SlidingRivulet[] = [];

  private readonly dropletMesh: THREE.InstancedMesh;
  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistTex: THREE.DataTexture;

  private dropletCursor = 0;
  private mistCursor = 0;
  private uploadTick = 0;
  private totalSplashesEmitted = 0;
  private totalSkinSplatters = 0;

  // 핫 루프 GC 0을 위한 사전 할당 스크래치 오브젝트
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpOrthoA = new THREE.Vector3();
  private readonly tmpOrthoB = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    this.group.name = 'water_spray_system';

    for (let i = 0; i < this.maxDroplets; i++) {
      this.droplets.push({
        active: false,
        px: 0,
        py: -10,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        radius: 0.002,
        age: 0,
        maxAge: 0.5,
        canSplatter: true,
        originSide: 'R',
        travelled: 0,
      });
    }
    for (let i = 0; i < this.maxMist; i++) {
      this.mistPuffs.push({
        active: false,
        px: 0,
        py: -10,
        pz: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        size0: 0.015,
        size1: 0.08,
        age: 0,
        maxAge: 0.3,
        opacity: 0.25,
      });
    }

    // 1. 3D 투명 굴절 탄도 물방울 (1 draw call)
    const dropGeom = new THREE.IcosahedronGeometry(1, 1);
    const dropMat = createRefractiveDropletMaterial();
    this.dropletMesh = new THREE.InstancedMesh(dropGeom, dropMat, this.maxDroplets);
    this.dropletMesh.name = 'water_droplets_instanced';
    this.dropletMesh.frustumCulled = false;
    this.dropletMesh.count = 0;
    this.dropletMesh.renderOrder = 6;
    this.group.add(this.dropletMesh);

    // 2. 분무기 초미세 투명 안개 입자 (1 draw call)
    this.mistTex = createSoftMistTexture(64);
    const mistGeom = new THREE.PlaneGeometry(1, 1);
    const mistMat = new THREE.MeshBasicMaterial({
      map: this.mistTex,
      color: new THREE.Color('#daf1ff'),
      transparent: true,
      opacity: 0.058,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mistMesh = new THREE.InstancedMesh(mistGeom, mistMat, this.maxMist);
    this.mistMesh.name = 'water_mist_instanced';
    this.mistMesh.frustumCulled = false;
    this.mistMesh.count = 0;
    this.mistMesh.renderOrder = 7;
    this.group.add(this.mistMesh);
  }

  /**
   * VR 성능 모드 등 플랫폼별 파티클 상한을 동적으로 조절한다.
   */
  setQualityBudget(vrPerformance: boolean): void {
    this.activeDropletLimit = vrPerformance ? 180 : this.maxDroplets;
    this.activeMistLimit = vrPerformance ? 110 : this.maxMist;
  }

  getWetMap(side: LegSide): LegWetMap {
    return side === 'L' ? this.wetMapL : this.wetMapR;
  }

  sampleWetness(side: LegSide, u: number, legV: number): { fabricWet: number; skinWet: number; bead: number; drip: number } {
    return this.getWetMap(side).sample(u, legV);
  }

  clearAll(): void {
    this.wetMapL.clear();
    this.wetMapR.clear();
    this.rivulets.length = 0;
    for (const d of this.droplets) d.active = false;
    for (const m of this.mistPuffs) m.active = false;
    this.dropletMesh.count = 0;
    this.mistMesh.count = 0;
    this.totalSplashesEmitted = 0;
    this.totalSkinSplatters = 0;
  }

  /**
   * 분무기 노즐(originWorld)에서 목표 지점(hitWorld)으로 가압 물안개 콘을 분사한다.
   * - 스타킹 영역: 반점·도트 없이 부드럽고 유기적인 모세관 경계로 천 색감이 깊게 젖음
   * - 맨살 피부 영역: 매끄러운 촉촉한 피부 광택(G) + 순간 수막(A) + 스르륵 흘러내리다 사라지는 얇은 물줄기 생성
   */
  emitSprayBurst(
    originWorld: THREE.Vector3,
    hitWorld: THREE.Vector3,
    side: LegSide,
    legU: number,
    legV: number,
    cuffV: number,
    scale: number,
    strength = 1.0,
  ): void {
    const s = Math.max(0.4, scale);
    const p = Math.max(0.2, Math.min(1.5, strength));
    const map = this.getWetMap(side);

    const onFabric = legV <= cuffV + 0.02;
    const radU = 0.088 + 0.026 * p;
    const radV = 0.105 + 0.032 * p;

    // 1. 주 분무 스며듦 (완전 매끄러운 가우시안, 잡티/점 0%)
    map.stampSmooth(
      legU,
      legV,
      radU,
      radV,
      onFabric ? 0.56 * p : 0.0,
      onFabric ? 0.36 * p : 0.46 * p,
      0.0,
      onFabric ? 0.15 * p : 0.62 * p,
      cuffV + 0.01,
    );

    // 자연스러운 유기적 젖음 실루엣을 위한 부드러운 보조 로브 2개 (정원 도장 느낌 배제)
    for (let i = 0; i < 2; i++) {
      const ang = Math.random() * Math.PI * 2;
      const offU = Math.cos(ang) * radU * (0.28 + Math.random() * 0.24);
      const offV = Math.sin(ang) * radV * (0.28 + Math.random() * 0.24);
      const sv = legV + offV;
      const lobeOnFab = sv <= cuffV + 0.02;
      map.stampSmooth(
        legU + offU,
        sv,
        radU * (0.64 + Math.random() * 0.22),
        radV * (0.64 + Math.random() * 0.22),
        lobeOnFab ? 0.38 * p : 0.0,
        lobeOnFab ? 0.22 * p : 0.30 * p,
        0.0,
        lobeOnFab ? 0.08 * p : 0.34 * p,
        cuffV + 0.01,
      );
    }

    // 2. 맨살 피부(또는 커프 경계 부근)에 분무 시 스르륵 흘러내리다 사라지는 얇은 물줄기 생성
    const nearBareSkin = legV > cuffV - 0.04;
    if (nearBareSkin && this.rivulets.length < 22) {
      const count = p > 0.85 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const startV = Math.min(WET_MAX_V - 0.03, Math.max(cuffV + 0.015, legV + (Math.random() - 0.35) * 0.05));
        this.rivulets.push({
          side,
          u: ((legU + (Math.random() - 0.5) * 0.085) % 1 + 1) % 1,
          v: startV,
          speed: 0.22 + Math.random() * 0.15,
          strength: 0.72 + Math.random() * 0.28,
          wobblePhase: Math.random() * Math.PI * 2,
          wobbleAmp: 0.004 + Math.random() * 0.005,
          age: 0,
          maxLife: 1.15 + Math.random() * 0.95,
        });
      }
    } else if (onFabric && this.rivulets.length < 20) {
      // 스타킹 위에서도 많이 젖으면 미세하게 천 결을 따라 아래로 번지는 부드러운 물번짐 1줄기
      const cur = map.sample(legU, legV);
      if (cur.fabricWet > 0.55) {
        this.rivulets.push({
          side,
          u: ((legU + (Math.random() - 0.5) * 0.06) % 1 + 1) % 1,
          v: Math.max(0.08, legV - 0.01),
          speed: 0.14 + Math.random() * 0.08,
          strength: 0.55,
          wobblePhase: Math.random() * Math.PI * 2,
          wobbleAmp: 0.003,
          age: 0,
          maxLife: 0.95 + Math.random() * 0.55,
        });
      }
    }

    // 3. 노즐 -> 다리 표면 3D 가압 미세 물안개 콘 생성
    this.tmpDir.subVectors(hitWorld, originWorld);
    const travelDist = Math.max(0.12 * s, this.tmpDir.length());
    this.tmpDir.divideScalar(travelDist);
    this.buildOrthoBasis(this.tmpDir, this.tmpOrthoA, this.tmpOrthoB);

    const puffCount = Math.min(10, Math.max(4, Math.round(7 * p * (this.activeMistLimit / this.maxMist))));
    for (let i = 0; i < puffCount; i++) {
      const spread = 0.02 + Math.random() * 0.085;
      const ang = Math.random() * Math.PI * 2;
      const ox = Math.cos(ang) * spread;
      const oy = Math.sin(ang) * spread;
      const spd = (2.5 + Math.random() * 1.4) * s;
      const startFrac = Math.random() * 0.14;
      const life = Math.min(0.22, (travelDist * (0.92 - startFrac)) / Math.max(0.5, spd) + 0.04);

      this.spawnMist(
        originWorld.x + this.tmpDir.x * travelDist * startFrac,
        originWorld.y + this.tmpDir.y * travelDist * startFrac,
        originWorld.z + this.tmpDir.z * travelDist * startFrac,
        (this.tmpDir.x + this.tmpOrthoA.x * ox + this.tmpOrthoB.x * oy) * spd,
        (this.tmpDir.y + this.tmpOrthoA.y * ox + this.tmpOrthoB.y * oy) * spd,
        (this.tmpDir.z + this.tmpOrthoA.z * ox + this.tmpOrthoB.z * oy) * spd,
        (0.007 + Math.random() * 0.005) * s,
        (0.024 + Math.random() * 0.020) * s,
        life,
        0.22 + Math.random() * 0.12,
      );
    }

    // 노즐에서 뻗어 나가는 반짝이는 초미세 분무 비말 스트림 + 미세 바운스 물방울
    const dropCount = Math.min(20, Math.max(8, Math.round(13 * p * (this.activeDropletLimit / this.maxDroplets))));
    for (let i = 0; i < dropCount; i++) {
      const isBounce = i >= dropCount * 0.65;
      if (isBounce) {
        const rx = (Math.random() - 0.5) * 0.85 - this.tmpDir.x * 0.50;
        const ry = 0.22 + Math.random() * 0.60;
        const rz = (Math.random() - 0.5) * 0.85 - this.tmpDir.z * 0.50;
        const spd = (0.32 + Math.random() * 0.60) * s;
        this.spawnDroplet(
          hitWorld.x + (Math.random() - 0.5) * 0.028 * s,
          hitWorld.y + (Math.random() - 0.5) * 0.028 * s,
          hitWorld.z + (Math.random() - 0.5) * 0.028 * s,
          rx * spd,
          ry * spd,
          rz * spd,
          (0.00075 + Math.random() * 0.00065) * s,
          0.22 + Math.random() * 0.18,
          false,
          side,
        );
      } else {
        const spread = 0.018 + Math.random() * 0.088;
        const ang = Math.random() * Math.PI * 2;
        const ox = Math.cos(ang) * spread;
        const oy = Math.sin(ang) * spread;
        const spd = (2.8 + Math.random() * 1.5) * s;
        const life = Math.min(0.26, travelDist / Math.max(0.5, spd));
        this.spawnDroplet(
          originWorld.x,
          originWorld.y,
          originWorld.z,
          (this.tmpDir.x + this.tmpOrthoA.x * ox + this.tmpOrthoB.x * oy) * spd,
          (this.tmpDir.y + this.tmpOrthoA.y * ox + this.tmpOrthoB.y * oy) * spd,
          (this.tmpDir.z + this.tmpOrthoA.z * ox + this.tmpOrthoB.z * oy) * spd,
          (0.0007 + Math.random() * 0.00065) * s,
          life,
          false,
          side,
        );
      }
    }
  }

  /**
   * 젖은 스타킹을 빠르게 당길 때 나일론 섬유에서 미세 물방울이 떨어져 날아간다.
   */
  emitStretchShed(
    worldPos: THREE.Vector3,
    worldNormal: THREE.Vector3,
    side: LegSide,
    wetness: number,
    speedWorld: number,
    scale: number,
  ): void {
    if (wetness < 0.14 || speedWorld < 0.25 * scale) return;
    const count = Math.min(5, Math.max(1, Math.round(wetness * 4)));
    for (let i = 0; i < count; i++) {
      const spd = (0.45 + Math.random() * 0.85) * scale;
      this.spawnDroplet(
        worldPos.x + (Math.random() - 0.5) * 0.025 * scale,
        worldPos.y + (Math.random() - 0.5) * 0.025 * scale,
        worldPos.z + (Math.random() - 0.5) * 0.025 * scale,
        (worldNormal.x + (Math.random() - 0.5) * 0.9) * spd,
        (worldNormal.y + 0.25 + Math.random() * 0.5) * spd,
        (worldNormal.z + (Math.random() - 0.5) * 0.9) * spd,
        (0.0012 + Math.random() * 0.0011) * scale,
        0.34 + Math.random() * 0.24,
        true,
        side,
      );
    }
  }

  /**
   * 젖은 스타킹을 당겼다가 놨을 때("찰싹!"), 타격 충격으로 주변 공간과 허벅지 피부·반대쪽 다리로
   * 사실적인 투명 물방울 스플래시와 물보라를 터뜨린다.
   */
  emitSnapSplash(
    worldPos: THREE.Vector3,
    worldNormal: THREE.Vector3,
    side: LegSide,
    hitU: number,
    hitLegV: number,
    intensity: number,
    wetness: number,
    scale: number,
  ): number {
    if (wetness < 0.06 || intensity < 0.08) return 0;

    const s = Math.max(0.4, scale);
    const power = Math.max(0.2, Math.min(1.3, intensity * (0.45 + wetness * 0.95)));
    const budgetScale = this.activeDropletLimit / this.maxDroplets;
    const count = Math.min(72, Math.max(14, Math.round((22 + power * 42) * budgetScale)));

    this.tmpDir.copy(worldNormal);
    if (this.tmpDir.lengthSq() < 1e-5) this.tmpDir.set(0, 0, 1);
    else this.tmpDir.normalize();
    this.buildOrthoBasis(this.tmpDir, this.tmpOrthoA, this.tmpOrthoB);

    // 1. 타격 지점 주변에 부드러운 수분 번짐 기록 (피부병변 같은 점 스탬프 금지!)
    const hitMap = this.getWetMap(side);
    hitMap.stampSmooth(
      hitU,
      hitLegV,
      0.075,
      0.088,
      0.26 * power,
      0.34 * power,
      0.0,
      0.38 * power,
    );

    // 2. 타격 순간 사방으로 튕겨 나가는 3D 투명 탄도 물방울 (공중 비산 + 반대쪽 다리/윗허벅지 튐)
    const towardOtherX = side === 'R' ? 1 : -1;
    for (let i = 0; i < count; i++) {
      const isOppositeLegSplatter = i < count * 0.22;
      const isUpperThighSplatter = !isOppositeLegSplatter && i < count * 0.36;
      const ang = Math.random() * Math.PI * 2;
      const fanSpread = 0.65 + Math.random() * 1.25;

      let vx: number;
      let vy: number;
      let vz: number;
      if (isOppositeLegSplatter) {
        const spd = (0.72 + Math.random() * 1.05) * power * s;
        vx = towardOtherX * (0.85 + Math.random() * 0.35) * spd;
        vy = (0.20 + Math.random() * 0.55) * spd;
        vz = (-this.tmpDir.z * (0.18 + Math.random() * 0.26) + (Math.random() - 0.5) * 0.28) * spd;
      } else if (isUpperThighSplatter) {
        const spd = (0.45 + Math.random() * 0.72) * power * s;
        vx = (Math.random() - 0.5) * 0.45 * spd;
        vy = (0.75 + Math.random() * 0.65) * spd;
        vz = (-this.tmpDir.z * (0.08 + Math.random() * 0.16) + (Math.random() - 0.5) * 0.18) * spd;
      } else {
        const spd = (0.95 + Math.random() * 2.25) * power * s;
        const ca = Math.cos(ang) * fanSpread;
        const sa = Math.sin(ang) * fanSpread;
        const outBoost = 0.48 + Math.random() * 0.75;
        vx = (this.tmpDir.x * outBoost + this.tmpOrthoA.x * ca + this.tmpOrthoB.x * sa) * spd;
        vy = (this.tmpDir.y * outBoost + this.tmpOrthoA.y * ca + this.tmpOrthoB.y * sa + 0.42) * spd;
        vz = (this.tmpDir.z * outBoost + this.tmpOrthoA.z * ca + this.tmpOrthoB.z * sa) * spd;
      }

      const radius = (0.0008 + Math.random() * 0.0012) * s * (0.85 + power * 0.25);
      this.spawnDroplet(
        worldPos.x + this.tmpDir.x * 0.008 * s + (Math.random() - 0.5) * 0.02 * s,
        worldPos.y + (Math.random() - 0.5) * 0.02 * s,
        worldPos.z + this.tmpDir.z * 0.008 * s + (Math.random() - 0.5) * 0.02 * s,
        vx,
        vy,
        vz,
        radius,
        0.46 + Math.random() * 0.40,
        true,
        side,
      );
    }

    // 3. 타격 순간 퍼지는 미세 물안개 링
    const mistBurst = Math.min(6, Math.round(3 + power * 3));
    for (let i = 0; i < mistBurst; i++) {
      const ang = (i / mistBurst) * Math.PI * 2 + Math.random() * 0.4;
      const spd = (0.5 + Math.random() * 0.72) * power * s;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      this.spawnMist(
        worldPos.x + this.tmpDir.x * 0.01 * s,
        worldPos.y,
        worldPos.z + this.tmpDir.z * 0.01 * s,
        (this.tmpDir.x * 0.65 + this.tmpOrthoA.x * ca + this.tmpOrthoB.x * sa) * spd,
        (this.tmpDir.y * 0.65 + this.tmpOrthoA.y * ca + this.tmpOrthoB.y * sa + 0.18) * spd,
        (this.tmpDir.z * 0.65 + this.tmpOrthoA.z * ca + this.tmpOrthoB.z * sa) * spd,
        0.009 * s,
        (0.032 + power * 0.016) * s,
        0.15 + Math.random() * 0.09,
        0.16 * power,
      );
    }

    this.totalSplashesEmitted += count;
    return count;
  }

  /**
   * 프레임 스텝:
   * 1) 맨살 위를 스르륵 흘러내리다 사라지는 물줄기(SlidingRivulet) 진행 -> 지나간 자리에 매끄러운 피부 광택(G)만 남김
   * 2) 연속 부동소수점 건조(물줄기 < 1초 소멸, 피부 광택 14~18초 서서히 증발, 스타킹 천천히 건조)
   * 3) 3D 투명 탄도 물방울 적분 + 반대쪽 다리/윗허벅지 충돌 시 매끄러운 광택·소형 흘러내림 생성
   */
  step(
    dt: number,
    camera: THREE.Camera,
    metrics: CharacterMetrics | null,
    targets: WetLegSurfaceTarget[],
    floorY = 0,
  ): void {
    const safeDt = Math.min(0.033, Math.max(0.001, dt));

    // 1. 스르륵 흘러내리는 물줄기(SlidingRivulet) 진행
    for (let i = this.rivulets.length - 1; i >= 0; i--) {
      const rv = this.rivulets[i];
      rv.age += safeDt;
      const tLife = rv.age / Math.max(0.1, rv.maxLife);
      if (tLife >= 1 || rv.v <= 0.04) {
        this.rivulets.splice(i, 1);
        continue;
      }

      // 초반 부드럽게 가속 후 끝으로 갈수록 수량이 줄며 스르륵 사라짐
      const lifeFade = Math.sin(Math.min(1, tLife * 5.0) * Math.PI * 0.5) * Math.pow(1 - tLife, 1.35);
      rv.wobblePhase += safeDt * 5.5;
      const curSpeed = rv.speed * (0.75 + 0.55 * Math.min(1, tLife * 2.0));
      rv.v -= curSpeed * safeDt;
      rv.u = ((rv.u + Math.sin(rv.wobblePhase) * rv.wobbleAmp * safeDt) % 1 + 1) % 1;

      const target = targets.find((t) => t.side === rv.side);
      const cuffV = target?.cuffV ?? 0.84;
      const map = this.getWetMap(rv.side);
      const onFabric = rv.v <= cuffV + 0.008;

      if (onFabric) {
        // 맨살에서 흘러내린 물이 스타킹 경계에 닿으면 천에 부드럽게 흡수되며 물줄기 종료
        map.stampSmooth(
          rv.u,
          rv.v,
          0.022,
          0.026,
          0.22 * rv.strength * lifeFade,
          0.16 * rv.strength * lifeFade,
          0.0,
          0.0,
        );
        rv.age += safeDt * 2.2; // 천에 빠르게 스며들며 사라짐
      } else {
        // 맨살 위: 가늘고 투명한 물줄기 하이라이트(B, 0.7초 내 소멸) + 매끄러운 피부 광택 궤적(G)
        map.stampSmooth(
          rv.u,
          rv.v,
          0.011,
          0.018,
          0.0,
          0.24 * rv.strength * lifeFade,
          0.88 * rv.strength * lifeFade,
          0.26 * rv.strength * lifeFade,
        );
      }
    }

    // 2. 연속 부동소수점 증발·소멸
    this.wetMapL.decayStep(safeDt);
    this.wetMapR.decayStep(safeDt);

    // 3. 3D 탄도 물방울 적분 + 다리 표면 충돌
    const gravity = -9.81;
    const drag = Math.exp(-1.15 * safeDt);
    let dropWrite = 0;
    const scale = metrics?.scale ?? 1;
    const ankleY = metrics?.ankleBandY ?? 0.1;
    const topY = metrics?.topBandY ?? 0.86;
    const spanY = Math.max(0.15, topY - ankleY);
    const centerX = metrics?.centerX ?? 0;
    const centerZ = metrics?.centerZ ?? 0;

    for (let i = 0; i < this.activeDropletLimit; i++) {
      const d = this.droplets[i];
      if (!d.active) continue;

      d.age += safeDt;
      if (d.age >= d.maxAge) {
        d.active = false;
        continue;
      }

      d.vy += gravity * safeDt;
      d.vx *= drag;
      d.vy *= drag;
      d.vz *= drag;

      const dx = d.vx * safeDt;
      const dy = d.vy * safeDt;
      const dz = d.vz * safeDt;
      d.px += dx;
      d.py += dy;
      d.pz += dz;
      d.travelled += Math.hypot(dx, dy, dz);

      if (d.py <= floorY + 0.002) {
        d.active = false;
        continue;
      }

      if (d.canSplatter && d.travelled > 0.025 * scale && targets.length > 0) {
        let splattered = false;
        for (const t of targets) {
          const col = queryPolarLegCollision(t.collider, d.px, d.py, d.pz, 0.005 * scale);
          if (col && col.penetration > 0) {
            const legV = (d.py - ankleY) / spanY;
            if (legV >= 0.02 && legV <= WET_MAX_V) {
              const legApproxCx = centerX + (t.side === 'L' ? 0.085 : -0.085) * scale;
              const rx = d.px - legApproxCx;
              const rz = d.pz - centerZ;
              const ang = Math.atan2(rz, rx);
              const u = (((ang + Math.PI * 0.5) / (Math.PI * 2)) % 1 + 1) % 1;
              const onFab = legV <= t.cuffV + 0.015;
              const map = this.getWetMap(t.side);
              if (onFab) {
                // 스타킹 위에 튄 물방울: 부드러운 소형 천 젖음 색 얼룩
                map.stampSmooth(u, legV, 0.024, 0.028, 0.42, 0.22, 0.0, 0.12);
              } else {
                // 맨살 피부에 튄 물방울: 정지 반점 금지! 매끄러운 광택 + 짧게 스르륵 흐르는 소형 물줄기
                map.stampSmooth(u, legV, 0.026, 0.032, 0.0, 0.36, 0.0, 0.45);
                if (this.rivulets.length < 24) {
                  this.rivulets.push({
                    side: t.side,
                    u,
                    v: legV,
                    speed: 0.24 + Math.random() * 0.12,
                    strength: 0.68,
                    wobblePhase: Math.random() * Math.PI * 2,
                    wobbleAmp: 0.004,
                    age: 0,
                    maxLife: 0.75 + Math.random() * 0.45,
                  });
                }
              }
              this.totalSkinSplatters++;
            }
            d.active = false;
            splattered = true;
            break;
          }
        }
        if (splattered) continue;
      }

      const speed = Math.hypot(d.vx, d.vy, d.vz);
      const lifeFade = 1 - Math.pow(d.age / d.maxAge, 2.2);
      const r = Math.max(0.00045, d.radius * (0.55 + 0.45 * lifeFade));
      const stretch = Math.min(2.9, 1.1 + speed * 0.62);

      this.tmpPos.set(d.px, d.py, d.pz);
      if (speed > 0.02) {
        this.tmpDir.set(d.vx / speed, d.vy / speed, d.vz / speed);
        this.tmpQuat.setFromUnitVectors(this.tmpUp, this.tmpDir);
      } else {
        this.tmpQuat.identity();
      }
      this.tmpScale.set(r, r * stretch, r);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.dropletMesh.setMatrixAt(dropWrite, this.tmpMat);
      dropWrite++;
    }
    this.dropletMesh.count = dropWrite;
    if (dropWrite > 0) this.dropletMesh.instanceMatrix.needsUpdate = true;

    // 4. 분무기 미세 안개 입자 빌보드 갱신
    let mistWrite = 0;
    const camQuat = camera.quaternion;
    const mistDrag = Math.exp(-3.6 * safeDt);
    for (let i = 0; i < this.activeMistLimit; i++) {
      const m = this.mistPuffs[i];
      if (!m.active) continue;

      m.age += safeDt;
      if (m.age >= m.maxAge) {
        m.active = false;
        continue;
      }

      m.vx *= mistDrag;
      m.vy = m.vy * mistDrag - 0.30 * safeDt;
      m.vz *= mistDrag;
      m.px += m.vx * safeDt;
      m.py += m.vy * safeDt;
      m.pz += m.vz * safeDt;

      const t = m.age / m.maxAge;
      const sz = m.size0 + (m.size1 - m.size0) * Math.pow(t, 0.72);
      const fade = Math.sin(Math.min(1, t) * Math.PI);
      const visScale = sz * Math.max(0.15, fade);

      this.tmpPos.set(m.px, m.py, m.pz);
      this.tmpScale.set(visScale, visScale, 1);
      this.tmpMat.compose(this.tmpPos, camQuat, this.tmpScale);
      this.mistMesh.setMatrixAt(mistWrite, this.tmpMat);
      this.tmpColor.setRGB(0.86 + 0.12 * fade, 0.95 + 0.04 * fade, 1.0);
      this.mistMesh.setColorAt(mistWrite, this.tmpColor);
      mistWrite++;
    }
    this.mistMesh.count = mistWrite;
    if (mistWrite > 0) {
      this.mistMesh.instanceMatrix.needsUpdate = true;
      if (this.mistMesh.instanceColor) this.mistMesh.instanceColor.needsUpdate = true;
    }

    // VR 72Hz 성능과 매끈한 흐름을 모두 지키기 위해 활성 시 매 2프레임(~30~36Hz) GPU 업로드 (신규 분무 직후 즉시 반영)
    this.uploadTick = (this.uploadTick + 1) & 1;
    if (this.uploadTick === 0 || this.rivulets.length > 0) {
      this.wetMapL.flush();
      this.wetMapR.flush();
    }
  }

  getDiagnostics(): WaterSprayDiagnostics {
    const sL = this.wetMapL.getStats();
    const sR = this.wetMapR.getStats();
    return {
      avgWetL: sL.avgWet,
      avgWetR: sR.avgWet,
      maxWetL: sL.maxWet,
      maxWetR: sR.maxWet,
      activeDroplets: this.dropletMesh.count,
      activeMistPuffs: this.mistMesh.count,
      activeDrips: this.rivulets.length,
      totalSplashesEmitted: this.totalSplashesEmitted,
      totalSkinSplatters: this.totalSkinSplatters,
    };
  }

  private buildOrthoBasis(dir: THREE.Vector3, outA: THREE.Vector3, outB: THREE.Vector3): void {
    if (Math.abs(dir.y) < 0.9) outA.set(0, 1, 0);
    else outA.set(1, 0, 0);
    outA.cross(dir).normalize();
    outB.crossVectors(dir, outA).normalize();
  }

  private spawnDroplet(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    radius: number,
    maxAge: number,
    canSplatter: boolean,
    originSide: LegSide,
  ): void {
    const limit = this.activeDropletLimit;
    const d = this.droplets[this.dropletCursor % limit];
    this.dropletCursor = (this.dropletCursor + 1) % limit;
    d.active = true;
    d.px = px;
    d.py = py;
    d.pz = pz;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.radius = radius;
    d.age = 0;
    d.maxAge = maxAge;
    d.canSplatter = canSplatter;
    d.originSide = originSide;
    d.travelled = 0;
  }

  private spawnMist(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    size0: number,
    size1: number,
    maxAge: number,
    opacity: number,
  ): void {
    const limit = this.activeMistLimit;
    const m = this.mistPuffs[this.mistCursor % limit];
    this.mistCursor = (this.mistCursor + 1) % limit;
    m.active = true;
    m.px = px;
    m.py = py;
    m.pz = pz;
    m.vx = vx;
    m.vy = vy;
    m.vz = vz;
    m.size0 = size0;
    m.size1 = size1;
    m.age = 0;
    m.maxAge = maxAge;
    m.opacity = opacity;
  }

  dispose(): void {
    this.wetMapL.dispose();
    this.wetMapR.dispose();
    this.mistTex.dispose();
    this.dropletMesh.geometry.dispose();
    (this.dropletMesh.material as THREE.Material).dispose();
    this.mistMesh.geometry.dispose();
    (this.mistMesh.material as THREE.Material).dispose();
  }
}
