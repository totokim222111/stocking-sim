import { CHARACTER_ORDER, CHARACTER_PRESETS } from '../engine/characters';
import type {
  CameraPresetId,
  CharacterId,
  CharacterWearableCapabilities,
  InteractionMode,
  LightingPresetId,
  PosePresetId,
  StockingColorPreset,
  StockingConfig,
  StockingPattern,
  StockingStyleMode,
} from '../engine/types';

export const COLOR_PRESETS: StockingColorPreset[] = [
  { id: 'black', label: '묵흑', hex: '#141215', sheenHex: '#dfd7e2' },
  { id: 'charcoal', label: '스모크 챠콜', hex: '#1c181a', sheenHex: '#cfe0f5' },
  { id: 'cocoa', label: '코코아', hex: '#38221e', sheenHex: '#e5c8bb' },
  { id: 'nude', label: '내추럴 누드', hex: '#caa088', sheenHex: '#f8e2d6' },
  { id: 'smoke', label: '스모크 그레이', hex: '#464b54', sheenHex: '#dee1ea' },
  { id: 'wine', label: '딥 와인', hex: '#481827', sheenHex: '#e7bdc9' },
  { id: 'white', label: '진주 화이트', hex: '#eae6e2', sheenHex: '#ffffff' },
];

export interface HudActions {
  onModeChange: (mode: InteractionMode) => void;
  onCameraPreset: (preset: CameraPresetId) => void;
  onResetStockings: () => void;
  onToggleMute: () => boolean;
  onConfigChange: (patch: Partial<StockingConfig>) => void;
  onCharacterChange: (id: CharacterId) => void;
  onUploadGlb: (file: File) => void;
}

export class StockingHud {
  private root: HTMLElement;
  private drawer: HTMLElement;
  private hintEl: HTMLElement;
  private muteBtn: HTMLButtonElement;
  private rngDenier: HTMLInputElement;
  private rngElastic: HTMLInputElement;
  private denierValueEl: HTMLElement;
  private elasticValueEl: HTMLElement;
  private strainFillEl: HTMLElement;
  private strainPctEl: HTMLElement;
  private tearCountEl: HTMLElement;
  private wearablesRowEl: HTMLElement;
  private modeButtons = new Map<InteractionMode, HTMLButtonElement>();
  private camButtons = new Map<CameraPresetId, HTMLButtonElement>();
  private charButtons = new Map<CharacterId, HTMLButtonElement>();
  private swatchButtons = new Map<string, HTMLButtonElement>();
  private styleButtons = new Map<StockingStyleMode, HTMLButtonElement>();
  private patternButtons = new Map<StockingPattern, HTMLButtonElement>();
  private poseButtons = new Map<PosePresetId, HTMLButtonElement>();
  private actions: HudActions;
  private drawerOpen = false;
  private hintDismissed = false;

