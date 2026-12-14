import { readFileSync } from 'node:fs';
import {
  APIException, AppStoreServerAPIClient, Environment, SignedDataVerifier,
  type JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { config } from '../config.js';
import { badRequest, forbidden, HttpError } from './errors.js';

export const productId = 'loopa_boost_24h';
const appId = 'app.loopa.mobile';
export type Store = 'apple' | 'google';
type Mode = 'production' | 'sandbox';
type Receipt = { token: string; transaction: string };
export interface Billing {
  environment: Mode | 'off';
  verify: Partial<Record<Store, (proof: string) => Promise<Receipt>>>;
  appleRefund?: (payload: string) => Promise<string | null>;
  googleRefund?: (auth: string, data: string) => Promise<string | null>;
}

const invalid = () => badRequest('Магазин не подтвердил покупку продвижения');
export const unavailable = () => new HttpError(503, 'Проверка покупки временно недоступна. Попробуйте ещё раз без повторной оплаты.');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Only call with data verified by Apple's SignedDataVerifier.
export function appleReceipt(t: JWSTransactionDecodedPayload, expected: string, mode: Mode): Receipt {
  if (t.transactionId !== expected || t.bundleId !== appId || t.productId !== productId ||
      t.environment !== (mode === 'production' ? 'Production' : 'Sandbox') ||
      t.type !== 'Consumable' || t.quantity !== 1 || t.revocationDate != null ||
      t.inAppOwnershipType !== 'PURCHASED' || !t.appAccountToken || !uuid.test(t.appAccountToken)) throw invalid();
  return { token: t.appAccountToken.toLowerCase(), transaction: expected };
}

interface PlayPurchase {
  purchaseStateContext?: { purchaseState?: string };
  productLineItem?: { productId?: string; productOfferDetails?: { quantity?: number; refundableQuantity?: number } }[];
  testPurchaseContext?: object;
  obfuscatedExternalAccountId?: string;
}

// The Play token identifies the transaction even when the order id is absent.
export function googleReceipt(p: PlayPurchase, proof: string, mode: Mode): Receipt {
  const item = p.productLineItem?.[0];
  const token = p.obfuscatedExternalAccountId;
  if (p.purchaseStateContext?.purchaseState !== 'PURCHASED' ||
      (p.testPurchaseContext != null) !== (mode === 'sandbox') || p.productLineItem?.length !== 1 ||
      item?.productId !== productId || (item.productOfferDetails?.quantity ?? 1) !== 1 ||
      item.productOfferDetails?.refundableQuantity === 0 || !token || !uuid.test(token)) throw invalid();
  return { token: token.toLowerCase(), transaction: proof };
}

function appleStore(mode: Mode): Pick<Billing, 'appleRefund'> & { verify: (proof: string) => Promise<Receipt> } {
  const env = process.env;
  const environment = mode === 'production' ? Environment.PRODUCTION : Environment.SANDBOX;
  const numericId = Number(env.APPLE_APP_ID);
  if (!env.APPLE_KEY_ID || !env.APPLE_ISSUER_ID || !env.APPLE_KEY_PATH || !env.APPLE_ROOT_CA_PATH ||
      !Number.isSafeInteger(numericId) || numericId < 1) throw Error('Incomplete Apple IAP configuration');
  const client = new AppStoreServerAPIClient(readFileSync(env.APPLE_KEY_PATH, 'utf8'), env.APPLE_KEY_ID,
    env.APPLE_ISSUER_ID, appId, environment);
  const verifier = new SignedDataVerifier([readFileSync(env.APPLE_ROOT_CA_PATH)], true, environment, appId, numericId);
  return {
    async verify(id) {
      if (!/^[0-9]{1,32}$/.test(id)) throw invalid();
      // Fetch the current transaction, including refunds, from Apple itself.
      try {
        const { signedTransactionInfo } = await client.getTransactionInfo(id);
        if (!signedTransactionInfo) throw invalid();
        return appleReceipt(await verifier.verifyAndDecodeTransaction(signedTransactionInfo), id, mode);
      } catch (e) {
        if (e instanceof APIException && [400, 404].includes(e.httpStatusCode)) throw invalid();
        throw e;
      }
    },
    async appleRefund(payload) {
      const event = await verifier.verifyAndDecodeNotification(payload);
      if (event.notificationType !== 'REFUND' && event.notificationType !== 'REVOKE') return null;
      if (!event.data?.signedTransactionInfo) throw invalid();
      const t = await verifier.verifyAndDecodeTransaction(event.data.signedTransactionInfo);
      return t.productId === productId && t.revocationDate != null ? t.transactionId ?? null : null;
    },
  };
}

function googleStore(mode: Mode): Pick<Billing, 'googleRefund'> & { verify: (proof: string) => Promise<Receipt> } {
  const { GOOGLE_APPLICATION_CREDENTIALS, PLAY_PUSH_AUDIENCE, PLAY_PUSH_EMAIL } = process.env;
  if (!GOOGLE_APPLICATION_CREDENTIALS || !PLAY_PUSH_AUDIENCE || !PLAY_PUSH_EMAIL) {
    throw Error('Incomplete Google Play IAP configuration');
  }
  const auth = new GoogleAuth({
    keyFile: GOOGLE_APPLICATION_CREDENTIALS,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });
  const oidc = new OAuth2Client();
  return {
    async verify(proof) {
      if (!/^[A-Za-z0-9._~-]{10,4096}$/.test(proof)) throw invalid();
      const access = await auth.getAccessToken();
      if (!access) throw unavailable();
      const url = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' +
        appId + '/purchases/productsv2/tokens/' + encodeURIComponent(proof);
      const result = await fetch(url, {
        headers: { Authorization: 'Bearer ' + access }, signal: AbortSignal.timeout(8000), redirect: 'error',
      });
      if ([400, 404, 410].includes(result.status)) throw invalid();
      if (!result.ok) throw unavailable();
      return googleReceipt(await result.json() as PlayPurchase, proof, mode);
    },
    async googleRefund(header, data) {
      if (!header.startsWith('Bearer ')) throw forbidden();
      const ticket = await oidc.verifyIdToken({ idToken: header.slice(7), audience: PLAY_PUSH_AUDIENCE });
      const claims = ticket.getPayload();
      if (!claims?.email_verified || claims.email !== PLAY_PUSH_EMAIL) throw forbidden();
      const event = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
      const refund = event.voidedPurchaseNotification;
      if (event.packageName !== appId || refund?.productType !== 2 || typeof refund.purchaseToken !== 'string') return null;
      return refund.purchaseToken;
    },
  };
}

export function createBilling(): Billing {
  const mode = process.env.PROMOTION_ENV;
  if (mode !== 'production' && mode !== 'sandbox') return { environment: 'off', verify: {} };
  if (mode === 'production' && config.devAuth) throw Error('Disable DEV_AUTH before enabling live purchases');
  const billing: Billing = { environment: mode, verify: {} };
  if (process.env.APPLE_KEY_PATH) {
    const apple = appleStore(mode);
    billing.verify.apple = apple.verify;
    billing.appleRefund = apple.appleRefund;
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    const google = googleStore(mode);
    billing.verify.google = google.verify;
    billing.googleRefund = google.googleRefund;
  }
  return billing;
}
