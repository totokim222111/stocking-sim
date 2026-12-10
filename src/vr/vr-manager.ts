import * as THREE from 'three';
import type { StockingLegSolver } from '../engine/stocking-solver';
import type { CharacterId, InteractionMode, StockingStyleMode, VrQualityTier } from '../engine/types';
import {
  applyOffsetToObject,
  buildQuest2BaseMatrix,
  computeAnchoredCalibrationOffset,
  createDefaultVrCalibration,
  loadVrCalibration,
  mirrorHandOffset,
  saveVrCalibration,
  type VrCalibrationData,
  type VrHandOffset,
  type VrHandSide,
} from './vr-hand-calibration';
import { createCalibrationGhostHand, createVrHandVisual, type VrHandVisual } from './vr-hand-model';
import { VrControlPanel, type VrPanelAction } from './vr-panel';

export interface VrManagerCallbacks {
  getMode: () => InteractionMode;
  getCharacter: () => CharacterId;
  getStyleMode: () => StockingStyleMode;
  getSolvers: () => StockingLegSolver[];
  getSprayTargets: () => THREE.Object3D[];
  getFloorY: () => number;
  getCharacterCenter: () => THREE.Vector3;
  onSprayFromRay: (origin: THREE.Vector3, dir: THREE.Vector3) => boolean;
  onPanelAction: (action: VrPanelAction) => void;
  onVrStateChange: (inVr: boolean, tier: VrQualityTier) => void;
  onCalibrationChange: (cal: VrCalibrationData, calibrating: boolean) => void;
}

interface ControllerSlot {
  index: 0 | 1;
  targetRay: THREE.XRTargetRaySpace;
  grip: THREE.XRGripSpace;
  inputSource: XRInputSource | null;
  handedness: VrHandSide | null;
  laser: THREE.Line;
  triggerDown: boolean;
  triggerValue: number;
  gripValue: number;
  pinchedSolver: StockingLegSolver | null;
  calibratingAnchorActive: boolean;
  calibratingAnchorWorld: THREE.Matrix4;
  sprayTimer: number;
  snapTurnArmed: boolean;
}

export interface VrRenderMetrics {
  inVr: boolean;
  vrOptimized: boolean;
  qualityTier: VrQualityTier;
  calibrating: boolean;
  drawCalls: number;
  triangles: number;
  calibration: VrCalibrationData;
}

/**
 * WebXR(Quest 2 72Hz 최적화) 세션·양손 컨트롤러·트리거 손 보정·분무기·직접 잡기 통합 매니저.
 */
export class VrSessionManager {
  readonly vrRig = new THREE.Group();
  readonly panel = new VrControlPanel();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: VrManagerCallbacks;

  private calibration: VrCalibrationData;
  private readonly baseMatrix = buildQuest2BaseMatrix();

  private readonly handVisuals: Record<VrHandSide, VrHandVisual>;
  private readonly ghostHands: Record<VrHandSide, { root: THREE.Group; dispose: () => void }>;
  private readonly slots: [ControllerSlot, ControllerSlot];

  private xrSession: XRSession | null = null;
  private inVr = false;
  private vrPreviewActive = false;
  private calibrating = false;
  private panelRefreshAccum = 0;

  // 핫 루프 GC 0을 위한 스크래치
  private readonly raycaster = new THREE.Raycaster();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpPinchPos = new THREE.Vector3();
  private readonly tmpNormal = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    callbacks: VrManagerCallbacks,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.callbacks = callbacks;
    this.calibration = loadVrCalibration();

    this.vrRig.name = 'vr_player_rig';
    scene.add(this.vrRig);

    // 왼손/오른손 명시적 표준 모델 + 보정 고스트 핸드
    this.handVisuals = {
      left: createVrHandVisual('left'),
      right: createVrHandVisual('right'),
    };
    this.ghostHands = {
      left: createCalibrationGhostHand('left'),
      right: createCalibrationGhostHand('right'),
    };
    scene.add(this.ghostHands.left.root, this.ghostHands.right.root);
    this.applySavedOffsetsToVisuals();

    // 플로팅 3D VR 컨트롤 패널 배치
    this.panel.group.position.set(-0.56, 1.08, -0.42);
    this.panel.group.rotation.y = 0.56;
    this.vrRig.add(this.panel.group);

