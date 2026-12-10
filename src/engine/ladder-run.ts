import * as THREE from 'three';

export interface TearHole {
  id: number;
  u: number;
  v: number;
  rx: number;
  ry: number;
  maxRx: number;
  maxRy: number;
  tilt: number;
  seed: number;
}

export interface ActiveLadderRun {
  uPx: number;
  vPx: number;
  dir: 1 | -1;
  speedPxPerSec: number;
  widthPx: number;
  energy: number;
  wobbleAccum: number;
  tickAccum: number;
}

const DEFAULT_TEX_SIZE = 768;
const MAX_ACTIVE_RUNS = 40;
const MAX_TEAR_HOLES = 36;

/**
 * 픽셀 정밀 타원 찢김 구멍 & 수직 올나감(사다리 풀림) 시뮬레이터.
 *
 * RGBA 채널 규약:
 * - R: 매끄러운 유기적 아몬드형 구멍 마스크 (1.0 = 완전 개구, 아래 맨살 노출)
 * - G: 구멍 둘레의 얇고 날카로운 말림 테두리(2px) + 위/아래 끝단 팽팽한 가로 실
 * - B: 구멍 상·하단 꼭짓점에서 수직으로 뻗는 올나감(사다리 풀림) 띠
 * - A: 찢김/올나감 외곽의 미세한 주름·보풀 음영
 */
export class LadderRunSimulator {
  readonly size: number;
  readonly data: Uint8Array;
  readonly texture: THREE.DataTexture;
  readonly holes: TearHole[] = [];
  readonly activeRuns: ActiveLadderRun[] = [];
  private nextHoleId = 1;
  private rngState = 0x9e3779b9;

  constructor(size = DEFAULT_TEX_SIZE) {
    this.size = size;
    this.data = new Uint8Array(size * size * 4);
    this.texture = new THREE.DataTexture(this.data, size, size, THREE.RGBAFormat);
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = true;
    this.texture.needsUpdate = true;
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 0xffffffff;
  }

  private wrapX(px: number): number {
    const s = this.size;
    return ((px % s) + s) % s;
  }

  private wrapDu(a: number, b: number): number {
    let d = a - b;
    if (d > 0.5) d -= 1;
    if (d < -0.5) d += 1;
    return d;
  }

  private setMaxChannel(x: number, y: number, r: number, g: number, b: number, a: number): void {
    if (y < 0 || y >= this.size) return;
    const wx = this.wrapX(x);
    const idx = (y * this.size + wx) * 4;
    if (r > this.data[idx]) this.data[idx] = r;
    if (g > this.data[idx + 1]) this.data[idx + 1] = g;
    if (b > this.data[idx + 2]) this.data[idx + 2] = b;
    if (a > this.data[idx + 3]) this.data[idx + 3] = a;
  }

  /**
   * 유기적 아몬드형 구멍 1개를 dirty bbox 범위만 고속 래스터화한다.
   */
  private rasterizeHole(hole: TearHole): void {
    const s = this.size;
    const cx = hole.u * s;
    const cy = hole.v * s;
    const rxPx = Math.max(4, hole.rx * s);
    const ryPx = Math.max(7, hole.ry * s);
    const padX = Math.ceil(rxPx * 1.45) + 4;
    const padY = Math.ceil(ryPx * 1.35) + 4;

    const minY = Math.max(1, Math.floor(cy - padY));
    const maxY = Math.min(s - 2, Math.ceil(cy + padY));
    const cosT = Math.cos(hole.tilt);
    const sinT = Math.sin(hole.tilt);

    for (let y = minY; y <= maxY; y++) {
      const dyRaw = y - cy;
      for (let dxPx = -padX; dxPx <= padX; dxPx++) {
        const x = Math.round(cx) + dxPx;
        const dxRaw = x - cx;

        const dx = dxRaw * cosT + dyRaw * sinT;
        const dy = -dxRaw * sinT + dyRaw * cosT;

        const ny = dy / ryPx;
        if (Math.abs(ny) > 1.25) continue;

        // 뾰족한 상하 꼭짓점 + 볼록한 중앙을 갖는 실제 니트 찢김 아몬드 프로파일
        const tipProfile = Math.pow(Math.max(0.03, 1 - Math.min(1, ny * ny)), 0.38);
        const effRx = rxPx * tipProfile;
        const nx = dx / Math.max(1.2, effRx);

        const ang = Math.atan2(dy, dx);
        const ragged =
          0.075 * Math.sin(ang * 5 + hole.seed) +
          0.045 * Math.cos(ang * 11 + hole.seed * 1.7);
        const dist = Math.hypot(nx, ny) + ragged;

        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;

        if (dist < 1.0) {
          // 매끄러운 구멍 개구 (경계 1.5px 안티앨리어싱)
          const open = Math.min(1, Math.max(0, (1.0 - dist) * 7.5));
          r = Math.round(open * 255);

          // 구멍 위·아래 끝단을 가로지르는 팽팽한 가로 실 1~2가닥 (f04 디테일)
          const absNy = Math.abs(ny);
          if (absNy > 0.60 && absNy < 0.88) {
            const strandWave = Math.pow(Math.max(0, Math.sin(absNy * 28.0 + hole.seed)), 14);
            if (strandWave > 0.35) {
              g = Math.max(g, Math.round(strandWave * 215));
              r = Math.min(r, Math.round((1 - strandWave * 0.72) * 255));
            }
          }
        }

        // 날카롭고 얇은 말림 테두리 (~2px 폭)
        const rimDiff = Math.abs(dist - 1.0);
        if (rimDiff < 0.14) {
          const rim = Math.exp(-(rimDiff * rimDiff) / 0.0028);
          g = Math.max(g, Math.round(rim * 248));
        }

        // 테두리 바깥쪽 미세 음영/주름
        if (dist >= 0.96 && dist < 1.24) {
          const halo = Math.max(0, 1 - Math.abs(dist - 1.08) / 0.16);
          a = Math.round(halo * 175);
        }

        if (r > 0 || g > 0 || b > 0 || a > 0) {
          this.setMaxChannel(x, y, r, g, b, a);
        }
      }
    }
    this.texture.needsUpdate = true;
  }

