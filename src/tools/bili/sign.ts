import { PROFILE } from './profile.ts';
import type { Pairs } from './wbi.ts';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64').replace(/=+$/u, '');

export type DmRandom = () => number;

function pick(min: number, max: number, random: DmRandom): number {
  return min + Math.floor(random() * (max - min + 1));
}

function dmImgList(count: number, random: DmRandom): string {
  const samples: Array<{ x: number; y: number; z: number; timestamp: number; k: number; type: number }> = [];
  let x = pick(1_000, 4_000, random);
  const positive = pick(150, 2_000, random);
  const negative = -pick(200, 5_000, random);
  let y = [positive, negative][Math.floor(random() * 2)] ?? positive;
  let timestamp = pick(3_000, 40_000, random);
  let z = 0;
  for (let index = 0; index < count; index += 1) {
    samples.push({ x, y, z, timestamp, k: pick(60, 128, random), type: index % 2 });
    const stepX = pick(-400, 500, random);
    const stepY = pick(-300, 400, random);
    x += stepX;
    y += stepY;
    z = Math.max(0, z + Math.abs(stepX) + Math.abs(stepY) - pick(0, 300, random));
    timestamp += pick(96, 120, random);
  }
  return JSON.stringify(samples);
}

function dmImgInter(withDs: boolean, random: DmRandom): string {
  const offset = pick(1, 350, random);
  const inter: { ds: unknown[]; wh: number[]; of: number[] } = {
    ds: [],
    wh: [pick(7_500, 7_900, random), pick(9_000, 9_200, random), pick(0, 120, random)],
    of: [offset, offset * 2, offset],
  };
  if (withDs) {
    inter.ds = [
      {
        t: 7,
        c: b64('vui_button vui_pagenation--btn vui_pagenation--btn-side'),
        p: [pick(3_000, 7_500, random), pick(10, 200, random), pick(3_000, 7_500, random)],
        s: [pick(300, 500, random), pick(600, 900, random), pick(900, 1_200, random)],
      },
    ];
  }
  return JSON.stringify(inter);
}

export function dmImgParams(options: { sampleCount?: number; withDs?: boolean; random?: DmRandom } = {}): Pairs {
  const random = options.random ?? Math.random;
  return [
    ['dm_img_list', dmImgList(options.sampleCount ?? 0, random)],
    ['dm_img_str', b64(PROFILE.webglVersion)],
    ['dm_cover_img_str', b64((PROFILE.webglRenderer + PROFILE.webglVendor).slice(0, -1))],
    ['dm_img_inter', dmImgInter(options.withDs === true, random)],
  ];
}
