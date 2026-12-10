import * as THREE from 'three';
import type { StockingPattern, StockingStyleMode } from '../engine/types';

export interface SharedStockingUniforms {
  uNylonColor: { value: THREE.Color };
  uSheenColor: { value: THREE.Color };
  uDenier: { value: number };
  uPattern: { value: number }; // 0: plain, 1: backseam, 2: fishnet, 3: ribbed, 4: dot, 5: lace
  uStyleMode: { value: number }; // 0: pantyhose, 1: overknee, 2: tech_overknee, 3: kneehigh
  uCuffV: { value: THREE.Vector2 };
  uSlouch: { value: THREE.Vector2 };
  uCapTopFadeY: { value: number };
  uCapBottomFadeY: { value: number };
  uCapScale: { value: number };
}

export function patternToInt(pattern: StockingPattern): number {
  switch (pattern) {
    case 'backseam':
      return 1;
    case 'fishnet':
      return 2;
    case 'ribbed':
      return 3;
    case 'dot':
      return 4;
    case 'lace':
      return 5;
    case 'plain':
    default:
      return 0;
  }
}

export function styleModeToInt(mode: StockingStyleMode): number {
  if (mode === 'overknee') return 1;
  if (mode === 'tech_overknee') return 2;
  if (mode === 'kneehigh') return 3;
  return 0;
}

export function createSharedStockingUniforms(): SharedStockingUniforms {
  return {
    uNylonColor: { value: new THREE.Color('#141215') },
    uSheenColor: { value: new THREE.Color('#dfd7e2') },
    uDenier: { value: 22 },
    uPattern: { value: 0 },
    uStyleMode: { value: 1 },
    uCuffV: { value: new THREE.Vector2(0.84, 0.84) },
    uSlouch: { value: new THREE.Vector2(0, 0) },
    uCapTopFadeY: { value: 0.78 },
    uCapBottomFadeY: { value: 0.095 },
    uCapScale: { value: 1.0 },
  };
}

