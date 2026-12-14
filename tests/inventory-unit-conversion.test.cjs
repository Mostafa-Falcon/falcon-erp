const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const helperPath = path.join(__dirname, '..', 'src', 'modules', 'inventory', 'unit_conversion.ts');
const source = fs.readFileSync(helperPath, 'utf8');
const compiled = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 });
const helperModule = { exports: {} };
vm.runInNewContext(compiled, { exports: helperModule.exports, module: helperModule, require });

const { getUnitPackSize, getUnitToBaseFactor, convertToBaseQuantity, decomposeBaseStockQuantity } = helperModule.exports;
const levels = [
  { unit_id: 'box', level_order: 2, conversion_factor: 12 },
  { unit_id: 'piece', level_order: 3, conversion_factor: 10 },
];

test('base unit factor is 1', () => {
  assert.equal(getUnitPackSize('carton', 'carton', levels), 1);
  assert.equal(getUnitToBaseFactor('carton', 'carton', levels), 1);
});

test('second level converts through its own pack size', () => {
  assert.equal(getUnitPackSize('carton', 'box', levels), 12);
  assert.ok(Math.abs((getUnitToBaseFactor('carton', 'box', levels) || 0) - 1 / 12) < 1e-10);
});

test('third level uses cumulative pack size, not only the last step', () => {
  assert.equal(getUnitPackSize('carton', 'piece', levels), 120);
  assert.equal(getUnitToBaseFactor('carton', 'piece', levels), 0.0083333333);
});

test('mixed physical count converts to base units', () => {
  const baseQty = convertToBaseQuantity(2, 1) + convertToBaseQuantity(3, 1 / 12);
  assert.equal(baseQty, 2.25);
});

test('one complete carton worth of pieces rounds to one base unit', () => {
  assert.equal(convertToBaseQuantity(120, 1 / 120), 1);
});

test('invalid or unknown packaging levels are rejected instead of silently treated as base', () => {
  assert.equal(getUnitToBaseFactor('carton', 'unknown', levels), null);
  assert.equal(getUnitPackSize('carton', 'bad', [{ unit_id: 'bad', conversion_factor: 0 }]), null);
  assert.throws(() => convertToBaseQuantity(1, 0), /غير صالح/);
});

test('stock breakdown shows two cartons, three boxes and one piece', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(decomposeBaseStockQuantity(2 + 3 / 12 + 1 / 120, 'carton', levels))),
    [
      { unitId: 'carton', quantity: 2 },
      { unitId: 'box', quantity: 3 },
      { unitId: 'piece', quantity: 1 },
    ],
  );
});
