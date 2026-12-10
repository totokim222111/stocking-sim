import * as THREE from 'three';
import { ClothSolver, HIPS, capsuleData } from './cloth_core.js';

function armatureOf(model) {
  let bone = model.bones.get(HIPS).bone;
  while (bone.parent?.isBone) bone = bone.parent;
  return bone.parent ?? model.root;
}

function getBind(model, armature) {
  model.root.updateMatrixWorld(true);
  const inverse = armature.matrixWorld.clone().invert();
  const armPos = new THREE.Vector3();
  const armQuat = new THREE.Quaternion();
  const armScale = new THREE.Vector3();
  armature.matrixWorld.decompose(armPos, armQuat, armScale);
  const unscaledInverse = new THREE.Matrix4().compose(armPos, armQuat, new THREE.Vector3(1, 1, 1)).invert();
  const bind = {};
  const matrix = new THREE.Matrix4();
  for (const [name, { bone }] of model.bones) bind[name] = matrix.multiplyMatrices(inverse, bone.matrixWorld).toArray();
  const seen = new Set();
  for (const mesh of model.meshes.keys()) {
    if (!mesh.isSkinnedMesh) continue;
    mesh.skeleton.bones.forEach((bone, i) => {
      if (seen.has(bone.name)) return;
      seen.add(bone.name);
      matrix.copy(mesh.skeleton.boneInverses[i]).invert().premultiply(unscaledInverse);
      bind[bone.name] = matrix.toArray();
    });
  }
  return bind;
}

function taperedCapsule() {
  const geometry = new THREE.BufferGeometry();
  const sides = 16, endBands = 5;
  const profile = [];
  for (let i = 0; i <= endBands; i++) {
    const angle = i/endBands*Math.PI/2 - Math.PI/2;
    profile.push([0, Math.sin(angle), Math.cos(angle)]);
  }
  for (let i = 0; i <= endBands; i++) {
    const angle = i/endBands*Math.PI/2;
    profile.push([1, Math.sin(angle), Math.cos(angle)]);
  }
  const ringCount = profile.length;
  const data = new THREE.BufferAttribute(new Float32Array(ringCount*sides*3), 3);
  geometry.setAttribute('position', data);
  const indices = [];
  for (let r = 0; r < ringCount - 1; r++) {
    for (let j = 0; j < sides; j++) {
      const a = r*sides + j, b = r*sides + (j + 1) % sides;
      indices.push(a, a + sides, b, b, a + sides, b + sides);
    }
  }
  geometry.setIndex(indices);
  const axis = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
  const circle = Array.from({ length: sides }, (_, j) => {
    const theta = j/sides*Math.PI*2;
    return [Math.cos(theta), Math.sin(theta)];
  });
  return {
    geometry,
    update(capsule, margin, spec) {
      const [ax, ay, az, bx, by, bz, ra, rb] = capsule;
      const cap = capsuleData(capsule, margin, spec);
      axis.fromArray(cap.axis);
      const { su = 1, sv = 1 } = cap.ellipse ?? {};
      if (cap.ellipse) {
        u.fromArray(cap.ellipse.u);
        v.fromArray(cap.ellipse.v);
      } else {
        u.set(Math.abs(axis.x) < 0.9 ? 1 : 0, Math.abs(axis.x) < 0.9 ? 0 : 1, 0);
        u.cross(axis).normalize();
        v.crossVectors(axis, u);
      }
      let index = 0;
      for (const [end, localY, localR] of profile) {
        const radius = (end ? rb : ra) + margin;
        const cx = (end ? bx : ax) + localY*radius*axis.x;
        const cy = (end ? by : ay) + localY*radius*axis.y;
        const cz = (end ? bz : az) + localY*radius*axis.z;
        for (const [cos, sin] of circle) {
          const radial = radius*localR;
          const ru = radial*cos*su, rv = radial*sin*sv;
          data.setXYZ(index++, cx + ru*u.x + rv*v.x, cy + ru*u.y + rv*v.y, cz + ru*u.z + rv*v.z);
        }
      }
      data.needsUpdate = true;
    },
  };
}