const SHARED_PATTERN_GLSL = /* glsl */ `
float evalDiamondKnit(vec2 uv, float stretch, float antiMoire) {
  vec2 knitUv = uv * vec2(185.0, 380.0 / sqrt(max(1.0, stretch)));
  float dA = sin((knitUv.x + knitUv.y) * 3.14159265);
  float dB = sin((knitUv.x - knitUv.y) * 3.14159265);
  float weave = dA * dB;
  float boost = 0.35 + 0.65 * clamp((stretch - 1.0) * 2.4, 0.0, 1.0);
  return weave * 0.08 * antiMoire * boost;
}

float evalLaceFloral(vec2 uv) {
  vec2 tile = uv * vec2(10.0, 22.0);
  vec2 cell = fract(tile) - 0.5;
  float ang = atan(cell.y, cell.x);
  float rad = length(cell);
  float petals = 0.24 + 0.10 * cos(ang * 6.0);
  float flower = 1.0 - smoothstep(petals - 0.05, petals + 0.05, rad);
  float centerDot = 1.0 - smoothstep(0.06, 0.11, rad);
  float meshA = abs(sin((uv.x * 32.0 + uv.y * 66.0) * 3.14159265));
  float meshB = abs(sin((uv.x * 32.0 - uv.y * 66.0) * 3.14159265));
  float net = max(1.0 - smoothstep(0.06, 0.22, meshA), 1.0 - smoothstep(0.06, 0.22, meshB));
  return clamp(max(net * 0.62, flower * 0.92 - centerDot * 0.35), 0.0, 1.0);
}

/**
 * 레퍼런스 사진 스타일의 오버니 상단 보태니컬 리프·플로럴 스캘럽 레이스 밴드 패턴.
 * (대칭 나뭇잎 잎맥 + 섬세한 꽃망울 + 미세 육각 튤 망사 + 깔끔한 실리콘 엣지)
 */
float evalOverkneeLaceBand(vec2 stUv, float tBand) {
  float repeats = 12.0;
  float uCell = fract(stUv.x * repeats) - 0.5;
  float ax = abs(uCell);

  // 아치형 대칭 보태니컬 리프 프론드 (중심 줄기에서 양쪽으로 뻗는 잎맥)
  float archHeight = 0.86 - ax * ax * 1.45;
  float insideArch = 1.0 - smoothstep(archHeight - 0.06, archHeight + 0.04, tBand);
  float archOutline = exp(-pow((tBand - archHeight) / 0.045, 2.0));

  // 대칭 잎맥 (양쪽으로 사선으로 뻗는 우아한 레이스 자수선)
  float frondCoord = tBand * 11.5 - ax * 14.0;
  float veins = pow(0.5 + 0.5 * cos(frondCoord * 3.14159265), 4.0) * smoothstep(0.02, 0.14, ax) * (1.0 - smoothstep(0.28, 0.46, ax));
  float centerStem = exp(-pow(ax / 0.038, 2.0)) * insideArch;

  // 아치 중앙의 작은 플로럴 버드
  float budR = length(vec2(uCell * 2.2, (tBand - 0.36) * 1.9));
  float budAng = atan(tBand - 0.36, uCell);
  float budPetal = 0.30 + 0.09 * cos(budAng * 5.0);
  float bud = (1.0 - smoothstep(budPetal - 0.08, budPetal + 0.06, budR)) * 0.92;

  // 섬세한 배경 튤 다이아 망사
  float netA = abs(sin((stUv.x * 78.0 + tBand * 18.0) * 3.14159265));
  float netB = abs(sin((stUv.x * 78.0 - tBand * 18.0) * 3.14159265));
  float fineNet = max(1.0 - smoothstep(0.06, 0.20, netA), 1.0 - smoothstep(0.06, 0.20, netB));

  // 하단 실리콘 고정 엣지 + 상단 스캘럽 테두리 자수
  float lowerTrim = 1.0 - smoothstep(0.0, 0.11, tBand);
  float lowerPiping = exp(-pow((tBand - 0.12) / 0.028, 2.0));
  float embroidery = max(max(centerStem * 0.85, veins * insideArch * 0.88), max(bud, archOutline * 0.82));
  return clamp(max(max(fineNet * 0.36, embroidery), max(lowerTrim * 0.86, lowerPiping * 0.78)), 0.0, 1.0);
}

/**
 * 지피짱 v1 기본 착용 사이버 테크 블루 V라인 오버니 밴드.
 * (상단 매트 다크 웰트 + 앞·뒤 중앙을 날렵하게 파고드는 일렉트릭 블루 V 쉐브론 라인)
 * 반환값: vec3(blueLineMask, upperWeltMask, seamAccentMask)
 */
vec3 evalTechOverkneeBand(vec2 stUv) {
  // stUv.x = 0.5 (정면 중앙), 0.0/1.0 (후면 중앙)
  float distFront = abs(stUv.x - 0.5);
  float distBack = min(stUv.x, 1.0 - stUv.x);
  float distCenter = min(distFront, distBack);

  // V-쉐브론 깊이 및 테크 숄더 프로파일 (원본 chatjip_stockings 텍스처 매칭 — 슬림하고 날렵한 파이핑)
  float vHalfWidth = 0.056;
  float vDepth = 0.036;
  float vSlope = max(0.0, 1.0 - distCenter / vHalfWidth);
  float shoulderStep = smoothstep(vHalfWidth + 0.006, vHalfWidth + 0.022, distCenter) * 0.003;
  float lineY = 0.968 - vSlope * vDepth - shoulderStep;

  // V 경사면에서는 대각선 보정으로 선 두께를 일정하게 유지
  float slopeScale = distCenter < vHalfWidth ? 1.30 : 1.0;
  float distToLine = abs(stUv.y - lineY) / slopeScale;
  float blueLine = 1.0 - smoothstep(0.0018, 0.0038, distToLine);
  // 바깥쪽 절제된 글로우 헤일로
  float blueHalo = 1.0 - smoothstep(0.0034, 0.0082, distToLine);

  // 블루 라인 위쪽의 매트 다크 고정 밴드 (상단 끝은 깔끔하고 또렷하게 마감)
  float upperWelt = smoothstep(lineY - 0.0015, lineY + 0.0045, stUv.y);
  float underSeam = (1.0 - smoothstep(0.0015, 0.0085, abs(stUv.y - (lineY - 0.007)))) * 0.65;

  return vec3(clamp(blueLine + blueHalo * 0.16, 0.0, 1.0), upperWelt, underSeam);
}
`;

