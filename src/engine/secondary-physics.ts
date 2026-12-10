import * as THREE from 'three';
import type { CharacterRig } from './types';
import { type ClothController, createCloth } from './vendor-cloth/cloth.js';

interface SwayJointState {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  localPitchAxis: THREE.Vector3;
  localRollAxis: THREE.Vector3;
  stiffness: number;
  damping: number;
  limitRad: number;
  /** 측면 방향(+1 좌측 자켓, -1 우측 자켓, 0 후드) */
  sideBias: number;
  /** 앞뒤 방향(+1 전면 자락, -1 후면/후드) */
  frontBias: number;
  angPitch: number;
  velPitch: number;
  angRoll: number;
  velRoll: number;
}

/**
 * 지피짱 v1의 자켓 밑단/후드 스프링 본(Sway_Jacket_*)용 정숙형 감쇠 스프링 솔버.
 * 정지 상태에서는 0.000° 완전 정지, "앗 따거!" 반사 순간의 몸통 가속에만 자연스럽게 흔들린다.
 */
class JacketSwaySolver {
  private joints: SwayJointState[] = [];
  private refBone: THREE.Bone | null;
  private prevPos = new THREE.Vector3();
  private prevVel = new THREE.Vector3();
  private initialized = false;
  private tmpPos = new THREE.Vector3();
  private tmpVel = new THREE.Vector3();
  private tmpAcc = new THREE.Vector3();
  private qPitch = new THREE.Quaternion();
  private qRoll = new THREE.Quaternion();

  constructor(rig: CharacterRig, springSpec: Record<string, any>) {
    this.refBone = rig.canonicalBones.chest ?? rig.canonicalBones.hips;
    const limits: Record<string, number> = springSpec.rotationLimitsDeg ?? {};
    const springs: Array<{ name?: string; joints?: Array<{ node?: string; stiffness?: number; dragForce?: number }> }> =
      Array.isArray(springSpec.springs) ? springSpec.springs : [];

    rig.root.updateMatrixWorld(true);
    const invWorld = new THREE.Quaternion();

    for (const sp of springs) {
      if (!Array.isArray(sp.joints)) continue;
      for (const j of sp.joints) {
        const name = j?.node;
        if (!name || name.endsWith('_end')) continue;
        const rec = rig.bones.get(name);
        if (!rec) continue;

        rec.bone.getWorldQuaternion(invWorld).invert();
        const localPitchAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(invWorld).normalize();
        const localRollAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(invWorld).normalize();

        const lname = name.toLowerCase();
        const sideBias = lname.includes('left') ? 1 : lname.includes('right') ? -1 : 0;
        const frontBias = lname.includes('front') ? 1 : lname.includes('back') || lname.includes('hood') ? -1 : 0;
        const rawStiff = Number(j.stiffness ?? 0.9);
        const rawDrag = Number(j.dragForce ?? 0.42);
        const limitDeg = Math.min(22, Number(limits[name] ?? 18));

        this.joints.push({
          bone: rec.bone,
          restQuat: rec.restQuat.clone(),
          localPitchAxis,
          localRollAxis,
          stiffness: 42 + rawStiff * 26,
          damping: 7.5 + rawDrag * 9.0,
          limitRad: (limitDeg * Math.PI) / 180,
          sideBias,
          frontBias,
          angPitch: 0,
          velPitch: 0,
          angRoll: 0,
          velRoll: 0,
        });
      }
    }
  }

  get hasJoints(): boolean {
    return this.joints.length > 0;
  }

  reset(): void {
    this.initialized = false;
    this.prevVel.set(0, 0, 0);
    for (const j of this.joints) {
      j.angPitch = 0;
      j.velPitch = 0;
      j.angRoll = 0;
      j.velRoll = 0;
      j.bone.quaternion.copy(j.restQuat);
    }
  }

