import * as THREE from 'three';
import { type PolarLegCollider, queryPolarLegCollision } from './stocking-fit';
import type { CharacterMetrics, LegSide } from './types';

export const WET_MAP_SIZE = 384;
export const WET_MAX_V = 1.16;

interface GravityDrip {
  side: LegSide;
  u: number;
  v: number; // 0..WET_MAX_V
  speed: number;
  strength: number;
  wobblePhase: number;
  life: number;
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
      const falloff = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.75);
      const idx = (y * size + x) * 4;
      data[idx] = 228;
      data[idx + 1] = 244;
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
 * 투명 굴절 물방울 전용 커스텀 프레넬 + 스튜디오 핀포인트 스페큘러 셰이더.
 * 중심부는 맑게 비치고(alpha ~0.10), 가장자리 굴절 림과 스튜디오 소프트박스 반사점만 또렷하게 반짝인다.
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

        // 프레넬 유리질 테두리(중심은 맑게 투명, 테두리는 빛을 굴절해 선명하게 빛남)
        float fresnel = pow(1.0 - ndv, 2.35);

        // 스튜디오 키/필 소프트박스 반사 핀포인트
        vec3 H1 = normalize(uKeyDir + V);
        vec3 H2 = normalize(uFillDir + V);
        float specKey = pow(max(0.0, dot(N, H1)), 84.0) * 1.85;
        float specFill = pow(max(0.0, dot(N, H2)), 52.0) * 0.85;
        // 굴절에 의해 물방울 반대편 하단에 맺히는 미세 집광(caustic glint)
        float caustic = pow(max(0.0, dot(-N, uKeyDir)), 14.0) * (1.0 - ndv) * 0.55;

        // 중심부 어두운 굴절 코어 + 가장자리 맑은 은빛 물 테두리 + 순백 스페큘러
        vec3 coreTint = vec3(0.14, 0.24, 0.30);
        vec3 rimTint = vec3(0.76, 0.90, 0.98);
        vec3 col = mix(coreTint, rimTint, fresnel);
        col += vec3(0.95, 0.98, 1.0) * (specKey + specFill + caustic);

        float alpha = clamp(0.10 + fresnel * 0.62 + (specKey + specFill) * 0.72 + caustic * 0.35, 0.08, 0.94);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

class LegWetMap {
  readonly size: number;
  readonly data: Uint8Array;
  readonly texture: THREE.DataTexture;
  dirty = false;

  constructor(size = WET_MAP_SIZE) {
    this.size = size;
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
    this.data.fill(0);
    this.dirty = true;
    this.flush();
  }

