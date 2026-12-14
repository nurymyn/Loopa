import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { FeatureButton, FeatureScreen, featureStyles as ui } from '../../components/FeatureScreen';
import { api, describeError } from '../../lib/api';
import { usePurchases } from '../../lib/purchases';
import type { PromotionStatus, Video } from '../../lib/types';
import { colors, font, radius, space } from '../../theme';

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

export default function PromoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const videoId = Number(id);
  const shop = usePurchases();
  const [result, setResult] = useState<{ video: Video; info: PromotionStatus } | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh((n) => n + 1);

  useEffect(() => {
    let live = true;
    setError('');
    Promise.all([api.video(videoId), api.promotion(videoId)]).then(([video, info]) => {
      if (live) setResult({ video, info });
    }).catch((e) => { if (live) setError(describeError(e)); });
    return () => { live = false; };
  }, [videoId, refresh, shop.delivered]);

  const current = result?.video.id === videoId ? result : null;
  const info = current?.info;
  const latest = info?.latest;
  const storeName = shop.store === 'apple' ? 'App Store' : 'Google Play';
  const enabled = !!(shop.store && info?.stores.includes(shop.store) && info.productId === shop.productId);
  const loading = ['opening', 'verifying', 'loading'].includes(shop.phase);
  const canRetry = ['pending', 'retry', 'offline'].includes(shop.phase);

  return (
    <FeatureScreen title="Продвижение">
      {error ? (
        <View style={ui.group}>
          <Text accessibilityRole="alert" style={ui.error}>{error}</Text>
          <FeatureButton label="Обновить" icon="refresh-outline" onPress={reload} />
        </View>
      ) : null}
      {!current && !error ? <ActivityIndicator color={colors.accent} /> : null}
      {current && info ? (
        <>
          <View style={styles.preview}>
            {current.video.thumbnailUrl ? (
              <Image source={current.video.thumbnailUrl} style={styles.cover} contentFit="cover" />
            ) : (
              <View style={[styles.cover, styles.placeholder]}><Ionicons name="play" size={20} color={colors.accent} /></View>
            )}
            <View style={styles.caption}>
              <Text style={ui.note}>@{current.video.author.handle}</Text>
              <Text style={ui.body} numberOfLines={2}>{current.video.caption || 'Видео без подписи'}</Text>
            </View>
          </View>
          {latest ? (
            <View style={ui.group}>
              <Text style={styles.label} accessibilityLiveRegion="polite">
                {latest.revoked ? 'Покупка возвращена' : latest.active ? 'Продвижение активно' : 'Продвижение завершено'}
              </Text>
              <Text style={styles.metric}>{latest.reach.toLocaleString('ru-RU')}</Text>
              <Text style={ui.body}>Уникальных зрителей по рекламе</Text>
              <Text style={ui.note}>Учитываем просмотр от секунды, один раз на аккаунт.</Text>
              <Text style={ui.note}>{when(latest.startsAt)} — {when(latest.endsAt)} · {latest.store === 'apple' ? 'App Store' : 'Google Play'}</Text>
              <FeatureButton label="Обновить статистику" icon="refresh-outline" onPress={reload} />
            </View>
          ) : null}
          {!latest?.active ? (
            <View style={ui.group}>
              <View style={ui.row}>
                <Ionicons name="rocket-outline" color={colors.accent} size={22} />
                <Text style={ui.title}>24 часа в «Для вас»</Text>
              </View>
              <Text style={ui.body}>Ролик получит приоритет в рекомендациях других пользователей с отметкой «Реклама».</Text>
              <Text style={ui.note}>Разовая покупка без автопродления. Число просмотров зависит от активности аудитории и не гарантируется.</Text>
              {!info.personal ? <Text style={ui.note}>Для покупки войдите в личный аккаунт и выберите свой ролик.</Text>
                : !shop.store ? <Text style={ui.note}>Для оплаты откройте установленную сборку Loopa на iPhone или Android. В Expo Go и браузере покупки недоступны.</Text>
                : !enabled ? <Text style={ui.note}>Продажи через {storeName} пока не подключены.</Text>
                : (
                  <>
                    {info.environment === 'sandbox' ? <Text style={styles.label}>Тестовая среда магазина</Text> : null}
                    {loading ? <ActivityIndicator color={colors.accent} /> : null}
                    {shop.phase === 'ready' && shop.price && !error ? (
                      <>
                        <Text style={styles.price}>{shop.price}</Text>
                        <FeatureButton primary label={'Оплатить через ' + storeName + ' · ' + shop.price}
                          icon="lock-closed-outline" onPress={() => { void shop.buy(videoId); }} />
                      </>
                    ) : null}
                  </>
                )}
            </View>
          ) : null}
          {enabled && (shop.notice || canRetry) ? (
            <View style={ui.group}>
              {shop.notice ? <Text style={ui.body} accessibilityLiveRegion="polite">{shop.notice}</Text> : null}
              {canRetry ? <FeatureButton label={shop.phase === 'offline' ? 'Подключиться снова' : 'Проверить покупку'}
                onPress={shop.retry} icon="refresh-outline" /> : null}
            </View>
          ) : null}
        </>
      ) : null}
    </FeatureScreen>
  );
}

const styles = StyleSheet.create({
  preview: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  cover: { width: 52, height: 72, borderRadius: radius.md },
  placeholder: { backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
  caption: { flex: 1, gap: space.xs },
  label: { fontSize: font.md, color: colors.accent, fontWeight: '700' },
  metric: { fontSize: font.xxl * 1.5, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  price: { fontSize: font.xxl, fontWeight: '800', color: colors.text },
});
