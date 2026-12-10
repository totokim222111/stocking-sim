import type { CharacterId, CharacterPreset } from './types';

export const CHARACTER_PRESETS: Record<CharacterId, CharacterPreset> = {
  gemhwang: {
    id: 'gemhwang',
    name: '젬짱',
    versionTag: 'v4',
    avatarUrl: '/assets/ui/gemjjang_chibi.webp',
    pbrUrl: '/assets/characters/gemhwang/model_pbr.glb',
    motionsUrl: '/assets/characters/gemhwang/motions.glb',
    manifestUrl: '/assets/characters/gemhwang/manifest.json',
    fallbackPbrBytes: 14_780_000,
    fallbackMotionBytes: 535_000,
    defaultStyleMode: 'overknee',
    defaultColorHex: '#141215',
    defaultSheenHex: '#dfd7e2',
    defaultDenier: 22,
    shoeLabel: '구두',
  },
  chatjip: {
    id: 'chatjip',
    name: '지피짱',
    versionTag: 'v1',
    avatarUrl: '/assets/ui/chatjip_chibi.webp',
    pbrUrl: '/assets/characters/chatjip/model_pbr.glb',
    motionsUrl: '/assets/characters/chatjip/motions.glb',
    manifestUrl: '/assets/characters/chatjip/manifest.json',
    fallbackPbrBytes: 22_020_000,
    fallbackMotionBytes: 575_000,
    defaultStyleMode: 'tech_overknee',
    defaultColorHex: '#1c181a',
    defaultSheenHex: '#cfe0f5',
    defaultDenier: 26,
    shoeLabel: '부츠',
  },
};

export const CHARACTER_ORDER: CharacterId[] = ['gemhwang', 'chatjip'];
