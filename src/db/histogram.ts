/** bigint only when a number would round it. JavaScript compares the two without rounding. */
export type Numeric = number | bigint;

export interface HistogramBins {
  width: number;
  /** The lowest value of each bin. A value is in the last bin that starts at or below it. */
  starts: Numeric[];
}

const MIN_BINS = 5;

export const isWhole = (value: Numeric) => typeof value === 'bigint' || Number.isInteger(value);

export const simplify = (value: bigint): Numeric =>
  Number.isSafeInteger(Number(value)) ? Number(value) : value;

/** Large integers are only different in their last digits, so subtract before rounding. */
export function distance(from: Numeric, to: Numeric): number {
  return isWhole(from) && isWhole(to) ? Number(BigInt(to) - BigInt(from)) : Number(to) - Number(from);
}

export function planBins(min: Numeric, max: Numeric, valueCount: number, maxBins: number): HistogramBins {
  const range = distance(min, max);
  const wanted = Math.min(maxBins, Math.max(MIN_BINS, Math.ceil(Math.sqrt(valueCount))));
  const isLarge = typeof min === 'bigint' || typeof max === 'bigint';
  const startsOf = (count: number, start: (bin: number) => Numeric) =>
    Array.from({ length: count }, (_, bin) => start(bin));
  if (isLarge && isWhole(min) && isWhole(max)) {
    // Whole steps, and not more bins than different integers
    const width = Math.ceil((range + 1) / wanted);
    const count = Math.min(wanted, Math.ceil((range + 1) / width));
    return {
      width,
      starts: startsOf(count, (bin) => simplify(BigInt(min) + BigInt(bin) * BigInt(width)))
    };
  }
  const width = range / wanted;
  return { width, starts: startsOf(wanted, (bin) => (bin === 0 ? min : Number(min) + bin * width)) };
}
