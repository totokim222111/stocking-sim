import * as THREE from 'three';
import { applyDerivedBones } from './character-rig';
import type { CharacterRig, LegSide, PosePresetId, SnapImpactEvent } from './types';

interface BlushSpot {
  pos: THREE.Vector3;
  intensity: number;
  radius: number;
  redness: number;
  decayRate: number;
}

/**
 * 캐릭터 월드 기준 축(+X=캐릭터 좌측/뷰어 우측, +Y=위, +Z=정면)을 각 본 로컬 회전축으로 매핑해
 * 어떤 리그/본 방향이든 일관된 해부학적 가산(Additive) 회전을 적용한다.
 */
class AnatomicalBoneHelper {
  private axes = new Map<THREE.Bone, { pitch: THREE.Vector3; yaw: THREE.Vector3; roll: THREE.Vector3 }>();
  private deltaQuat = new THREE.Quaternion();

  register(bone: THREE.Bone | null): void {
    if (!bone || this.axes.has(bone)) return;
    bone.updateMatrixWorld(true);
    const invWorld = new THREE.Quaternion();
    bone.getWorldQuaternion(invWorld).invert();

    const pitch = new THREE.Vector3(1, 0, 0).applyQuaternion(invWorld).normalize();
    const yaw = new THREE.Vector3(0, 1, 0).applyQuaternion(invWorld).normalize();
    const roll = new THREE.Vector3(0, 0, 1).applyQuaternion(invWorld).normalize();
    this.axes.set(bone, { pitch, yaw, roll });
  }

  addDelta(bone: THREE.Bone | null, pitchDeg: number, yawDeg: number, rollDeg: number): void {
    if (!bone) return;
    const ax = this.axes.get(bone);
    if (!ax) return;
    const DEG = Math.PI / 180;
    if (Math.abs(pitchDeg) > 1e-4) {
      this.deltaQuat.setFromAxisAngle(ax.pitch, pitchDeg * DEG);
      bone.quaternion.multiply(this.deltaQuat);
    }
    if (Math.abs(yawDeg) > 1e-4) {
      this.deltaQuat.setFromAxisAngle(ax.yaw, yawDeg * DEG);
      bone.quaternion.multiply(this.deltaQuat);
    }
    if (Math.abs(rollDeg) > 1e-4) {
      this.deltaQuat.setFromAxisAngle(ax.roll, rollDeg * DEG);
      bone.quaternion.multiply(this.deltaQuat);
    }
  }
}

interface PoseAngles {
  hipShiftX: number; // meters at scale 1
  hipYaw: number;
  hipRoll: number;
  spinePitch: number;
  spineRoll: number;
  chestPitch: number;
  neckYaw: number;
  headPitch: number;
  headYaw: number;
  headRoll: number;
  shoulderDrop: number;
  upperArmLPitch: number;
  upperArmLYaw: number;
  upperArmLRoll: number;
  lowerArmLPitch: number;
  lowerArmLRoll: number;
  upperArmRPitch: number;
  upperArmRYaw: number;
  upperArmRRoll: number;
  lowerArmRPitch: number;
  lowerArmRRoll: number;
  upperLegLPitch: number;
  upperLegLYaw: number;
  upperLegLRoll: number;
  lowerLegLPitch: number;
  footLPitch: number;
  footLYaw: number;
  upperLegRPitch: number;
  upperLegRYaw: number;
  upperLegRRoll: number;
  lowerLegRPitch: number;
  footRPitch: number;
  footRYaw: number;
}