  /**
   * 찢김 지점 근처에 기존 구멍이 있으면 유기적으로 키우고,
   * 없으면 새 아몬드 구멍을 생성한 뒤 상·하단 꼭짓점에서 수직 올나감을 뻗는다.
   * 반환값: 새로 추가된 찢김/성장 이벤트 수.
   */
  spawnOrGrowTear(u: number, v: number, strength = 0.78, tiltRad = 0): number {
    const wrappedU = ((u % 1) + 1) % 1;
    const clampedV = Math.max(0.04, Math.min(0.96, v));

    // 주변 기존 구멍 검색 -> 병합 성장(동그란 구멍 난립 방지)
    let nearest: TearHole | null = null;
    let nearestDist = Infinity;
    for (const h of this.holes) {
      const du = this.wrapDu(wrappedU, h.u) * 0.65;
      const dv = clampedV - h.v;
      const d = Math.hypot(du, dv);
      if (d < Math.max(0.085, h.ry * 1.45) && d < nearestDist) {
        nearest = h;
        nearestDist = d;
      }
    }

    if (nearest) {
      const prevRx = nearest.rx;
      const prevRy = nearest.ry;
      nearest.rx = Math.min(nearest.maxRx, nearest.rx + 0.0055 * (0.6 + strength));
      nearest.ry = Math.min(nearest.maxRy, nearest.ry + 0.0095 * (0.6 + strength));
      if (Math.abs(nearest.rx - prevRx) < 1e-4 && Math.abs(nearest.ry - prevRy) < 1e-4) {
        return 0;
      }
      this.rasterizeHole(nearest);
      if (this.rand() < 0.45) {
        this.spawnRun(nearest.u, Math.min(0.98, nearest.v + nearest.ry * 0.85), 0.7 + strength * 0.3, false, 1);
        this.spawnRun(nearest.u, Math.max(0.02, nearest.v - nearest.ry * 0.85), 0.7 + strength * 0.3, false, -1);
      }
      return 1;
    }

    if (this.holes.length >= MAX_TEAR_HOLES) {
      return 0;
    }

    const hole: TearHole = {
      id: this.nextHoleId++,
      u: wrappedU,
      v: clampedV,
      rx: 0.011 + strength * 0.009,
      ry: 0.022 + strength * 0.018,
      maxRx: 0.068 + strength * 0.036,
      maxRy: 0.135 + strength * 0.065,
      tilt: Math.max(-0.28, Math.min(0.28, tiltRad)),
      seed: this.rand() * Math.PI * 2,
    };
    this.holes.push(hole);
    this.rasterizeHole(hole);

    // 구멍 상·하 꼭짓점에서 위·아래 수직 올나감 스폰
    this.spawnRun(hole.u, Math.min(0.98, hole.v + hole.ry * 0.86), 0.75 + strength * 0.25, false, 1);
    this.spawnRun(hole.u, Math.max(0.02, hole.v - hole.ry * 0.86), 0.75 + strength * 0.25, false, -1);
    return 1;
  }

