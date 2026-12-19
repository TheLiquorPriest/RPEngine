// CORE §§3.3, 4.4, 8.3 and 9.1. Replayable kernel draws shared by macros, rules and QuickJS.
import { createHash } from "node:crypto";

export function deriveDeterministicSeed(branchId: string, turnSeq: number, evalSiteHash: string, callIndex = 0): bigint {
  if (![turnSeq, callIndex].every(i => Number.isSafeInteger(i) && i >= 0)) throw new RangeError("Invalid draw position");
  const tuple = JSON.stringify([branchId, turnSeq, evalSiteHash, callIndex]);
  return createHash("sha256").update(tuple).digest().readBigUInt64BE();
}

function rotl(n: number, bits: number) {
  return (n << bits) | (n >>> (32 - bits));
}

export class Xoshiro128StarStar {
  private readonly state = new Uint32Array(4);

  constructor(seed: bigint);
  constructor(branchId: string, turnSeq: number, evalSiteHash: string, callIndex?: number);
  constructor(...args: [bigint] | [string, number, string, number?]) {
    let seed = args.length === 1 ? args[0] : deriveDeterministicSeed(...args);
    // SplitMix64, little-endian pairs of 32-bit words. Consecutive outputs cannot both be zero.
    for (let i = 0; i < 4; i += 2) {
      seed = BigInt.asUintN(64, seed + 0x9e3779b97f4a7c15n);
      let z = BigInt.asUintN(64, (seed ^ (seed >> 30n)) * 0xbf58476d1ce4e5b9n);
      z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
      z ^= z >> 31n;
      this.state[i] = Number(z & 0xffffffffn);
      this.state[i + 1] = Number(z >> 32n);
    }
  }

  nextUint32(): number {
    const s = this.state;
    const result = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
    const t = s[1] << 9;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return result;
  }

  nextFloat(): number {
    return (this.nextUint32() + 0.5) / 2 ** 32;
  }

  /** Inclusive endpoints. Reject the incomplete final bucket to avoid modulo bias. */
  nextInt(min: number, max: number): number {
    const span = max - min + 1;
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || span < 1 || span > 2 ** 32) {
      throw new RangeError("Invalid 32-bit draw range");
    }
    const limit = Math.floor(2 ** 32 / span) * span;
    let value: number;
    do value = this.nextUint32(); while (value >= limit);
    return min + (value % span);
  }
}

export function applySovereigntyGravity(u: number, sovereigntyMaster: number) {
  if (!(u > 0 && u < 1 && sovereigntyMaster >= 0 && sovereigntyMaster <= 1)) throw new RangeError("Invalid gravity input");
  return u ** (2 ** ((0.5 - sovereigntyMaster) * 1.4));
}

export function rollDiceNotation(prng: Xoshiro128StarStar, notation: string) {
  const match = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(notation.trim());
  if (!match) throw new RangeError("Invalid dice notation");
  const count = Number(match[1] || 1), sides = Number(match[2]);
  let total = Number(match[3] ?? 0);
  if (count < 1 || sides < 1 || !Number.isSafeInteger(count * sides + Math.abs(total))) {
    throw new RangeError("Invalid dice bounds");
  }
  for (let n = 0; n < count; n++) total += prng.nextInt(1, sides);
  return total;
}

export function pickFrom<T>(prng: Xoshiro128StarStar, items: readonly T[]): T {
  return items[prng.nextInt(0, items.length - 1)];
}