const ZERO_POSE: PoseAngles = {
  hipShiftX: 0,
  hipYaw: 0,
  hipRoll: 0,
  spinePitch: 0,
  spineRoll: 0,
  chestPitch: 0,
  neckYaw: 0,
  headPitch: 0,
  headYaw: 0,
  headRoll: 0,
  shoulderDrop: 0,
  upperArmLPitch: 0,
  upperArmLYaw: 0,
  upperArmLRoll: 0,
  lowerArmLPitch: 0,
  lowerArmLRoll: 0,
  upperArmRPitch: 0,
  upperArmRYaw: 0,
  upperArmRRoll: 0,
  lowerArmRPitch: 0,
  lowerArmRRoll: 0,
  upperLegLPitch: 0,
  upperLegLYaw: 0,
  upperLegLRoll: 0,
  lowerLegLPitch: 0,
  footLPitch: 0,
  footLYaw: 0,
  upperLegRPitch: 0,
  upperLegRYaw: 0,
  upperLegRRoll: 0,
  lowerLegRPitch: 0,
  footRPitch: 0,
  footRYaw: 0,
};

/**
 * 기본 서기('stand')는 첨부 레퍼런스 사진과 같은 조신한 3/4 스탠딩 자세:
 * - 왼쪽 뒷다리(L)로 단정하게 체중을 지지하고, 오른쪽 앞다리(R)를 살짝 앞으로 내밀며 무릎을 부드럽게 굽혀
 *   양 허벅지와 무릎이 자연스럽게 모이면서 우아한 S자 실루엣을 만든다.
 * - 팔은 몸통 옆으로 차분히 내려 치마 앞·측면에 조신하게 둔다.
 */
const POSE_LIBRARY: Record<PosePresetId, PoseAngles> = {
  stand: {
    ...ZERO_POSE,
    hipShiftX: 0.014,
    hipYaw: -11,
    hipRoll: 2.6,
    spinePitch: -1.2,
    spineRoll: -2.0,
    chestPitch: -0.8,
    neckYaw: 4.5,
    headPitch: 2.2,
    headYaw: 6.5,
    headRoll: 2.2,
    shoulderDrop: 3.5,
    // 팔을 치마 바깥쪽에 여유 있게 두고 부드럽게 굽혀 치마 관통 차단
    upperArmLPitch: -5,
    upperArmLYaw: -6,
    upperArmLRoll: -9.5,
    lowerArmLPitch: -14,
    lowerArmLRoll: -2,
    upperArmRPitch: -6,
    upperArmRYaw: 6,
    upperArmRRoll: 9.5,
    lowerArmRPitch: -15,
    lowerArmRRoll: 2,
    // 지지하는 뒷다리(L, 뷰어 우측): 곧게 펴고 안쪽으로 단정히 모음
    upperLegLPitch: 3.5,
    upperLegLYaw: -3.5,
    upperLegLRoll: -4.0,
    lowerLegLPitch: 3.5,
    footLPitch: -6.0,
    footLYaw: -2,
    // 앞쪽 조신하게 굽힌 다리(R, 뷰어 좌측): 허벅지를 살짝 앞으로 내밀고 안쪽 밀착 + 우아한 무릎 굴곡 + 발등 아치
    upperLegRPitch: -15.0,
    upperLegRYaw: 8.5,
    upperLegRRoll: 6.4,
    lowerLegRPitch: 23.5,
    footRPitch: 12.5,
    footRYaw: 3,
  },
  close_knees: {
    ...ZERO_POSE,
    hipShiftX: 0,
    hipYaw: 0,
    hipRoll: 0,
    spinePitch: 1.8,
    chestPitch: 0.8,
    headPitch: 2.5,
    shoulderDrop: 3.5,
    upperArmLPitch: -6,
    upperArmLYaw: -14,
    upperArmLRoll: -15,
    lowerArmLPitch: -18,
    lowerArmLRoll: -8,
    upperArmRPitch: -6,
    upperArmRYaw: 14,
    upperArmRRoll: 15,
    lowerArmRPitch: -18,
    lowerArmRRoll: 8,
    upperLegLPitch: -3.5,
    upperLegLYaw: -5.5,
    upperLegLRoll: -5.2,
    lowerLegLPitch: 6.5,
    footLPitch: -2.5,
    upperLegRPitch: -3.5,
    upperLegRYaw: 5.5,
    upperLegRRoll: 5.2,
    lowerLegRPitch: 6.5,
    footRPitch: -2.5,
  },
  straight: {
    ...ZERO_POSE,
    hipShiftX: 0,
    spinePitch: -0.5,
    shoulderDrop: 3.0,
    upperArmLPitch: -3,
    upperArmLYaw: -8,
    upperArmLRoll: -13,
    lowerArmLPitch: -10,
    lowerArmLRoll: -4,
    upperArmRPitch: -3,
    upperArmRYaw: 8,
    upperArmRRoll: 13,
    lowerArmRPitch: -10,
    lowerArmRRoll: 4,
    upperLegLPitch: 0,
    upperLegLRoll: -2.2,
    lowerLegLPitch: 1.5,
    footLPitch: -1.5,
    upperLegRPitch: 0,
    upperLegRRoll: 2.2,
    lowerLegRPitch: 1.5,
    footRPitch: -1.5,
  },
  sit: {
    ...ZERO_POSE,
  },
};

