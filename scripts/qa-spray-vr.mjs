import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = resolve(process.cwd(), 'dist');
const OUT_DIR = process.argv[2]
  ? resolve(process.argv[2])
  : resolve('C:/Users/Administrator/.gemini/antigravity/brain/3924728c-7de5-47f6-aae2-e8b059579044/scratch/qa_spray_vr_s1');

mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.webp': 'image/webp',
  '.png': 'image/png',
};

function startStaticServer() {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const safeRel = normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = join(DIST_DIR, safeRel);
      if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        res.statusCode = 404;
        res.end('Not Found');
        return;
      }
      const ext = extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

async function run() {
  const { server, url } = await startStaticServer();
  const defaultExe = chromium.executablePath();
  const fallbackExe = 'D:/Cache/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe';
  const executablePath = existsSync(defaultExe) ? defaultExe : (existsSync(fallbackExe) ? fallbackExe : undefined);
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: [
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader',
    ],
  });

  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__STOCKING_SIM__?.getMetrics() !== null, { timeout: 45000 });
    await page.waitForTimeout(600);

    // 1. 데스크톱 vs VR 드로우콜 정량 계측 (젬짱 v4)
    const gemDesktopVr = await page.evaluate(() => window.__STOCKING_SIM__.getVrMetrics());
    await page.evaluate(() => window.__STOCKING_SIM__.setVrOptimizationPreview(true, 'performance'));
    await page.waitForTimeout(220);
    const gemOptVr = await page.evaluate(() => window.__STOCKING_SIM__.getVrMetrics());
    await page.evaluate(() => window.__STOCKING_SIM__.setVrOptimizationPreview(false));
    await page.waitForTimeout(180);
    console.log('GEM_V4 DrawCalls Desktop vs VR_72Hz:', JSON.stringify({
      desktop: { dc: gemDesktopVr.drawCalls, tris: gemDesktopVr.triangles },
      vr72: { dc: gemOptVr.drawCalls, tris: gemOptVr.triangles },
    }));

    // 2. 젬짱 v4 A/B 분무기: (A) 건조 기준 컷 -> (B) 분사 미스트 -> (C) 젖은 광택 클로즈업 -> (D) 당기고 튕길 때 물튐!
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setMode('spray');
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.30 * s, m.topBandY - 0.14 * s, m.centerZ + 0.68 * s],
        [m.centerX - 0.02 * s, m.topBandY - 0.19 * s, m.centerZ + 0.03 * s],
      );
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(OUT_DIR, '01a_gem_dry_baseline.png') });

    // 분사 직후 미스트 콘 & 비말 캡처
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.simulateSpray('R', 0.68, 5, 0.50);
      sim.simulateSpray('R', 0.88, 3, 0.50); // 위쪽 맨살 허벅지에도 분무
    });
    await page.waitForTimeout(55);
    const midSprayDiag = await page.evaluate(() => window.__STOCKING_SIM__.getWaterDiagnostics());
    console.log('GEM_V4 mid-spray diag:', JSON.stringify(midSprayDiag));
    await page.screenshot({ path: resolve(OUT_DIR, '01b_gem_spray_mist_mid.png') });

    // 충분히 젖은 직후(~0.35초: 짙은 젖은 스타킹 색감 + 맨살 위 스르륵 흘러내리는 투명 물줄기 확인)
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.simulateSpray('R', 0.64, 5, 0.50);
      sim.simulateSpray('R', 0.92, 4, 0.50);
    });
    await page.waitForTimeout(320);
    const wetDiag = await page.evaluate(() => window.__STOCKING_SIM__.getWaterDiagnostics());
    console.log('GEM_V4 wet-flowing diag:', JSON.stringify(wetDiag));
    await page.screenshot({ path: resolve(OUT_DIR, '01c_gem_wet_gloss_closeup.png') });

    // ~2.8초 경과: 물줄기는 스르륵 사라지고 매끄러운 피부 광택 + 짙은 젖은 스타킹 색감만 남은 상태 확인
    await page.waitForTimeout(2600);
    const afterRunoffDiag = await page.evaluate(() => window.__STOCKING_SIM__.getWaterDiagnostics());
    console.log('GEM_V4 after-runoff sheen diag:', JSON.stringify(afterRunoffDiag));
    await page.screenshot({ path: resolve(OUT_DIR, '01e_gem_skin_sheen_after_runoff.png') });

    // 젖은 스타킹을 당겼다 놓을 때 물방울 비산 + 피부/반대쪽 다리 튐!
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setMode('pull');
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.36 * s, m.topBandY - 0.16 * s, m.centerZ + 0.82 * s],
        [m.centerX, m.topBandY - 0.22 * s, m.centerZ + 0.03 * s],
      );
      const res = sim.simulatePullAndRelease('R', [-0.03, 0.0, 0.16], false, 16, 0.68);
      res?.release();
    });
    await page.waitForTimeout(115);
    const splashDiag = await page.evaluate(() => window.__STOCKING_SIM__.getWaterDiagnostics());
    console.log('GEM_V4 wet snap-splash diag:', JSON.stringify(splashDiag));
    await page.screenshot({ path: resolve(OUT_DIR, '01d_gem_wet_snap_splash.png') });

    // 3. 지피짱 v1 전환 -> VR 드로우콜 계측 + 분무·젖음·물튐·젖은 커프 내림(젖은 맨살 노출)
    await page.evaluate(async () => await window.__STOCKING_SIM__.switchCharacter('chatjip'));
    await page.waitForTimeout(650);

    const cjDesktopVr = await page.evaluate(() => window.__STOCKING_SIM__.getVrMetrics());
    await page.evaluate(() => window.__STOCKING_SIM__.setVrOptimizationPreview(true, 'performance'));
    await page.waitForTimeout(220);
    const cjOptVr = await page.evaluate(() => window.__STOCKING_SIM__.getVrMetrics());
    await page.evaluate(() => window.__STOCKING_SIM__.setVrOptimizationPreview(false));
    await page.waitForTimeout(180);
    console.log('CHATJIP_V1 DrawCalls Desktop vs VR_72Hz:', JSON.stringify({
      desktop: { dc: cjDesktopVr.drawCalls, tris: cjDesktopVr.triangles },
      vr72: { dc: cjOptVr.drawCalls, tris: cjOptVr.triangles },
    }));

    // 지피짱 v1 분무 -> 젖은 테크 블루V 스타킹 -> 당기고 튕길 때 물튐
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.32 * s, m.topBandY - 0.14 * s, m.centerZ + 0.74 * s],
        [m.centerX, m.topBandY - 0.20 * s, m.centerZ + 0.03 * s],
      );
      sim.simulateSpray('R', 0.68, 7, 0.50);
      sim.simulateSpray('R', 0.90, 4, 0.50);
    });
    await page.waitForTimeout(280);
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      const res = sim.simulatePullAndRelease('R', [-0.03, 0.0, 0.16], false, 16, 0.68);
      res?.release();
    });
    await page.waitForTimeout(115);
    const cjSplashDiag = await page.evaluate(() => window.__STOCKING_SIM__.getWaterDiagnostics());
    console.log('CHATJIP_V1 wet snap-splash diag:', JSON.stringify(cjSplashDiag));
    await page.screenshot({ path: resolve(OUT_DIR, '02a_chatjip_wet_snap_splash.png') });

    // 젖은 스타킹 커프를 무릎 쪽으로 내려 젖은 허벅지 맨살이 빛나는지 검증
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.simulateCuffSlide('R', 0.44, true);
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.28 * s, m.topBandY - 0.14 * s, m.centerZ + 0.68 * s],
        [m.centerX - 0.02 * s, m.topBandY - 0.18 * s, m.centerZ + 0.03 * s],
      );
    });
    await page.waitForTimeout(260);
    await page.screenshot({ path: resolve(OUT_DIR, '02b_chatjip_wet_slouch_exposed_skin.png') });

    // 4. VR 72Hz 최적화 모드 + Quest 2 표준 양손(뒤집힘 여부 육안 검수!) + 3D 분무기 + 플로팅 3D VR 컨트롤 패널
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.resetStockings();
      sim.setVrOptimizationPreview(true, 'performance');
      sim.previewVrHandsAndPanel(true, true, false);
      const m = sim.getMetrics();
      const s = m.scale;
      // 양손(좌: 표준 손, 우: 3D 분무기) + 좌측 3D VR 컨트롤 패널 + 캐릭터 다리가 한 컷에 선명히 보이도록 프레이밍
      sim.setCustomCamera(
        [m.centerX - 0.14 * s, 1.06, m.centerZ + 1.56],
        [m.centerX - 0.14 * s, 0.84, m.centerZ + 0.18],
      );
    });
    await page.waitForTimeout(420);
    const vrShowcaseMetrics = await page.evaluate(() => window.__STOCKING_SIM__.getVrMetrics());
    console.log('VR Showcase Metrics (with hands + spray bottle + 3D panel):', JSON.stringify({
      dc: vrShowcaseMetrics.drawCalls,
      tris: vrShowcaseMetrics.triangles,
      vrOptimized: vrShowcaseMetrics.vrOptimized,
    }));
    await page.screenshot({ path: resolve(OUT_DIR, '03a_vr_hands_spraybottle_panel.png') });

    // 5. 설정 서랍(VR 최적화 + 트리거 손 보정 컨트롤) 데스크톱 & 모바일 하단 바 검증
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.previewVrHandsAndPanel(false);
      sim.setVrOptimizationPreview(false);
      sim.setMode('spray');
      sim.setCameraPreset('legs');
      const btn = document.getElementById('btn-settings');
      btn?.click();
      const body = document.querySelector('.drawer-body');
      if (body) body.scrollTop = body.scrollHeight;
    });
    await page.waitForTimeout(300);
    const drawerDebug = await page.evaluate(() => ({
      open: document.getElementById('settings-drawer')?.classList.contains('is-open'),
      pressed: document.getElementById('btn-settings')?.getAttribute('aria-pressed'),
    }));
    console.log('Settings drawer debug:', JSON.stringify(drawerDebug));
    await page.screenshot({ path: resolve(OUT_DIR, '03b_settings_drawer_vr_cal.png') });
    await page.evaluate(() => document.getElementById('btn-close-drawer')?.click());

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(260);
    await page.screenshot({ path: resolve(OUT_DIR, '03c_mobile_spray_vr_bar.png') });

    console.log('Errors count:', errors.length);
    if (errors.length > 0) console.log('Errors:', errors);
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
