import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { appleReceipt, googleReceipt, productId } from '../src/lib/billing.js';

const token = randomUUID();

it('only accepts the expected App Store transaction for this app, SKU and environment', () => {
  const t = {
    transactionId: '123456', bundleId: 'app.loopa.mobile', productId, quantity: 1, type: 'Consumable',
    appAccountToken: token.toUpperCase(), environment: 'Production', inAppOwnershipType: 'PURCHASED',
  };
  assert.deepEqual(appleReceipt(t, '123456', 'production'), { token, transaction: '123456' });
  for (const change of [{ productId: 'other' }, { quantity: 2 }, { revocationDate: 123 },
    { appAccountToken: '' }, { environment: 'Sandbox' }, { type: 'Non-Consumable' },
    { inAppOwnershipType: 'FAMILY_SHARED' }, { transactionId: '12345' }, { bundleId: 'another.app' }]) {
    assert.throws(() => appleReceipt({ ...t, ...change }, '123456', 'production'));
  }
});

it('rejects pending, cancelled, mismatched, refunded, multi-item and test Play orders in production', () => {
  const item = { productId, productOfferDetails: { quantity: 1, refundableQuantity: 1 } };
  const p = { purchaseStateContext: { purchaseState: 'PURCHASED' }, productLineItem: [item], obfuscatedExternalAccountId: token };
  assert.deepEqual(googleReceipt(p, 'receipt', 'production'), { token, transaction: 'receipt' });
  assert.throws(() => googleReceipt(p, 'receipt', 'sandbox'));
  assert.equal(googleReceipt({ ...p, testPurchaseContext: {} }, 'receipt', 'sandbox').token, token);
  for (const change of [{ purchaseStateContext: { purchaseState: 'PENDING' } },
    { purchaseStateContext: { purchaseState: 'CANCELLED' } }, { productLineItem: [item, item] },
    { productLineItem: [{ productId: 'other' }] }, { obfuscatedExternalAccountId: 'wrong' },
    { productLineItem: [{ productId, productOfferDetails: { quantity: 2 } }] },
    { productLineItem: [{ productId, productOfferDetails: { refundableQuantity: 0 } }] }, { testPurchaseContext: {} }]) {
    assert.throws(() => googleReceipt({ ...p, ...change }, 'receipt', 'production'));
  }
});
