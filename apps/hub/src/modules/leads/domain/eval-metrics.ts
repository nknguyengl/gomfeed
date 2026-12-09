/** Counts of a binary classifier against labels ("lead" is the positive class). */
export interface Confusion {
  truePositive: number;
  falsePositive: number;
  trueNegative: number;
  falseNegative: number;
}

export interface EvalMetrics extends Confusion {
  precision: number;
  recall: number;
  f1: number;
}

/** Precision, recall and F1 of `(predicted, actual)` pairs; a ratio with nothing to divide by is 0. */
export function evalMetrics(pairs: readonly { predicted: boolean; actual: boolean }[]): EvalMetrics {
  const c: Confusion = { truePositive: 0, falsePositive: 0, trueNegative: 0, falseNegative: 0 };
  for (const { predicted, actual } of pairs) {
    if (predicted && actual) c.truePositive++;
    else if (predicted) c.falsePositive++;
    else if (actual) c.falseNegative++;
    else c.trueNegative++;
  }
  const ratio = (num: number, den: number) => (den === 0 ? 0 : num / den);
  const precision = ratio(c.truePositive, c.truePositive + c.falsePositive);
  const recall = ratio(c.truePositive, c.truePositive + c.falseNegative);
  return { ...c, precision, recall, f1: ratio(2 * precision * recall, precision + recall) };
}
