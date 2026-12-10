import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { StockingAudioEngine } from '../audio/stocking-audio';
import type { StockingLegSolver } from '../engine/stocking-solver';
import type { InteractionMode } from '../engine/types';

export interface InteractionCallbacks {
  getMode: () => InteractionMode;
  getSolvers: () => StockingLegSolver[];
  onFirstInteract: () => void;
}

export class StockingPointerController {
  private canvas: HTMLCanvasElement;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private audio: StockingAudioEngine;
  private callbacks: InteractionCallbacks;
  private reticle: HTMLElement | null;

  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private dragPlane = new THREE.Plane();
  private planeHit = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private grabOriginWorld = new THREE.Vector3();
  private grabNormalWorld = new THREE.Vector3();

  private activePointerId: number | null = null;
  private activeSolver: StockingLegSolver | null = null;
  private pointers = new Map<number, { x: number; y: number }>();

  constructor(
    canvas: HTMLCanvasElement,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    audio: StockingAudioEngine,
    reticle: HTMLElement | null,
    callbacks: InteractionCallbacks,
  ) {
    this.canvas = canvas;
    this.camera = camera;
    this.controls = controls;
    this.audio = audio;
    this.reticle = reticle;
    this.callbacks = callbacks;

    this.onPointerDown = this.onPointerDown.bind(this);
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onPointerUp = this.onPointerUp.bind(this);

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
  }

  get currentPinchSolver(): StockingLegSolver | null {
    return this.activeSolver;
  }

  private updateNdc(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private updateReticle(clientX: number, clientY: number, strain: number, tearMode: boolean): void {
    if (!this.reticle) return;
    this.reticle.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) scale(${(1 + strain * 0.45).toFixed(3)})`;
    this.reticle.dataset.active = 'true';
    this.reticle.dataset.mode = tearMode ? 'tear' : 'pull';
    this.reticle.style.setProperty('--strain', strain.toFixed(3));
  }

  private hideReticle(): void {
    if (!this.reticle) return;
    this.reticle.dataset.active = 'false';
  }

  private onPointerDown(e: PointerEvent): void {
    this.audio.unlock();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // 멀티터치(2손가락 이상) 시 카메라 핀치/회전 우선
    if (this.pointers.size >= 2) {
      this.releasePinch();
      this.controls.enabled = true;
      return;
    }

    const mode = this.callbacks.getMode();
    if (mode === 'orbit' || (e.pointerType === 'mouse' && e.button !== 0)) {
      this.controls.enabled = true;
      return;
    }

    const solvers = this.callbacks.getSolvers();
    if (solvers.length === 0) return;

    this.updateNdc(e.clientX, e.clientY);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const meshes = solvers.map((s) => s.meshFront);
    const hits = this.raycaster.intersectObjects(meshes, false);

    if (hits.length === 0) {
      this.controls.enabled = true;
      return;
    }

    const hit = hits[0];
    const solver = solvers.find((s) => s.meshFront === hit.object) ?? null;
    if (!solver) return;

    this.callbacks.onFirstInteract();
    this.activePointerId = e.pointerId;
    this.activeSolver = solver;
    this.controls.enabled = false;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // 합성 이벤트 무시
    }

    this.grabOriginWorld.copy(hit.point);
    if (hit.face) {
      this.grabNormalWorld.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
    } else {
      this.grabNormalWorld.subVectors(this.camera.position, hit.point).normalize();
    }

    this.camera.getWorldDirection(this.camDir);
    this.dragPlane.setFromNormalAndCoplanarPoint(this.camDir.clone().negate(), hit.point);

    solver.beginPinch(hit.point, this.grabNormalWorld, mode === 'tear');
    this.updateReticle(e.clientX, e.clientY, 0, mode === 'tear');
  }

  private onPointerMove(e: PointerEvent): void {
    if (this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (!this.activeSolver || this.activePointerId !== e.pointerId) return;

    this.updateNdc(e.clientX, e.clientY);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    if (this.raycaster.ray.intersectPlane(this.dragPlane, this.planeHit)) {
      // 좌우 드래그에는 외향 법선 당김감을 더해 텐트를 직관적으로 만들고,
      // 상하 드래그(오버니/니하이 윗단 무릎 내리기)는 순수 수직 축 이동이 유지되게 한다.
      if (!this.activeSolver.isCuffSliding) {
        const dx = this.planeHit.x - this.grabOriginWorld.x;
        const dz = this.planeHit.z - this.grabOriginWorld.z;
        const lateralLen = Math.hypot(dx, dz);
        this.planeHit.addScaledVector(this.grabNormalWorld, lateralLen * 0.38);
      }
      this.activeSolver.movePinch(this.planeHit);
    }
    this.updateReticle(
      e.clientX,
      e.clientY,
      this.activeSolver.currentStrainRatio,
      this.callbacks.getMode() === 'tear',
    );
  }

  private onPointerUp(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    if (this.activePointerId === e.pointerId) {
      this.releasePinch();
      this.controls.enabled = true;
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // 무시
      }
    }
  }

  private releasePinch(): void {
    if (this.activeSolver) {
      this.activeSolver.endPinch();
    }
    this.activePointerId = null;
    this.activeSolver = null;
    this.hideReticle();
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
  }
}
