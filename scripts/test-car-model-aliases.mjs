import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Market names of car generations, as people search them ("golf 6",
// "bmw e90", "octavia a5"). Display/SEO text only: URLs and 1C keys keep
// the catalog's Roman numerals.

const source = ts.transpileModule(readFileSync('app/lib/car-model-aliases.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
vm.runInNewContext(source, { exports });
const { getCarModelMarketAlias: alias } = exports;

const cases = [
  ['SKODA', 'Octavia II', 'A5'],
  ['SKODA', 'Octavia III Рестайлінг', 'A7'],
  ['VOLKSWAGEN', 'Golf VI', 'Golf 6'],
  ['VOLKSWAGEN', 'Golf VI Рестайлінг', 'Golf 6'],
  ['VOLKSWAGEN', 'Polo V Sedan', 'Polo 5'],
  ['RENAULT', 'Megane III', 'Megane 3'],
  ['FORD', 'Focus II', 'Focus 2'],
  ['BMW', '3er V E9x', 'E90'],
  ['BMW', '3er VI F3x Рестайлінг', 'F30'],
  ['BMW', '5er V E6x', 'E60'],
  // Already searchable or not a generation: nothing added.
  ['BMW', '3er IV E46', ''],
  ['VOLKSWAGEN', 'Golf Plus I', ''],
  ['VOLKSWAGEN', 'Passat B6', ''],
  ['MAZDA', '6 II (GH)', ''],
  ['OPEL', 'Astra H', ''],
];
for (const [brand, model, expected] of cases) assert.equal(alias(brand, model), expected, `${brand} ${model}`);
console.log(`car model aliases: ${cases.length} generations named the way people search them`);