  step(dt: number): void {
    if (this.joints.length === 0 || !this.refBone) return;
    const safeDt = Math.min(0.033, Math.max(0.001, dt));
    this.refBone.getWorldPosition(this.tmpPos);

    if (!this.initialized) {
      this.prevPos.copy(this.tmpPos);
      this.prevVel.set(0, 0, 0);
      this.initialized = true;
      return;
    }

    this.tmpVel.subVectors(this.tmpPos, this.prevPos).divideScalar(safeDt);
    this.tmpAcc.subVectors(this.tmpVel, this.prevVel).divideScalar(safeDt);
    this.prevPos.copy(this.tmpPos);
    this.prevVel.copy(this.tmpVel);

    // 정지 시 미세 부동소수점 노이즈 완전 차단
    const accMag = this.tmpAcc.length();
    if (accMag < 0.02) {
      this.tmpAcc.set(0, 0, 0);
    } else if (accMag > 14) {
      this.tmpAcc.multiplyScalar(14 / accMag);
    }

    for (const j of this.joints) {
      // 몸통 관성 반작용: 수직 움찔(acc.y) 시 자켓 자락이 살짝 바깥으로 들리고, 좌우 회피(acc.x) 시 반대로 흔들림
      const drivePitch = (-this.tmpAcc.z * 0.45 + this.tmpAcc.y * 0.35 * j.frontBias) * 0.55;
      const driveRoll = (this.tmpAcc.x * 0.55 - this.tmpAcc.y * 0.32 * j.sideBias) * 0.55;

      const aP = -j.stiffness * j.angPitch - j.damping * j.velPitch + drivePitch;
      const aR = -j.stiffness * j.angRoll - j.damping * j.velRoll + driveRoll;

      j.velPitch += aP * safeDt;
      j.velRoll += aR * safeDt;
      j.angPitch += j.velPitch * safeDt;
      j.angRoll += j.velRoll * safeDt;

      // 허벅지/몸통 관통 방지를 위해 각도 제한
      if (j.angPitch > j.limitRad) {
        j.angPitch = j.limitRad;
        j.velPitch *= -0.2;
      } else if (j.angPitch < -j.limitRad) {
        j.angPitch = -j.limitRad;
        j.velPitch *= -0.2;
      }
      if (j.angRoll > j.limitRad) {
        j.angRoll = j.limitRad;
        j.velRoll *= -0.2;
      } else if (j.angRoll < -j.limitRad) {
        j.angRoll = -j.limitRad;
        j.velRoll *= -0.2;
      }

      if (
        Math.abs(j.angPitch) < 1e-4 &&
        Math.abs(j.velPitch) < 1e-3 &&
        Math.abs(j.angRoll) < 1e-4 &&
        Math.abs(j.velRoll) < 1e-3
      ) {
        j.angPitch = 0;
        j.velPitch = 0;
        j.angRoll = 0;
        j.velRoll = 0;
        j.bone.quaternion.copy(j.restQuat);
        continue;
      }

      this.qPitch.setFromAxisAngle(j.localPitchAxis, j.angPitch);
      this.qRoll.setFromAxisAngle(j.localRollAxis, j.angRoll);
      j.bone.quaternion.copy(j.restQuat).multiply(this.qPitch).multiply(this.qRoll);
    }
  }
}

export class SecondaryPhysicsController {
  private controller: ClothController | null = null;
  private jacketSway: JacketSwaySolver | null = null;
  private rig: CharacterRig;
  private manifest?: Record<string, any>;
  private simClockMs = 0;

  constructor(rig: CharacterRig, manifest?: Record<string, any>) {
    this.rig = rig;
    this.manifest = manifest;
  }

  async init(): Promise<void> {
    if (this.manifest?.spring && Array.isArray(this.manifest.spring.springs)) {
      const sway = new JacketSwaySolver(this.rig, this.manifest.spring);
      if (sway.hasJoints) this.jacketSway = sway;
    }

    if (!this.rig.bones.has('J_Bip_C_Hips')) return;
    const specs = Array.isArray(this.manifest?.cloth) ? this.manifest.cloth : [];
    const hairPhysics = this.manifest?.hair_physics ?? null;
    if (specs.length === 0 && !hairPhysics && !this.rig.bones.has('J_Sec_L_Bust1')) {
      return;
    }

    // vendor-cloth는 모델이 바인드/레스트 포즈에 있을 때 getBind()로 기준 행렬을 캡처한다.
    const meshes = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    for (const m of this.rig.allMeshes) {
      meshes.set(m, m.material);
    }

    const bones = new Map<string, { bone: THREE.Bone }>();
    for (const [name, rec] of this.rig.bones) {
      bones.set(name, { bone: rec.bone });
    }

    this.controller = await createCloth(
      [['pbr', { root: this.rig.root, bones, meshes }]],
      {
        specs,
        hairPhysics,
        test: false,
        debug: false,
      },
    );
    this.controller.invalidate();
  }

  invalidate(): void {
    this.controller?.invalidate();
    this.jacketSway?.reset();
  }

  /**
   * 초기 포즈 진입 또는 포즈 전환 직후 치마·헤어·자켓을 차분히 안착시킨다.
   */
  settle(steps = 20, stepDt = 1 / 60): void {
    this.jacketSway?.reset();
    if (!this.controller) return;
    this.controller.invalidate();
    for (let i = 0; i < steps; i++) {
      this.simClockMs += stepDt * 1000;
      this.controller.frame('pbr', this.simClockMs, stepDt);
    }
  }

  step(dt: number): void {
    if (this.controller) {
      this.simClockMs += dt * 1000;
      this.controller.frame('pbr', this.simClockMs, dt);
    }
    this.jacketSway?.step(dt);
  }

  dispose(): void {
    // 2차 물리 본의 matrixAutoUpdate 복원
    for (const chain of [...this.rig.skirtChains, ...this.rig.hairChains]) {
      for (const bone of chain) {
        bone.matrixAutoUpdate = true;
      }
    }
    for (const bustName of ['J_Sec_L_Bust1', 'J_Sec_L_Bust2', 'J_Sec_R_Bust1', 'J_Sec_R_Bust2']) {
      const b = this.rig.bones.get(bustName)?.bone;
      if (b) b.matrixAutoUpdate = true;
    }
    this.jacketSway?.reset();
    this.jacketSway = null;
    this.controller = null;
  }
}