interface ReflexChannel {
  /** 현재 출력 값 (0..1+) */
  val: number;
  /** 피크 유지 잔여 시간(초) */
  hold: number;
  /** 목표 피크 강도 */
  peak: number;
  /** 상승 중 여부 */
  rising: boolean;
}

function makeReflex(): ReflexChannel {
  return { val: 0, hold: 0, peak: 0, rising: false };
}

export class CharacterReactionController {
  private rig: CharacterRig;
  private boneHelper = new AnatomicalBoneHelper();
  private mixer: THREE.AnimationMixer;
  private sitAction: THREE.AnimationAction | null = null;
  private sitAnimatedBones = new Set<string>();
  private sitFrozenQuats = new Map<string, THREE.Quaternion>();
  private sitFrozenPos = new Map<string, THREE.Vector3>();
  private sitSampled = false;

  private pose: PosePresetId = 'stand';
  private curPose: PoseAngles = { ...POSE_LIBRARY.stand };

  // 탄도형(Ballistic) "앗 따거!" 반사 채널 — 진동/부들거림 없이 튀듯 반응 후 매끈하게 복귀
  private reflexLegL = makeReflex();
  private reflexLegR = makeReflex();
  private reflexBody = makeReflex();
  private reflexHead = makeReflex();
  private lastHitSide: LegSide = 'R';
  private lastHitStrength = 0;

  // 타격 피부 파동(단기 감쇠 리플)
  private impactWavePos = new THREE.Vector3(0, -10, 0);
  private impactWaveSide = 0;
  private impactWaveAmp = 0;
  private impactWaveTime = 0;
  private impactWaveRadius = 0.055;

  private winceAmount = 0;
  private breathTime = 0;
  private blinkTimer = 3.8;
  private blinkValue = 0;

  private blushSpots: BlushSpot[] = [];
  private restMinFootY = 0.03;
  private poseGroundOffsetY = 0;
  private groundDirty = true;

  constructor(rig: CharacterRig, motionClips: THREE.AnimationClip[] = []) {
    this.rig = rig;
    const cb = rig.canonicalBones;
    for (const b of [
      cb.hips,
      cb.spine,
      cb.chest,
      cb.upperChest,
      cb.neck,
      cb.head,
      cb.upperLegL,
      cb.lowerLegL,
      cb.footL,
      cb.toeL,
      cb.upperLegR,
      cb.lowerLegR,
      cb.footR,
      cb.toeR,
      cb.shoulderL,
      cb.upperArmL,
      cb.lowerArmL,
      cb.shoulderR,
      cb.upperArmR,
      cb.lowerArmR,
    ]) {
      this.boneHelper.register(b);
    }

    this.refreshFloorReference();

    this.mixer = new THREE.AnimationMixer(rig.root);
    const sitClip = motionClips.find((c) => /sitting_idle/i.test(c.name)) ?? null;
    if (sitClip) {
      for (const track of sitClip.tracks) {
        const { nodeName } = THREE.PropertyBinding.parseTrackName(track.name);
        if (nodeName) this.sitAnimatedBones.add(nodeName);
      }
      this.sitAction = this.mixer.clipAction(sitClip);
      this.sitAction.play();
      // 앉기 포즈 1프레임을 미리 깔끔하게 스냅샷해 떨림 없는 정적 착석 포즈로 사용
      this.mixer.setTime(0.05);
      for (const name of this.sitAnimatedBones) {
        const rec = this.rig.bones.get(name);
        if (!rec) continue;
        this.sitFrozenQuats.set(name, rec.bone.quaternion.clone());
        this.sitFrozenPos.set(name, rec.bone.position.clone());
      }
      this.sitSampled = true;
      this.sitAction.stop();
      // 바로 레스트 포즈로 복원
      this.restoreRestPose();
    }

    // 시작하자마자 기본 자세('stand')로 즉시 안착시켜 프레임 0 떨림/보간 점프 방지
    this.applyBasePoseImmediate();
  }

