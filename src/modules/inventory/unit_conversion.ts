/**
 * Falcon ERP — canonical product-unit conversion rules.
 *
 * ProductUnit.conversion_factor is a packaging multiplier between adjacent
 * levels (e.g. 1 carton = 12 boxes, 1 box = 10 pieces).
 * Transaction conversion factors are the reciprocal cumulative pack size:
 *   1 piece = 1 / 120 base cartons.
 *
 * Stock quantities are always stored in the product's base unit (level 1).
 */
export interface ProductUnitLevelLike {
  unit_id: string;
  conversion_factor: number;
  level_order?: number;
  created_at?: string;
}

function orderedLevels(levels: readonly ProductUnitLevelLike[]): ProductUnitLevelLike[] {
  return [...levels].sort((a, b) => {
    const orderA = typeof a.level_order === 'number' && Number.isFinite(a.level_order) ? a.level_order : Number.MAX_SAFE_INTEGER;
    const orderB = typeof b.level_order === 'number' && Number.isFinite(b.level_order) ? b.level_order : Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });
}

/** Returns the cumulative pack size through a selected secondary level. */
export function getCumulativePackSizeForLevel(
  selectedUnitId: string,
  levels: readonly ProductUnitLevelLike[],
): number | null {
  if (!selectedUnitId) return null;
  let cumulativePackSize = 1;
  for (const level of orderedLevels(levels)) {
    const step = Number(level.conversion_factor);
    if (!Number.isFinite(step) || step < 1) return null;
    cumulativePackSize *= step;
    if (!Number.isFinite(cumulativePackSize) || cumulativePackSize <= 0) return null;
    if (level.unit_id === selectedUnitId) return cumulativePackSize;
  }
  return null;
}

/** Returns how many of the selected packaging unit fit in one base unit. */
export function getUnitPackSize(
  baseUnitId: string,
  selectedUnitId: string,
  levels: readonly ProductUnitLevelLike[],
): number | null {
  if (!baseUnitId || !selectedUnitId) return null;
  if (selectedUnitId === baseUnitId) return 1;
  return getCumulativePackSizeForLevel(selectedUnitId, levels);
}

/** Returns base-unit quantity per one entered unit (used by invoices/movements). */
export function getUnitToBaseFactor(
  baseUnitId: string,
  selectedUnitId: string,
  levels: readonly ProductUnitLevelLike[],
): number | null {
  const packSize = getUnitPackSize(baseUnitId, selectedUnitId, levels);
  if (packSize === null) return null;
  return Number((1 / packSize).toFixed(10));
}

/** Convert entered quantity into base stock quantity without float drift. */
export function convertToBaseQuantity(quantity: number, factor: number): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(factor) || factor <= 0) {
    throw new Error('معامل تحويل الوحدة أو الكمية غير صالح.');
  }
  const value = quantity * factor;
  if (!Number.isFinite(value)) throw new Error('نتيجة تحويل الكمية غير صالحة.');
  return Math.round((value + Number.EPSILON) * 1e8) / 1e8;
}


export interface StockUnitBreakdown {
  unitId: string;
  quantity: number;
}

/** Decompose a base-unit stock balance into its packaging hierarchy for display. */
export function decomposeBaseStockQuantity(
  baseQuantity: number,
  baseUnitId: string,
  levels: readonly ProductUnitLevelLike[],
): StockUnitBreakdown[] {
  const safeBase = Number.isFinite(baseQuantity) ? Math.max(0, baseQuantity) : 0;
  const ordered = orderedLevels(levels);
  if (ordered.length === 0) return [{ unitId: baseUnitId, quantity: safeBase }];

  const finalPackSize = getUnitPackSize(baseUnitId, ordered[ordered.length - 1].unit_id, ordered);
  if (!finalPackSize || finalPackSize <= 1) return [{ unitId: baseUnitId, quantity: safeBase }];

  let remainingSmallest = Math.round(safeBase * finalPackSize);
  const baseCount = Math.floor(remainingSmallest / finalPackSize);
  remainingSmallest -= baseCount * finalPackSize;
  const result: StockUnitBreakdown[] = [{ unitId: baseUnitId, quantity: baseCount }];

  for (let index = 0; index < ordered.length; index++) {
    const level = ordered[index];
    const currentPackSize = getUnitPackSize(baseUnitId, level.unit_id, ordered);
    const nextCumulativePackSize = index + 1 < ordered.length
      ? getUnitPackSize(baseUnitId, ordered[index + 1].unit_id, ordered)
      : currentPackSize;
    if (!currentPackSize || !nextCumulativePackSize) continue;

    const unitSizeInSmallest = index + 1 < ordered.length
      ? nextCumulativePackSize / currentPackSize
      : 1;
    const count = Math.floor(remainingSmallest / unitSizeInSmallest + 1e-9);
    remainingSmallest -= count * unitSizeInSmallest;
    result.push({ unitId: level.unit_id, quantity: count });
  }

  return result;
}
