import * as THREE from 'three';
import type { CharacterId, InteractionMode, StockingStyleMode, VrQualityTier } from '../engine/types';
import { handOffsetToEulerCm, type VrCalibrationData } from './vr-hand-calibration';

export type VrPanelAction =
  | { type: 'mode'; value: InteractionMode }
  | { type: 'character'; value: CharacterId }
  | { type: 'style'; value: StockingStyleMode }
  | { type: 'reset' }
  | { type: 'dry' }
  | { type: 'quality'; value: VrQualityTier }
  | { type: 'toggle_cal' }
  | { type: 'toggle_mirror' }
  | { type: 'reset_cal' }
  | { type: 'exit_vr' };

interface PanelButtonRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  active?: boolean;
  accent?: 'blue' | 'gold' | 'red';
  action: VrPanelAction;
}

export interface VrPanelStateSnapshot {
  mode: InteractionMode;
  character: CharacterId;
  styleMode: StockingStyleMode;
  calibrating: boolean;
  calibration: VrCalibrationData;
  drawCalls: number;
  triangles: number;
}

/**
 * Quest 2 72Hz 드로우콜 예산 준수를 위해 단 1장의 고해상도 CanvasTexture + 쿼드(2 draw calls)로
 * VR 공간 내 모든 도구·캐릭터·스타킹·최적화·트리거 손 보정 UI를 처리하는 플로팅 패널.
 */
export class VrControlPanel {
  readonly group = new THREE.Group();
  readonly hitMesh: THREE.Mesh;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly buttons: PanelButtonRect[] = [];
  private hoveredId: string | null = null;
  private lastState: VrPanelStateSnapshot | null = null;
  private dirty = true;