  get breathPhase(): number {
    return this.breathTime;
  }

  get blushCount(): number {
    return this.blushSpots.length;
  }

  get maxBlushIntensity(): number {
    let m = 0;
    for (const s of this.blushSpots) {
      if (s.intensity > m) m = s.intensity;
    }
    return m;
  }

  get activeFlinchAmount(): number {
    return Math.max(this.reflexBody.val, this.reflexLegL.val, this.reflexLegR.val);
  }

  clearBlush(): void {
    this.blushSpots.length = 0;
    const uPos = this.rig.skinUniforms.uBlushPos.value;
    const uInfo = this.rig.skinUniforms.uBlushInfo.value;
    for (let i = 0; i < 8; i++) {
      uPos[i].set(0, -10, 0);
      uInfo[i].set(0, 0.04, 0, 0);
    }
  }

  refreshFloorReference(): void {
    const cb = this.rig.canonicalBones;
    this.rig.root.updateMatrixWorld(true);
    const footRefs = [cb.toeL, cb.toeR, cb.footL, cb.footR].filter(Boolean) as THREE.Bone[];
    if (footRefs.length > 0) {
      let minY = Infinity;
      const p = new THREE.Vector3();
      for (const fb of footRefs) {
        fb.getWorldPosition(p);
        if (p.y < minY) minY = p.y;
      }
      if (Number.isFinite(minY)) this.restMinFootY = minY;
    }
    this.groundDirty = true;
  }

  restoreRestPose(): void {
    for (const rec of this.rig.bones.values()) {
      rec.bone.quaternion.copy(rec.restQuat);
      rec.bone.position.copy(rec.restPos);
    }
    applyDerivedBones(this.rig);
    this.rig.root.updateMatrixWorld(true);
  }

  setPose(pose: PosePresetId, immediate = false): void {
    if (this.pose === pose && !immediate) return;
    this.pose = pose;
    this.groundDirty = true;
    if (immediate) {
      this.curPose = { ...POSE_LIBRARY[pose] };
      this.applyBasePoseImmediate();
    }
  }

  private applyBasePoseImmediate(): void {
    this.curPose = { ...POSE_LIBRARY[this.pose] };
    this.groundDirty = true;
    this.update(0.016, null, 0);
  }

