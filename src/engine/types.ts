import type * as THREE from 'three';

export type CharacterId = 'gemhwang' | 'chatjip';

export type LegSide = 'L' | 'R';

export type StockingStyleMode = 'overknee' | 'tech_overknee' | 'pantyhose' | 'kneehigh';

export type StockingPattern = 'plain' | 'backseam' | 'fishnet' | 'ribbed' | 'dot' | 'lace';

export type LightingPresetId = 'dark_studio' | 'rim_dramatic' | 'bright_studio';

export type InteractionMode = 'pull' | 'tear' | 'spray' | 'orbit';

export type VrQualityTier = 'performance' | 'balanced';

export type PosePresetId = 'stand' | 'close_knees' | 'straight' | 'sit';

export type CameraPresetId = 'legs' | 'thighs' | 'calves' | 'full' | 'face';

export interface CharacterPreset {
  id: CharacterId;
  name: string;
  versionTag: string;
  avatarUrl: string;
  pbrUrl: string;
  motionsUrl: string;
  manifestUrl: string;
  fallbackPbrBytes: number;
  fallbackMotionBytes: number;
  defaultStyleMode: StockingStyleMode;
  defaultColorHex: string;
  defaultSheenHex: string;
  defaultDenier: number;
  shoeLabel: string;
}

export interface StockingColorPreset {
  id: string;
  label: string;
  hex: string;
  sheenHex: string;
}

export interface StockingConfig {
  denier: number;
  elasticity: number;
  colorHex: string;
  sheenHex: string;
  pattern: StockingPattern;
  styleMode: StockingStyleMode;
  pose: PosePresetId;
  lighting: LightingPresetId;
  showLoafers: boolean;
  showSkirt: boolean;
  showJacket: boolean;
  showPouch: boolean;
}

export interface SnapImpactEvent {
  side: LegSide;
  uv: [number, number];
  worldPos: [number, number, number];
  worldNormal?: [number, number, number];
  intensity: number;
  styleMode: StockingStyleMode;
  slapStrength: number;
}

export interface PullDeformInfo {
  active: boolean;
  side: LegSide;
  originWorld: THREE.Vector3;
  pullDirWorld: THREE.Vector3;
  strength: number;
  radius: number;
}

export interface CharacterMetrics {
  heightM: number;
  scale: number;
  crotchY: number;
  ankleY: number;
  topBandY: number;
  ankleBandY: number;
  skirtHemY: number;
  hipY: number;
  kneeY: number;
  legLength: number;
  centerX: number;
  centerZ: number;
  minY: number;
  maxY: number;
}

export interface BoneRecord {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  restPos: THREE.Vector3;
}

export interface DerivedBoneBinding {
  bone: THREE.Bone;
  source: THREE.Bone;
  sourceRest: THREE.Quaternion;
  fraction: number;
}

export interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

export interface SkinBlushUniforms {
  uBlushPos: { value: THREE.Vector3[] };
  uBlushInfo: { value: THREE.Vector4[] };
  uSkinMicroScale: { value: number };
  uStyleMode: { value: number };
  uElasticity: { value: number };
  uDenier: { value: number };
  uCuffV: { value: THREE.Vector2 };
  uSlouch: { value: THREE.Vector2 };
  uRunMapL: { value: THREE.Texture };
  uRunMapR: { value: THREE.Texture };
  uWetMapL: { value: THREE.Texture };
  uWetMapR: { value: THREE.Texture };
  uTissueMap: { value: THREE.Texture };
  uPullPos: { value: THREE.Vector3 };
  uPullDir: { value: THREE.Vector3 };
  uPullInfo: { value: THREE.Vector4 };
  uImpactPos: { value: THREE.Vector3 };
  uImpactInfo: { value: THREE.Vector4 };
}

export interface CharacterWearableCapabilities {
  hasShoes: boolean;
  hasSkirt: boolean;
  hasJacket: boolean;
  hasPouch: boolean;
  shoeLabel: string;
}

export interface CharacterRig {
  root: THREE.Object3D;
  armature: THREE.Object3D;
  bones: Map<string, BoneRecord>;
  canonicalBones: {
    hips: THREE.Bone | null;
    spine: THREE.Bone | null;
    chest: THREE.Bone | null;
    upperChest: THREE.Bone | null;
    neck: THREE.Bone | null;
    head: THREE.Bone | null;
    upperLegL: THREE.Bone | null;
    lowerLegL: THREE.Bone | null;
    footL: THREE.Bone | null;
    toeL: THREE.Bone | null;
    upperLegR: THREE.Bone | null;
    lowerLegR: THREE.Bone | null;
    footR: THREE.Bone | null;
    toeR: THREE.Bone | null;
    shoulderL: THREE.Bone | null;
    upperArmL: THREE.Bone | null;
    lowerArmL: THREE.Bone | null;
    shoulderR: THREE.Bone | null;
    upperArmR: THREE.Bone | null;
    lowerArmR: THREE.Bone | null;
  };
  derivedBones: DerivedBoneBinding[];
  skirtChains: THREE.Bone[][];
  hairChains: THREE.Bone[][];
  morphBindings: Map<string, MorphBinding[]>;
  meshesByName: Map<string, THREE.Mesh>;
  allMeshes: THREE.Mesh[];
  legSkinMeshes: THREE.SkinnedMesh[];
  originalStockingsMeshes: THREE.Mesh[];
  shoeMeshes: { left: THREE.Object3D[]; right: THREE.Object3D[] };
  bareFootMeshes: { left: THREE.Object3D[]; right: THREE.Object3D[] };
  skirtMeshes: THREE.Object3D[];
  jacketMeshes: THREE.Object3D[];
  jacketHiddenBodyMasks: THREE.Object3D[];
  pouchMeshes: THREE.Object3D[];
  capabilities: CharacterWearableCapabilities;
  skinUniforms: SkinBlushUniforms;
  metrics: CharacterMetrics;
  baseRootScale: number;
}