  spawnRun(
    u: number,
    v: number,
    strength = 0.75,
    bidirectional = true,
    fixedDir?: 1 | -1,
  ): void {
    const s = this.size;
    const uPx = Math.round((((u % 1) + 1) % 1) * (s - 1));
    const vPx = Math.max(3, Math.min(s - 4, Math.round(v * (s - 1))));
    const baseSpeed = 120 + strength * 210;
    const widthPx = Math.max(2, Math.round((s / 512) * (2.2 + strength * 1.8)));
    const baseEnergy = 0.42 + strength * 0.58;

    const dirs: Array<1 | -1> = fixedDir
      ? [fixedDir]
      : bidirectional
        ? [1, -1]
        : [this.rand() > 0.45 ? 1 : -1];

    for (const dir of dirs) {
      if (this.activeRuns.length >= MAX_ACTIVE_RUNS) {
        this.activeRuns.shift();
      }
      this.activeRuns.push({
        uPx,
        vPx,
        dir,
        speedPxPerSec: baseSpeed * (0.82 + this.rand() * 0.4),
        widthPx,
        energy: baseEnergy * (0.78 + this.rand() * 0.4),
        wobbleAccum: 0,
        tickAccum: 0,
      });
    }
  }

  /**
   * 3D XPBD 솔버용: (u, v) 위치가 구멍 내부/주변이면 0..1 손상 약화도 반환.
   */
  getTearWeaknessAt(u: number, v: number): number {
    let maxW = 0;
    for (const h of this.holes) {
      const du = this.wrapDu(u, h.u) / Math.max(0.015, h.rx * 1.4);
      const dv = (v - h.v) / Math.max(0.025, h.ry * 1.3);
      const d2 = du * du + dv * dv;
      if (d2 < 1.0) {
        const w = 1 - d2;
        if (w > maxW) maxW = w;
      }
    }
    return maxW;
  }

  /**
   * 활성 올나감 런을 한 프레임 전진시킨다.
   * 반환값: 이번 스텝에서 새로 풀린 세로 틱(오디오용) 수.
   */
  step(dt: number, localStretchAt?: (u: number, v: number) => number): number {
    if (this.activeRuns.length === 0 || dt <= 0) return 0;

    const s = this.size;
    let dirty = false;
    let tickCount = 0;

    for (let i = this.activeRuns.length - 1; i >= 0; i--) {
      const run = this.activeRuns[i];
      const uNorm = run.uPx / s;
      const vNorm = run.vPx / s;
      const stretch = localStretchAt ? Math.max(1, localStretchAt(uNorm, vNorm)) : 1;

      const adv = run.speedPxPerSec * dt * (1 + (stretch - 1) * 2.0);
      const pxSteps = Math.floor(adv);
      const frac = adv - pxSteps;
      const steps = pxSteps + (this.rand() < frac ? 1 : 0);

      for (let stepIdx = 0; stepIdx < steps; stepIdx++) {
        run.vPx += run.dir;
        if (run.vPx <= 2 || run.vPx >= s - 3) {
          run.energy = 0;
          break;
        }

        // 직선 위주 + 아주 드문 ±1px 니트 웨일 편차 (깔끔한 수직 올나감)
        run.wobbleAccum += 0.025 + this.rand() * 0.03;
        if (run.wobbleAccum >= 1) {
          run.wobbleAccum = 0;
          run.uPx = this.wrapX(run.uPx + (this.rand() > 0.5 ? 1 : -1));
        }

        const fade = Math.min(1, run.energy * 1.5);
        const halfW = Math.max(1, Math.round(run.widthPx * (0.45 + 0.55 * fade)));
        const bVal = Math.round(255 * fade);

        for (let dx = -halfW; dx <= halfW; dx++) {
          const edge = Math.abs(dx) === halfW;
          this.setMaxChannel(
            run.uPx + dx,
            run.vPx,
            0,
            edge ? Math.round(135 * fade) : 0,
            edge ? Math.round(bVal * 0.65) : bVal,
            Math.round((edge ? 130 : 75) * fade),
          );
        }

        run.energy -= 0.0028 + (1 - Math.min(1, (stretch - 1) * 1.5)) * 0.0016;
        run.tickAccum += 1;
        if (run.tickAccum >= 9) {
          run.tickAccum = 0;
          tickCount++;
        }
        dirty = true;
      }

      if (run.energy <= 0.02) {
        this.activeRuns.splice(i, 1);
      }
    }

    if (dirty) {
      this.texture.needsUpdate = true;
    }
    return tickCount;
  }

  addSnagStreak(u: number, v: number, intensity = 0.5): void {
    const s = this.size;
    const cx = Math.round((((u % 1) + 1) % 1) * (s - 1));
    const cy = Math.max(2, Math.min(s - 3, Math.round(v * (s - 1))));
    const len = Math.round((s / 512) * (6 + intensity * 14));
    const val = Math.round(115 + intensity * 110);
    for (let dy = -len; dy <= len; dy++) {
      const f = 1 - Math.abs(dy) / (len + 1);
      this.setMaxChannel(cx, cy + dy, 0, 0, Math.round(val * f), 0);
    }
    this.texture.needsUpdate = true;
  }

  reset(): void {
    this.data.fill(0);
    this.holes.length = 0;
    this.activeRuns.length = 0;
    this.nextHoleId = 1;
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
