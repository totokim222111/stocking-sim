import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';
import sharp from 'sharp';

const CHARACTER_SOURCES = {
  gemhwang: {
    srcDir: 'F:/testgame/ai_sheet_3d_fable/dist/gemhwang_v4',
    pbrFile: 'gemhwang_pbr.glb',
    motionsFile: 'gemhwang_motions.glb',
    hiddenInteriorMeshes: new Set([
      'Body__shirt',
      'Body__shirt_stockings',
      'Body__hair',
      'Face__scalp',
    ]),
  },
  chatjip: {
    srcDir: 'F:/testgame/ai_sheet_3d_fable/dist/chatjip',
    pbrFile: 'chatjip_pbr.glb',
    motionsFile: 'chatjip_motions.glb',
    // 자켓 토글용 Body__jacket 및 다리/발 피부(Body__exposed, Body__stockings, Body__boot_*_stockings)는 보존
    hiddenInteriorMeshes: new Set([
      'Body__gloves',
      'Body__gloves_jacket',
      'Body__hair',
      'Body__halter',
      'Body__halter_jacket',
      'Body__jacket_shorts',
      'Body__shorts',
      'Face__scalp',
      'bust_detail',
    ]),
  },
};

const DEST_ROOT = resolve(process.cwd(), 'public/assets/characters');
const LEGACY_DEST_DIR = resolve(process.cwd(), 'public/assets/character');

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

async function compressGlbTextures(charId, srcGlb, destGlb, hiddenInteriorMeshes) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const document = await io.read(srcGlb);
  document.createExtension(EXTTextureWebP).setRequired(false);

  // 공개 배포 시 항상 숨겨지는 내부 바디 마스크 메시 제거 (스켈레톤·본·다리/자켓 노출 부위는 보존)
  let removedMeshes = 0;
  for (const node of document.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (mesh && hiddenInteriorMeshes.has(mesh.getName())) {
      node.setMesh(null);
      mesh.dispose();
      removedMeshes++;
    }
  }
  if (removedMeshes > 0) {
    await document.transform(prune({ keepLeaves: true }));
  }

  let totalRaw = 0;
  let totalWebp = 0;

  for (const texture of document.getRoot().listTextures()) {
    const raw = texture.getImage();
    if (!raw) continue;
    const name = (texture.getName() || '').toLowerCase();
    totalRaw += raw.byteLength;

    let maxEdge = 1536;
    let quality = 84;
    if (name.includes('body_') || name.includes('face_') || name.includes('eye_') || name.includes('mouth_')) {
      maxEdge = 2048;
      quality = 90;
    } else if (name.includes('stockings')) {
      maxEdge = 256;
      quality = 75;
    } else if (
      name.includes('suspenders') ||
      name.includes('buckle') ||
      name.includes('webbing') ||
      name.includes('cable')
    ) {
      maxEdge = 512;
      quality = 82;
    }

    const meta = await sharp(raw).metadata();
    const width = meta.width ?? maxEdge;
    const height = meta.height ?? maxEdge;
    const needsResize = width > maxEdge || height > maxEdge;

    let pipeline = sharp(raw);
    if (needsResize) {
      pipeline = pipeline.resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true });
    }
    const webpBuffer = await pipeline.webp({ quality, effort: 4 }).toBuffer();

    texture.setImage(new Uint8Array(webpBuffer));
    texture.setMimeType('image/webp');
    totalWebp += webpBuffer.byteLength;
  }

  await io.write(destGlb, document);
  const srcSize = statSync(srcGlb).size;
  const destSize = statSync(destGlb).size;
  console.log(
    `[sync:model] ${charId}/model_pbr.glb: ${formatMB(srcSize)} -> ${formatMB(destSize)} ` +
      `(pruned ${removedMeshes} masks, textures ${formatMB(totalRaw)} -> ${formatMB(totalWebp)})`,
  );
}

async function syncCharacter(charId, overrideSrcDir) {
  const spec = CHARACTER_SOURCES[charId];
  if (!spec) throw new Error(`알 수 없는 캐릭터 ID: ${charId}`);

  const srcDir = resolve(overrideSrcDir ?? spec.srcDir);
  if (!existsSync(srcDir)) {
    throw new Error(`소스 폴더를 찾을 수 없습니다: ${srcDir}`);
  }

  const destDir = join(DEST_ROOT, charId);
  mkdirSync(destDir, { recursive: true });

  const pbrSrc = join(srcDir, spec.pbrFile);
  if (!existsSync(pbrSrc)) {
    throw new Error(`${spec.pbrFile}를 찾을 수 없습니다: ${pbrSrc}`);
  }
  await compressGlbTextures(charId, pbrSrc, join(destDir, 'model_pbr.glb'), spec.hiddenInteriorMeshes);

  const motSrc = join(srcDir, spec.motionsFile);
  if (existsSync(motSrc)) {
    const motDest = join(destDir, 'motions.glb');
    copyFileSync(motSrc, motDest);
    console.log(`[sync:model] copied ${charId}/motions.glb (${formatMB(statSync(motDest).size)})`);
  }

  const manSrc = join(srcDir, 'manifest.json');
  if (existsSync(manSrc)) {
    const manDest = join(destDir, 'manifest.json');
    copyFileSync(manSrc, manDest);
    console.log(`[sync:model] copied ${charId}/manifest.json (${formatMB(statSync(manDest).size)})`);
  }
}

async function main() {
  const onlyChar = getArg('--char');
  const overrideSrc = getArg('--src');
  const targets = onlyChar ? [onlyChar] : Object.keys(CHARACTER_SOURCES);

  for (const charId of targets) {
    await syncCharacter(charId, onlyChar ? overrideSrc : null);
  }

  // 기존 단일 캐릭터 디렉터리(public/assets/character) 정리 (중복 배포 방지)
  if (!onlyChar && existsSync(LEGACY_DEST_DIR)) {
    rmSync(LEGACY_DEST_DIR, { recursive: true, force: true });
    console.log('[sync:model] removed legacy public/assets/character');
  }
}

main().catch((err) => {
  console.error('[sync:model] error:', err);
  process.exit(1);
});