  constructor(
    root: HTMLElement,
    initialConfig: StockingConfig,
    initialChar: CharacterId,
    initialCaps: CharacterWearableCapabilities,
    actions: HudActions,
  ) {
    this.root = root;
    this.actions = actions;

    const charPillsHtml = CHARACTER_ORDER.map((cid) => {
      const p = CHARACTER_PRESETS[cid];
      return `
        <button type="button" class="char-pill" data-char="${cid}" aria-pressed="${cid === initialChar}">
          <img class="char-thumb" src="${p.avatarUrl}" alt="" width="24" height="24" />
          <span>${p.name}</span>
          <span class="char-ver">${p.versionTag}</span>
        </button>`;
    }).join('');

    this.root.innerHTML = `
      <div class="status-chip" id="status-chip">
        <span>장력</span>
        <div class="strain-track"><div class="strain-fill" id="strain-fill"></div></div>
        <strong id="strain-pct">0%</strong>
        <span>·</span>
        <span>파손 <strong id="tear-count">0</strong></span>
      </div>

      <div class="char-switcher" id="char-switcher" role="group" aria-label="캐릭터 선택">
        ${charPillsHtml}
      </div>

      <div class="hint-pill" id="hint-pill">스타킹을 당기거나 윗단을 무릎 쪽으로 내려보세요 · 빈 곳 드래그로 회전</div>

      <aside class="settings-drawer" id="settings-drawer" aria-hidden="true">
        <div class="drawer-header">
          <span class="drawer-title">스타킹 설정</span>
          <button type="button" class="icon-close" id="btn-close-drawer" aria-label="설정 닫기">✕</button>
        </div>

        <div class="drawer-body">
          <div class="control-group">
            <div class="control-head">
              <label for="rng-denier">두께</label>
              <span class="mono-val" id="val-denier">${initialConfig.denier}D</span>
            </div>
            <input id="rng-denier" type="range" min="10" max="80" step="2" value="${initialConfig.denier}" />
          </div>

          <div class="control-group">
            <div class="control-head">
              <label for="rng-elastic">탄성</label>
              <span class="mono-val" id="val-elastic">${initialConfig.elasticity.toFixed(1)}×</span>
            </div>
            <input id="rng-elastic" type="range" min="0.4" max="1.5" step="0.05" value="${initialConfig.elasticity}" />
          </div>

          <div class="control-group">
            <span class="group-label">색상</span>
            <div class="swatch-row" id="swatch-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">무늬</span>
            <div class="chip-row" id="pattern-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">형태</span>
            <div class="chip-row" id="style-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">자세</span>
            <div class="chip-row" id="pose-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">조명</span>
            <div class="chip-row" id="light-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">착용</span>
            <div class="chip-row" id="wearables-row"></div>
          </div>

          <div class="control-group">
            <span class="group-label">모델</span>
            <label class="file-btn" for="inp-glb">다른 GLB 불러오기</label>
            <input id="inp-glb" type="file" accept=".glb,.gltf" hidden />
          </div>
        </div>
      </aside>

      <nav class="bottom-bar" aria-label="조작 도구">
        <div class="bar-group" id="grp-mode">
          <button type="button" class="pill-btn" data-mode="pull" aria-pressed="true">당기기</button>
          <button type="button" class="pill-btn" data-mode="tear" aria-pressed="false">찢기</button>
          <button type="button" class="pill-btn" data-mode="orbit" aria-pressed="false">시점</button>
        </div>
        <div class="bar-divider"></div>
        <div class="bar-group" id="grp-cam">
          <button type="button" class="pill-btn" data-cam="legs" aria-pressed="true">다리</button>
          <button type="button" class="pill-btn" data-cam="thighs" aria-pressed="false">허벅지</button>
          <button type="button" class="pill-btn" data-cam="calves" aria-pressed="false">종아리</button>
          <button type="button" class="pill-btn" data-cam="full" aria-pressed="false">전신</button>
          <button type="button" class="pill-btn" data-cam="face" aria-pressed="false">얼굴</button>
        </div>
        <div class="bar-divider"></div>
        <div class="bar-group">
          <button type="button" class="pill-btn action-btn" id="btn-reset">새 스타킹</button>
          <button type="button" class="pill-btn" id="btn-settings" aria-pressed="false">설정</button>
          <button type="button" class="pill-btn" id="btn-mute" aria-pressed="false">소리 켬</button>
        </div>
      </nav>
    `;

    this.drawer = this.root.querySelector('#settings-drawer')!;
    this.hintEl = this.root.querySelector('#hint-pill')!;
    this.muteBtn = this.root.querySelector('#btn-mute')!;
    this.rngDenier = this.root.querySelector<HTMLInputElement>('#rng-denier')!;
    this.rngElastic = this.root.querySelector<HTMLInputElement>('#rng-elastic')!;
    this.denierValueEl = this.root.querySelector('#val-denier')!;
    this.elasticValueEl = this.root.querySelector('#val-elastic')!;
    this.strainFillEl = this.root.querySelector('#strain-fill')!;
    this.strainPctEl = this.root.querySelector('#strain-pct')!;
    this.tearCountEl = this.root.querySelector('#tear-count')!;
    this.wearablesRowEl = this.root.querySelector('#wearables-row')!;

    this.bindEvents(initialConfig, initialCaps);
    setTimeout(() => this.dismissHint(), 5200);
  }

  updateStatus(strainNorm: number, tearCount: number): void {
    const pct = Math.round(Math.max(0, Math.min(1, strainNorm)) * 100);
    this.strainFillEl.style.width = `${pct}%`;
    this.strainPctEl.textContent = `${pct}%`;
    this.tearCountEl.textContent = String(tearCount);
  }

