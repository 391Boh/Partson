// Check the local XML artifact only. These segments are used by active campaigns.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const file = process.argv[2] || ".cache/google-merchant-feed.xml";
const xml = readFileSync(file, "utf8");
const counts = new Map([["in_stock", 0], ["supplier_1_3_days", 0], ["backorder", 0]]);
const ids = new Set();
assert.match(xml, /<\/channel>\s*<\/rss>\s*$/);
for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
  const read = key => {
    const values = item.split(`<g:${key}>`);
    assert.equal(values.length, 2, `Expected one g:${key} at item ${ids.size + 1}`);
    const [value, rest] = values[1].split(`</g:${key}>`);
    assert.ok(value.trim() && rest !== undefined, `Invalid g:${key}`);
    return value.trim();
  };
  const id = read("id");
  assert.ok(!ids.has(id), `Duplicate g:id ${id}`);
  const segment = read("custom_label_1");
  assert.ok(counts.has(segment), `Invalid stock segment on ${id}`);
  const availability = read("availability");
  if (segment === "backorder") {
    // Vehicle parts are ordered from distributors; supplier-only goods are out of stock.
    assert.ok(["backorder", "out of stock"].includes(availability), id);
    if (availability === "backorder") assert.match(read("availability_date"), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, id);
  } else {
    assert.equal(availability, "in stock", id);
  }
  assert.match(read("custom_label_2"), /^price_(0_300|300_1000|1000_3000|3000_plus)$/, id);
  read("custom_label_3");
  counts.set(segment, counts.get(segment) + 1);
  ids.add(id);
}
for (const [segment, count] of counts) assert.ok(count, `Missing segment: ${segment}. Review before publishing.`);
console.log(`Merchant: ${ids.size} unique IDs`, Object.fromEntries(counts));
