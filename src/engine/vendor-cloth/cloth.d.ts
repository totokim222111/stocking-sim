import type * as THREE from 'three';

export interface ClothModelAdapter {
  root: THREE.Object3D;
  bones: Map<string, { bone: THREE.Bone }>;
  meshes: Map<THREE.Mesh, THREE.Material | THREE.Material[]>;
}

export interface ClothController {
  invalidate(): void;
  seek(delta: number): void;
  has(type: string): boolean;
  bustMetrics(type: string): { maxDyMm: number; maxPitchDeg: number; maxYawDeg: number } | null;
  frame(type: string, nowMs: number, motionDt?: number | null): void;
}

export function createCloth(
  models: Array<[string, ClothModelAdapter]>,
  options: {
    specs?: unknown[];
    hairPhysics?: unknown;
    test?: boolean;
    debug?: boolean;
    assetDirectory?: URL;
    readFile?: (url: URL, format: string) => Promise<unknown>;
  },
): Promise<ClothController>;
