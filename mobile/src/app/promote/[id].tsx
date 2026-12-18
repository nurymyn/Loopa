import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Field, FeatureButton, FeatureScreen, featureStyles as ui } from '../../components/FeatureScreen';
import { api, describeError } from '../../lib/api';
import { cardProgress, cardText, isComplete, type FieldName, type Progress } from '../../lib/trialCard';
import type { PromotionStatus, Video } from '../../lib/types';
import { colors, font, radius, space } from '../../theme';

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

function TrialForm({ videoId, onSuccess }: { videoId: number; onSuccess: (info: PromotionStatus) => void }) {
  const [counts, setCounts] = useState<Progress>({ number: 0, expiry: 0, code: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function field(name: FieldName, label: string) {
    return (
      <Field label={label} value={cardText(name, counts[name])} editable={!busy}
        keyboardType="number-pad" autoComplete="off" importantForAutofill="no" textContentType="none"
        secureTextEntry={name === 'code'} onChangeText={(value) => {
          const length = cardProgress(name, value);
          setError(length === null ? 'Используйте только данные учебной карты выше.' : '');
          setCounts((prev) => ({ ...prev, [name]: length ?? 0 }));
        }} />
    );
  }

  async function confirm() {
    if (busy || !isComplete(counts)) return;
    setBusy(true);
    setError('');
    try {
      onSuccess(await api.startTrial(videoId));
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  }

  return (
    <>
      <View style={ui.group}>
        <Text style={styles.label}>Пробное продвижение</Text>
        <Text style={ui.title}>24 часа в «Для вас»</Text>
        <Text style={ui.body}>Ролик сможет попасть в рекомендации с пометкой о продвижении. Число просмотров не гарантируется.</Text>
        <Text style={ui.note}>Один раз на аккаунт. Без списаний и автопродления.</Text>
      </View>
      <View style={ui.group}>
        <View style={ui.row}>
          <Ionicons name="card-outline" size={22} color={colors.accent} />
          <Text style={styles.label}>Учебная карта Loopa</Text>
        </View>
        <Text style={ui.body}>Введите данные из примера. Не вводите настоящую карту.</Text>
        <View style={styles.sample}>
          <Text selectable style={ui.title}>{cardText('number')}</Text>
          <Text style={ui.body}>Срок  {cardText('expiry')}     CVC  {cardText('code')}</Text>
        </View>
        {field('number', 'Номер учебной карты')}
        <View style={ui.row}>
          <View style={styles.caption}>{field('expiry', 'ММ/ГГ')}</View>
          <View style={styles.caption}>{field('code', 'CVC')}</View>
        </View>
        {error ? <Text accessibilityRole="alert" style={ui.error}>{error}</Text> : null}
        <Text style={ui.note}>Данные проверяются на устройстве. Банковской операции не будет.</Text>
        <FeatureButton primary label={busy ? 'Активация…' : 'Подтвердить за 0 ₸'}
          disabled={busy || !isComplete(counts)} onPress={confirm} />
      </View>
    </>
  );
}

export default function PromoteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const videoId = Number(id);
  const [result, setResult] = useState<{ video: Video; info: PromotionStatus } | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh((n) => n + 1);

  useEffect(() => {
    let live = true;
    setResult(null);
    setError('');
    Promise.all([api.video(videoId), api.promotion(videoId)]).then(([video, info]) => {
      if (live) setResult({ video, info });
    }).catch((e) => { if (live) setError(describeError(e)); });
    return () => { live = false; };
  }, [videoId, refresh]);

  const current = result?.video.id === videoId ? result : null;
  const info = current?.info;
  const latest = info?.latest;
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
                {latest.active ? 'Пробное продвижение активно' : 'Пробное продвижение завершено'}
              </Text>
              <Text style={styles.metric}>{latest.reach.toLocaleString('ru-RU')}</Text>
              <Text style={ui.body}>Уникальных зрителей по продвижению</Text>
              <Text style={ui.note}>{when(latest.startsAt)} — {when(latest.endsAt)}</Text>
              <Text style={styles.price}>Итого {latest.amountKzt} ₸</Text>
              <Text style={ui.note}>Без списаний и автопродления. Номер активации</Text>
              <Text selectable style={ui.note}>{latest.reference}</Text>
              <FeatureButton label="Обновить" icon="refresh-outline" onPress={reload} />
            </View>
          ) : info.trialUsed ? (
            <View style={ui.group}>
              <Text style={ui.title}>Пробный период уже использован</Text>
              <Text style={ui.body}>Вы активировали продвижение для другого ролика.</Text>
            </View>
          ) : (
            <TrialForm key={videoId} videoId={videoId} onSuccess={(updated) => setResult({ video: current.video, info: updated })} />
          )}
        </>
      ) : null}
    </FeatureScreen>
  );
}

const styles = StyleSheet.create({
  sample: { backgroundColor: colors.surfaceRaised, borderRadius: radius.md, padding: space.md, gap: space.sm },
  preview: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm },
  cover: { width: 52, height: 72, borderRadius: radius.md },
  placeholder: { backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
  caption: { flex: 1, gap: space.xs },
  label: { fontSize: font.md, color: colors.accent, fontWeight: '700' },
  metric: { fontSize: font.xxl * 1.5, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'] },
  price: { fontSize: font.xxl, fontWeight: '800', color: colors.text },
});
