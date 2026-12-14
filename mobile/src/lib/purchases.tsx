import Constants, { ExecutionEnvironment } from 'expo-constants';
import type { Purchase } from 'expo-iap';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { api, describeError } from './api';
import type { Promotion, Store } from './types';

type NativeStore = typeof import('expo-iap');
type Phase = 'loading' | 'ready' | 'opening' | 'pending' | 'verifying' | 'retry' | 'offline';
const productId = 'loopa_boost_24h';
const store: Store | null = Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  ? null : Platform.OS === 'ios' ? 'apple' : Platform.OS === 'android' ? 'google' : null;

interface State {
  phase: Phase;
  price: string;
  notice: string;
  delivered?: Promotion;
}

interface Actions {
  buy: (videoId: number) => Promise<void>;
  retry: () => void;
}

const Context = createContext<(State & Actions) | null>(null);

export function usePurchases() {
  const value = useContext(Context);
  if (!value) throw new Error('PurchaseProvider missing');
  return { ...value, store, productId };
}

// Own the connection above navigation so closing a screen or waiting for
// approval doesn't lose delivery. A new session gets a new provider.
export function PurchaseProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ phase: 'loading', price: '', notice: '' });
  const [attempt, setAttempt] = useState(0);
  const actions = useRef<Actions | null>(null);

  useEffect(() => {
    if (!store) return;
    const platform = store;
    let live = true;
    let native: NativeStore | undefined;
    let listeners: { remove: () => void }[] = [];
    let opening = false;
    let checking = false;
    const verifying = new Map<string, Promise<void>>();
    const unfinished = new Map<string, Purchase>();

    const update = (patch: Partial<State>) => {
      if (live) setState((s) => ({ ...s, ...patch }));
    };

    function receive(purchase: Purchase): Promise<void> {
      if (!live || purchase.productId !== productId) return Promise.resolve();
      opening = false;
      if (purchase.purchaseState !== 'purchased') {
        update({ phase: 'pending', notice: 'Магазин ещё не подтвердил оплату. Не оплачивайте повторно.' });
        return Promise.resolve();
      }
      const proof = platform === 'apple' ? purchase.transactionId : purchase.purchaseToken;
      if (!proof) {
        update({ phase: 'retry', notice: 'Не удалось получить чек. Повторите проверку покупки.' });
        return Promise.resolve();
      }
      const running = verifying.get(proof);
      if (running) return running;
      unfinished.set(proof, purchase);
      const task = (async () => {
        update({ phase: 'verifying', notice: 'Проверяем покупку…' });
        try {
          // The backend resolves the video from the verified account token.
          // The currently open screen is never used to decide who gets time.
          const delivered = await api.verifyPurchase(platform, proof);
          if (!live) return;
          update({ delivered });
          await native!.finishTransaction({ purchase, isConsumable: true });
          unfinished.delete(proof);
          if (!unfinished.size) update({ phase: 'ready', notice: '' });
        } catch (error) {
          update({ phase: 'retry', notice: describeError(error) + ' Повторите проверку без новой оплаты.' });
        } finally {
          verifying.delete(proof);
        }
      })();
      verifying.set(proof, task);
      return task;
    }

    async function recover() {
      if (!native || !live || checking || opening || verifying.size) return;
      checking = true;
      try {
        const purchases = platform === 'apple'
          ? await native.getPendingTransactionsIOS()
          : await native.getAvailablePurchases();
        if (!live || opening) return;
        const relevant = purchases.filter((p) => p.productId === productId);
        if (!relevant.length && !unfinished.size) {
          setState((s) => s.phase === 'pending' || s.phase === 'retry' ? { ...s, phase: 'ready', notice: '' } : s);
        }
        await Promise.all([...relevant, ...unfinished.values()].map(receive));
      } catch {
        update({ phase: 'retry', notice: 'Не удалось проверить незавершённые покупки.' });
      } finally {
        checking = false;
      }
    }

    function onError(e: { code?: string }) {
      if (!live || verifying.size || unfinished.size) return;
      opening = false;
      if (e.code === 'already-owned') { void recover(); return; }
      if (e.code === 'pending' || e.code === 'deferred-payment' || e.code === 'purchase-in-progress') {
        update({ phase: 'pending', notice: 'Покупка ожидает подтверждения в магазине.' });
        return;
      }
      update({ phase: 'ready', notice: e.code === 'user-cancelled'
        ? 'Оплата отменена.' : 'Магазин не завершил покупку. Проверьте соединение.' });
    }

    async function buy(videoId: number) {
      if (!native || !live || opening || verifying.size || unfinished.size || checking) return;
      opening = true;
      update({ phase: 'opening', notice: '' });
      try {
        const order = await api.checkout(videoId, platform);
        if (!live) return;
        if (order.productId !== productId) throw new Error('SKU mismatch');
        // Purchase events, including delayed approvals, arrive on the listener.
        await native.requestPurchase({
          type: 'in-app',
          request: {
            apple: { sku: productId, appAccountToken: order.accountToken, andDangerouslyFinishTransactionAutomatically: false },
            google: { skus: [productId], obfuscatedAccountId: order.accountToken },
          },
        }).catch((e: unknown) => onError((e ?? {}) as { code?: string }));
      } catch (error) {
        opening = false;
        update({ phase: 'ready', notice: describeError(error) });
      }
    }

    async function connect() {
      update({ phase: 'loading', notice: '', price: '' });
      try {
        // No native module import in Expo Go or web.
        const iap = await import('expo-iap');
        if (!live) return;
        native = iap;
        listeners = [
          iap.purchaseUpdatedListener((purchase) => { void receive(purchase); }),
          iap.purchaseErrorListener(onError),
        ];
        if (!await iap.initConnection()) throw new Error('Store unavailable');
        if (!live) return;
        actions.current = { buy, retry: () => { void recover(); } };
        listeners.push(AppState.addEventListener('change', (s) => { if (s === 'active') void recover(); }));
        await recover();
        const products = await iap.fetchProducts({ skus: [productId], type: 'in-app' });
        const product = products?.find((p) => p.id === productId);
        if (!product?.displayPrice) throw new Error('Product unavailable');
        if (live) setState((s) => ({ ...s, price: product.displayPrice, phase: s.phase === 'loading' ? 'ready' : s.phase }));
      } catch {
        update({ phase: 'offline', notice: 'Магазин или тариф сейчас недоступен.' });
      }
    }
    void connect();
    return () => {
      live = false;
      actions.current = null;
      for (const listener of listeners) listener.remove();
      void native?.endConnection().catch(() => {});
    };
  }, [attempt]);

  return (
    <Context.Provider value={{
      ...state,
      buy: async (id) => { await actions.current?.buy(id); },
      retry: () => {
        if (state.phase === 'offline') setAttempt((n) => n + 1);
        else actions.current?.retry();
      },
    }}>
      {children}
    </Context.Provider>
  );
}
