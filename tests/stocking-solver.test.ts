import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LadderRunSimulator } from '../src/engine/ladder-run';
import type { FittedLegSleeveData, PolarLegCollider } from '../src/engine/stocking-fit';
import { StockingLegSolver } from '../src/engine/stocking-solver';

function createSyntheticSleeveData(cols = 20, rows = 28): FittedLegSleeveData {
  const particleCount = cols * rows;
  const renderVertexCount = (cols + 1) * rows;
  const radius = 0.055;
  const y0 = 0.1;
  const y1 = 0.78;

  const skinWorldPositions = new Float32Array(particleCount * 3);
  const skinWorldNormals = new Float32Array(particleCount * 3);
  const bindPositions = new Float32Array(particleCount * 3);
  const bindNormals = new Float32Array(particleCount * 3);
  const skinIndices = new Uint16Array(particleCount * 4);
  const skinWeights = new Float32Array(particleCount * 4);

  const restOffset = 0.002;
  for (let r = 0; r < rows; r++) {
    const y = y0 + (r / (rows - 1)) * (y1 - y0);
    for (let c = 0; c < cols; c++) {
      const p = r * cols + c;
      const theta = -Math.PI * 0.5 + (c / cols) * Math.PI * 2;
      const nx = Math.cos(theta);
      const nz = Math.sin(theta);
      skinWorldPositions[p * 3] = 0.09 + nx * radius;
      skinWorldPositions[p * 3 + 1] = y;
      skinWorldPositions[p * 3 + 2] = nz * radius;
      skinWorldNormals[p * 3] = nx;
      skinWorldNormals[p * 3 + 1] = 0;
      skinWorldNormals[p * 3 + 2] = nz;

      bindPositions[p * 3] = 0.09 + nx * (radius + restOffset);
      bindPositions[p * 3 + 1] = y;
      bindPositions[p * 3 + 2] = nz * (radius + restOffset);
      bindNormals[p * 3] = nx;
      bindNormals[p * 3 + 1] = 0;
      bindNormals[p * 3 + 2] = nz;

      skinWeights[p * 4] = 1;
    }
  }

  const renderToParticle = new Int32Array(renderVertexCount);
  const renderUvs = new Float32Array(renderVertexCount * 2);
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c <= cols; c++) {
      const rv = r * (cols + 1) + c;
      renderToParticle[rv] = r * cols + (c % cols);
      renderUvs[rv * 2] = c / cols;
      renderUvs[rv * 2 + 1] = v;
    }
  }

  const renderIndices = new Uint32Array((rows - 1) * cols * 6);
  let w = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = (r + 1) * (cols + 1) + c;
      const d = r * (cols + 1) + (c + 1);
      const e = (r + 1) * (cols + 1) + (c + 1);
      renderIndices[w++] = a;
      renderIndices[w++] = d;
      renderIndices[w++] = b;
      renderIndices[w++] = d;
      renderIndices[w++] = e;
      renderIndices[w++] = b;
    }
  }

  const bone = new THREE.Bone();
  bone.position.set(0.09, y1, 0);
  bone.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([bone]);
  skeleton.calculateInverses();

  const segRadii = new Float32Array(36 * 44).fill(radius);
  const collider: PolarLegCollider = {
    side: 'L',
    scale: 1,
    thigh: {
      bone,
      boneInvWorld: bone.matrixWorld.clone().invert(),
      originLocal: new THREE.Vector3(0, 0, 0),
      axisLocal: new THREE.Vector3(0, -1, 0),
      tangentLocal: new THREE.Vector3(1, 0, 0),
      bitangentLocal: new THREE.Vector3(0, 0, 1),
      length: y1 - y0,
      axialBins: 36,
      angleBins: 44,
      radii: segRadii,
    },
    shin: {
      bone,
      boneInvWorld: bone.matrixWorld.clone().invert(),
      originLocal: new THREE.Vector3(0, -0.34, 0),
      axisLocal: new THREE.Vector3(0, -1, 0),
      tangentLocal: new THREE.Vector3(1, 0, 0),
      bitangentLocal: new THREE.Vector3(0, 0, 1),
      length: 0.34,
      axialBins: 36,
      angleBins: 44,
      radii: segRadii,
    },
  };

  const rowCenters = new Float32Array(rows * 2);
  const particleSoftness = new Float32Array(particleCount);
  for (let r = 0; r < rows; r++) {
    rowCenters[r * 2] = 0.09;
    rowCenters[r * 2 + 1] = 0;
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      particleSoftness[r * cols + c] = v > 0.55 ? 0.85 : 0.4;
    }
  }

  return {
    side: 'L',
    cols,
    rows,
    particleCount,
    renderVertexCount,
    bindPositions,
    bindNormals,
    skinWorldPositions,
    skinWorldNormals,
    skinIndices,
    skinWeights,
    skeleton,
    renderToParticle,
    renderUvs,
    renderIndices,
    restOffset,
    rowCenters,
    particleSoftness,
    collider,
  };
}

