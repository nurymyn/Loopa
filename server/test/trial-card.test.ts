import assert from 'node:assert/strict';
import { it } from 'node:test';
import { cardProgress, cardText, isComplete } from '../../mobile/src/lib/trialCard.ts';

it('only accepts the displayed training card, never retains arbitrary card digits', () => {
  assert.equal(cardProgress('number', '0000 0000 0000 0042'), 16);
  assert.equal(cardProgress('number', '0000 0000 0000 0043'), null);
  assert.equal(cardProgress('number', '4111111111111111'), null);
  assert.equal(cardProgress('expiry', '12/34'), 4);
  assert.equal(cardProgress('expiry', '13/34'), null);
  assert.equal(cardProgress('code', '123'), 3);
  assert.equal(cardProgress('code', '1234'), null);
  assert.equal(cardProgress('code', ''), 0);
  assert.equal(cardProgress('code', 'x123'), null);
  assert.equal(cardText('number', 5), '0000 0');
  assert.equal(cardText('expiry', 3), '12/3');
});

it('requires three complete fields before offering confirmation', () => {
  assert.equal(isComplete({ number: 16, expiry: 4, code: 2 }), false);
  assert.equal(isComplete({ number: 15, expiry: 4, code: 3 }), false);
  assert.equal(isComplete({ number: 16, expiry: 3, code: 3 }), false);
  assert.equal(isComplete({ number: 16, expiry: 4, code: 3 }), true);
});