/**
 * Three.js MeshPhysicalMaterial (Charlie Sheen + Anisotropy + Softbox IBL + 그림자 수신)
 * 기반 3종 스타일(오버니스타킹 / 팬티스타킹 / 니하이삭스) 2-패스 머티리얼.
 */
export function createStockingSleeveMaterials(
  runMap: THREE.Texture,
  wetMap: THREE.Texture,
  sideSign: number,
  shared: SharedStockingUniforms,
): { back: THREE.MeshPhysicalMaterial; front: THREE.MeshPhysicalMaterial } {
  const makeMat = (side: THREE.Side, backPass: number) => {
    const mat = new THREE.MeshPhysicalMaterial({
      color: shared.uNylonColor.value.clone(),
      roughness: 0.38,
      metalness: 0.0,
      sheen: 0.85,
      sheenRoughness: 0.34,
      sheenColor: shared.uSheenColor.value.clone(),
      anisotropy: 0.82,
      anisotropyRotation: Math.PI * 0.5,
      envMapIntensity: 1.35,
      transparent: true,
      depthWrite: false,
      side,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uNylonColor = shared.uNylonColor;
      shader.uniforms.uSheenColor = shared.uSheenColor;
      shader.uniforms.uDenier = shared.uDenier;
      shader.uniforms.uPattern = shared.uPattern;
      shader.uniforms.uStyleMode = shared.uStyleMode;
      shader.uniforms.uCuffV = shared.uCuffV;
      shader.uniforms.uSlouch = shared.uSlouch;
      shader.uniforms.uRunMap = { value: runMap };
      shader.uniforms.uWetMap = { value: wetMap };
      shader.uniforms.uSideSign = { value: sideSign };
      shader.uniforms.uBackPass = { value: backPass };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aStretch;
          attribute float aFold;
          varying vec2 vStockingUv;
          varying float vStretch;
          varying float vFold;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vStockingUv = uv;
          vStretch = aStretch;
          vFold = aFold;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uNylonColor;
          uniform vec3 uSheenColor;
          uniform float uDenier;
          uniform float uPattern;
          uniform float uStyleMode;
          uniform vec2 uCuffV;
          uniform vec2 uSlouch;
          uniform sampler2D uRunMap;
          uniform sampler2D uWetMap;
          uniform float uSideSign;
          uniform float uBackPass;
          varying vec2 vStockingUv;
          varying float vStretch;
          varying float vFold;
          ${SHARED_PATTERN_GLSL}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 stUv = vStockingUv;
          float stretch = max(1.0, vStretch);
          float foldValley = clamp(vFold, 0.0, 1.0);
          float isOverknee = step(0.5, uStyleMode) * (1.0 - step(1.5, uStyleMode));
          float isTechOverknee = step(1.5, uStyleMode) * (1.0 - step(2.5, uStyleMode));
          float isKneehigh = step(2.5, uStyleMode);
          float techBlueGlow = 0.0;

          // 실시간 젖음(WetMap) 5탭 부드러운 샘플링 (도트/반점 없는 모세관 스며듦)
          float wetCuff = uSideSign > 0.0 ? uCuffV.x : uCuffV.y;
          float wetSlouch = uSideSign > 0.0 ? uSlouch.x : uSlouch.y;
          float mappedLegV = pow(clamp(stUv.y, 0.0, 1.0), max(0.62, 1.0 - 0.34 * wetSlouch)) * wetCuff;
          vec2 stWetUv = vec2(stUv.x, clamp(mappedLegV / 1.16, 0.0, 1.0));
          vec2 stWetPx = vec2(1.0 / 256.0);
          vec4 wetData = texture2D(uWetMap, stWetUv) * 0.40
                       + (texture2D(uWetMap, stWetUv + vec2(stWetPx.x, 0.0))
                        + texture2D(uWetMap, stWetUv - vec2(stWetPx.x, 0.0))
                        + texture2D(uWetMap, stWetUv + vec2(0.0, stWetPx.y))
                        + texture2D(uWetMap, stWetUv - vec2(0.0, stWetPx.y))) * 0.15;
          float wetFabric = wetData.r;
          float wetCol = smoothstep(0.03, 0.90, wetFabric);

          vec3 viewN = normalize(vNormal);
          if (!gl_FrontFacing) viewN = -viewN;
          vec3 viewV = normalize(vViewPosition);
          float ndv = clamp(abs(dot(viewN, viewV)), 0.0, 1.0);

          vec2 fw = fwidth(stUv);
          float antiMoire = 1.0 - smoothstep(0.0022, 0.011, max(fw.x, fw.y));

          float alpha = 0.5;
          vec3 dye = uNylonColor;

          if (isKneehigh > 0.5) {
            // 니하이삭스: 두툼하고 매트한 코튼·니트 세로 리브 양말 (찢어지지 않음)
            float ribFine = 0.5 + 0.5 * sin(stUv.x * 96.0 * 6.2831853);
            float knitRow = 0.5 + 0.5 * sin(stUv.y * 420.0 * 6.2831853);
            float microKnit = ((ribFine - 0.5) * 0.12 + (knitRow - 0.5) * 0.04) * antiMoire;

            // 상단 두꺼운 이중 고무단(웰트) 커프
            float cuffZone = smoothstep(0.875, 0.892, stUv.y);
            float cuffRib = (0.5 + 0.5 * sin(stUv.x * 64.0 * 6.2831853) - 0.5) * 0.18 * antiMoire;
            float cuffSeam = 1.0 - smoothstep(0.0, 0.009, abs(stUv.y - 0.886));
            float topHem = 1.0 - smoothstep(0.985, 1.0, stUv.y);

            float fresSock = pow(1.0 - ndv, 2.6);
            // 탄성 당김 시 니트 틈으로 아주 미세하게 피부가 비치는 정도만 허용
            float stretchThinSock = clamp((stretch - 1.0) * 0.22, 0.0, 0.14);
            alpha = clamp((0.96 - stretchThinSock + fresSock * 0.04) * (0.92 + 0.08 * topHem), 0.78, 0.99);
            // 젖은 코튼 니하이는 더 묵직하고 짙은 젖은 천 색감으로 암화
            alpha = mix(alpha, 0.985, wetCol * 0.65);

            dye = uNylonColor * (1.0 + microKnit + cuffZone * cuffRib - cuffSeam * 0.22 - foldValley * 0.34);
            vec3 wetCottonDye = pow(max(dye, vec3(0.0001)), vec3(1.18)) * 0.34;
            dye = mix(dye, wetCottonDye, wetCol * 0.94);
            // 코튼 특유의 은은한 가장자리 보풀(벨벳 림) — 젖은 곳은 보풀이 가라앉음
            dye += vec3(0.045) * fresSock * (0.5 + 0.5 * dot(uNylonColor, vec3(0.33))) * (1.0 - wetCol * 0.85);
          } else {
            // 팬티스타킹(0) / 오버니스타킹(1) / 테크 오버니(2): 시어 나일론
            float denNorm = clamp((uDenier - 10.0) / 70.0, 0.0, 1.0);
            float baseDensity = mix(0.22, 0.92, pow(denNorm, 0.72));
            float stretchThin = 1.0 / pow(stretch, 1.55);
            float effectiveDensity = clamp(baseDensity * stretchThin, 0.08, 0.97);

            float fresnel = pow(1.0 - ndv, mix(2.05, 1.38, denNorm));
            alpha = clamp(effectiveDensity + fresnel * mix(0.72, 0.32, denNorm), 0.10, 0.98);

            float weave = evalDiamondKnit(stUv, stretch, antiMoire);

            // 패턴 6종
            float patternMod = 0.0;
            float fishnetHole = 0.0;
            if (uPattern > 0.5 && uPattern < 1.5) {
              float distBack = min(stUv.x, 1.0 - stUv.x);
              float seam = 1.0 - smoothstep(0.005, 0.013, distBack);
              patternMod += seam * 0.44;
            } else if (uPattern >= 1.5 && uPattern < 2.5) {
              float d1 = abs(sin((stUv.x * 26.0 + stUv.y * 54.0) * 3.14159265));
              float d2 = abs(sin((stUv.x * 26.0 - stUv.y * 54.0) * 3.14159265));
              float netLine = max(1.0 - smoothstep(0.07, 0.22, d1), 1.0 - smoothstep(0.07, 0.22, d2));
              fishnetHole = 1.0 - netLine;
              alpha = mix(0.02 + fresnel * 0.12, max(alpha, 0.88), netLine);
            } else if (uPattern >= 2.5 && uPattern < 3.5) {
              float rib = 0.5 + 0.5 * sin(stUv.x * 36.0 * 6.2831853);
              patternMod += (rib - 0.5) * 0.20;
            } else if (uPattern >= 3.5 && uPattern < 4.5) {
              vec2 cell = fract(stUv * vec2(14.0, 30.0)) - 0.5;
              float dotMask = 1.0 - smoothstep(0.15, 0.23, length(cell));
              patternMod += dotMask * 0.38;
            } else if (uPattern >= 4.5) {
              float laceMask = evalLaceFloral(stUv);
              alpha = mix(0.06 + fresnel * 0.18, clamp(alpha + 0.35, 0.42, 0.96), laceMask);
            }
            alpha = clamp(alpha + patternMod * (1.0 - fishnetHole * 0.65), 0.02, 0.98);

            // 젖은 시어 나일론: 수분이 섬유 사이를 채워 건조 산란이 줄고 짙고 깊은 젖은 천 색감으로 자연스럽게 젖음
            alpha = mix(alpha, clamp(alpha * 1.16 + 0.11, 0.25, 0.90), wetCol * 0.84);

            // 오버니스타킹 상단 스캘럽 플로럴 레이스 밴드 또는 지피짱 기본 테크 블루 V라인 밴드
            float laceBand = 0.0;
            float bandCompression = 0.0;
            float techBlueMask = 0.0;
            float techWeltMask = 0.0;
            if (isOverknee > 0.5) {
              float bandBottom = 0.862;
              float scallopTop = 0.992 - 0.007 * abs(sin(stUv.x * 12.0 * 3.14159265));
              if (stUv.y > scallopTop) {
                discard;
              } else if (stUv.y > bandBottom) {
                float tBand = clamp((stUv.y - bandBottom) / max(0.01, scallopTop - bandBottom), 0.0, 1.0);
                float lacePat = evalOverkneeLaceBand(stUv, tBand);
                float enterSmooth = smoothstep(0.0, 0.06, tBand);
                laceBand = enterSmooth;
                float laceAlpha = clamp(mix(0.22 + fresnel * 0.24, 0.94, lacePat), 0.14, 0.96);
                alpha = mix(alpha, laceAlpha, enterSmooth);
              } else if (stUv.y > bandBottom - 0.018) {
                bandCompression = 1.0 - abs(stUv.y - (bandBottom - 0.009)) / 0.009;
              }
            } else if (isTechOverknee > 0.5) {
              if (stUv.y > 0.996) {
                discard;
              }
              if (stUv.y > 0.895) {
                vec3 techBand = evalTechOverkneeBand(stUv);
                techBlueMask = techBand.x;
                techWeltMask = techBand.y;
                bandCompression = techBand.z;
                // 상단 다크 웰트 + 블루 라인은 선명하고 밀도 있게
                alpha = mix(alpha, max(alpha, 0.86), techWeltMask * 0.90);
                alpha = mix(alpha, 0.98, techBlueMask);
                float topEdgeFeather = 1.0 - smoothstep(0.9935, 0.9975, stUv.y);
                alpha *= topEdgeFeather;
              }
            }

            // 픽셀 정밀 타원 찢김(R) · 말림 테두리(G) · 수직 올나감(B)
            vec4 runData = texture2D(uRunMap, stUv);
            float holeOpen = runData.r;
            float curledRim = runData.g;
            float ladderRun = runData.b;
            float tearShadow = runData.a;

            float rungFreq = 920.0 / sqrt(stretch);
            float rungs = pow(0.5 + 0.5 * sin(stUv.y * rungFreq), 6.5) * 0.42 * antiMoire;
            float runAlpha = mix(alpha, max(alpha * 0.24, rungs), clamp(ladderRun * 1.1, 0.0, 1.0));

            float openCut = 1.0 - smoothstep(0.18, 0.72, holeOpen);
            alpha = runAlpha * openCut;
            alpha = clamp(mix(alpha, 0.94, curledRim * 0.92), 0.0, 0.98);

            // 흘러내림 주름이 겹친 곳은 나일론이 이중으로 겹쳐 더 진하고 불투명해짐
            alpha = clamp(alpha + foldValley * 0.24, 0.0, 0.98);

            dye = uNylonColor * (1.0 + weave - bandCompression * 0.24 - tearShadow * 0.16 - foldValley * 0.28);
            dye *= mix(1.06, 0.58, fresnel);
            // 젖은 스타킹: 섬유 내부 전반사 흡수로 짙고 자연스러운 젖은 천 색감 (라텍스·금속 느낌 배제)
            vec3 wetNylonDye = pow(max(dye, vec3(0.0001)), vec3(1.16)) * vec3(0.30, 0.31, 0.34);
            dye = mix(dye, wetNylonDye, wetCol * 0.92);
            dye = mix(dye, uNylonColor * 0.42, curledRim * 0.80);
            dye = mix(dye, uNylonColor * 0.72, laceBand * 0.55);
            dye = mix(dye, uNylonColor * 0.62, techWeltMask * 0.55);
            vec3 cyberBlueCol = vec3(0.06, 0.42, 1.0);
            float intactBlue = techBlueMask * openCut * (1.0 - curledRim * 0.65);
            dye = mix(dye, cyberBlueCol, intactBlue);
            techBlueGlow = intactBlue;
          }

          if (uBackPass > 0.5) {
            dye *= 0.65;
            alpha *= isKneehigh > 0.5 ? 0.85 : 0.72;
            techBlueGlow *= 0.45;
          }

          diffuseColor.rgb = dye;
          diffuseColor.a = alpha;`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float isKneeR = step(2.5, uStyleMode);
          if (isKneeR > 0.5) {
            roughnessFactor = clamp(0.80 + vFold * 0.12, 0.72, 0.94);
            roughnessFactor = mix(roughnessFactor, 0.46, wetCol * 0.82);
          } else {
            vec4 runRough = texture2D(uRunMap, vStockingUv);
            float stretchR = max(1.0, vStretch);
            roughnessFactor = clamp(mix(0.38, 0.24, clamp((stretchR - 1.0) * 1.4, 0.0, 1.0)) + runRough.g * 0.45 + vFold * 0.22 - techBlueGlow * 0.18, 0.14, 0.92);
            // 젖은 천 특유의 차분한 새틴 젖음(과도한 거울/라텍스 광택 방지)
            roughnessFactor = mix(roughnessFactor, 0.24, wetCol * 0.88);
          }`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          if (techBlueGlow > 0.01) {
            totalEmissiveRadiance += vec3(0.04, 0.28, 0.90) * techBlueGlow * 0.44;
          }
          // 젖은 시어 스타킹의 은은한 새틴 물기 광택 (금속·라텍스 띠 방지)
          if (uBackPass < 0.5 && isKneehigh < 0.5 && wetCol > 0.04) {
            vec3 stKeyHalf = normalize(normalize(vec3(0.42, 0.68, 0.58)) + viewV);
            vec3 stFillHalf = normalize(normalize(vec3(-0.58, 0.44, 0.68)) + viewV);
            float stSpec = pow(max(0.0, dot(viewN, stKeyHalf)), 46.0) * 0.14
                         + pow(max(0.0, dot(viewN, stFillHalf)), 38.0) * 0.07;
            totalEmissiveRadiance += vec3(0.92, 0.94, 0.98) * stSpec * wetCol;
          }`,
        )
        .replace(
          '#include <lights_physical_fragment>',
          `#include <lights_physical_fragment>
          // 젖은 스타킹 영역은 건조한 하얀 섬유 보풀 sheen을 억제해 깊은 젖은 천 색 대비를 살림
          #ifdef USE_SHEEN
            material.sheenColor *= mix(1.0, 0.22, wetCol);
          #endif`,
        );
    };
    mat.customProgramCacheKey = () => `stocking-phys-sleeve-v10-${backPass}`;
    return mat;
  };

  return {
    back: makeMat(THREE.BackSide, 1.0),
    front: makeMat(THREE.FrontSide, 0.0),
  };
}