describe('StockingLegSolver XPBD & Tearing', () => {
  it('forms an elastic tent on pinch and emits a SnapImpactEvent upon release', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(128);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat);

    const midP = Math.floor(data.rows * 0.5) * data.cols + Math.floor(data.cols * 0.5);
    const origin = new THREE.Vector3(solver.pos[midP * 3], solver.pos[midP * 3 + 1], solver.pos[midP * 3 + 2]);
    const normal = new THREE.Vector3(0, 0, 1);

    solver.beginPinch(origin, normal, false);
    for (let f = 0; f < 16; f++) {
      solver.movePinch(origin.clone().add(new THREE.Vector3(0, 0, 0.09)));
      solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 20, tearMode: false });
    }

    // 당긴 정점이 피부 바깥(+Z)으로 충분히 늘어났는지 확인
    const pulledZ = solver.pos[midP * 3 + 2];
    expect(pulledZ).toBeGreaterThan(origin.z + 0.04);
    expect(Number.isNaN(pulledZ)).toBe(false);

    // 놓았을 때 15프레임 이내에 피부 타격 이벤트가 발생하는지 확인
    solver.endPinch();
    let maxIntensity = 0;
    for (let f = 0; f < 18; f++) {
      const res = solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 20, tearMode: false });
      if (res.impact) maxIntensity = Math.max(maxIntensity, res.impact.intensity);
    }
    expect(maxIntensity).toBeGreaterThan(0.05);
  });

  it('creates smooth almond tear holes & ladder runs in tear mode, and restores cleanly on reset()', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(256);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat);
    const baseParticles = solver.particleCount;

    const midP = Math.floor(data.rows * 0.55) * data.cols + Math.floor(data.cols * 0.5);
    const origin = new THREE.Vector3(solver.pos[midP * 3], solver.pos[midP * 3 + 1], solver.pos[midP * 3 + 2]);
    const normal = new THREE.Vector3(0, 0, 1);

    solver.beginPinch(origin, normal, true);
    let totalNewTears = 0;
    for (let f = 0; f < 20; f++) {
      solver.movePinch(origin.clone().add(new THREE.Vector3(0, 0, 0.16)));
      const res = solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 15, tearMode: true });
      totalNewTears += res.newTears;
    }

    expect(totalNewTears).toBeGreaterThan(0);
    // 연속 메쉬 유지(톱니 분할 없음) + 구멍/수직 올나감 생성 확인
    expect(solver.particleCount).toBe(baseParticles);
    expect(ladder.holes.length).toBeGreaterThan(0);
    expect(ladder.activeRuns.length).toBeGreaterThan(0);

    solver.reset();
    expect(solver.totalTears).toBe(0);
    expect(ladder.holes.length).toBe(0);
    expect(ladder.activeRuns.length).toBe(0);
  });

  it('emits zero phantom impacts during 60 untouched idle frames', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(128);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat, 'overknee');

    let impacts = 0;
    for (let f = 0; f < 60; f++) {
      const res = solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 22, tearMode: false });
      if (res.impact) impacts++;
    }
    expect(impacts).toBe(0);
  });

  it('keeps kneehigh socks indestructible even in tear mode while emitting stronger slap impact', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(128);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat, 'kneehigh');

    const midP = Math.floor(data.rows * 0.6) * data.cols + Math.floor(data.cols * 0.5);
    const origin = new THREE.Vector3(solver.pos[midP * 3], solver.pos[midP * 3 + 1], solver.pos[midP * 3 + 2]);
    const normal = new THREE.Vector3(0, 0, 1);

    solver.beginPinch(origin, normal, true);
    for (let f = 0; f < 22; f++) {
      solver.movePinch(origin.clone().add(new THREE.Vector3(0, 0, 0.18)));
      solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.2, denier: 40, tearMode: true });
    }
    expect(solver.totalTears).toBe(0);
    expect(ladder.holes.length).toBe(0);

    solver.endPinch(true);
    let slapEvent = null as ReturnType<typeof solver.step>['impact'];
    for (let f = 0; f < 20; f++) {
      const res = solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.2, denier: 40, tearMode: true });
      if (res.impact) slapEvent = res.impact;
    }
    expect(slapEvent).not.toBeNull();
    expect(slapEvent!.styleMode).toBe('kneehigh');
    expect(slapEvent!.slapStrength).toBeGreaterThan(1.2);
  });

  it('allows pulling overknee cuff downward toward knee with slouching accordion folds', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(128);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat, 'overknee');

    const topIdx = (data.rows - 1) * data.cols + Math.floor(data.cols * 0.5);
    const initialTopY = solver.pos[topIdx * 3 + 1];
    const origin = new THREE.Vector3(solver.pos[topIdx * 3], initialTopY, solver.pos[topIdx * 3 + 2]);
    const normal = new THREE.Vector3(0, 0, 1);

    solver.beginPinch(origin, normal, false);
    for (let f = 0; f < 16; f++) {
      solver.movePinch(origin.clone().add(new THREE.Vector3(0, -0.26 * ((f + 1) / 16), 0)));
      solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 22, tearMode: false });
    }
    expect(solver.isCuffSliding).toBe(true);
    expect(solver.slouchRatio).toBeGreaterThan(0.35);
    expect(solver.pos[topIdx * 3 + 1]).toBeLessThan(initialTopY - 0.12);

    let maxFold = 0;
    for (let i = 0; i < solver.renderFold.length; i++) {
      if (solver.renderFold[i] > maxFold) maxFold = solver.renderFold[i];
    }
    expect(maxFold).toBeGreaterThan(0.15);

    solver.reset();
    expect(solver.slouchRatio).toBe(0);
  });

  it('supports Chatjip default tech_overknee style with cuff sliding, tearing, and zero phantom impacts', () => {
    const data = createSyntheticSleeveData();
    const ladder = new LadderRunSimulator(128);
    const mat = new THREE.MeshBasicMaterial();
    const solver = new StockingLegSolver(data, ladder, mat, mat, 'tech_overknee');

    expect(solver.currentCuffV).toBeCloseTo(0.86, 2);

    // 30 idle frames -> 0 phantom impacts
    let impacts = 0;
    for (let f = 0; f < 30; f++) {
      const res = solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 26, tearMode: false });
      if (res.impact) impacts++;
    }
    expect(impacts).toBe(0);

    // Cuff can slide down toward knee
    solver.setCuffV(0.45, true);
    expect(solver.currentCuffV).toBeCloseTo(0.45, 2);
    expect(solver.slouchRatio).toBeGreaterThan(0.7);
    solver.reset();

    // Tearable in tear mode
    const midP = Math.floor(data.rows * 0.6) * data.cols + Math.floor(data.cols * 0.5);
    const origin = new THREE.Vector3(solver.pos[midP * 3], solver.pos[midP * 3 + 1], solver.pos[midP * 3 + 2]);
    const normal = new THREE.Vector3(0, 0, 1);
    solver.beginPinch(origin, normal, true);
    for (let f = 0; f < 20; f++) {
      solver.movePinch(origin.clone().add(new THREE.Vector3(0, 0, 0.16)));
      solver.step({ dt: 1 / 60, substeps: 5, elasticity: 1.0, denier: 20, tearMode: true });
    }
    expect(solver.totalTears).toBeGreaterThan(0);
    expect(ladder.holes.length).toBeGreaterThan(0);
  });
});
