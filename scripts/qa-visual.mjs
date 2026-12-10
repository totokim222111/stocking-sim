import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = resolve(process.cwd(), 'dist');
const OUT_DIR = process.argv[2]
  ? resolve(process.argv[2])
  : resolve('C:/Users/Administrator/.gemini/antigravity/brain/3924728c-7de5-47f6-aae2-e8b059579044/scratch/qa_v8');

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
    await page.waitForFunction(() => {
      const api = window.__STOCKING_SIM__;
      return api && api.getMetrics() !== null;
    }, { timeout: 45000 });
    await page.waitForTimeout(650);

    // ================= 젬짱 v4 검증 =================
    const gemMetrics = await page.evaluate(() => window.__STOCKING_SIM__.getMetrics());
    const gemCov = await page.evaluate(() => window.__STOCKING_SIM__.getCoverage());
    const gemCaps = await page.evaluate(() => window.__STOCKING_SIM__.getCapabilities());
    const gemStab = await page.evaluate(async () => await window.__STOCKING_SIM__.sampleIdleStability(40));
    console.log('GEM_V4 metrics:', JSON.stringify(gemMetrics));
    console.log('GEM_V4 coverage:', JSON.stringify(gemCov), 'caps:', JSON.stringify(gemCaps));
    console.log('GEM_V4 idle stability:', JSON.stringify(gemStab));

    // 01a. 젬짱 v4 다리 3/4 + 캐릭터 교체 필 HUD
    await page.screenshot({ path: resolve(OUT_DIR, '01a_gem_v4_legs_34.png') });

    // 01b. 젬짱 v4 전신 (슬림 v4 다리 + v3/v4 눈 + 조신한 서기 자세)
    await page.evaluate(() => window.__STOCKING_SIM__.setCameraPreset('full'));
    await page.waitForTimeout(260);
    await page.screenshot({ path: resolve(OUT_DIR, '01b_gem_v4_full.png') });

    // 01c. 젬짱 v4 얼굴 클로즈업 (v3/v4 눈·리본·헤어 확인)
    await page.evaluate(() => window.__STOCKING_SIM__.setCameraPreset('face'));
    await page.waitForTimeout(220);
    await page.screenshot({ path: resolve(OUT_DIR, '01c_gem_v4_face.png') });

    // 01d. 젬짱 v4 당김 & 찢기 검증
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setCameraPreset('thighs');
      const res = sim.simulatePullAndRelease('R', [-0.03, -0.01, 0.16], true, 18, 0.68);
      res?.release();
    });
    await page.waitForTimeout(500);
    const gemTearState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    console.log('GEM_V4 tear state:', JSON.stringify(gemTearState));
    await page.screenshot({ path: resolve(OUT_DIR, '01d_gem_v4_tear.png') });

    // ================= 지피짱 v1 로딩 화면 검증 =================
    await page.evaluate(() => window.__STOCKING_SIM__.previewLoadingScreen(68, '지피짱 모델 불러오는 중...', 'chatjip'));
    await page.waitForTimeout(240);
    await page.screenshot({ path: resolve(OUT_DIR, '02a_chatjip_loading_desktop.png') });
    await page.evaluate(() => window.__STOCKING_SIM__.previewLoadingScreen(null));
    await page.waitForTimeout(420);

    // ================= UI 클릭으로 지피짱 v1 교체 =================
    await page.click('[data-char="chatjip"]');
    await page.waitForFunction(() => {
      const st = window.__STOCKING_SIM__?.getState();
      return st && st.character === 'chatjip';
    }, { timeout: 60000 });
    await page.waitForTimeout(800);

    const cjMetrics = await page.evaluate(() => window.__STOCKING_SIM__.getMetrics());
    const cjCov = await page.evaluate(() => window.__STOCKING_SIM__.getCoverage());
    const cjCaps = await page.evaluate(() => window.__STOCKING_SIM__.getCapabilities());
    const cjState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    const cjStab = await page.evaluate(async () => await window.__STOCKING_SIM__.sampleIdleStability(40));
    console.log('CHATJIP_V1 metrics:', JSON.stringify(cjMetrics));
    console.log('CHATJIP_V1 coverage:', JSON.stringify(cjCov), 'caps:', JSON.stringify(cjCaps));
    console.log('CHATJIP_V1 state:', JSON.stringify(cjState));
    console.log('CHATJIP_V1 idle stability:', JSON.stringify(cjStab));

    // 03a. 지피짱 v1 기본 착용 테크 블루 V라인 오버니스타킹 (다리 3/4)
    await page.evaluate(() => window.__STOCKING_SIM__.setCameraPreset('legs'));
    await page.waitForTimeout(280);
    await page.screenshot({ path: resolve(OUT_DIR, '03a_chatjip_legs_default_tech.png') });

    // 03b. 지피짱 v1 전신 (조신한 서기 자세 + 자켓·파우치·부츠 바닥 접지 검증)
    await page.evaluate(() => window.__STOCKING_SIM__.setCameraPreset('full'));
    await page.waitForTimeout(280);
    await page.screenshot({ path: resolve(OUT_DIR, '03b_chatjip_full.png') });

    // 03c. 지피짱 v1 허벅지 클로즈업 (블루 V라인 + 경계 눌림 + Body__exposed/Body__stockings 무심 정합)
    await page.evaluate(() => {
      const m = window.__STOCKING_SIM__.getMetrics();
      const s = m.scale;
      window.__STOCKING_SIM__.setCustomCamera(
        [m.centerX + 0.24 * s, m.topBandY - 0.08 * s, m.centerZ + 0.56 * s],
        [m.centerX - 0.02 * s, m.topBandY - 0.14 * s, m.centerZ + 0.04 * s],
      );
    });
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(OUT_DIR, '03c_chatjip_thigh_vtrim_closeup.png') });

    // 04a. 지피짱 v1 윗단 무릎 흘러내림 + 단단한 푸딩 즉각 복원 검증
    await page.evaluate(() => window.__STOCKING_SIM__.setCameraPreset('legs'));
    await page.waitForTimeout(150);
    const cjBeforeTissue = await page.evaluate(() => window.__STOCKING_SIM__.getTissueDiagnostics());
    await page.evaluate(() => window.__STOCKING_SIM__.simulateCuffSlide('R', 0.45, false));
    await page.waitForTimeout(95);
    const cjMidTissue = await page.evaluate(() => window.__STOCKING_SIM__.getTissueDiagnostics());
    await page.waitForTimeout(550);
    const cjSettledTissue = await page.evaluate(() => window.__STOCKING_SIM__.getTissueDiagnostics());
    console.log('CHATJIP_V1 pudding rebound:', JSON.stringify({
      before: cjBeforeTissue.R,
      midBounce: cjMidTissue.R,
      settled: cjSettledTissue.R,
    }));
    await page.screenshot({ path: resolve(OUT_DIR, '04a_chatjip_slouched_knee.png') });

    // 04b. 지피짱 v1 당김 -> 찰싹 타격 + "앗 따거!" 전신 움츠림(자켓 흔들림 포함)
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.resetStockings();
      sim.setCameraPreset('full');
      const res = sim.simulatePullAndRelease('R', [-0.02, 0.0, 0.15], false, 14, 0.68);
      res?.release();
    });
    await page.waitForTimeout(160);
    const cjFlinchState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    console.log('CHATJIP_V1 flinch peak state:', JSON.stringify(cjFlinchState));
    await page.screenshot({ path: resolve(OUT_DIR, '04b_chatjip_snap_flinch_full.png') });
    await page.waitForTimeout(900);

    // 04c. 지피짱 v1 기본 테크 스타킹 찢김 + 올나감 + 피부 솟음
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.resetStockings();
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.24 * s, m.topBandY - 0.14 * s, m.centerZ + 0.54 * s],
        [m.centerX - 0.03 * s, m.topBandY - 0.18 * s, m.centerZ + 0.05 * s],
      );
      const res = sim.simulatePullAndRelease('R', [-0.02, -0.01, 0.16], true, 20, 0.68);
      res?.release();
    });
    await page.waitForTimeout(650);
    const cjTearState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    console.log('CHATJIP_V1 tear state:', JSON.stringify(cjTearState));
    await page.screenshot({ path: resolve(OUT_DIR, '04c_chatjip_tear_closeup.png') });

    // 04d. 지피짱 v1 니하이삭스 (안 찢어짐 + 붉은 타격 자국)
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setConfig({ styleMode: 'kneehigh', elasticity: 1.35 });
      sim.resetStockings();
      const m = sim.getMetrics();
      const s = m.scale;
      sim.setCustomCamera(
        [m.centerX + 0.28 * s, m.topBandY - 0.14 * s, m.centerZ + 0.62 * s],
        [m.centerX - 0.03 * s, m.topBandY - 0.20 * s, m.centerZ + 0.04 * s],
      );
      const res = sim.simulatePullAndRelease('R', [-0.03, 0.0, 0.17], true, 18, 0.88);
      res?.release();
    });
    await page.waitForTimeout(380);
    const cjKneeState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    console.log('CHATJIP_V1 kneehigh state:', JSON.stringify(cjKneeState));
    await page.screenshot({ path: resolve(OUT_DIR, '04d_chatjip_kneehigh_slap.png') });

    // 04e. 지피짱 v1 의상 토글 검증 (자켓 OFF + 부츠 OFF + 파우치 OFF + 기본 테크 스타킹)
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setConfig({
        styleMode: 'tech_overknee',
        showJacket: false,
        showLoafers: false,
        showPouch: false,
      });
      sim.resetStockings();
      sim.setCameraPreset('full');
    });
    await page.waitForTimeout(320);
    await page.screenshot({ path: resolve(OUT_DIR, '04e_chatjip_nojacket_barefoot.png') });

    // 05. 지피짱 v1 모바일 390x844 레이아웃 (상단 캐릭터 스위처 + 하단 바 + 다리 뷰)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      const sim = window.__STOCKING_SIM__;
      sim.setConfig({ showJacket: true, showLoafers: true, showPouch: true, styleMode: 'tech_overknee' });
      sim.setCameraPreset('legs');
    });
    await page.waitForTimeout(380);
    await page.screenshot({ path: resolve(OUT_DIR, '05_chatjip_mobile_390x844.png') });

    // 06. 지피짱 v1 1.25x 스케일 리핏 검증
    await page.setViewportSize({ width: 1280, height: 800 });
    const cjRescale = await page.evaluate(async () => await window.__STOCKING_SIM__.rescaleAndRefit(1.25));
    console.log('CHATJIP_V1 rescale 1.25x:', JSON.stringify(cjRescale));
    await page.waitForTimeout(380);
    await page.screenshot({ path: resolve(OUT_DIR, '06_chatjip_rescale_125.png') });

    // 07. 캐시 왕복 테스트: UI 클릭으로 다시 젬짱 v4로 즉시 복귀 확인
    await page.click('[data-char="gemhwang"]');
    await page.waitForFunction(() => window.__STOCKING_SIM__?.getState()?.character === 'gemhwang', { timeout: 30000 });
    await page.waitForTimeout(450);
    const backGemState = await page.evaluate(() => window.__STOCKING_SIM__.getState());
    console.log('Switched back to GEM_V4:', JSON.stringify({
      character: backGemState.character,
      styleMode: backGemState.config.styleMode,
    }));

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