  /**
   * 찰싹 타격 순간 튀듯 나오는 탄도형 "앗 따거!" 전신 반사.
   * 느린 사인 진동 대신 ~45ms 급상승 -> 짧은 찡그림 유지 -> 임계감쇠로 깔끔히 원위치 복귀한다.
   */
  onSnapImpact(event: SnapImpactEvent): void {
    const baseP = Math.min(1.25, Math.max(0.18, event.intensity * (event.slapStrength || 1)));
    const isKneehigh = event.styleMode === 'kneehigh';
    const p = Math.min(1.35, baseP * (isKneehigh ? 1.18 : 1.0));

    this.lastHitSide = event.side;
    this.lastHitStrength = p;

    const hitLeg = event.side === 'L' ? this.reflexLegL : this.reflexLegR;
    hitLeg.peak = Math.max(hitLeg.peak, p);
    hitLeg.rising = true;
    hitLeg.hold = 0.065;

    this.reflexBody.peak = Math.max(this.reflexBody.peak, p);
    this.reflexBody.rising = true;
    this.reflexBody.hold = 0.085;

    this.reflexHead.peak = Math.max(this.reflexHead.peak, p);
    this.reflexHead.rising = true;
    this.reflexHead.hold = 0.13;

    // 찡그림 표정 (순간 꽉 감는 눈 + 살짝 찌푸린 미간)
    this.winceAmount = Math.min(1, Math.max(this.winceAmount, 0.45 + p * 0.55));

    // 허벅지 타격 파동 (0.20초 짧은 탄성 리플)
    const scale = this.rig.metrics.scale;
    this.impactWavePos.set(...event.worldPos);
    this.impactWaveSide = event.side === 'L' ? 1 : -1;
    this.impactWaveAmp = Math.min(1.3, 0.35 + p * 0.75);
    this.impactWaveTime = 0;
    this.impactWaveRadius = (0.048 + p * 0.025) * scale;

    // 피부 타격 홍조: 니하이삭스는 강하게 튕기면 더 선명하고 붉게 오래 남는다
    const blushIntensity = isKneehigh
      ? Math.min(1.0, 0.48 + p * 0.52)
      : Math.min(0.75, 0.24 + p * 0.42);
    const blushRadius = (isKneehigh ? 0.056 + p * 0.032 : 0.042 + p * 0.022) * scale;
    const redness = isKneehigh ? 1.0 : 0.52;
    const decayRate = isKneehigh ? 0.065 : 0.15;

    this.blushSpots.unshift({
      pos: new THREE.Vector3(...event.worldPos),
      intensity: blushIntensity,
      radius: blushRadius,
      redness,
      decayRate,
    });
    if (this.blushSpots.length > 8) this.blushSpots.length = 8;
  }

  private stepReflex(ch: ReflexChannel, riseRate: number, decayRate: number, dt: number): void {
    if (ch.rising) {
      ch.val += (ch.peak - ch.val) * Math.min(1, riseRate * dt);
      if (ch.peak - ch.val < 0.03 * Math.max(0.2, ch.peak)) {
        ch.val = ch.peak;
        ch.rising = false;
      }
    } else if (ch.hold > 0) {
      ch.hold = Math.max(0, ch.hold - dt);
    } else if (ch.val > 0) {
      ch.val *= Math.exp(-decayRate * dt);
      if (ch.val < 0.0015) {
        ch.val = 0;
        ch.peak = 0;
      }
    }
  }

  private setMorph(name: string, value: number): void {
    const bindings = this.rig.morphBindings.get(name);
    if (!bindings) return;
    for (const { mesh, index } of bindings) {
      if (mesh.morphTargetInfluences) {
        mesh.morphTargetInfluences[index] = value;
      }
    }
  }

  private applyPoseBones(p: PoseAngles, scale: number): void {
    const cb = this.rig.canonicalBones;
    if (cb.hips) {
      cb.hips.position.x += p.hipShiftX * scale;
      this.boneHelper.addDelta(cb.hips, 0, p.hipYaw, p.hipRoll);
    }
    this.boneHelper.addDelta(cb.spine, p.spinePitch, 0, p.spineRoll);
    this.boneHelper.addDelta(cb.chest, p.chestPitch, 0, 0);
    this.boneHelper.addDelta(cb.neck, 0, p.neckYaw, 0);
    this.boneHelper.addDelta(cb.head, p.headPitch, p.headYaw, p.headRoll);

    this.boneHelper.addDelta(cb.shoulderL, 0, 0, p.shoulderDrop);
    this.boneHelper.addDelta(cb.shoulderR, 0, 0, -p.shoulderDrop);
    this.boneHelper.addDelta(cb.upperArmL, p.upperArmLPitch, p.upperArmLYaw, p.upperArmLRoll);
    this.boneHelper.addDelta(cb.lowerArmL, p.lowerArmLPitch, 0, p.lowerArmLRoll);
    this.boneHelper.addDelta(cb.upperArmR, p.upperArmRPitch, p.upperArmRYaw, p.upperArmRRoll);
    this.boneHelper.addDelta(cb.lowerArmR, p.lowerArmRPitch, 0, p.lowerArmRRoll);

    this.boneHelper.addDelta(cb.upperLegL, p.upperLegLPitch, p.upperLegLYaw, p.upperLegLRoll);
    this.boneHelper.addDelta(cb.lowerLegL, p.lowerLegLPitch, 0, 0);
    this.boneHelper.addDelta(cb.footL, p.footLPitch, p.footLYaw, 0);

    this.boneHelper.addDelta(cb.upperLegR, p.upperLegRPitch, p.upperLegRYaw, p.upperLegRRoll);
    this.boneHelper.addDelta(cb.lowerLegR, p.lowerLegRPitch, 0, 0);
    this.boneHelper.addDelta(cb.footR, p.footRPitch, p.footRYaw, 0);
  }

