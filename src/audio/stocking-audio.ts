/**
 * 외부 음원 파일 없이 100% WebAudio API로 합성하는 스타킹 물리·호흡 오디오 엔진.
 * (대사 없이 마찰음, 피부 타격 스냅, 찢어짐/올나감, 절제된 호흡/움찔 숨소리만 생성)
 */
export class StockingAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private stretchGain: GainNode | null = null;
  private stretchFilter: BiquadFilterNode | null = null;

  private breathGain: GainNode | null = null;
  private breathFilter: BiquadFilterNode | null = null;

  private muted = false;
  private lastLadderTickTime = 0;
  private lastFlinchTime = 0;
  private lastSprayTime = 0;
  private lastSplashTime = 0;
  private smoothedSpeed = 0;

  get isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.03);
    }
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.72;
      this.masterGain.connect(this.ctx.destination);

      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.setupContinuousLoops(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const ch = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      ch[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
    }
    return buffer;
  }

  private setupContinuousLoops(ctx: AudioContext): void {
    if (!this.noiseBuffer || !this.masterGain) return;

    // 1. 나일론 신장 마찰 루프
    const stretchSrc = ctx.createBufferSource();
    stretchSrc.buffer = this.noiseBuffer;
    stretchSrc.loop = true;

    const sFilter = ctx.createBiquadFilter();
    sFilter.type = 'bandpass';
    sFilter.frequency.value = 2400;
    sFilter.Q.value = 1.6;

    const sGain = ctx.createGain();
    sGain.gain.value = 0;

    stretchSrc.connect(sFilter);
    sFilter.connect(sGain);
    sGain.connect(this.masterGain);
    stretchSrc.start();
    this.stretchFilter = sFilter;
    this.stretchGain = sGain;

    // 2. 절제된 호흡 루프
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = this.noiseBuffer;
    breathSrc.loop = true;

    const bFilter = ctx.createBiquadFilter();
    bFilter.type = 'bandpass';
    bFilter.frequency.value = 540;
    bFilter.Q.value = 2.4;

    const bGain = ctx.createGain();
    bGain.gain.value = 0;

    breathSrc.connect(bFilter);
    bFilter.connect(bGain);
    bGain.connect(this.masterGain);
    breathSrc.start();
    this.breathFilter = bFilter;
    this.breathGain = bGain;
  }

  updateStretch(speedWorld: number, strainNorm: number, active: boolean): void {
    if (!this.ctx || !this.stretchGain || !this.stretchFilter) return;
    const now = this.ctx.currentTime;
    const targetSpeed = active ? Math.min(1, speedWorld * 1.45) : 0;
    this.smoothedSpeed = this.smoothedSpeed * 0.72 + targetSpeed * 0.28;

    const gain = active ? Math.min(0.11, this.smoothedSpeed * (0.04 + strainNorm * 0.08)) : 0;
    const freq = 1800 + strainNorm * 2200 + this.smoothedSpeed * 900;

    this.stretchGain.gain.setTargetAtTime(gain, now, 0.03);
    this.stretchFilter.frequency.setTargetAtTime(freq, now, 0.04);
  }

  updateBreathing(breathPhase: number, tension: number): void {
    if (!this.ctx || !this.breathGain || !this.breathFilter) return;
    const now = this.ctx.currentTime;
    // 들숨/날숨 극소량 공기음
    const wave = Math.max(0, Math.sin(breathPhase));
    const gain = (0.004 + tension * 0.012) * wave;
    const freq = 460 + tension * 220 + wave * 120;
    this.breathGain.gain.setTargetAtTime(gain, now, 0.08);
    this.breathFilter.frequency.setTargetAtTime(freq, now, 0.08);
  }

  /**
   * 놓은 스타킹/니하이가 피부에 부딪힐 때 찰싹! 타격음을 합성한다.
   * 젖은 상태(wetness > 0)에서는 물막이 터지는 촉촉한 "피챡/찰싹!" 질감을 겹친다.
   */
  playSnapSlap(intensity: number, denier: number, isKneehigh = false, wetness = 0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const power = Math.max(0.1, Math.min(1.2, intensity * (isKneehigh ? 1.18 : 1.0)));
    const denNorm = (denier - 10) / 70;
    const wet = Math.max(0, Math.min(1, wetness));

    // 1. 피부 찰싹 저역 탄성 펀치
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    const startFreq = isKneehigh ? 145 + power * 55 : 175 + power * 72 - denNorm * 35;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(isKneehigh ? 44 : 56, now + (isKneehigh ? 0.082 : 0.062));

    oscGain.gain.setValueAtTime(0.001, now);
    oscGain.gain.linearRampToValueAtTime(0.28 * power, now + 0.003);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + (isKneehigh ? 0.095 : 0.072));

    osc.connect(oscGain);
    oscGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.105);

    // 2. 피부 밀착 "찰싹!" 광대역 크랙 트랜지언트 (12~18ms)
    const crack = ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    crack.playbackRate.value = isKneehigh ? 0.95 : 1.32 - denNorm * 0.3;

    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(isKneehigh ? 1550 : 2550 - denNorm * 800, now);
    crackFilter.Q.value = isKneehigh ? 0.95 : 1.25;

    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.001, now);
    crackGain.gain.linearRampToValueAtTime((isKneehigh ? 0.42 : 0.34) * power, now + 0.0018);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + (isKneehigh ? 0.056 : 0.038));

    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(this.masterGain);
    crack.start(now, Math.random() * 0.8, 0.065);

    // 3. 젖은 스타킹 타격 시 물막 파열 + 사방으로 튀는 미세 물방울 소리
    if (wet > 0.08) {
      this.playWaterSplash(power * (0.45 + wet * 0.85));
    }
  }

  /**
   * 분무기 압력 노즐 분사음("치이익—")을 합성한다.
   */
  playSprayMist(strength = 1.0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSprayTime < 0.16) return;
    this.lastSprayTime = now;

    const p = Math.max(0.25, Math.min(1.2, strength));

    // 고역 미세 안개 노즐 쉬이익
    const mistSrc = this.ctx.createBufferSource();
    mistSrc.buffer = this.noiseBuffer;
    mistSrc.playbackRate.value = 1.85 + Math.random() * 0.25;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3400, now);

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(5200 + Math.random() * 650, now);
    bp.frequency.exponentialRampToValueAtTime(3100, now + 0.17);
    bp.Q.value = 0.85;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.19 * p, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

    mistSrc.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    mistSrc.start(now, Math.random() * 0.9, 0.21);

    // 노즐 밸브 짧은 펌프 클릭
    const click = this.ctx.createOscillator();
    const clickGain = this.ctx.createGain();
    click.type = 'sine';
    click.frequency.setValueAtTime(920, now);
    click.frequency.exponentialRampToValueAtTime(280, now + 0.018);
    clickGain.gain.setValueAtTime(0.045 * p, now);
    clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
    click.connect(clickGain);
    clickGain.connect(this.masterGain);
    click.start(now);
    click.stop(now + 0.022);
  }

  /**
   * 젖은 스타킹을 튕길 때 피부와 주변으로 물방울이 튀는 청량한 스플래시 사운드.
   */
  playWaterSplash(intensity = 0.7): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastSplashTime < 0.07) return;
    this.lastSplashTime = now;

    const p = Math.max(0.15, Math.min(1.2, intensity));

    // 물막 파열 스플래시 버스트
    const burst = this.ctx.createBufferSource();
    burst.buffer = this.noiseBuffer;
    burst.playbackRate.value = 1.45;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(3400, now);
    filt.frequency.exponentialRampToValueAtTime(1150, now + 0.11);
    filt.Q.value = 1.1;
    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.001, now);
    bGain.gain.linearRampToValueAtTime(0.24 * p, now + 0.004);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    burst.connect(filt);
    filt.connect(bGain);
    bGain.connect(this.masterGain);
    burst.start(now, Math.random() * 0.7, 0.14);

    // 튕겨 나간 작은 물방울들이 피부/바닥에 떨어지는 3~5개 미세 '톡톡' 공명음
    const dropCount = Math.min(5, Math.max(2, Math.round(2 + p * 3)));
    for (let i = 0; i < dropCount; i++) {
      const t0 = now + 0.015 + i * 0.022 + Math.random() * 0.018;
      const osc = this.ctx.createOscillator();
      const dGain = this.ctx.createGain();
      osc.type = 'sine';
      const baseF = 1100 + Math.random() * 1400;
      osc.frequency.setValueAtTime(baseF, t0);
      osc.frequency.exponentialRampToValueAtTime(baseF * 1.55, t0 + 0.026);
      dGain.gain.setValueAtTime(0.001, t0);
      dGain.gain.linearRampToValueAtTime(0.032 * p * (1 - i * 0.14), t0 + 0.003);
      dGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.032);
      osc.connect(dGain);
      dGain.connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.036);
    }
  }

  /**
   * 스타킹 원단이 찢어질 때 연속 크랙클/파열음을 합성한다.
   */
  playTear(intensity = 0.8): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const power = Math.max(0.2, Math.min(1, intensity));

    for (let g = 0; g < 4; g++) {
      const t0 = now + g * 0.024 + Math.random() * 0.01;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.playbackRate.value = 1.3 + Math.random() * 0.6;

      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(1400 + g * 550 + Math.random() * 600, t0);
      hp.Q.value = 1.8;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.22 * power * (1 - g * 0.14), t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.052);

      src.connect(hp);
      hp.connect(gain);
      gain.connect(this.masterGain);
      src.start(t0, Math.random(), 0.06);
    }
  }

  /**
   * 수직 올나감이 한 칸씩 풀릴 때의 미세한 틱 사운드.
   */
  playLadderTick(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this.lastLadderTickTime < 0.055) return;
    this.lastLadderTickTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 1.7;

    const bp = this.createSafeFilter(this.ctx, 2900 + Math.random() * 700, 3.2);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random(), 0.03);
  }

  /**
   * 강한 타격 시 짧은 놀람 들숨(움찔 호흡, 대사 없음).
   */
  playFlinchBreath(intensity: number): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    if (intensity < 0.25) return;
    const now = this.ctx.currentTime;
    if (now - this.lastFlinchTime < 0.45) return;
    this.lastFlinchTime = now;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950, now);
    bp.frequency.exponentialRampToValueAtTime(1450, now + 0.09);
    bp.Q.value = 3.5;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.065 * Math.min(1, intensity), now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 0.5, 0.18);
  }

  private createSafeFilter(ctx: AudioContext, freq: number, q: number): BiquadFilterNode {
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = freq;
    bp.Q.value = q;
    return bp;
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
