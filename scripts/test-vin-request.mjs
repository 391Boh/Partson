import assert from 'node:assert/strict';
import { openVinRequest, consumePendingVinRequest } from '../app/lib/vin-request.ts';

globalThis.window = new EventTarget();
openVinRequest();
assert.equal(consumePendingVinRequest(), true, 'A click before header hydration remains pending');
assert.equal(consumePendingVinRequest(), false, 'The pending intent is consumed once');
let opens = 0;
window.addEventListener('openAccountVin', () => { consumePendingVinRequest(); opens++; });
openVinRequest();
assert.equal(opens, 1);
assert.equal(consumePendingVinRequest(), false, 'A handled click does not reopen after an auth-state change');
delete globalThis.window;
console.log('PASS VIN intent: early hydration click, one-time consumption and normal event dispatch');
