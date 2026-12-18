import assert from 'node:assert/strict';
import { classifyOneCWriteFailure, isBelowCostRefusal } from '../app/lib/onec-write-outcome.ts';

const body = (value) => JSON.stringify(value);
// Refused by our own gate: never reached 1C, safe to retry.
assert.equal(classifyOneCWriteFailure({ status: 503, text: body({ error: '1C Service busy', details: 'slot' }) }), 'not_sent');
assert.equal(classifyOneCWriteFailure({ status: 503, text: body({ error: '1C Service unavailable' }) }), 'not_sent');
// Sent and timed out / dropped: outcome unknown, must be read back.
assert.equal(classifyOneCWriteFailure({ status: 500, text: body({ error: '1C Service unreachable', details: 'Request timeout after 20000ms' }) }), 'unknown');
assert.equal(classifyOneCWriteFailure({ status: 500, text: body({ error: '1C Service unreachable', details: 'socket hang up' }) }), 'unknown');
// Connection refused: 1C did not get it either, but it is not a timeout.
assert.equal(classifyOneCWriteFailure({ status: 500, text: body({ error: '1C Service unreachable', details: 'connect ECONNREFUSED' }) }), null);
// Answered by 1C itself or success.
assert.equal(classifyOneCWriteFailure({ status: 500, text: body({ error: 'Товар не знайдено' }) }), null);
assert.equal(classifyOneCWriteFailure({ status: 200, text: body({ success: true }) }), null);
assert.equal(classifyOneCWriteFailure({ status: 502, text: '<html>Bad gateway</html>' }), null);

assert.equal(isBelowCostRefusal('Ціна продажу нижча за закупівельну'), true);
assert.equal(isBelowCostRefusal('Ціна продажу (10) менша за ціну закупки (12)'), true);
assert.equal(isBelowCostRefusal('Товар не знайдено'), false);
assert.equal(isBelowCostRefusal('Ціну оновлено, закупка 12'), false);
console.log('1C write outcome passed: not sent, unknown after timeout, below-cost refusal');