  /**
   * (u: 0..1 둘레, legV: 0..WET_MAX_V)에 분무 또는 물튐 얼룩과 물방울 비드를 기록한다.
   * R=스타킹 젖음, G=피부 젖음, B=표면 물방울 비드, A=중력 흘러내림 줄기.
   */
  stampSpray(
    centerU: number,
    centerLegV: number,
    radiusU: number,
    radiusV: number,
    fabricAmount: number,
    skinAmount: number,
    beadAmount: number,
    dripAmount = 0,
  ): void {
    const s = this.size;
    const vNorm = centerLegV / WET_MAX_V;
    if (vNorm < -0.05 || vNorm > 1.05) return;

    const rU = Math.max(1 / s, radiusU);
    const rV = Math.max(1 / s, radiusV / WET_MAX_V);
    const pyMin = Math.max(0, Math.floor((vNorm - rV) * s));
    const pyMax = Math.min(s - 1, Math.ceil((vNorm + rV) * s));
    const spanX = Math.min(Math.floor(s * 0.5), Math.ceil(rU * s));
    const cx = Math.floor((((centerU % 1) + 1) % 1) * s);

    for (let py = pyMin; py <= pyMax; py++) {
      const dv = (py + 0.5) / s - vNorm;
      const ny = dv / rV;
      const ny2 = ny * ny;
      if (ny2 >= 1) continue;

      for (let ox = -spanX; ox <= spanX; ox++) {
        const px = ((cx + ox) % s + s) % s;
        const nx = ox / Math.max(1, rU * s);
        const r2 = nx * nx + ny2;
        if (r2 >= 1) continue;

        // 미세한 분무 입자 질감 (완전 균일 원판 대신 자연스러운 수적 분산)
        const falloff = (1 - r2) * (1 - r2);
        const grain = 0.72 + 0.52 * (((px * 73 + py * 137) & 31) / 31);
        const idx = (py * s + px) * 4;

        if (fabricAmount > 0) {
          const addR = Math.round(fabricAmount * falloff * grain * 255);
          this.data[idx] = Math.min(255, this.data[idx] + addR);
        }
        if (skinAmount > 0) {
          const addG = Math.round(skinAmount * falloff * grain * 255);
          this.data[idx + 1] = Math.min(255, this.data[idx + 1] + addG);
        }
        if (beadAmount > 0) {
          // 비드는 중심이 또렷한 구슬 프로파일
          const beadFall = Math.pow(1 - r2, 2.2);
          const addB = Math.round(beadAmount * beadFall * 255);
          this.data[idx + 2] = Math.min(255, Math.max(this.data[idx + 2], addB));
        }
        if (dripAmount > 0) {
          const addA = Math.round(dripAmount * falloff * 255);
          this.data[idx + 3] = Math.min(255, Math.max(this.data[idx + 3], addA));
        }
      }
    }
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
      fabricWet: this.data[idx] / 255,
      skinWet: this.data[idx + 1] / 255,
      bead: this.data[idx + 2] / 255,
      drip: this.data[idx + 3] / 255,
    };
  }

  evaporateStep(amountByte: number): void {
    if (amountByte <= 0) return;
    let changed = false;
    for (let i = 0; i < this.data.length; i += 4) {
      if (this.data[i] > 0) {
        this.data[i] = Math.max(0, this.data[i] - amountByte);
        changed = true;
      }
      if (this.data[i + 1] > 0) {
        this.data[i + 1] = Math.max(0, this.data[i + 1] - amountByte);
        changed = true;
      }
      if (this.data[i + 2] > 0) {
        this.data[i + 2] = Math.max(0, this.data[i + 2] - amountByte * 2);
        changed = true;
      }
      if (this.data[i + 3] > 0) {
        this.data[i + 3] = Math.max(0, this.data[i + 3] - amountByte);
        changed = true;
      }
    }
    if (changed) this.dirty = true;
  }

  getStats(): { avgWet: number; maxWet: number } {
    let sum = 0;
    let maxB = 0;
    const n = this.size * this.size;
    for (let i = 0; i < this.data.length; i += 4) {
      const v = Math.max(this.data[i], this.data[i + 1]);
      sum += v;
      if (v > maxB) maxB = v;
    }
    return {
      avgWet: Number((sum / (n * 255)).toFixed(4)),
      maxWet: Number((maxB / 255).toFixed(4)),
    };
  }

  flush(): void {
    if (!this.dirty) return;
    this.texture.needsUpdate = true;
    this.dirty = false;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * 분무기 미스트 분사 + 다리/스타킹 실시간 젖음(WetMap) + 중력 물방울 흘러내림 +
 * 젖은 스타킹 당김·튕김 시 3D 탄도 물방울 비산 & 피부/반대쪽 다리 튐 시뮬레이터.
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
  private readonly drips: GravityDrip[] = [];

  private readonly dropletMesh: THREE.InstancedMesh;
  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistTex: THREE.DataTexture;

  private dropletCursor = 0;
  private mistCursor = 0;
  private evapAccum = 0;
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
        size1: 0.09,
        age: 0,
        maxAge: 0.35,
        opacity: 0.3,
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

    // 2. 분무기 초미세 투명 안개 입자 (1 draw call, 연기 느낌 배제)
    this.mistTex = createSoftMistTexture(64);
    const mistGeom = new THREE.PlaneGeometry(1, 1);
    const mistMat = new THREE.MeshBasicMaterial({
      map: this.mistTex,
      color: new THREE.Color('#d4eefc'),
      transparent: true,
      opacity: 0.068,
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
    this.drips.length = 0;
    for (const d of this.droplets) d.active = false;
    for (const m of this.mistPuffs) m.active = false;
    this.dropletMesh.count = 0;
    this.mistMesh.count = 0;
    this.totalSplashesEmitted = 0;
    this.totalSkinSplatters = 0;
  }

  /**
   * 분무기 노즐(originWorld)에서 목표 지점(hitWorld)으로 가압 물안개 콘을 분사하고
   * 맞은 다리(스타킹 및 피부)를 사실적으로 적신다.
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

    // 1. 스타킹 영역(legV <= cuffV)은 스타킹과 피부에 동시에 스며들고, 맨허벅지(legV > cuffV)는 피부에 직접 젖음
    const onFabric = legV <= cuffV + 0.02;
    const radU = (0.092 + 0.03 * p);
    const radV = (0.105 + 0.035 * p);
    map.stampSpray(
      legU,
      legV,
      radU,
      radV,
      onFabric ? 0.38 * p : 0.04 * p,
      onFabric ? 0.30 * p : 0.42 * p,
      0.08 * p,
    );

    // 분무 콘 주변부 초미세 물방울 비드 흩뿌림 (작고 또렷한 진짜 물방울 구슬 크기)
    const microSpecks = 14;
    for (let i = 0; i < microSpecks; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 0.20 + Math.random() * 1.12;
      const su = legU + Math.cos(ang) * radU * dist;
      const sv = legV + Math.sin(ang) * radV * dist;
      const speckOnFab = sv <= cuffV + 0.015;
      map.stampSpray(
        su,
        sv,
        0.0068 + Math.random() * 0.0062,
        0.0075 + Math.random() * 0.0072,
        speckOnFab ? 0.28 * p : 0,
        0.30 * p,
        0.58 + Math.random() * 0.34,
      );
    }

    // 포화도가 높아지면 얇고 자연스러운 중력 물방울 줄기(Rivulet) 생성
    const cur = map.sample(legU, legV);
    if (Math.max(cur.fabricWet, cur.skinWet) > 0.42 && this.drips.length < 44) {
      const spawnCnt = cur.fabricWet > 0.72 || cur.skinWet > 0.72 ? 2 : 1;
      for (let i = 0; i < spawnCnt; i++) {
        this.drips.push({
          side,
          u: ((legU + (Math.random() - 0.5) * 0.08) % 1 + 1) % 1,
          v: Math.max(0.06, Math.min(WET_MAX_V - 0.02, legV + (Math.random() - 0.5) * 0.04)),
          speed: 0.08 + Math.random() * 0.10,
          strength: 0.65 + Math.random() * 0.35,
          wobblePhase: Math.random() * Math.PI * 2,
          life: 2.0 + Math.random() * 2.2,
        });
      }
    }

    // 2. 노즐 -> 다리 표면 3D 가압 미세 물안개 콘 생성 (얇고 투명한 실제 분무기 스프레이)
    this.tmpDir.subVectors(hitWorld, originWorld);
    const travelDist = Math.max(0.12 * s, this.tmpDir.length());
    this.tmpDir.divideScalar(travelDist);
    this.buildOrthoBasis(this.tmpDir, this.tmpOrthoA, this.tmpOrthoB);

    const puffCount = Math.min(12, Math.max(5, Math.round(8 * p * (this.activeMistLimit / this.maxMist))));
    for (let i = 0; i < puffCount; i++) {
      const spread = 0.025 + Math.random() * 0.095;
      const ang = Math.random() * Math.PI * 2;
      const ox = Math.cos(ang) * spread;
      const oy = Math.sin(ang) * spread;
      const spd = (2.4 + Math.random() * 1.4) * s;
      const startFrac = Math.random() * 0.14;
      const life = Math.min(0.24, (travelDist * (0.92 - startFrac)) / Math.max(0.5, spd) + 0.05);

      this.spawnMist(
        originWorld.x + this.tmpDir.x * travelDist * startFrac,
        originWorld.y + this.tmpDir.y * travelDist * startFrac,
        originWorld.z + this.tmpDir.z * travelDist * startFrac,
        (this.tmpDir.x + this.tmpOrthoA.x * ox + this.tmpOrthoB.x * oy) * spd,
        (this.tmpDir.y + this.tmpOrthoA.y * ox + this.tmpOrthoB.y * oy) * spd,
        (this.tmpDir.z + this.tmpOrthoA.z * ox + this.tmpOrthoB.z * oy) * spd,
        (0.008 + Math.random() * 0.006) * s,
        (0.028 + Math.random() * 0.022) * s,
        life,
        0.24 + Math.random() * 0.14,
      );
    }

    // 노즐에서 뻗어 나가는 반짝이는 초미세 분무 비말 스트림 + 표면 미세 반사 물방울
    const dropCount = Math.min(22, Math.max(8, Math.round(14 * p * (this.activeDropletLimit / this.maxDroplets))));
    for (let i = 0; i < dropCount; i++) {
      const isBounce = i >= dropCount * 0.62;
      if (isBounce) {
        const rx = (Math.random() - 0.5) * 0.9 - this.tmpDir.x * 0.55;
        const ry = 0.25 + Math.random() * 0.65;
        const rz = (Math.random() - 0.5) * 0.9 - this.tmpDir.z * 0.55;
        const spd = (0.35 + Math.random() * 0.65) * s;
        this.spawnDroplet(
          hitWorld.x + (Math.random() - 0.5) * 0.03 * s,
          hitWorld.y + (Math.random() - 0.5) * 0.03 * s,
          hitWorld.z + (Math.random() - 0.5) * 0.03 * s,
          rx * spd,
          ry * spd,
          rz * spd,
          (0.00085 + Math.random() * 0.00075) * s,
          0.24 + Math.random() * 0.20,
          false,
          side,
        );
      } else {
        const spread = 0.02 + Math.random() * 0.095;
        const ang = Math.random() * Math.PI * 2;
        const ox = Math.cos(ang) * spread;
        const oy = Math.sin(ang) * spread;
        const spd = (2.8 + Math.random() * 1.5) * s;
        const life = Math.min(0.28, travelDist / Math.max(0.5, spd));
        this.spawnDroplet(
          originWorld.x,
          originWorld.y,
          originWorld.z,
          (this.tmpDir.x + this.tmpOrthoA.x * ox + this.tmpOrthoB.x * oy) * spd,
          (this.tmpDir.y + this.tmpOrthoA.y * ox + this.tmpOrthoB.y * oy) * spd,
          (this.tmpDir.z + this.tmpOrthoA.z * ox + this.tmpOrthoB.z * oy) * spd,
          (0.00075 + Math.random() * 0.0007) * s,
          life,
          false,
          side,
        );
      }
    }
  }

  /**
   * 젖은 스타킹을 빠르게 당길 때 나일론 섬유에서 미세 물방울이 살짝 떨어져 날아간다.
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
        (0.0014 + Math.random() * 0.0013) * scale,
        0.35 + Math.random() * 0.25,
        true,
        side,
      );
    }
  }

  /**
   * 젖은 스타킹을 당겼다가 놨을 때("찰싹!"), 타격 충격으로 주변 공간과 허벅지 피부·반대쪽 다리로
   * 사실적인 물방울 스플래시와 물보라를 터뜨린다.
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

    // 1. 타격 지점 주변 피부·스타킹에 즉각 방사형 미세 물방울 스플래터 기록
    const hitMap = this.getWetMap(side);
    const localSpecks = Math.round(9 + power * 9);
    for (let i = 0; i < localSpecks; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 0.02 + Math.random() * 0.10;
      const su = hitU + Math.cos(ang) * dist;
      const sv = hitLegV + Math.sin(ang) * dist * 1.1;
      hitMap.stampSpray(
        su,
        sv,
        0.0045 + Math.random() * 0.0055,
        0.0050 + Math.random() * 0.0065,
        0.16 * power,
        0.34 * power,
        0.72 + Math.random() * 0.28,
      );
    }

    // 2. 타격 순간 사방으로 튕겨 나가는 3D 탄도 물방울 (공중 비산 + 반대쪽 다리/윗허벅지 피부 스플래터)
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
        // 피부를 스치며 반대쪽 허벅지/스타킹으로 튀어 맺히는 접선 스플래터
        const spd = (0.72 + Math.random() * 1.05) * power * s;
        vx = towardOtherX * (0.85 + Math.random() * 0.35) * spd;
        vy = (0.20 + Math.random() * 0.55) * spd;
        vz = (-this.tmpDir.z * (0.18 + Math.random() * 0.26) + (Math.random() - 0.5) * 0.28) * spd;
      } else if (isUpperThighSplatter) {
        // 같은 다리 위쪽 맨살 허벅지로 포물선을 그리며 튀어 떨어지는 물방울
        const spd = (0.45 + Math.random() * 0.72) * power * s;
        vx = ((Math.random() - 0.5) * 0.45) * spd;
        vy = (0.75 + Math.random() * 0.65) * spd;
        vz = (-this.tmpDir.z * (0.08 + Math.random() * 0.16) + (Math.random() - 0.5) * 0.18) * spd;
      } else {
        // 스튜디오 공간으로 시원하게 퍼져 나가는 외향/접선 부채꼴 물보라
        const spd = (0.95 + Math.random() * 2.25) * power * s;
        const ca = Math.cos(ang) * fanSpread;
        const sa = Math.sin(ang) * fanSpread;
        const outBoost = 0.48 + Math.random() * 0.75;
        vx = (this.tmpDir.x * outBoost + this.tmpOrthoA.x * ca + this.tmpOrthoB.x * sa) * spd;
        vy = (this.tmpDir.y * outBoost + this.tmpOrthoA.y * ca + this.tmpOrthoB.y * sa + 0.42) * spd;
        vz = (this.tmpDir.z * outBoost + this.tmpOrthoA.z * ca + this.tmpOrthoB.z * sa) * spd;
      }

      const radius = (0.00085 + Math.random() * 0.00125) * s * (0.85 + power * 0.25);
      this.spawnDroplet(
        worldPos.x + this.tmpDir.x * 0.008 * s + (Math.random() - 0.5) * 0.02 * s,
        worldPos.y + (Math.random() - 0.5) * 0.02 * s,
        worldPos.z + this.tmpDir.z * 0.008 * s + (Math.random() - 0.5) * 0.02 * s,
        vx,
        vy,
        vz,
        radius,
        0.46 + Math.random() * 0.42,
        true,
        side,
      );
    }

    // 3. 타격 순간 퍼지는 미세 물안개 링 (투명하고 가벼운 수증기 느낌)
    const mistBurst = Math.min(7, Math.round(3 + power * 4));
    for (let i = 0; i < mistBurst; i++) {
      const ang = (i / mistBurst) * Math.PI * 2 + Math.random() * 0.4;
      const spd = (0.5 + Math.random() * 0.75) * power * s;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      this.spawnMist(
        worldPos.x + this.tmpDir.x * 0.01 * s,
        worldPos.y,
        worldPos.z + this.tmpDir.z * 0.01 * s,
        (this.tmpDir.x * 0.65 + this.tmpOrthoA.x * ca + this.tmpOrthoB.x * sa) * spd,
        (this.tmpDir.y * 0.65 + this.tmpOrthoA.y * ca + this.tmpOrthoB.y * sa + 0.18) * spd,
        (this.tmpDir.z * 0.65 + this.tmpOrthoA.z * ca + this.tmpOrthoB.z * sa) * spd,
        0.010 * s,
        (0.036 + power * 0.018) * s,
        0.16 + Math.random() * 0.10,
        0.18 * power,
      );
    }

    // 4. 충격으로 흘러내리는 중력 물줄기 2~3개 추가
    if (this.drips.length < 48) {
      for (let i = 0; i < 2; i++) {
        this.drips.push({
          side,
          u: ((hitU + (Math.random() - 0.5) * 0.09) % 1 + 1) % 1,
          v: Math.max(0.08, Math.min(WET_MAX_V - 0.02, hitLegV)),
          speed: 0.11 + Math.random() * 0.12,
          strength: 0.75 + Math.random() * 0.25,
          wobblePhase: Math.random() * Math.PI * 2,
          life: 2.0 + Math.random() * 2.0,
        });
      }
    }

    this.totalSplashesEmitted += count;
    return count;
  }

  /**
   * 프레임 스텝: 중력 물줄기, 3D 탄도 물방울(다리 피부 충돌 스플래터 포함), 미스트 콘 갱신.
   */
  step(
    dt: number,
    camera: THREE.Camera,
    metrics: CharacterMetrics | null,
    targets: WetLegSurfaceTarget[],
    floorY = 0,
  ): void {
    const safeDt = Math.min(0.033, Math.max(0.001, dt));

    // 1. 표면 중력 물방울 흘러내림(Rivulet) 진행
    for (let i = this.drips.length - 1; i >= 0; i--) {
      const dr = this.drips[i];
      dr.life -= safeDt;
      dr.wobblePhase += safeDt * 6.5;
      dr.v -= dr.speed * safeDt;
      dr.u = ((dr.u + Math.sin(dr.wobblePhase) * 0.008 * safeDt) % 1 + 1) % 1;

      const target = targets.find((t) => t.side === dr.side);
      const cuffV = target?.cuffV ?? 0.84;
      const map = this.getWetMap(dr.side);
      const onFabric = dr.v <= cuffV + 0.01;
      // 가늘고 매끄러운 물줄기(A) + 선단 물방울 구슬(B) 기록
      map.stampSpray(
        dr.u,
        dr.v,
        0.0052,
        0.0062,
        onFabric ? 0.14 * dr.strength : 0,
        0.18 * dr.strength,
        0.48 * dr.strength,
        0.58 * dr.strength,
      );

      if (dr.life <= 0 || dr.v <= 0.03) {
        this.drips.splice(i, 1);
      }
    }

    // 아주 천천히 자연 건조 (분무 후 수 분 동안 촉촉함 유지)
    this.evapAccum += safeDt;
    if (this.evapAccum >= 1.2) {
      this.evapAccum = 0;
      this.wetMapL.evaporateStep(1);
      this.wetMapR.evaporateStep(1);
    }

    // 2. 3D 탄도 물방울 적분 + 다리 피부 충돌 스플래터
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

      // 바닥 충돌 시 종료
      if (d.py <= floorY + 0.002) {
        d.active = false;
        continue;
      }

      // 비행 거리가 2.5cm 이상일 때 다리 표면과 충돌하면 피부/스타킹에 물방울 스플래터 기록!
      if (d.canSplatter && d.travelled > 0.025 * scale && targets.length > 0) {
        let splattered = false;
        for (const t of targets) {
          const col = queryPolarLegCollision(t.collider, d.px, d.py, d.pz, 0.005 * scale);
          if (col && col.penetration > 0) {
            const legV = (d.py - ankleY) / spanY;
            if (legV >= 0.02 && legV <= WET_MAX_V) {
              // 충돌 지점의 원주각 U 복원
              const legApproxCx = centerX + (t.side === 'L' ? 0.085 : -0.085) * scale;
              const rx = d.px - legApproxCx;
              const rz = d.pz - centerZ;
              const ang = Math.atan2(rz, rx);
              const u = (((ang + Math.PI * 0.5) / (Math.PI * 2)) % 1 + 1) % 1;
              const onFab = legV <= t.cuffV + 0.015;
              this.getWetMap(t.side).stampSpray(
                u,
                legV,
                0.0055,
                0.0065,
                onFab ? 0.30 : 0,
                0.44,
                0.88,
                0.35,
              );
              this.totalSkinSplatters++;
            }
            d.active = false;
            splattered = true;
            break;
          }
        }
        if (splattered) continue;
      }

      // 속도 방향을 따라 자연스럽게 늘어나는 투명 유체 물방울 매트릭스 조립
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

    // 3. 분무기 미세 안개 입자 빌보드 갱신
    let mistWrite = 0;
    const camQuat = camera.quaternion;
    const mistDrag = Math.exp(-3.4 * safeDt);
    for (let i = 0; i < this.activeMistLimit; i++) {
      const m = this.mistPuffs[i];
      if (!m.active) continue;

      m.age += safeDt;
      if (m.age >= m.maxAge) {
        m.active = false;
        continue;
      }

      m.vx *= mistDrag;
      m.vy = m.vy * mistDrag - 0.32 * safeDt;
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
      this.tmpColor.setRGB(0.84 + 0.14 * fade, 0.94 + 0.05 * fade, 1.0);
      this.mistMesh.setColorAt(mistWrite, this.tmpColor);
      mistWrite++;
    }
    this.mistMesh.count = mistWrite;
    if (mistWrite > 0) {
      this.mistMesh.instanceMatrix.needsUpdate = true;
      if (this.mistMesh.instanceColor) this.mistMesh.instanceColor.needsUpdate = true;
    }

    this.wetMapL.flush();
    this.wetMapR.flush();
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
      activeDrips: this.drips.length,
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