/**
 * 원본 GLB 상단 브리프 캡(팬티스타킹)과 발 캡(전 스타일 공통)용 MeshPhysicalMaterial.
 */
export function createStockingCapMaterial(shared: SharedStockingUniforms): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: shared.uNylonColor.value.clone(),
    roughness: 0.38,
    metalness: 0.0,
    sheen: 0.85,
    sheenRoughness: 0.34,
    sheenColor: shared.uSheenColor.value.clone(),
    anisotropy: 0.75,
    anisotropyRotation: Math.PI * 0.5,
    envMapIntensity: 1.3,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNylonColor = shared.uNylonColor;
    shader.uniforms.uDenier = shared.uDenier;
    shader.uniforms.uStyleMode = shared.uStyleMode;
    shader.uniforms.uCapTopFadeY = shared.uCapTopFadeY;
    shader.uniforms.uCapBottomFadeY = shared.uCapBottomFadeY;
    shader.uniforms.uCapScale = shared.uCapScale;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vCapWorldPos;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vCapWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uNylonColor;
        uniform float uDenier;
        uniform float uStyleMode;
        uniform float uCapTopFadeY;
        uniform float uCapBottomFadeY;
        uniform float uCapScale;
        varying vec3 vCapWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float isKneeCap = step(2.5, uStyleMode);
        float ndvCap = clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0);
        float capAlpha = 0.96;
        if (isKneeCap > 0.5) {
          diffuseColor.rgb = uNylonColor;
          capAlpha = 0.96;
        } else {
          float denN = clamp((uDenier - 10.0) / 70.0, 0.0, 1.0);
          float baseD = mix(0.22, 0.92, pow(denN, 0.72));
          float fres = pow(1.0 - ndvCap, mix(2.05, 1.38, denN));
          capAlpha = clamp(baseD + fres * mix(0.70, 0.30, denN), 0.12, 0.98);
          diffuseColor.rgb = uNylonColor * mix(1.04, 0.58, fres);
        }

        float midY = (uCapTopFadeY + uCapBottomFadeY) * 0.5;
        float seamFade = 1.0;
        if (vCapWorldPos.y > midY) {
          seamFade = smoothstep(uCapTopFadeY - 0.004 * uCapScale, uCapTopFadeY + 0.002 * uCapScale, vCapWorldPos.y);
        } else {
          seamFade = smoothstep(uCapBottomFadeY + 0.010 * uCapScale, uCapBottomFadeY - 0.002 * uCapScale, vCapWorldPos.y);
        }
        diffuseColor.a = capAlpha * seamFade;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        if (uStyleMode > 2.5) {
          roughnessFactor = 0.80;
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'stocking-phys-cap-v4';
  return mat;
}