    this.slots = [this.createSlot(0), this.createSlot(1)];

    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local-floor');
  }

  get isInVr(): boolean {
    return this.inVr;
  }

  get isOptimizedActive(): boolean {
    return this.inVr || this.vrPreviewActive;
  }

  get isCalibrating(): boolean {
    return this.calibrating;
  }

  getCalibration(): VrCalibrationData {
    return {
      ...this.calibration,
      left: { pos: [...this.calibration.left.pos], quat: [...this.calibration.left.quat] },
      right: { pos: [...this.calibration.right.pos], quat: [...this.calibration.right.quat] },
    };
  }

  async checkSupport(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      return false;
    }
  }

  async enterVr(): Promise<boolean> {
    if (this.inVr) return true;
    if (typeof navigator === 'undefined' || !navigator.xr) return false;

    const supported = await this.checkSupport();
    if (!supported) return false;

    try {
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      this.xrSession = session;

      // Quest 2 72Hz 프레임버퍼 스케일 & 고정 포비에이션 설정
      const xrMgr = this.renderer.xr as unknown as {
        setFramebufferScaleFactor?: (scale: number) => void;
        setFoveation?: (level: number) => void;
      };
      xrMgr.setFramebufferScaleFactor?.(this.calibration.qualityTier === 'performance' ? 0.85 : 1.0);
      xrMgr.setFoveation?.(this.calibration.qualityTier === 'performance' ? 1.0 : 0.65);

      await this.renderer.xr.setSession(session);
      this.inVr = true;

      // 캐릭터 정면 앞 편안한 시점(약 0.78m)에 리그 배치 후 카메라를 vrRig에 편입
      const center = this.callbacks.getCharacterCenter();
      const floorY = this.callbacks.getFloorY();
      this.vrRig.position.set(center.x, floorY, center.z + 0.78);
      this.vrRig.rotation.set(0, 0, 0);
      this.vrRig.add(this.camera);
      this.panel.group.visible = true;

      session.addEventListener('end', () => {
        this.handleSessionEnded();
      });

      this.callbacks.onVrStateChange(true, this.calibration.qualityTier);
      this.refreshPanel();
      return true;
    } catch {
      return false;
    }
  }

  async exitVr(): Promise<void> {
    if (this.xrSession) {
      try {
        await this.xrSession.end();
      } catch {
        this.handleSessionEnded();
      }
    }
  }

  private handleSessionEnded(): void {
    this.xrSession = null;
    this.inVr = false;
    this.calibrating = false;
    this.panel.group.visible = false;
    this.ghostHands.left.root.visible = false;
    this.ghostHands.right.root.visible = false;
    for (const slot of this.slots) {
      if (slot.pinchedSolver) {
        slot.pinchedSolver.endPinch(true);
        slot.pinchedSolver = null;
      }
      slot.calibratingAnchorActive = false;
      slot.laser.visible = false;
    }
    this.scene.add(this.camera);
    this.callbacks.onVrStateChange(false, this.calibration.qualityTier);
    this.callbacks.onCalibrationChange(this.getCalibration(), false);
  }

  /**
   * 데스크톱/자동 QA에서 VR 드로우콜 최적화 및 VR 3D 패널·표준 손 프리뷰를 검증하기 위한 토글.
   */
  setOptimizationPreview(active: boolean, tier?: VrQualityTier): void {
    if (tier) {
      this.calibration.qualityTier = tier;
      saveVrCalibration(this.calibration);
    }
    this.vrPreviewActive = active;
    this.callbacks.onVrStateChange(this.isOptimizedActive, this.calibration.qualityTier);
    this.refreshPanel();
  }

  /**
   * 비-VR 환경(시각 QA)에서 Quest 2 표준 양손 방향·분무기·플로팅 VR 컨트롤 패널을 배치해 검수한다.
   */
  setPreviewShowcase(visible: boolean, sprayMode = false, calibrating = false): void {
    if (this.inVr) return;
    if (visible) {
      const center = this.callbacks.getCharacterCenter();
      const floorY = this.callbacks.getFloorY();
      this.vrRig.position.set(center.x, floorY, center.z + 0.78);
      this.vrRig.rotation.set(0, 0, 0);

      // 양손을 캐릭터 허벅지 앞 편안한 Quest 2 그립 자세로 배치해 뒤집힘 여부 육안 검증
      this.handVisuals.left.baseMount.removeFromParent();
      this.handVisuals.right.baseMount.removeFromParent();
      this.vrRig.add(this.handVisuals.left.baseMount, this.handVisuals.right.baseMount);
      this.handVisuals.left.baseMount.position.set(-0.20, 0.78, -0.34);
      this.handVisuals.right.baseMount.position.set(0.22, 0.78, -0.34);
      this.handVisuals.left.setPose(0.2, 0.35, false, calibrating);
      this.handVisuals.right.setPose(sprayMode ? 0.85 : 0.25, sprayMode ? 0.7 : 0.35, sprayMode, calibrating);
      this.applySavedOffsetsToVisuals();

      this.panel.group.visible = true;
      this.panel.group.position.set(-0.56, 1.02, -0.44);
      this.panel.group.rotation.set(0, 0.48, 0);
      this.calibrating = calibrating;
      this.refreshPanel();
      requestAnimationFrame(() => this.refreshPanel());
    } else {
      this.handVisuals.left.baseMount.removeFromParent();
      this.handVisuals.right.baseMount.removeFromParent();
      this.panel.group.visible = false;
      this.calibrating = false;
    }
  }

  setQualityTier(tier: VrQualityTier): void {
    this.calibration.qualityTier = tier;
    saveVrCalibration(this.calibration);
    if (this.inVr) {
      const xrMgr = this.renderer.xr as unknown as {
        setFoveation?: (level: number) => void;
      };
      xrMgr.setFoveation?.(tier === 'performance' ? 1.0 : 0.65);
    }
    this.callbacks.onVrStateChange(this.isOptimizedActive, tier);
    this.callbacks.onCalibrationChange(this.getCalibration(), this.calibrating);
    this.refreshPanel();
  }

  setCalibrating(active: boolean): void {
    this.calibrating = active;
    if (!active) {
      this.ghostHands.left.root.visible = false;
      this.ghostHands.right.root.visible = false;
      for (const slot of this.slots) slot.calibratingAnchorActive = false;
    }
    this.callbacks.onCalibrationChange(this.getCalibration(), this.calibrating);
    this.refreshPanel();
  }

  setMirrorSymmetry(mirror: boolean): void {
    this.calibration.mirrorSymmetry = mirror;
    if (mirror) {
      this.calibration.left = mirrorHandOffset(this.calibration.right);
      this.applySavedOffsetsToVisuals();
    }
    saveVrCalibration(this.calibration);
    this.callbacks.onCalibrationChange(this.getCalibration(), this.calibrating);
    this.refreshPanel();
  }

  setManualHandOffset(side: VrHandSide, offset: VrHandOffset): void {
    this.calibration[side] = { pos: [...offset.pos], quat: [...offset.quat] };
    if (this.calibration.mirrorSymmetry) {
      const other: VrHandSide = side === 'right' ? 'left' : 'right';
      this.calibration[other] = mirrorHandOffset(offset);
    }
    this.applySavedOffsetsToVisuals();
    saveVrCalibration(this.calibration);
    this.callbacks.onCalibrationChange(this.getCalibration(), this.calibrating);
    this.refreshPanel();
  }

  resetCalibration(): void {
    const tier = this.calibration.qualityTier;
    this.calibration = createDefaultVrCalibration();
    this.calibration.qualityTier = tier;
    this.applySavedOffsetsToVisuals();
    saveVrCalibration(this.calibration);
    this.callbacks.onCalibrationChange(this.getCalibration(), this.calibrating);
    this.refreshPanel();
  }

  getMetrics(): VrRenderMetrics {
    return {
      inVr: this.inVr,
      vrOptimized: this.isOptimizedActive,
      qualityTier: this.calibration.qualityTier,
      calibrating: this.calibrating,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      calibration: this.getCalibration(),
    };
  }

  private applySavedOffsetsToVisuals(): void {
    applyOffsetToObject(this.handVisuals.left.calibratedNode, this.calibration.left);
    applyOffsetToObject(this.handVisuals.right.calibratedNode, this.calibration.right);
  }

  private createSlot(index: 0 | 1): ControllerSlot {
    const targetRay = this.renderer.xr.getController(index);
    const grip = this.renderer.xr.getControllerGrip(index);
    this.vrRig.add(targetRay, grip);

    const laserGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -1.4),
    ]);
    const laserMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#70d8ff'),
      transparent: true,
      opacity: 0.65,
    });
    const laser = new THREE.Line(laserGeom, laserMat);
    laser.visible = false;
    targetRay.add(laser);

    const slot: ControllerSlot = {
      index,
      targetRay,
      grip,
      inputSource: null,
      handedness: null,
      laser,
      triggerDown: false,
      triggerValue: 0,
      gripValue: 0,
      pinchedSolver: null,
      calibratingAnchorActive: false,
      calibratingAnchorWorld: new THREE.Matrix4(),
      sprayTimer: 0,
      snapTurnArmed: true,
    };

    targetRay.addEventListener('connected', (event: { data?: XRInputSource }) => {
      const src = event.data ?? null;
      slot.inputSource = src;
      const side: VrHandSide = src?.handedness === 'left' ? 'left' : 'right';
      slot.handedness = side;
      // inputSource.handedness 기준으로 명시적 좌/우 표준 손 마운트 (인덱스 뒤바뀜 방지!)
      const visual = this.handVisuals[side];
      visual.baseMount.removeFromParent();
      grip.add(visual.baseMount);
      this.applySavedOffsetsToVisuals();
    });

    targetRay.addEventListener('disconnected', () => {
      if (slot.handedness) {
        this.handVisuals[slot.handedness].baseMount.removeFromParent();
      }
      if (slot.pinchedSolver) {
        slot.pinchedSolver.endPinch(true);
        slot.pinchedSolver = null;
      }
      slot.inputSource = null;
      slot.handedness = null;
      slot.triggerDown = false;
      slot.laser.visible = false;
    });

    targetRay.addEventListener('selectstart', () => this.onSelectStart(slot));
    targetRay.addEventListener('selectend', () => this.onSelectEnd(slot));

    return slot;
  }

  private pulseHaptics(slot: ControllerSlot, intensity: number, durationMs: number): void {
    const gp = slot.inputSource?.gamepad as unknown as {
      hapticActuators?: Array<{ pulse?: (val: number, dur: number) => Promise<boolean> }>;
    };
    const act = gp?.hapticActuators?.[0];
    if (act?.pulse) {
      void act.pulse(Math.max(0, Math.min(1, intensity)), durationMs);
    }
  }

  private buildTargetRay(slot: ControllerSlot): void {
    slot.targetRay.updateMatrixWorld(true);
    this.tmpMat4.identity().extractRotation(slot.targetRay.matrixWorld);
    this.tmpOrigin.setFromMatrixPosition(slot.targetRay.matrixWorld);
    this.tmpDir.set(0, 0, -1).applyMatrix4(this.tmpMat4).normalize();
    this.raycaster.ray.origin.copy(this.tmpOrigin);
    this.raycaster.ray.direction.copy(this.tmpDir);
  }

  private onSelectStart(slot: ControllerSlot): void {
    slot.triggerDown = true;

    // 1. 먼저 VR 플로팅 컨트롤 패널 클릭 판정 (보정 중에도 패널 버튼은 클릭 가능)
    if (this.panel.group.visible) {
      this.buildTargetRay(slot);
      const hits = this.raycaster.intersectObject(this.panel.hitMesh, false);
      if (hits.length > 0 && hits[0].uv) {
        const action = this.panel.pickActionAtUv(hits[0].uv);
        if (action) {
          this.pulseHaptics(slot, 0.35, 35);
          this.handlePanelAction(action);
          return;
        }
      }
    }

    const side = slot.handedness;
    if (!side) return;
    const visual = this.handVisuals[side];

    // 2. 트리거 손 보정 모드: 트리거를 누른 순간 가상 손을 월드 공간에 고정 -> 조이스틱 각도·위치를 실제 손에 맞춤!
    if (this.calibrating) {
      visual.calibratedNode.updateMatrixWorld(true);
      slot.calibratingAnchorWorld.copy(visual.calibratedNode.matrixWorld);
      slot.calibratingAnchorActive = true;

      const ghost = this.ghostHands[side].root;
      ghost.visible = true;
      slot.calibratingAnchorWorld.decompose(ghost.position, ghost.quaternion, ghost.scale);
      this.pulseHaptics(slot, 0.3, 40);
      return;
    }

    const mode = this.callbacks.getMode();

    // 3. 분무기 모드: 즉시 1회 분사 시작 (이후 홀드 중 연속 분사)
    if (mode === 'spray') {
      visual.sprayBottle.getNozzleWorldRay(this.tmpOrigin, this.tmpDir);
      const sprayed = this.callbacks.onSprayFromRay(this.tmpOrigin, this.tmpDir);
      slot.sprayTimer = 0.19;
      this.pulseHaptics(slot, sprayed ? 0.32 : 0.16, 45);
      return;
    }

    // 4. 당기기 / 찢기 모드: 손끝 근접 직접 잡기 우선, 멀면 레이캐스트 원거리 잡기
    const solvers = this.callbacks.getSolvers();
    if (solvers.length === 0) return;

    const tearMode = mode === 'tear';
    visual.getPinchWorldPosition(this.tmpPinchPos);

    let bestSolver: StockingLegSolver | null = null;
    let bestDist = 0.095;
    let bestPoint = new THREE.Vector3();
    let bestNormal = new THREE.Vector3(0, 0, 1);

    for (const sv of solvers) {
      const pCount = sv.particleCount;
      for (let i = 0; i < pCount; i += 2) {
        const i3 = i * 3;
        const d = Math.hypot(
          sv.pos[i3] - this.tmpPinchPos.x,
          sv.pos[i3 + 1] - this.tmpPinchPos.y,
          sv.pos[i3 + 2] - this.tmpPinchPos.z,
        );
        if (d < bestDist) {
          bestDist = d;
          bestSolver = sv;
          bestPoint.set(sv.pos[i3], sv.pos[i3 + 1], sv.pos[i3 + 2]);
          bestNormal.set(sv.restNorm[i3], sv.restNorm[i3 + 1], sv.restNorm[i3 + 2]);
        }
      }
    }

    if (!bestSolver) {
      this.buildTargetRay(slot);
      const meshes = solvers.map((s) => s.meshFront);
      const hits = this.raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) {
        const hit = hits[0];
        bestSolver = solvers.find((s) => s.meshFront === hit.object) ?? null;
        if (bestSolver) {
          bestPoint.copy(hit.point);
          if (hit.face) {
            bestNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
          }
        }
      }
    }

    if (bestSolver) {
      slot.pinchedSolver = bestSolver;
      bestSolver.beginPinch(bestPoint, bestNormal, tearMode);
      this.pulseHaptics(slot, 0.25, 35);
    }
  }

  private onSelectEnd(slot: ControllerSlot): void {
    slot.triggerDown = false;

    if (slot.calibratingAnchorActive && slot.handedness) {
      const side = slot.handedness;
      slot.grip.updateMatrixWorld(true);
      const computed = computeAnchoredCalibrationOffset(
        slot.grip.matrixWorld,
        slot.calibratingAnchorWorld,
        this.baseMatrix,
      );
      this.setManualHandOffset(side, computed);
      slot.calibratingAnchorActive = false;
      this.ghostHands[side].root.visible = false;
      this.pulseHaptics(slot, 0.5, 60);
      return;
    }

    if (slot.pinchedSolver) {
      slot.pinchedSolver.endPinch(true);
      slot.pinchedSolver = null;
      this.pulseHaptics(slot, 0.42, 45);
    }
  }

  private handlePanelAction(action: VrPanelAction): void {
    switch (action.type) {
      case 'quality':
        this.setQualityTier(action.value);
        return;
      case 'toggle_cal':
        this.setCalibrating(!this.calibrating);
        return;
      case 'toggle_mirror':
        this.setMirrorSymmetry(!this.calibration.mirrorSymmetry);
        return;
      case 'reset_cal':
        this.resetCalibration();
        return;
      case 'exit_vr':
        void this.exitVr();
        return;
      default:
        this.callbacks.onPanelAction(action);
        this.refreshPanel();
    }
  }

  refreshPanel(): void {
    if (!this.panel.group.visible && !this.inVr) return;
    this.panel.updateState({
      mode: this.callbacks.getMode(),
      character: this.callbacks.getCharacter(),
      styleMode: this.callbacks.getStyleMode(),
      calibrating: this.calibrating,
      calibration: this.calibration,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    });
  }

  /**
   * 매 프레임 VR 컨트롤러 포즈·트리거 손 보정·직접 잡기·분무기 연사·조이스틱 이동을 갱신한다.
   */
  update(dt: number): void {
    if (!this.inVr) return;
    const safeDt = Math.min(0.033, Math.max(0.001, dt));
    const mode = this.callbacks.getMode();
    let anyPanelHover = false;

    for (const slot of this.slots) {
      const gp = slot.inputSource?.gamepad;
      slot.triggerValue = gp?.buttons?.[0]?.value ?? (slot.triggerDown ? 1 : 0);
      slot.gripValue = gp?.buttons?.[1]?.value ?? 0;

      // 조이스틱 이동(왼손 스틱) & 30° 스냅 회전(오른손 스틱)
      if (gp && gp.axes && gp.axes.length >= 4 && !this.calibrating) {
        const axX = gp.axes[2] ?? 0;
        const axY = gp.axes[3] ?? 0;
        if (slot.handedness === 'left') {
          if (Math.abs(axX) > 0.18 || Math.abs(axY) > 0.18) {
            this.camera.getWorldDirection(this.tmpForward);
            this.tmpForward.y = 0;
            if (this.tmpForward.lengthSq() > 1e-4) this.tmpForward.normalize();
            this.tmpRight.crossVectors(this.tmpForward, THREE.Object3D.DEFAULT_UP).normalize();
            const moveSpd = 0.85 * safeDt;
            this.vrRig.position.addScaledVector(this.tmpRight, axX * moveSpd);
            this.vrRig.position.addScaledVector(this.tmpForward, -axY * moveSpd);
          }
        } else if (slot.handedness === 'right') {
          if (Math.abs(axX) > 0.65 && slot.snapTurnArmed) {
            this.vrRig.rotation.y -= Math.sign(axX) * (Math.PI / 6);
            slot.snapTurnArmed = false;
          } else if (Math.abs(axX) < 0.25) {
            slot.snapTurnArmed = true;
          }
          // 오른손 스틱 상하로 시점 높이 미세 조절 (허벅지/종아리 관찰용)
          if (Math.abs(axY) > 0.22) {
            const floorY = this.callbacks.getFloorY();
            this.vrRig.position.y = Math.max(
              floorY - 0.55,
              Math.min(floorY + 0.35, this.vrRig.position.y - axY * 0.55 * safeDt),
            );
          }
        }
      }

      const side = slot.handedness;
      if (!side) continue;
      const visual = this.handVisuals[side];
      visual.setPose(slot.triggerValue, slot.gripValue, mode === 'spray', this.calibrating);

      // 패널 호버 레이저 표시
      this.buildTargetRay(slot);
      const panelHits = this.panel.group.visible
        ? this.raycaster.intersectObject(this.panel.hitMesh, false)
        : [];
      if (panelHits.length > 0 && panelHits[0].uv) {
        this.panel.setHoverUv(panelHits[0].uv);
        anyPanelHover = true;
        slot.laser.visible = true;
      } else {
        slot.laser.visible = mode !== 'spray' && !slot.pinchedSolver && this.calibrating;
      }

      // 1. 트리거 손 보정 실시간 고정 추적
      if (slot.calibratingAnchorActive) {
        slot.grip.updateMatrixWorld(true);
        const liveOffset = computeAnchoredCalibrationOffset(
          slot.grip.matrixWorld,
          slot.calibratingAnchorWorld,
          this.baseMatrix,
        );
        applyOffsetToObject(visual.calibratedNode, liveOffset);
        continue;
      }

      // 2. 분무기 연사 분무
      if (mode === 'spray' && slot.triggerDown && panelHits.length === 0) {
        slot.sprayTimer -= safeDt;
        if (slot.sprayTimer <= 0) {
          visual.sprayBottle.getNozzleWorldRay(this.tmpOrigin, this.tmpDir);
          const sprayed = this.callbacks.onSprayFromRay(this.tmpOrigin, this.tmpDir);
          slot.sprayTimer = 0.20;
          if (sprayed) this.pulseHaptics(slot, 0.22, 30);
        }
        continue;
      }

      // 3. 스타킹 6DoF 직접 잡기 드래그 갱신
      if (slot.pinchedSolver) {
        visual.getPinchWorldPosition(this.tmpPinchPos);
        slot.pinchedSolver.movePinch(this.tmpPinchPos);
        const strain = slot.pinchedSolver.currentStrainRatio;
        if (strain > 0.35 && Math.random() < 0.25) {
          this.pulseHaptics(slot, 0.1 + strain * 0.22, 18);
        }
      }
    }

    if (!anyPanelHover) {
      this.panel.setHoverUv(null);
    }

    this.panelRefreshAccum += safeDt;
    if (this.panelRefreshAccum >= 0.45) {
      this.panelRefreshAccum = 0;
      this.refreshPanel();
    }
  }

  dispose(): void {
    this.handVisuals.left.dispose();
    this.handVisuals.right.dispose();
    this.ghostHands.left.dispose();
    this.ghostHands.right.dispose();
    this.panel.dispose();
    for (const slot of this.slots) {
      slot.laser.geometry.dispose();
      (slot.laser.material as THREE.Material).dispose();
    }
  }
}