  update(dt: number, _activeStrainSide: LegSide | null, _activeStrainNorm: number): void {
    const safeDt = Math.min(0.033, Math.max(0.001, dt));
    // 아주 느리고 차분한 상체 미세 호흡(0.22Hz = 4.5초 주기)만 유지해 가만히 있을 때 완전 안정
    this.breathTime += safeDt * 1.38;

    // 1. 매 프레임 깨끗한 기준 포즈에서 출발 (회전 누적·모캡 지터 원천 차단)
    const useSitBase = this.pose === 'sit' && this.sitSampled;
    for (const [name, rec] of this.rig.bones) {
      if (name.startsWith('J_Sec_') || name.startsWith('J_Adj_') || name.startsWith('Sway_')) continue;
      if (useSitBase && this.sitAnimatedBones.has(name)) {
        const q = this.sitFrozenQuats.get(name);
        const p = this.sitFrozenPos.get(name);
        if (q) rec.bone.quaternion.copy(q);
        if (p) rec.bone.position.copy(p);
      } else {
        rec.bone.quaternion.copy(rec.restQuat);
        rec.bone.position.copy(rec.restPos);
      }
    }

    // 2. 포즈 각도 부드럽게 보간
    const targetPose = POSE_LIBRARY[this.pose];
    const poseLerp = 1 - Math.exp(-9 * safeDt);
    let poseDeltaMax = 0;
    (Object.keys(targetPose) as Array<keyof PoseAngles>).forEach((k) => {
      const diff = targetPose[k] - this.curPose[k];
      if (Math.abs(diff) > 1e-4) {
        this.curPose[k] += diff * poseLerp;
        if (Math.abs(diff) > poseDeltaMax) poseDeltaMax = Math.abs(diff);
      } else {
        this.curPose[k] = targetPose[k];
      }
    });
    if (poseDeltaMax > 0.01) this.groundDirty = true;

    const scale = this.rig.metrics.scale;
    const cb = this.rig.canonicalBones;

    // 3. 기본 포즈 먼저 적용 + 정적 바닥 접지 계산 (움찔 반동과 피드백 간섭 없음!)
    this.applyPoseBones(this.curPose, scale);

    if (cb.hips) {
      if (this.groundDirty) {
        this.rig.root.updateMatrixWorld(true);
        const footRefs = [cb.toeL, cb.toeR, cb.footL, cb.footR].filter(Boolean) as THREE.Bone[];
        if (footRefs.length > 0) {
          let minFootY = Infinity;
          const p = new THREE.Vector3();
          for (const fb of footRefs) {
            fb.getWorldPosition(p);
            if (p.y < minFootY) minFootY = p.y;
          }
          this.poseGroundOffsetY = (this.restMinFootY - minFootY) / Math.max(0.1, this.rig.root.scale.y);
        }
        if (poseDeltaMax <= 0.01) this.groundDirty = false;
      }
      cb.hips.position.y += this.poseGroundOffsetY;
    }

    // 4. 탄도형 "앗 따거!" 반사 채널 업데이트 (45ms 급반사 -> 매끄러운 임계감쇠 복귀)
    this.stepReflex(this.reflexLegL, 58, 6.2, safeDt);
    this.stepReflex(this.reflexLegR, 58, 6.2, safeDt);
    this.stepReflex(this.reflexBody, 44, 4.8, safeDt);
    this.stepReflex(this.reflexHead, 38, 3.9, safeDt);

    const rL = this.reflexLegL.val;
    const rR = this.reflexLegR.val;
    const rBody = this.reflexBody.val;
    const rHead = this.reflexHead.val;
    const sign = this.lastHitSide === 'L' ? 1 : -1;

    // 5. 아주 미세한 가슴 호흡(정지 시 0.2° 미만, 다리/골반/머리 영향 0)
    const gentleBreath = Math.sin(this.breathTime);
    this.boneHelper.addDelta(cb.chest, gentleBreath * 0.22, 0, 0);
    this.boneHelper.addDelta(cb.upperChest, gentleBreath * 0.14, 0, 0);

    // 6. 전신 연동 "앗 따거!" 움츠림 가산 적용 (당기는 동안은 0 -> 찰싹 맞은 순간만 튀듯 반응!)
    if (rBody > 1e-4 || rL > 1e-4 || rR > 1e-4 || rHead > 1e-4) {
      if (cb.hips) {
        // 맞은 반대쪽으로 살짝 회피 이동(5~8mm) + 순간 살짝 움츠림(4~6mm)
        cb.hips.position.x -= sign * rBody * 0.0068 * scale;
        cb.hips.position.y -= rBody * 0.0048 * scale;
        this.boneHelper.addDelta(cb.hips, rBody * 1.4, sign * rBody * 3.8, sign * rBody * 3.2);
      }

      // 상체: 순간 움츠림 + 맞은 쪽으로 살짝 비틀기
      this.boneHelper.addDelta(cb.spine, rBody * 3.2, sign * rBody * 2.4, -sign * rBody * 1.5);
      this.boneHelper.addDelta(cb.chest, rBody * 2.4, sign * rBody * 2.8, 0);
      this.boneHelper.addDelta(cb.upperChest, rBody * 1.4, 0, 0);

      // 어깨 들썩 + 양팔 순간 움찔 (치마 바깥·앞쪽으로 살짝 들리며 관통 없이 자연스러운 놀람 자세)
      this.boneHelper.addDelta(cb.shoulderL, -rBody * 1.8, 0, -rBody * 5.8);
      this.boneHelper.addDelta(cb.shoulderR, -rBody * 1.8, 0, rBody * 5.8);
      this.boneHelper.addDelta(cb.upperArmL, -rBody * 7.5, -rBody * 4.5, rBody * 3.8);
      this.boneHelper.addDelta(cb.upperArmR, -rBody * 7.5, rBody * 4.5, -rBody * 3.8);
      this.boneHelper.addDelta(cb.lowerArmL, -rBody * 12.0, 0, 0);
      this.boneHelper.addDelta(cb.lowerArmR, -rBody * 12.0, 0, 0);

      // 목·머리: 맞은 허벅지 쪽을 순간 깜짝 내려다봄 -> HairSpringSolver 찰랑임 연동
      this.boneHelper.addDelta(cb.neck, rHead * 3.4, sign * rHead * 3.2, -sign * rHead * 1.6);
      this.boneHelper.addDelta(cb.head, rHead * 6.8, sign * rHead * 5.8, -sign * rHead * 2.4);

      // 맞은 다리: 앗 따거! 순간 움찔 (허벅지 살짝 당김 + 안쪽 모음 + 무릎 반사 굴곡 + 발끝 움츠림)
      if (rL > 1e-4) {
        this.boneHelper.addDelta(cb.upperLegL, -rL * 4.8, -rL * 3.2, -rL * 4.2);
        this.boneHelper.addDelta(cb.lowerLegL, rL * 8.6, 0, 0);
        this.boneHelper.addDelta(cb.footL, rL * 6.5, 0, 0);
        this.boneHelper.addDelta(cb.toeL, rL * 11.0, 0, 0);
      }
      if (rR > 1e-4) {
        this.boneHelper.addDelta(cb.upperLegR, -rR * 4.8, rR * 3.2, rR * 4.2);
        this.boneHelper.addDelta(cb.lowerLegR, rR * 8.6, 0, 0);
        this.boneHelper.addDelta(cb.footR, rR * 6.5, 0, 0);
        this.boneHelper.addDelta(cb.toeR, rR * 11.0, 0, 0);
      }

      // 반대 지지 다리: 아주 미세한 충격 흡수 굴곡 (체중 지탱)
      const oppAbsorb = rBody * 0.35;
      if (this.lastHitSide === 'L' && rR < 0.05) {
        this.boneHelper.addDelta(cb.lowerLegR, oppAbsorb * 3.8, 0, 0);
        this.boneHelper.addDelta(cb.footR, -oppAbsorb * 2.2, 0, 0);
      } else if (this.lastHitSide === 'R' && rL < 0.05) {
        this.boneHelper.addDelta(cb.lowerLegL, oppAbsorb * 3.8, 0, 0);
        this.boneHelper.addDelta(cb.footL, -oppAbsorb * 2.2, 0, 0);
      }
    }

    // 7. 표정 찡그림 & 자연스러운 눈 깜빡임
    this.winceAmount = Math.max(0, this.winceAmount - safeDt * 1.45);
    this.blinkTimer -= safeDt;
    if (this.blinkTimer <= 0) {
      this.blinkTimer = 3.5 + Math.random() * 3.2;
    }
    const blinkWindow = this.blinkTimer < 0.14 ? Math.sin((this.blinkTimer / 0.14) * Math.PI) : 0;
    this.blinkValue = Math.max(blinkWindow, Math.min(1, this.winceAmount * 0.95));

    this.setMorph('blink', this.blinkValue);
    this.setMorph('sorrow', this.winceAmount * 0.65);
    this.setMorph('ih', this.winceAmount * 0.24);

    // 8. Fan50/75 파생 본 갱신 & 행렬 업데이트
    applyDerivedBones(this.rig);
    this.rig.root.updateMatrixWorld(true);

    // 9. 피부 타격 파동(Impact Ripple) 및 홍조 유니폼 업로드
    if (this.impactWaveAmp > 0.002) {
      this.impactWaveTime += safeDt;
      const env = Math.exp(-this.impactWaveTime * 15.0);
      // 타격 직후 안쪽 움푹 눌림(-) -> 약한 반발(+) -> 0 소멸
      const wave = -Math.cos(this.impactWaveTime * 34.0) * env * this.impactWaveAmp * 0.0034 * scale;
      this.rig.skinUniforms.uImpactPos.value.copy(this.impactWavePos);
      this.rig.skinUniforms.uImpactInfo.value.set(wave, this.impactWaveRadius, this.impactWaveSide, 0);
      if (env < 0.01) {
        this.impactWaveAmp = 0;
        this.rig.skinUniforms.uImpactInfo.value.set(0, 0.05, 0, 0);
      }
    } else {
      this.rig.skinUniforms.uImpactInfo.value.set(0, 0.05, 0, 0);
    }

    const uPos = this.rig.skinUniforms.uBlushPos.value;
    const uInfo = this.rig.skinUniforms.uBlushInfo.value;
    for (let i = this.blushSpots.length - 1; i >= 0; i--) {
      const sp = this.blushSpots[i];
      sp.intensity -= safeDt * sp.decayRate;
      if (sp.intensity <= 0.004) {
        this.blushSpots.splice(i, 1);
      }
    }
    for (let i = 0; i < 8; i++) {
      const spot = this.blushSpots[i];
      if (spot) {
        uPos[i].copy(spot.pos);
        uInfo[i].set(spot.intensity, spot.radius, spot.redness, 0);
      } else {
        uPos[i].set(0, -10, 0);
        uInfo[i].set(0, 0.04, 0, 0);
      }
    }
  }
}
