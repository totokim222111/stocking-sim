import { describe, expect, it } from 'vitest';
import { ThighSoftTissueSolver } from '../src/engine/soft-tissue';

describe('ThighSoftTissueSolver (firm-pudding elasticity & immediate uncovered recovery)', () => {
  it('stays completely still at equilibrium with zero idle tremor', () => {
    const solver = new ThighSoftTissueSolver();
    const inp = { styleMode: 'overknee' as const, cuffV: 0.84, slouch: 0, elasticity: 1.0, denier: 22 };
    solver.snapToEquilibrium(inp, inp);

    for (let i = 0; i < 60; i++) {
      solver.step(1 / 60, inp, inp);
    }
    const diag = solver.getDiagnostics('R');
    expect(diag.maxAbsVelMmS).toBe(0);
    // 덮여있는 허벅지 중상부(0.76)는 압박되어 음수 변위 유지
    expect(diag.upperThighDispMm).toBeLessThan(-1.2);
  });

  it('pops uncovered thigh skin immediately back up with firm-pudding rebound when cuff slides down', () => {
    const solver = new ThighSoftTissueSolver();
    const up = { styleMode: 'overknee' as const, cuffV: 0.84, slouch: 0, elasticity: 1.15, denier: 24 };
    solver.snapToEquilibrium(up, up);
    const before = solver.getDiagnostics('R').upperThighDispMm;
    expect(before).toBeLessThan(-1.5);

    // 윗단을 무릎(0.42)으로 빠르게 내림
    let peakOvershoot = -99;
    for (let f = 0; f < 36; f++) {
      const t = Math.min(1, (f + 1) / 8);
      const cuffV = 0.84 - (0.84 - 0.42) * t;
      const slouch = Math.min(1, (0.84 - cuffV) / (0.84 - 0.36));
      const down = { styleMode: 'overknee' as const, cuffV, slouch, elasticity: 1.15, denier: 24 };
      solver.step(1 / 60, up, down);
      const d = solver.getDiagnostics('R').upperThighDispMm;
      if (d > peakOvershoot) peakOvershoot = d;
    }

    // 단단한 푸딩처럼 원래 자리(0mm)를 넘어 살짝 탄성 있게 튀어올랐는지 확인
    expect(peakOvershoot).toBeGreaterThan(0.25);

    // 0.6초 추가 안정화 후 안 닿는 허벅지 피부가 정확히 원래 자리(0mm)로 복원
    const settled = { styleMode: 'overknee' as const, cuffV: 0.42, slouch: 0.875, elasticity: 1.15, denier: 24 };
    for (let f = 0; f < 40; f++) {
      solver.step(1 / 60, up, settled);
    }
    const after = solver.getDiagnostics('R');
    expect(Math.abs(after.upperThighDispMm)).toBeLessThan(0.08);
    expect(after.maxAbsVelMmS).toBeLessThan(0.5);
  });

  it('creates a damped firm-pudding slap ripple on impact and settles cleanly', () => {
    const solver = new ThighSoftTissueSolver();
    const inp = { styleMode: 'kneehigh' as const, cuffV: 0.72, slouch: 0, elasticity: 1.25, denier: 22 };
    solver.snapToEquilibrium(inp, inp);
    const eq = solver.sampleDispMeters('R', 0.68, 1.0);

    solver.injectSlapImpulse('R', 0.68, 1.0, true);
    let minRel = 0;
    let maxRel = 0;
    for (let f = 0; f < 40; f++) {
      solver.step(1 / 60, inp, inp);
      const rel = solver.sampleDispMeters('R', 0.68, 1.0) - eq;
      if (rel < minRel) minRel = rel;
      if (rel > maxRel) maxRel = rel;
    }
    // 타격 직후 안쪽 눌림(-) -> 탄성 반발(+) 모두 발생 확인
    expect(minRel).toBeLessThan(-0.0018);
    expect(maxRel).toBeGreaterThan(0.0004);
  });
});