  dismissHint(): void {
    if (this.hintDismissed) return;
    this.hintDismissed = true;
    this.hintEl.classList.add('is-hidden');
  }

  setMode(mode: InteractionMode): void {
    for (const [m, btn] of this.modeButtons) {
      btn.setAttribute('aria-pressed', String(m === mode));
    }
  }

  setCameraPreset(preset: CameraPresetId): void {
    for (const [p, btn] of this.camButtons) {
      btn.setAttribute('aria-pressed', String(p === preset));
    }
  }

  setActiveCharacter(id: CharacterId | null): void {
    for (const [cid, btn] of this.charButtons) {
      btn.setAttribute('aria-pressed', String(cid === id));
    }
  }

  setCharacterBusy(busy: boolean): void {
    for (const btn of this.charButtons.values()) {
      btn.disabled = busy;
    }
  }

  syncConfigControls(cfg: StockingConfig, caps: CharacterWearableCapabilities): void {
    this.rngDenier.value = String(cfg.denier);
    this.denierValueEl.textContent = `${cfg.denier}D`;
    this.rngElastic.value = String(cfg.elasticity);
    this.elasticValueEl.textContent = `${cfg.elasticity.toFixed(1)}×`;

    for (const [hex, btn] of this.swatchButtons) {
      btn.setAttribute('aria-pressed', String(hex.toLowerCase() === cfg.colorHex.toLowerCase()));
    }
    for (const [val, btn] of this.styleButtons) {
      btn.setAttribute('aria-pressed', String(val === cfg.styleMode));
    }
    for (const [val, btn] of this.patternButtons) {
      btn.setAttribute('aria-pressed', String(val === cfg.pattern));
    }
    for (const [val, btn] of this.poseButtons) {
      btn.setAttribute('aria-pressed', String(val === cfg.pose));
    }
    this.renderWearableControls(cfg, caps);
  }