function makeDebug(armature, solver, showCapsules) {
  const group = new THREE.Group();
  group.name = 'cloth-debug';
  armature.add(group);
  const geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(solver.edges.length*6), 3);
  geometry.setAttribute('position', positions);
  const grid = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: 0xffc160, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  grid.name = 'cloth-grid';
  grid.frustumCulled = false;
  grid.renderOrder = 6;
  group.add(grid);
  const material = new THREE.MeshBasicMaterial({
    color: 0x5be5f0, opacity: 0.23, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const capsules = (showCapsules ? solver.spec.colliders : []).map(({ id }) => {
    const model = taperedCapsule();
    const mesh = new THREE.Mesh(model.geometry, material);
    mesh.name = 'cloth-capsule-' + id;
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    group.add(mesh);
    return model;
  });
  return () => {
    let i = 0;
    for (const [a, b] of solver.edges) {
      positions.setXYZ(i++, ...solver.x[a]);
      positions.setXYZ(i++, ...solver.x[b]);
    }
    positions.needsUpdate = true;
    capsules.forEach((cap, i) => cap.update(solver.capsules[i], solver.params.margin, solver.spec.colliders[i]));
  };
}

class HairSpringSolver {
  constructor(model, spec, armature, bind) {
    this.model = model;
    this.spec = spec;
    this.armature = armature;
    this.substeps = spec.substeps ?? 6;
    this.gravityWorld = new THREE.Vector3(...(spec.gravity ?? [0, -9.81, 0]));
    this.simTime = 0;

    // Build all colliders indexed by id
    this.colliders = (spec.colliders ?? [])
      .filter(c => model.bones.has(c.bone) && bind[c.bone])
      .map(c => {
        const bm = new THREE.Matrix4().fromArray(bind[c.bone]);
        const bindScale = Math.cbrt(Math.abs(bm.determinant())) || 1;
        return {
          ...c,
          boneObj: model.bones.get(c.bone).bone,
          localA: new THREE.Vector3(...c.a),
          localB: new THREE.Vector3(...c.b),
          bindScale,
          wA: new THREE.Vector3(),
          wB: new THREE.Vector3(),
          effRa: c.ra,
          effRb: c.rb,
        };
      });
    this.colliderMap = new Map(this.colliders.map(c => [c.id, c]));

    // Character chest frame calibrated via relative bind rotation (fixes inverted Blender bone Z/X axes!)
    const chestName = model.bones.has('J_Bip_C_UpperChest') ? 'J_Bip_C_UpperChest'
      : (model.bones.has('J_Bip_C_Chest') ? 'J_Bip_C_Chest' : null);
    this.chestBone = chestName ? model.bones.get(chestName).bone : null;
    this.chestBindQuatInv = new THREE.Quaternion();
    if (chestName && bind[chestName]) {
      const cm = new THREE.Matrix4().fromArray(bind[chestName]);
      this.chestBindQuatInv.setFromRotationMatrix(cm).invert();
    }

    // Head linear & angular velocity tracker for crisp stride/turn inertial follow-through ("찰랑임")
    this.headBone = model.bones.get('J_Bip_C_Head')?.bone ?? null;
    this.prevHeadPos = new THREE.Vector3();
    this.prevHeadQuat = new THREE.Quaternion();
    this.headVel = new THREE.Vector3();
    this.headYawRate = 0;
    this.hasPrevHead = false;
    this.motionEnergy = 0;

    this.chains = (spec.chains ?? [])
      .filter(ch => model.bones.has(ch.parent) && ch.bones.every(b => model.bones.has(b) && bind[b]))
      .map(ch => {
        const parentMat = new THREE.Matrix4().fromArray(bind[ch.parent]);
        const parentBindInv = parentMat.clone().invert();
        const parentBindQuat = new THREE.Quaternion().setFromRotationMatrix(parentMat);
        const parentBindQuatInv = parentBindQuat.clone().invert();
        const rest = ch.rest_gltf.map(p => new THREE.Vector3(...p));
        const localRest = rest.map(p => p.clone().applyMatrix4(parentBindInv));
        const segLen = [];
        const boneRestDir = [];
        const boneBindQuat = [];
        const boneBindScale = [];
        const boneObjs = [];
        const tmpPos = new THREE.Vector3();
        for (let k = 0; k < ch.bones.length; k++) {
          const dir = rest[k + 1].clone().sub(rest[k]);
          segLen.push(dir.length());
          boneRestDir.push(dir.normalize());
          const bMat = new THREE.Matrix4().fromArray(bind[ch.bones[k]]);
          const q = new THREE.Quaternion(), sc = new THREE.Vector3();
          bMat.decompose(tmpPos, q, sc);
          boneBindQuat.push(q);
          boneBindScale.push(sc);
          boneObjs.push(model.bones.get(ch.bones[k]).bone);
        }
        const activeColliders = ch.colliders_filter?.length
          ? ch.colliders_filter.map(id => this.colliderMap.get(id)).filter(Boolean)
          : this.colliders;
        // Pre-calibrate per-node collider allowance in A-pose rest so rest silhouette is NEVER warped!
        const n = rest.length;
        return {
          ...ch,
          kind: ch.kind ?? 'twintail',
          sideSign: ch.side === 'L' ? 1 : (ch.side === 'R' ? -1 : 0),
          parentObj: model.bones.get(ch.parent).bone,
          parentBindQuatInv,
          localRest,
          segLen,
          boneRestDir,
          boneBindQuat,
          boneBindScale,
          boneObjs,
          activeColliders,
          // Per (node, collider) bind-overlap allowance (measured once at A-pose!)
          bindAllowance: Array.from({ length: n }, () => new Map()),
          calibrated: false,
          x: rest.map(p => p.clone()),
          prevX: rest.map(p => p.clone()),
          vel: rest.map(() => new THREE.Vector3()),
          restTarget: rest.map(p => p.clone()),
          freqHz: ch.freq_hz ?? 2.4,
          dampingRatio: ch.damping_ratio ?? 0.17,
          gravityScale: ch.gravity_scale ?? 0.6,
          windAmp: ch.wind_amp ?? 0.32,
          phase: ch.phase ?? 0,
          maxAngleRad: ((ch.max_angle_deg ?? 24) * Math.PI) / 180,
        };
      });

    // Scratch math objects (zero per-frame GC allocation)
    this._invArm = new THREE.Matrix4();
    this._mTmp = new THREE.Matrix4();
    this._world = new THREE.Matrix4();
    this._local = new THREE.Matrix4();
    this._qArmInv = new THREE.Quaternion();
    this._qChest = new THREE.Quaternion();
    this._qChestRel = new THREE.Quaternion();
    this._posTmp = new THREE.Vector3();
    this._scTmp = new THREE.Vector3();
    this._gravArm = new THREE.Vector3();
    this._gravDelta = new THREE.Vector3();
    this._gravRest = new THREE.Vector3();
    this._chestFwd = new THREE.Vector3(0, 0, 1);
    this._chestBack = new THREE.Vector3(0, 0, -1);
    this._chestLeft = new THREE.Vector3(1, 0, 0);
    this._chestUp = new THREE.Vector3(0, 1, 0);
    this._acc = new THREE.Vector3();
    this._v0 = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._q0 = new THREE.Quaternion();
    this._q1 = new THREE.Quaternion();
    this._qHead = new THREE.Quaternion();
    this._qHeadRel = new THREE.Quaternion();
  }

  _updateColliders() {
    const invArm = this._invArm;
    for (const c of this.colliders) {
      this._mTmp.multiplyMatrices(invArm, c.boneObj.matrixWorld);
      const curScale = Math.cbrt(Math.abs(this._mTmp.determinant())) / c.bindScale || 1;
      c.wA.copy(c.localA).applyMatrix4(this._mTmp);
      c.wB.copy(c.localB).applyMatrix4(this._mTmp);
      c.effRa = c.ra * curScale;
      c.effRb = c.rb * curScale;
    }
    if (this.chestBone) {
      this._mTmp.multiplyMatrices(invArm, this.chestBone.matrixWorld);
      this._mTmp.decompose(this._posTmp, this._qChest, this._scTmp);
      this._qChestRel.copy(this._qChest).multiply(this.chestBindQuatInv);
      this._chestLeft.set(1, 0, 0).applyQuaternion(this._qChestRel).normalize();
      this._chestUp.set(0, 1, 0).applyQuaternion(this._qChestRel).normalize();
      this._chestFwd.set(0, 0, 1).applyQuaternion(this._qChestRel).normalize();
      this._chestBack.copy(this._chestFwd).negate();
    } else {
      this._chestLeft.set(1, 0, 0);
      this._chestUp.set(0, 1, 0);
      this._chestFwd.set(0, 0, 1);
      this._chestBack.set(0, 0, -1);
    }
  }

  _calibrateIfNeeded(chain) {
    if (chain.calibrated) return;
    chain.calibrated = true;
    const v0 = this._v0, v1 = this._v1, v2 = this._v2;
    for (let k = 1; k < chain.restTarget.length; k++) {
      const p = chain.restTarget[k];
      const rHair = chain.radii_m[k] ?? 0.025;
      for (const c of chain.activeColliders) {
        v0.subVectors(c.wB, c.wA);
        const ab2 = v0.lengthSq();
        v1.subVectors(p, c.wA);
        const t = ab2 > 1e-10 ? Math.max(0, Math.min(1, v1.dot(v0) / ab2)) : 0.5;
        v2.copy(c.wA).addScaledVector(v0, t);
        const d = p.distanceTo(v2);
        const R = c.effRa + t * (c.effRb - c.effRa) + rHair;
        // Record any rest-pose overlap so rest A-pose stays 100% sculptural with ZERO warping!
        if (d < R) chain.bindAllowance[k].set(c.id, (R - d) + 0.001);
      }
    }
  }

  _projectChain(chain, headRelQuat, staticMode) {
    const { x, segLen, radii_m: radii, maxAngleRad, sideSign, kind } = chain;
    const n = x.length;
    const v0 = this._v0, v1 = this._v1, v2 = this._v2, v3 = this._v3;
    const iters = staticMode ? 4 : 2;
    let collided = false;
    for (let it = 0; it < iters; it++) {
      // 1. Inextensible bone segment length + smooth per-joint cone limit (prevents any kinking!)
      for (let k = 1; k < n; k++) {
        v0.subVectors(x[k], x[k - 1]);
        const len = v0.length();
        if (len < 1e-8) {
          v0.copy(chain.boneRestDir[k - 1]).applyQuaternion(headRelQuat);
        } else {
          v0.divideScalar(len);
        }
        // Reference cone direction: rest direction carried by head for root, or previous segment smoothed with rest
        v1.copy(chain.boneRestDir[k - 1]).applyQuaternion(headRelQuat);
        if (k > 1) {
          v2.subVectors(x[k - 1], x[k - 2]).normalize();
          v1.lerp(v2, 0.55).normalize();
        }
        const dotVal = Math.max(-1, Math.min(1, v0.dot(v1)));
        const ang = Math.acos(dotVal);
        if (ang > maxAngleRad) {
          this._q0.setFromUnitVectors(v1, v0);
          this._q1.identity().slerp(this._q0, maxAngleRad / ang);
          v0.copy(v1).applyQuaternion(this._q1).normalize();
        }
        x[k].copy(x[k - 1]).addScaledVector(v0, segLen[k - 1]);
      }

      // 2. Smooth capsule collision projection
      for (let k = 1; k < n; k++) {
        const rHair = radii[k] ?? 0.025;
        const p = x[k];
        const allowMap = chain.bindAllowance[k];
        for (const c of chain.activeColliders) {
          v0.subVectors(c.wB, c.wA);
          const ab2 = v0.lengthSq();
          v1.subVectors(p, c.wA);
          const t = ab2 > 1e-10 ? Math.max(0, Math.min(1, v1.dot(v0) / ab2)) : 0.5;
          v2.copy(c.wA).addScaledVector(v0, t);
          v1.subVectors(p, v2);
          const allow = allowMap.get(c.id) ?? 0;
          const R = Math.max(0.012, c.effRa + t * (c.effRb - c.effRa) + rHair - allow);
          const d2 = v1.lengthSq();
          if (d2 >= R * R) continue;
          collided = true;
          const d = Math.sqrt(d2);
          if (d > 1e-6) {
            v1.divideScalar(d);
          } else {
            v1.copy(kind === 'bang' ? this._chestFwd : this._chestBack)
              .addScaledVector(this._chestLeft, sideSign * 0.5).normalize();
          }
          if (kind === 'twintail' && (c.role === 'shoulder' || c.role === 'arm' || c.role === 'body')) {
            // Smoothly glide twintails BEHIND (-Z) and OUTSIDE (+sideSign*X) shoulders & raised arms!
            const fwd = v1.dot(this._chestFwd);
            if (fwd > -0.20) {
              v3.copy(this._chestBack).multiplyScalar(0.82)
                .addScaledVector(this._chestLeft, sideSign * 0.57)
                .normalize();
              const bias = Math.min(0.80, 0.38 + Math.max(0, fwd + 0.20) * 0.50);
              v1.lerp(v3, bias).normalize();
            }
          } else if (kind === 'bang' && c.role === 'face') {
            // Keep bangs strictly OUTSIDE/IN FRONT of forehead & eyes!
            const back = v1.dot(this._chestBack);
            if (back > -0.1) v1.lerp(this._chestFwd, 0.7).normalize();
          } else if (kind === 'sideburn' && (c.role === 'face' || c.role === 'body')) {
            // Keep sideburns outside cheeks/jaw!
            v3.copy(this._chestLeft).multiplyScalar(sideSign * 0.75)
              .addScaledVector(this._chestFwd, 0.65).normalize();
            if (v1.dot(v3) < 0.2) v1.lerp(v3, 0.5).normalize();
          }
          p.copy(v2).addScaledVector(v1, R);
        }
      }
    }
    // Final inextensible segment length restoration
    for (let k = 1; k < n; k++) {
      v0.subVectors(x[k], x[k - 1]);
      const len = v0.length();
      if (len > 1e-8) x[k].copy(x[k - 1]).addScaledVector(v0, segLen[k - 1] / len);
    }
    return collided;
  }

  step(dt, reset) {
    if (!this.chains.length) return;
    this._invArm.copy(this.armature.matrixWorld).invert();
    this.armature.matrixWorld.decompose(this._posTmp, this._qArmInv, this._scTmp);
    this._qArmInv.invert();
    this._gravArm.copy(this.gravityWorld).applyQuaternion(this._qArmInv);
    this._updateColliders();

    const clampedDt = reset ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const substeps = reset ? 1 : this.substeps;
    const h = substeps > 0 ? clampedDt / substeps : 0;
    if (!reset) this.simTime += clampedDt;

    // Measure head linear & angular speed for responsive stride bounce + head-turn follow-through ("찰랑임")!
    if (this.headBone) {
      this._mTmp.multiplyMatrices(this._invArm, this.headBone.matrixWorld);
      this._mTmp.decompose(this._posTmp, this._q0, this._scTmp);
      if (reset || !this.hasPrevHead || clampedDt <= 1e-5) {
        this.prevHeadPos.copy(this._posTmp);
        this.prevHeadQuat.copy(this._q0);
        this.headVel.set(0, 0, 0);
        this.headYawRate = 0;
        this.motionEnergy = 0;
        this.hasPrevHead = true;
      } else {
        this.headVel.subVectors(this._posTmp, this.prevHeadPos).divideScalar(clampedDt);
        this.prevHeadPos.copy(this._posTmp);
        // Signed yaw angular rate (rad/s) for authentic left-right turn sway on bangs, sideburns & twintails
        this._q1.copy(this._q0).multiply(this.prevHeadQuat.clone().invert());
        const yawDelta = 2 * Math.atan2(this._q1.y, Math.abs(this._q1.w) < 1e-6 ? 1e-6 : this._q1.w) * (this._q1.w < 0 ? -1 : 1);
        const instYaw = Math.max(-8, Math.min(8, yawDelta / clampedDt));
        this.headYawRate = this.headYawRate * 0.75 + instYaw * 0.25;
        this.prevHeadQuat.copy(this._q0);
        const speed = Math.min(2.4, this.headVel.length() + Math.abs(this.headYawRate) * 0.22);
        this.motionEnergy = this.motionEnergy * 0.88 + speed * 0.12;
      }
    }

    for (const chain of this.chains) {
      this._mTmp.multiplyMatrices(this._invArm, chain.parentObj.matrixWorld);
      this._mTmp.decompose(this._posTmp, this._qHead, this._scTmp);
      this._qHeadRel.copy(this._qHead).multiply(chain.parentBindQuatInv);
      for (let k = 0; k < chain.localRest.length; k++) {
        chain.restTarget[k].copy(chain.localRest[k]).applyMatrix4(this._mTmp);
      }

      // Bind-calibrate collider allowance once at first pose so A-pose NEVER warps
      this._calibrateIfNeeded(chain);

      // Gravity delta relative to upright sculpted rest pose (so upright hair keeps silhouette, leaning drapes down!)
      this._gravRest.copy(this._gravArm).applyQuaternion(this._qHeadRel);
      this._gravDelta.subVectors(this._gravArm, this._gravRest);

      if (reset) {
        for (let k = 0; k < chain.x.length; k++) {
          chain.x[k].copy(chain.restTarget[k]);
          chain.prevX[k].copy(chain.restTarget[k]);
          chain.vel[k].set(0, 0, 0);
        }
        this._projectChain(chain, this._qHeadRel, true);
        for (let k = 0; k < chain.x.length; k++) chain.prevX[k].copy(chain.x[k]);
      } else if (h > 1e-6) {
        const n = chain.x.length;
        const baseOmega = 2 * Math.PI * chain.freqHz;
        const zeta = chain.dampingRatio;
        const gScale = chain.gravityScale;
        const windAmp = chain.windAmp;
        const ph = chain.phase;
        // Dynamic airflow increases naturally while walking/jogging/sprinting!
        const runFlow = Math.min(1.6, this.motionEnergy * 1.45);

        for (let s = 0; s < substeps; s++) {
          const tNow = this.simTime - clampedDt + (s + 1) * h;
          chain.x[0].copy(chain.restTarget[0]);
          chain.prevX[0].copy(chain.restTarget[0]);
          chain.vel[0].set(0, 0, 0);

          for (let k = 1; k < n; k++) {
            chain.prevX[k].copy(chain.x[k]);
            const tipRatio = k / (n - 1);
            // Slightly lower natural frequency toward tips -> authentic silky root-to-tip wave ("찰랑임")!
            const omega = baseOmega * (1 - 0.16 * tipRatio);
            const damp = Math.exp(-2 * zeta * omega * h);

            // 1. True underdamped 2nd-order harmonic spring force: a = omega^2 * (target - x)
            this._acc.subVectors(chain.restTarget[k], chain.x[k]).multiplyScalar(omega * omega);

            // 2. Gravity drape delta (when head leans/tilts forward/sideways)
            this._acc.addScaledVector(this._gravDelta, gScale * (0.45 + 0.55 * tipRatio));

            // 3. Inertial lag from real head motion & yaw turns (zero indoor breeze jitter when standing still)
            const turnLag = -this.headYawRate * (chain.kind === 'twintail' ? 1.55 : (chain.kind === 'sideburn' ? 1.15 : 0.75)) * tipRatio;
            const headSpeed = this.headVel.length() + Math.abs(this.headYawRate) * 0.15;
            const microBreeze = headSpeed > 0.08
              ? (Math.sin(tNow * 2.5 + ph - k * 0.72) * windAmp * 0.18 * (0.35 + 0.65 * tipRatio))
              : 0;
            // Lateral sway (head-turn lag + head lateral inertia)
            this._acc.addScaledVector(this._chestLeft, microBreeze + turnLag - this.headVel.x * 1.6 * tipRatio);
            // Back/front flutter only when actually moving
            this._acc.addScaledVector(this._chestBack, runFlow * (chain.kind === 'twintail' ? 2.4 : 1.0) * tipRatio);
            // Crisp vertical bounce response to flinch/head bob
            this._acc.addScaledVector(this._chestUp, -this.headVel.y * (chain.kind === 'twintail' ? 3.8 : (chain.kind === 'sideburn' ? 2.5 : 2.1)) * tipRatio);

            // Semi-implicit Euler integration
            chain.vel[k].addScaledVector(this._acc, h);
            chain.vel[k].multiplyScalar(damp);
            const vlen = chain.vel[k].length();
            if (vlen > 4.2) chain.vel[k].multiplyScalar(4.2 / vlen);
            chain.x[k].addScaledVector(chain.vel[k], h);
          }

          const hit = this._projectChain(chain, this._qHeadRel, false);
          // XPBD velocity sync (preserves genuine oscillation & silky glide without energy blowup!)
          const velKeep = hit ? 0.88 : 0.995;
          for (let k = 1; k < n; k++) {
            chain.vel[k].subVectors(chain.x[k], chain.prevX[k]).divideScalar(h).multiplyScalar(velKeep);
          }
        }
      }

      // Apply exact solved bone transforms in parent -> child order
      for (let k = 0; k < chain.boneObjs.length; k++) {
        const bone = chain.boneObjs[k];
        this._v0.copy(chain.boneRestDir[k]).applyQuaternion(this._qHeadRel).normalize();
        this._v1.subVectors(chain.x[k + 1], chain.x[k]).normalize();
        this._q0.setFromUnitVectors(this._v0, this._v1);
        this._q1.copy(this._q0).multiply(this._qHeadRel).multiply(chain.boneBindQuat[k]);
        this._world.compose(chain.x[k], this._q1, chain.boneBindScale[k]);
        this._world.premultiply(this.armature.matrixWorld);
        this._local.copy(bone.parent.matrixWorld).invert().multiply(this._world);
        this._local.decompose(bone.position, bone.quaternion, bone.scale);
        bone.matrixAutoUpdate = false;
        bone.matrix.copy(this._local);
        bone.updateWorldMatrix(false, false, true);
      }
    }
  }
}

class BustSpringSolver {
  /**
   * Real-time 2nd-order Kelvin-Voigt soft-mass breast spring physics (L & R independent, Bust1 bulk + Bust2 tip lag).
   * Driven by live J_Bip_C_UpperChest vertical/lateral/fore-aft acceleration, torso yaw twist, gravity forward-lean drape,
   * and subtle idle breathing micro-motion — giving authentic weighted "출렁임" in walk, jog, sprint, and idle!
   */
  constructor(model, armature, bind) {
    this.model = model;
    this.armature = armature;
    this.substeps = 6;
    this.simTime = 0;

    const chestName = model.bones.has('J_Bip_C_UpperChest') ? 'J_Bip_C_UpperChest'
      : (model.bones.has('J_Bip_C_Chest') ? 'J_Bip_C_Chest' : null);
    this.chestBone = chestName ? model.bones.get(chestName).bone : null;
    this.chestBindMat = new THREE.Matrix4();
    this.chestBindQuatInv = new THREE.Quaternion();
    this.chestBindPos = new THREE.Vector3();
    if (chestName && bind[chestName]) {
      this.chestBindMat.fromArray(bind[chestName]);
      const q = new THREE.Quaternion(), s = new THREE.Vector3();
      this.chestBindMat.decompose(this.chestBindPos, q, s);
      this.chestBindQuatInv.copy(q).invert();
    }

    this.sides = [];
    for (const [side, sgn] of [['L', 1], ['R', -1]]) {
      const n1 = `J_Sec_${side}_Bust1`;
      const n2 = `J_Sec_${side}_Bust2`;
      if (!model.bones.has(n1) || !bind[n1]) continue;
      const b1 = model.bones.get(n1).bone;
      const m1 = new THREE.Matrix4().fromArray(bind[n1]);
      const p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), s1 = new THREE.Vector3();
      m1.decompose(p1, q1, s1);
      // Offset of Bust1 pivot from chest bind position in bind armature space
      const off1 = p1.clone().sub(this.chestBindPos);

      let b2 = null, q2 = null, s2 = null, off2From1 = null;
      if (model.bones.has(n2) && bind[n2]) {
        b2 = model.bones.get(n2).bone;
        const m2 = new THREE.Matrix4().fromArray(bind[n2]);
        const p2 = new THREE.Vector3();
        q2 = new THREE.Quaternion();
        s2 = new THREE.Vector3();
        m2.decompose(p2, q2, s2);
        off2From1 = p2.clone().sub(p1);
      }

      this.sides.push({
        side,
        sgn,
        b1,
        b2,
        bindQuat1: q1,
        bindScale1: s1,
        off1,
        bindQuat2: q2,
        bindScale2: s2,
        off2From1,
        // Primary mass displacement in chest-local frame (meters: x=left, y=up, z=front)
        disp: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        // Secondary tip lag oscillator (adds soft wave-like follow-through!)
        tipDisp: new THREE.Vector3(),
        tipVel: new THREE.Vector3(),
      });
    }

    // Chest kinematics tracking (smoothed velocity & acceleration)
    this.prevChestPos = new THREE.Vector3();
    this.chestVel = new THREE.Vector3();
    this.prevChestVel = new THREE.Vector3();
    this.chestAcc = new THREE.Vector3();
    this.prevChestFwd = new THREE.Vector3(0, 0, 1);
    this.chestYawRate = 0;
    this.chestPitchRate = 0;
    this.initialized = false;

    // Scratch math objects (zero per-frame GC allocation)
    this._invArm = new THREE.Matrix4();
    this._mChest = new THREE.Matrix4();
    this._pChest = new THREE.Vector3();
    this._qChest = new THREE.Quaternion();
    this._sChest = new THREE.Vector3();
    this._qChestRel = new THREE.Quaternion();
    this._chestLeft = new THREE.Vector3();
    this._chestUp = new THREE.Vector3();
    this._chestFwd = new THREE.Vector3();
    this._v0 = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._qPitch = new THREE.Quaternion();
    this._qYaw = new THREE.Quaternion();
    this._qDelta = new THREE.Quaternion();
    this._qTarget = new THREE.Quaternion();
    this._world = new THREE.Matrix4();
    this._local = new THREE.Matrix4();
    this.lastMetrics = { maxDyMm: 0, maxPitchDeg: 0, maxYawDeg: 0 };
  }

  _softClamp(val, negLim, posLim) {
    if (val >= 0) return posLim * Math.tanh(val / posLim);
    return -negLim * Math.tanh(-val / negLim);
  }

  step(dt, reset) {
    if (!this.chestBone || !this.sides.length) return;
    this._invArm.copy(this.armature.matrixWorld).invert();
    this._mChest.multiplyMatrices(this._invArm, this.chestBone.matrixWorld);
    this._mChest.decompose(this._pChest, this._qChest, this._sChest);
    this._qChestRel.copy(this._qChest).multiply(this.chestBindQuatInv);

    this._chestLeft.set(1, 0, 0).applyQuaternion(this._qChestRel).normalize();
    this._chestUp.set(0, 1, 0).applyQuaternion(this._qChestRel).normalize();
    this._chestFwd.set(0, 0, 1).applyQuaternion(this._qChestRel).normalize();

    const clampedDt = Math.min(Math.max(dt || 0, 0), 0.05);
    if (reset || !this.initialized || clampedDt <= 0) {
      this.prevChestPos.copy(this._pChest);
      this.chestVel.set(0, 0, 0);
      this.prevChestVel.set(0, 0, 0);
      this.chestAcc.set(0, 0, 0);
      this.prevChestFwd.copy(this._chestFwd);
      this.chestYawRate = 0;
      this.chestPitchRate = 0;
      this.initialized = true;
      for (const st of this.sides) {
        st.disp.set(0, 0, 0);
        st.vel.set(0, 0, 0);
        st.tipDisp.set(0, 0, 0);
        st.tipVel.set(0, 0, 0);
      }
      this._applyBones();
      return;
    }

    this.simTime += clampedDt;
    // Measure live chest linear velocity & acceleration (smoothed to kill animation keyframe jitter)
    this._v0.subVectors(this._pChest, this.prevChestPos).divideScalar(clampedDt);
    const vLen = this._v0.length();
    if (vLen > 4.5) this._v0.multiplyScalar(4.5 / vLen);
    this.prevChestPos.copy(this._pChest);

    const alphaV = 1 - Math.exp(-clampedDt / 0.020);
    this.prevChestVel.copy(this.chestVel);
    this.chestVel.lerp(this._v0, alphaV);

    this._v1.subVectors(this.chestVel, this.prevChestVel).divideScalar(clampedDt);
    const aLen = this._v1.length();
    if (aLen > 38.0) this._v1.multiplyScalar(38.0 / aLen);
    const alphaA = 1 - Math.exp(-clampedDt / 0.026);
    this.chestAcc.lerp(this._v1, alphaA);

    // Measure torso yaw & pitch angular velocity (walking arm-swing twist drives subtle natural counter-sway!)
    const yawDelta = (this.prevChestFwd.z * this._chestFwd.x - this.prevChestFwd.x * this._chestFwd.z) / clampedDt;
    const pitchDelta = (this._chestFwd.y - this.prevChestFwd.y) / clampedDt;
    this.prevChestFwd.copy(this._chestFwd);
    this.chestYawRate = this.chestYawRate * 0.72 + Math.max(-10, Math.min(10, yawDelta)) * 0.28;
    this.chestPitchRate = this.chestPitchRate * 0.72 + Math.max(-8, Math.min(8, pitchDelta)) * 0.28;

    // Project chest acceleration into chest-local basis (x=left, y=up, z=front)
    const accX = this.chestAcc.dot(this._chestLeft);
    const accY = this.chestAcc.dot(this._chestUp);
    const accZ = this.chestAcc.dot(this._chestFwd);
    // Also add subtle velocity-proportional footstep cadence drive so slow walks feel weighty & alive!
    const velY = this.chestVel.dot(this._chestUp);
    const velX = this.chestVel.dot(this._chestLeft);

    // Gravity drape delta relative to upright bind chest (0, -9.81, 0): leans forward -> gentle forward/down hang!
    const gBindY = -9.81;
    const gNowX = -9.81 * this._chestLeft.y;
    const gNowY = -9.81 * this._chestUp.y;
    const gNowZ = -9.81 * this._chestFwd.y;
    const dgX = gNowX;
    const dgY = gNowY - gBindY;
    const dgZ = gNowZ;

    // Anisotropic Kelvin-Voigt soft-tissue spring constants (tuned for realistic C/D-cup weighty bounce!)
    const wX = 2 * Math.PI * 2.55, zX = 0.27;
    const wY = 2 * Math.PI * 2.85, zY = 0.22;  // natural weighty bounce (~2.85 Hz, 1.5-2 soft settling ripples)
    const wZ = 2 * Math.PI * 3.45, zZ = 0.34;
    const wTip = 2 * Math.PI * 3.70, zTip = 0.22;

    const h = clampedDt / this.substeps;
    let maxDy = 0, maxPitch = 0, maxYaw = 0;

    for (let s = 0; s < this.substeps; s++) {
      // Zero artificial idle sine wobble: bust rests calmly when torso is still, bounces naturally on flinch recoil!
      const breathY = 0;

      for (const st of this.sides) {
        // Independent torso-twist tangential acceleration for L (+1) vs R (-1):
        // When torso twists left (yawRate > 0), right breast accelerates forward & slightly outward, left trails back!
        const twistZ = -st.sgn * this.chestYawRate * 0.55;
        const twistX = -this.chestYawRate * 0.65;
        // Slight asymmetric stride coupling so L & R feel organically independent rather than rigidly mirrored
        const asym = 1.0 + st.sgn * 0.04;

        // Inertial forces (F/m = -a_chest + gravity_delta)
        const fx = (-accX * 0.85 - velX * 1.8 + twistX + dgX * 0.35) * asym;
        const fy = (-accY * 1.18 - velY * 2.6 - this.chestPitchRate * 0.45 + dgY * 0.45 + breathY) * asym;
        const fz = (-accZ * 0.65 + twistZ + dgZ * 0.48) * asym;

        // Primary 2nd-order damped harmonic oscillator: d'' = f - 2*zeta*w*d' - w^2*d
        const ax = fx - 2 * zX * wX * st.vel.x - wX * wX * st.disp.x;
        const ay = fy - 2 * zY * wY * st.vel.y - wY * wY * st.disp.y;
        const az = fz - 2 * zZ * wZ * st.vel.z - wZ * wZ * st.disp.z;

        st.vel.x += ax * h;
        st.vel.y += ay * h;
        st.vel.z += az * h;
        st.disp.x += st.vel.x * h;
        st.disp.y += st.vel.y * h;
        st.disp.z += st.vel.z * h;

        // Soft anatomical ligament clamping (smooth tanh — zero abrupt stops!)
        st.disp.x = this._softClamp(st.disp.x, 0.011, 0.011);
        st.disp.y = this._softClamp(st.disp.y, 0.018, 0.014);
        st.disp.z = this._softClamp(st.disp.z, 0.005, 0.009);

        // Secondary tip lag oscillator chasing primary displacement (creates lush plush wave ripple!)
        const tx = wTip * wTip * (st.disp.x - st.tipDisp.x) - 2 * zTip * wTip * st.tipVel.x;
        const ty = wTip * wTip * (st.disp.y - st.tipDisp.y) - 2 * zTip * wTip * st.tipVel.y;
        const tz = wTip * wTip * (st.disp.z - st.tipDisp.z) - 2 * zTip * wTip * st.tipVel.z;
        st.tipVel.x += tx * h;
        st.tipVel.y += ty * h;
        st.tipVel.z += tz * h;
        st.tipDisp.x += st.tipVel.x * h;
        st.tipDisp.y += st.tipVel.y * h;
        st.tipDisp.z += st.tipVel.z * h;

        maxDy = Math.max(maxDy, Math.abs(st.disp.y) * 1000);
        maxPitch = Math.max(maxPitch, Math.abs(st.disp.y / 0.056) * (180 / Math.PI));
        maxYaw = Math.max(maxYaw, Math.abs(st.disp.x / 0.056) * (180 / Math.PI));
      }
    }

    this.lastMetrics.maxDyMm = maxDy;
    this.lastMetrics.maxPitchDeg = maxPitch;
    this.lastMetrics.maxYawDeg = maxYaw;
    this._applyBones();
  }

  _applyBones() {
    const effLever = 0.056; // 56mm anatomical center-of-mass lever arm from chest-wall pivot
    for (const st of this.sides) {
      // Convert soft-mass displacement (dx, dy, dz) to natural pivot rotation + subtle squash translation!
      // In glTF (+X=Left, +Y=Up, +Z=Front): +X axis rotation tilts +Z DOWN, so upward dy > 0 -> angle = -dy / lever!
      const pitch1 = Math.max(-0.26, Math.min(0.24, st.disp.y / effLever));
      const yaw1 = Math.max(-0.18, Math.min(0.18, st.disp.x / effLever));

      this._qPitch.setFromAxisAngle(this._chestLeft, -pitch1);
      this._qYaw.setFromAxisAngle(this._chestUp, yaw1);
      this._qDelta.copy(this._qYaw).multiply(this._qPitch);
      this._qTarget.copy(this._qDelta).multiply(this._qChestRel).multiply(st.bindQuat1);

      // Pivot position in armature space + subtle 28% soft-tissue translation so full breast mass glides smoothly!
      this._v0.copy(st.off1).applyQuaternion(this._qChestRel).add(this._pChest);
      this._v0.addScaledVector(this._chestLeft, st.disp.x * 0.25);
      this._v0.addScaledVector(this._chestUp, st.disp.y * 0.30);
      this._v0.addScaledVector(this._chestFwd, st.disp.z * 0.24);

      this._world.compose(this._v0, this._qTarget, st.bindScale1);
      this._world.premultiply(this.armature.matrixWorld);
      this._local.copy(st.b1.parent.matrixWorld).invert().multiply(this._world);
      this._local.decompose(st.b1.position, st.b1.quaternion, st.b1.scale);
      st.b1.matrixAutoUpdate = false;
      st.b1.matrix.copy(this._local);
      st.b1.updateWorldMatrix(false, false, true);

      // Apply secondary tip follow-through wave on Bust2 (adds soft outer-dome ripple!)
      if (st.b2 && st.bindQuat2) {
        const pitchLag = Math.max(-0.16, Math.min(0.16, (st.tipDisp.y - st.disp.y * 0.45) / 0.045));
        const yawLag = Math.max(-0.12, Math.min(0.12, (st.tipDisp.x - st.disp.x * 0.45) / 0.045));
        this._qPitch.setFromAxisAngle(this._chestLeft, -(pitch1 + pitchLag * 0.55));
        this._qYaw.setFromAxisAngle(this._chestUp, yaw1 + yawLag * 0.50);
        this._qDelta.copy(this._qYaw).multiply(this._qPitch);
        this._qTarget.copy(this._qDelta).multiply(this._qChestRel).multiply(st.bindQuat2);

        this._v1.copy(st.off2From1).applyQuaternion(this._qDelta).applyQuaternion(this._qChestRel).add(this._v0);
        this._v1.addScaledVector(this._chestUp, (st.tipDisp.y - st.disp.y) * 0.22);
        this._world.compose(this._v1, this._qTarget, st.bindScale2);
        this._world.premultiply(this.armature.matrixWorld);
        this._local.copy(st.b2.parent.matrixWorld).invert().multiply(this._world);
        this._local.decompose(st.b2.position, st.b2.quaternion, st.b2.scale);
        st.b2.matrixAutoUpdate = false;
        st.b2.matrix.copy(this._local);
        st.b2.updateWorldMatrix(false, false, true);
      }
    }
  }
}

