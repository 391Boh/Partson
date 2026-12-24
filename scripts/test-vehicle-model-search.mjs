// A car picked in the catalog or linked from an /auto model page sends its
// model name as a description search next to the vehicle. That text alone
// must not narrow the results: "100 II C2" is never written that way in 1C
// descriptions, so the catalog showed nothing for such cars.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../app/lib/car-model-search.ts", import.meta.url), "utf8");
const exports = {};
vm.runInNewContext(
  ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
  { exports }
);
const { isVehicleModelSearch, cleanCarModelForSearch } = exports;

// The exact text the model page links and the car picker write.
for (const model of ["100 II C2", "200 I", "Arnage II", "Passat B3", "Golf IV рестайлінг"]) {
  assert.equal(isVehicleModelSearch(cleanCarModelForSearch(model), model), true, model);
}
// Case and spacing differences are still the same car.
assert.equal(isVehicleModelSearch("passat  b3", "Passat B3"), true);
assert.equal(isVehicleModelSearch("  100 ii c2 ", "100 II C2"), true);

// A real search next to a selected car keeps narrowing the results.
assert.equal(isVehicleModelSearch("амортизатор", "Passat B3"), false);
assert.equal(isVehicleModelSearch("Passat B3 амортизатор", "Passat B3"), false);
assert.equal(isVehicleModelSearch("Passat", "Passat B3"), false);
assert.equal(isVehicleModelSearch("Passat B3", ""), false);
assert.equal(isVehicleModelSearch("Passat B3", null), false);
assert.equal(isVehicleModelSearch("", "Passat B3"), false);

// The catalog API applies it only to description searches with a vehicle.
const route = readFileSync(new URL("../app/api/catalog-page/route.ts", import.meta.url), "utf8");
assert.match(route, /readSearchFilter\(body\.searchFilter\) !== "description"\) return raw/);
assert.match(route, /vehicle && isVehicleModelSearch\(raw, vehicle\.model\) \? "" : raw/);
assert.equal((route.match(/toTrimmedString\(body\.searchQuery\)/g) || []).length, 1, "every search read goes through readSearchQuery");

console.log("vehicle-model-search: ok");
