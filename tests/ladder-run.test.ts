import { describe, expect, it } from 'vitest';
import { LadderRunSimulator } from '../src/engine/ladder-run';

describe('LadderRunSimulator (TearAndLadder)', () => {
  it('rasterizes almond tear holes (R/G) and propagates vertical ladder runs (B)', () => {
    const sim = new LadderRunSimulator(256);
    const added = sim.spawnOrGrowTear(0.5, 0.5, 0.85, 0.1);
    expect(added).toBe(1);
    expect(sim.holes.length).toBe(1);
    expect(sim.activeRuns.length).toBe(2);

    // 같은 위치 근처를 다시 찢으면 새 구멍 난립 대신 기존 구멍이 성장해야 함
    const prevRx = sim.holes[0].rx;
    const grown = sim.spawnOrGrowTear(0.51, 0.51, 0.8, 0.05);
    expect(grown).toBe(1);
    expect(sim.holes.length).toBe(1);
    expect(sim.holes[0].rx).toBeGreaterThan(prevRx);

    let totalTicks = 0;
    for (let i = 0; i < 30; i++) {
      totalTicks += sim.step(1 / 30, () => 1.2);
    }
    expect(totalTicks).toBeGreaterThan(0);

    // 세로 중심선(u=0.5 -> x=128)에서 구멍(R)과 수직 올나감(B)이 그려졌는지 확인
    const cx = 128;
    let holePixels = 0;
    let ladderPixels = 0;
    for (let y = 10; y < 245; y++) {
      const idx = (y * 256 + cx) * 4;
      if (sim.data[idx] > 100) holePixels++;
      if (sim.data[idx + 2] > 20) ladderPixels++;
    }
    expect(holePixels).toBeGreaterThan(8);
    expect(ladderPixels).toBeGreaterThan(25);
    expect(sim.getTearWeaknessAt(0.5, 0.5)).toBeGreaterThan(0.5);

    sim.reset();
    expect(sim.holes.length).toBe(0);
    expect(sim.activeRuns.length).toBe(0);
    expect(sim.data.every((v) => v === 0)).toBe(true);
  });
});