function attach(model, specs, hairSpec, debug, showCapsules) {
  const armature = armatureOf(model);
  const bind = getBind(model, armature);
  const inverse = new THREE.Matrix4(), matrix = new THREE.Matrix4(), world = new THREE.Matrix4();
  const rotation = new THREE.Quaternion(), up = new THREE.Vector3(), scale = new THREE.Vector3();
  const solvers = specs.map(spec => {
    const solver = new ClothSolver(spec, bind);
    const drivers = solver.names.map(name => [name, model.bones.get(name).bone]);
    const outputs = spec.bones.flat().filter(name => model.bones.has(name));
    return { solver, drivers, outputs, draw: debug ? makeDebug(armature, solver, showCapsules) : null };
  });
  const hairSolver = hairSpec ? new HairSpringSolver(model, hairSpec, armature, bind) : null;
  const bustSolver = (model.bones.has('J_Sec_L_Bust1') && model.bones.has('J_Sec_R_Bust1'))
    ? new BustSpringSolver(model, armature, bind) : null;

  const fn = (dt, reset) => {
    if (!reset && dt === 0) return;
    model.root.updateMatrixWorld(true);
    inverse.copy(armature.matrixWorld).invert();
    armature.matrixWorld.decompose(up, rotation, scale);
    rotation.invert();
    for (const { solver, drivers, outputs, draw } of solvers) {
      const matrices = {};
      for (const [name, bone] of drivers) matrices[name] = matrix.multiplyMatrices(inverse, bone.matrixWorld).toArray();
      solver.gravity = up.fromArray(solver.params.gravity).applyQuaternion(rotation).toArray();
      if (reset) solver.reset(matrices);
      else solver.step(matrices, dt);
      if (outputs.length) {
        const wanted = solver.boneMatrices();
        for (const name of outputs) {
          const { bone } = model.bones.get(name);
          world.fromArray(wanted[name]).premultiply(armature.matrixWorld);
          matrix.copy(bone.parent.matrixWorld).invert().multiply(world);
          matrix.decompose(bone.position, bone.quaternion, bone.scale);
          // Nonuniform parent scaling can shear the local transform.
          bone.matrixAutoUpdate = false;
          bone.matrix.copy(matrix);
          bone.updateWorldMatrix(false, false, true);
        }
      }
      draw?.();
    }
    if (bustSolver) bustSolver.step(dt, reset);
    if (hairSolver) hairSolver.step(dt, reset);
  };
  fn.bustSolver = bustSolver;
  return fn;
}