  constructor() {
    this.group.name = 'vr_floating_panel';
    this.group.visible = false;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 960;
    this.canvas.height = 760;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;

    const panelW = 0.56;
    const panelH = (panelW * this.canvas.height) / this.canvas.width;

    // 1. 디스플레이 쿼드 (레이캐스트 수신)
    const screenGeom = new THREE.PlaneGeometry(panelW, panelH);
    const screenMat = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      side: THREE.FrontSide,
    });
    this.hitMesh = new THREE.Mesh(screenGeom, screenMat);
    this.hitMesh.name = 'vr_panel_screen';
    this.group.add(this.hitMesh);

    // 2. 얇은 베벨 프레임 백플레이트 (1 draw call)
    const frameGeom = new THREE.BoxGeometry(panelW + 0.018, panelH + 0.018, 0.008);
    const frameMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#142029'),
      roughness: 0.32,
      metalness: 0.62,
    });
    const frameMesh = new THREE.Mesh(frameGeom, frameMat);
    frameMesh.position.z = -0.006;
    this.group.add(frameMesh);
  }

  updateState(state: VrPanelStateSnapshot): void {
    this.lastState = state;
    this.dirty = true;
    this.redrawIfDirty();
  }

  setHoverUv(uv: THREE.Vector2 | null): string | null {
    if (!uv) {
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.dirty = true;
        this.redrawIfDirty();
      }
      return null;
    }
    const cx = uv.x * this.canvas.width;
    const cy = (1 - uv.y) * this.canvas.height;
    let hitId: string | null = null;
    for (const b of this.buttons) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        hitId = b.id;
        break;
      }
    }
    if (hitId !== this.hoveredId) {
      this.hoveredId = hitId;
      this.dirty = true;
      this.redrawIfDirty();
    }
    return hitId;
  }

  pickActionAtUv(uv: THREE.Vector2): VrPanelAction | null {
    const cx = uv.x * this.canvas.width;
    const cy = (1 - uv.y) * this.canvas.height;
    for (const b of this.buttons) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        return b.action;
      }
    }
    return null;
  }

  private redrawIfDirty(): void {
    if (!this.dirty || !this.lastState) return;
    this.dirty = false;
    const st = this.lastState;
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    this.buttons.length = 0;

    // 배경 글래스 카드
    ctx.clearRect(0, 0, W, H);
    this.roundRect(ctx, 0, 0, W, H, 28);
    ctx.fillStyle = 'rgba(13, 21, 27, 0.94)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = st.calibrating ? 'rgba(255, 209, 102, 0.72)' : 'rgba(130, 195, 230, 0.34)';
    ctx.stroke();

    // 헤더
    ctx.fillStyle = '#eef5f9';
    ctx.font = '700 30px Pretendard, "Noto Sans KR", sans-serif';
    ctx.fillText('VR 스튜디오 컨트롤', 34, 54);

    // 실시간 VR 드로우콜 / 삼각형 배지
    const triK = (st.triangles / 1000).toFixed(1);
    ctx.fillStyle = st.drawCalls <= 60 ? '#6ee7b7' : '#fbbf24';
    ctx.font = '600 22px monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`DC ${st.drawCalls} · ${triK}k tris`, W - 34, 52);
    ctx.textAlign = 'left';

    let y = 84;

    const addSection = (title: string, items: Array<Omit<PanelButtonRect, 'x' | 'y' | 'w' | 'h'>>, cols = items.length) => {
      ctx.fillStyle = '#97aebc';
      ctx.font = '600 21px Pretendard, "Noto Sans KR", sans-serif';
      ctx.fillText(title, 34, y + 20);
      y += 32;

      const gap = 12;
      const availW = W - 68;
      const btnW = (availW - gap * (cols - 1)) / cols;
      const btnH = 56;
      items.forEach((it, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const bx = 34 + col * (btnW + gap);
        const by = y + row * (btnH + gap);
        const rect: PanelButtonRect = { ...it, x: bx, y: by, w: btnW, h: btnH };
        this.buttons.push(rect);
        this.drawButton(ctx, rect, this.hoveredId === rect.id);
      });
      const rows = Math.ceil(items.length / cols);
      y += rows * (btnH + gap) + 10;
    };

    addSection('도구', [
      { id: 'm_pull', label: '당기기', active: st.mode === 'pull', action: { type: 'mode', value: 'pull' } },
      { id: 'm_tear', label: '찢기', active: st.mode === 'tear', accent: 'red', action: { type: 'mode', value: 'tear' } },
      { id: 'm_spray', label: '분무기', active: st.mode === 'spray', accent: 'blue', action: { type: 'mode', value: 'spray' } },
    ]);

    addSection('캐릭터 · 스타킹 상태', [
      { id: 'c_gem', label: '젬짱 v4', active: st.character === 'gemhwang', action: { type: 'character', value: 'gemhwang' } },
      { id: 'c_cj', label: '지피짱 v1', active: st.character === 'chatjip', accent: 'blue', action: { type: 'character', value: 'chatjip' } },
      { id: 'a_dry', label: '물기 건조', action: { type: 'dry' } },
      { id: 'a_reset', label: '새 스타킹', action: { type: 'reset' } },
    ]);

    addSection('스타킹 형태', [
      { id: 's_tech', label: '기본 테크', active: st.styleMode === 'tech_overknee', accent: 'blue', action: { type: 'style', value: 'tech_overknee' } },
      { id: 's_ok', label: '오버니', active: st.styleMode === 'overknee', action: { type: 'style', value: 'overknee' } },
      { id: 's_ph', label: '팬티', active: st.styleMode === 'pantyhose', action: { type: 'style', value: 'pantyhose' } },
      { id: 's_kh', label: '니하이', active: st.styleMode === 'kneehigh', action: { type: 'style', value: 'kneehigh' } },
    ]);

    addSection('VR 최적화 (Quest 2 72Hz)', [
      {
        id: 'q_perf',
        label: '72Hz 성능 (드로우콜 최소)',
        active: st.calibration.qualityTier === 'performance',
        accent: 'blue',
        action: { type: 'quality', value: 'performance' },
      },
      {
        id: 'q_bal',
        label: '균형 (고해상도)',
        active: st.calibration.qualityTier === 'balanced',
        action: { type: 'quality', value: 'balanced' },
      },
    ]);

    addSection('VR 손 위치·각도 보정 (트리거)', [
      {
        id: 'cal_tgl',
        label: st.calibrating ? '보정 완료' : '트리거 손 보정 시작',
        active: st.calibrating,
        accent: 'gold',
        action: { type: 'toggle_cal' },
      },
      {
        id: 'cal_mir',
        label: st.calibration.mirrorSymmetry ? '양손 대칭 켬' : '양손 개별',
        active: st.calibration.mirrorSymmetry,
        action: { type: 'toggle_mirror' },
      },
      { id: 'cal_rst', label: '퀘스트2 기본값', action: { type: 'reset_cal' } },
    ]);

    // 손 보정 상태 안내 및 오프셋 표시
    const rInfo = handOffsetToEulerCm(st.calibration.right);
    ctx.fillStyle = st.calibrating ? '#ffd166' : '#9eb6c4';
    ctx.font = '600 20px Pretendard, "Noto Sans KR", sans-serif';
    const guideText = st.calibrating
      ? '패널 밖을 보며 트리거를 누른 채 실제 손 각도·위치를 맞추고 떼세요!'
      : `오른손 오프셋: (${rInfo.posCm.join(', ')} cm) · (${rInfo.rotDeg.join('°, ')}°)`;
    ctx.fillText(guideText, 34, y + 14);

    // 하단 VR 나가기 버튼
    const exitRect: PanelButtonRect = {
      id: 'exit_vr',
      x: W - 214,
      y: H - 70,
      w: 180,
      h: 48,
      label: 'VR 나가기',
      accent: 'red',
      action: { type: 'exit_vr' },
    };
    this.buttons.push(exitRect);
    this.drawButton(ctx, exitRect, this.hoveredId === exitRect.id);

    this.texture.needsUpdate = true;
  }

  private drawButton(ctx: CanvasRenderingContext2D, b: PanelButtonRect, hovered: boolean): void {
    this.roundRect(ctx, b.x, b.y, b.w, b.h, 14);
    if (b.active) {
      if (b.accent === 'blue') ctx.fillStyle = '#248bff';
      else if (b.accent === 'gold') ctx.fillStyle = '#f4b942';
      else if (b.accent === 'red') ctx.fillStyle = '#d94a64';
      else ctx.fillStyle = '#eef2f5';
    } else if (hovered) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    }
    ctx.fill();

    ctx.lineWidth = hovered ? 3 : 1.5;
    ctx.strokeStyle = hovered ? '#7ce2ff' : 'rgba(255, 255, 255, 0.18)';
    ctx.stroke();

    ctx.fillStyle = b.active && b.accent !== 'red' && b.accent !== 'blue' ? '#121a20' : '#f4f8fb';
    ctx.font = '600 22px Pretendard, "Noto Sans KR", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.label, b.x + b.w * 0.5, b.y + b.h * 0.5 + 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  dispose(): void {
    this.texture.dispose();
    this.hitMesh.geometry.dispose();
    (this.hitMesh.material as THREE.Material).dispose();
  }
}