  private renderWearableControls(cfg: StockingConfig, caps: CharacterWearableCapabilities): void {
    this.wearablesRowEl.innerHTML = '';
    const addToggle = (id: string, label: string, initial: boolean, onToggle: (next: boolean) => void) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.id = id;
      btn.textContent = label;
      btn.setAttribute('aria-pressed', String(initial));
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('aria-pressed') !== 'true';
        btn.setAttribute('aria-pressed', String(next));
        onToggle(next);
      });
      this.wearablesRowEl.append(btn);
    };

    if (caps.hasShoes) {
      addToggle('tgl-loafers', caps.shoeLabel, cfg.showLoafers, (showLoafers) =>
        this.actions.onConfigChange({ showLoafers }),
      );
    }
    if (caps.hasSkirt) {
      addToggle('tgl-skirt', '치마', cfg.showSkirt, (showSkirt) => this.actions.onConfigChange({ showSkirt }));
    }
    if (caps.hasJacket) {
      addToggle('tgl-jacket', '자켓', cfg.showJacket, (showJacket) => this.actions.onConfigChange({ showJacket }));
    }
    if (caps.hasPouch) {
      addToggle('tgl-pouch', '파우치', cfg.showPouch, (showPouch) => this.actions.onConfigChange({ showPouch }));
    }
  }

  private bindEvents(cfg: StockingConfig, caps: CharacterWearableCapabilities): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-char]').forEach((btn) => {
      const cid = btn.dataset.char as CharacterId;
      this.charButtons.set(cid, btn);
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-pressed') === 'true') return;
        this.actions.onCharacterChange(cid);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      const m = btn.dataset.mode as InteractionMode;
      this.modeButtons.set(m, btn);
      btn.addEventListener('click', () => {
        this.setMode(m);
        this.actions.onModeChange(m);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((btn) => {
      const p = btn.dataset.cam as CameraPresetId;
      this.camButtons.set(p, btn);
      btn.addEventListener('click', () => {
        this.setCameraPreset(p);
        this.actions.onCameraPreset(p);
      });
    });

    this.root.querySelector('#btn-reset')?.addEventListener('click', () => {
      this.actions.onResetStockings();
    });

    const settingsBtn = this.root.querySelector<HTMLButtonElement>('#btn-settings')!;
    const toggleDrawer = (open: boolean) => {
      this.drawerOpen = open;
      this.drawer.classList.toggle('is-open', open);
      this.drawer.setAttribute('aria-hidden', String(!open));
      settingsBtn.setAttribute('aria-pressed', String(open));
    };
    settingsBtn.addEventListener('click', () => toggleDrawer(!this.drawerOpen));
    this.root.querySelector('#btn-close-drawer')?.addEventListener('click', () => toggleDrawer(false));

    this.muteBtn.addEventListener('click', () => {
      const muted = this.actions.onToggleMute();
      this.muteBtn.textContent = muted ? '음소거' : '소리 켬';
      this.muteBtn.setAttribute('aria-pressed', String(muted));
    });

    this.rngDenier.addEventListener('input', () => {
      const val = Number(this.rngDenier.value);
      this.denierValueEl.textContent = `${val}D`;
      this.actions.onConfigChange({ denier: val });
    });

    this.rngElastic.addEventListener('input', () => {
      const val = Number(this.rngElastic.value);
      this.elasticValueEl.textContent = `${val.toFixed(1)}×`;
      this.actions.onConfigChange({ elasticity: val });
    });

    const swatchRow = this.root.querySelector('#swatch-row')!;
    for (const c of COLOR_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch-btn';
      btn.title = c.label;
      btn.setAttribute('aria-label', c.label);
      btn.style.background = c.hex;
      btn.setAttribute('aria-pressed', String(c.hex === cfg.colorHex));
      btn.addEventListener('click', () => {
        for (const b of this.swatchButtons.values()) {
          b.setAttribute('aria-pressed', String(b === btn));
        }
        this.actions.onConfigChange({ colorHex: c.hex, sheenHex: c.sheenHex });
      });
      this.swatchButtons.set(c.hex, btn);
      swatchRow.append(btn);
    }

    const patterns: Array<[StockingPattern, string]> = [
      ['plain', '민무늬'],
      ['backseam', '백심'],
      ['fishnet', '망사'],
      ['ribbed', '세로 리브'],
      ['dot', '도트'],
      ['lace', '레이스 자카드'],
    ];
    this.buildChipGroup('#pattern-row', patterns, cfg.pattern, this.patternButtons, (pattern) => {
      this.actions.onConfigChange({ pattern });
    });

    const styles: Array<[StockingStyleMode, string]> = [
      ['tech_overknee', '기본 테크 (블루V)'],
      ['overknee', '오버니 (레이스)'],
      ['pantyhose', '팬티스타킹'],
      ['kneehigh', '니하이삭스'],
    ];
    this.buildChipGroup('#style-row', styles, cfg.styleMode, this.styleButtons, (styleMode) => {
      this.actions.onConfigChange({ styleMode });
    });

    const poses: Array<[PosePresetId, string]> = [
      ['stand', '조신하게 서기'],
      ['close_knees', '무릎 모으기'],
      ['straight', '바르게 서기'],
      ['sit', '앉기'],
    ];
    this.buildChipGroup('#pose-row', poses, cfg.pose, this.poseButtons, (pose) => {
      this.actions.onConfigChange({ pose });
    });

    const lights: Array<[LightingPresetId, string]> = [
      ['dark_studio', '어두운 스튜디오'],
      ['rim_dramatic', '역광 림'],
      ['bright_studio', '밝은 스튜디오'],
    ];
    this.buildChipGroup('#light-row', lights, cfg.lighting, undefined, (lighting) => {
      this.actions.onConfigChange({ lighting });
    });

    this.renderWearableControls(cfg, caps);

    const inpGlb = this.root.querySelector<HTMLInputElement>('#inp-glb')!;
    inpGlb.addEventListener('change', () => {
      const file = inpGlb.files?.[0];
      if (file) {
        this.actions.onUploadGlb(file);
        inpGlb.value = '';
      }
    });
  }

  private buildChipGroup<T extends string>(
    selector: string,
    items: Array<[T, string]>,
    initial: T,
    store: Map<T, HTMLButtonElement> | undefined,
    onSelect: (val: T) => void,
  ): void {
    const container = this.root.querySelector(selector)!;
    const btns: HTMLButtonElement[] = [];
    for (const [val, label] of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = label;
      btn.setAttribute('aria-pressed', String(val === initial));
      btn.addEventListener('click', () => {
        btns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        onSelect(val);
      });
      btns.push(btn);
      store?.set(val, btn);
      container.append(btn);
    }
  }
}