export async function createCloth(models, { specs, hairPhysics, test, debug, assetDirectory, readFile }) {
  let definitions = [];
  if (test) definitions = [await readFile(new URL('./cloth_test/chatjip.json', import.meta.url), 'json')];
  else if (specs?.length) definitions = await Promise.all(specs.map(item =>
    typeof item === 'string' ? readFile(new URL(item, assetDirectory), 'json') : item));
  const hairSpec = typeof hairPhysics === 'string'
    ? await readFile(new URL(hairPhysics, assetDirectory), 'json')
    : (hairPhysics ?? null);
  const showCapsules = !test || new URLSearchParams(globalThis.location?.search).get('clothcapsules') !== '0';
  const bindings = new Map(models.map(([type, model]) => [type, attach(model, definitions, hairSpec, debug, showCapsules)]));
  let active, priorNow, invalid = true, seekDt = 0;
  return {
    invalidate() { invalid = true; seekDt = 0; },
    seek(delta) {
      if (delta < 0 || delta + seekDt > 0.1) this.invalidate();
      else seekDt += delta;
    },
    has: type => bindings.has(type),
    bustMetrics: type => bindings.get(type)?.bustSolver?.lastMetrics ?? null,
    frame(type, now, motionDt) {
      const binding = bindings.get(type);
      const reset = invalid || active !== type;
      const dt = seekDt || (motionDt ?? (priorNow === undefined ? 0 : (now - priorNow)/1000));
      if (binding) binding(dt, reset);
      active = type;
      priorNow = now;
      seekDt = 0;
      invalid = false;
    },
  };
}

