
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, Text, View } from 'react-native';
import { FeatureButton, FeatureScreen, Field, featureStyles } from '../components/FeatureScreen';
import { api, describeError, getMaxUploadMb, type UploadFile } from '../lib/api';
import { checkVideoSize, MAX_VIDEO_SECONDS, pickPostPhoto, pickVideoFromLibrary, tooLargeMessage, videoFile } from '../lib/pickVideo';
import { useSession } from '../lib/session';
import type { PublishOptions, Video } from '../lib/types';
import { colors, radius, space } from '../theme';

type Params = { uri?: string; kind?: string; draftId?: string; duetSourceId?: string; replyCommentId?: string; loopParentId?: string; revealPairId?: string };

function id(raw?: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function defaults(params: Params): PublishOptions {
  return {
    visibility: 'public', kind: params.kind === 'story' ? 'story' : 'video',
    allowDuets: false, allowBranches: false, scheduledAt: null, people: [], coauthor: '', poll: null,
    duetSourceId: id(params.duetSourceId), replyCommentId: id(params.replyCommentId),
    loopParentId: id(params.loopParentId), revealPairId: id(params.revealPairId), loopLabel: '',
  };
}

function localTime(value: string | null): string {
  if (!value) return '';
  if (!value.includes('T')) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function schedule(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(text);
  if (!match) throw new Error('Введите дату в формате ГГГГ-ММ-ДД ЧЧ:ММ');
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  if (localTime(date.toISOString()) !== text || date.getTime() <= Date.now()) throw new Error('Выберите будущее время публикации');
  return date.toISOString();
}

export default function PublishScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<Params>();
  const draftId = id(params.draftId);
  const { announcePublished } = useSession();
  const [picked, setPicked] = useState<UploadFile | null>(params.uri ? videoFile(params.uri) : null);
  const [original, setOriginal] = useState<Video | null>(null);
  const [caption, setCaption] = useState('');
  const [options, setOptions] = useState(() => defaults(params));
  const [people, setPeople] = useState('');
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [loading, setLoading] = useState(draftId !== null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!draftId) return;
    let alive = true;
    setLoading(true);
    setError('');
    api.draft(draftId).then(({ video, options: saved }) => {
      if (!alive) return;
      setOriginal(video);
      setCaption(video.caption);
      setOptions(saved);
      setWhen(localTime(saved.scheduledAt));
      setPeople(saved.people.join(', '));
    }).catch((err) => { if (alive) setError(describeError(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [draftId, attempt]);

  const patch = (value: Partial<PublishOptions>) => setOptions((prev) => ({ ...prev, ...value }));
  const uri = picked?.uri ?? original?.videoUrl;
  const photo = picked ? picked.type.startsWith('image/') : original?.mediaType === 'photo';
  const linked = options.duetSourceId || options.replyCommentId || options.loopParentId || options.revealPairId;
  const editable = !loading && (!draftId || original !== null);

  const fromLibrary = async (picture = false) => {
    try {
      if (picture) {
        const file = await pickPostPhoto();
        if (file) setPicked(file);
      } else {
        const next = await pickVideoFromLibrary();
        if (next) setPicked(videoFile(next));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : describeError(err));
    }
  };

  const submit = async (saveAsDraft: boolean) => {
    if (!uri || busy) return;
    setError('');
    let scheduledAt: string | null;
    try {
      scheduledAt = saveAsDraft ? when.trim() || null : schedule(when);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Проверьте дату');
      return;
    }
    setBusy(true);
    setProgress(0);
    try {
      const next = { ...options, people: people.split(/[\s,]+/).filter(Boolean), scheduledAt };
      if (picked) {
        const maxMb = await getMaxUploadMb();
        if (!checkVideoSize(picked.uri, maxMb)) {
          setError(tooLargeMessage(maxMb));
          return;
        }
      }
      const video = picked
        ? await api.publish(picked, { caption, options: next, saveAsDraft, draftId: draftId ?? undefined }, setProgress)
        : await api.saveDraft(draftId!, caption, next, saveAsDraft);
      if (saveAsDraft || scheduledAt) router.dismissTo('/studio/drafts');
      else if (next.revealPairId) router.dismissTo('/studio/pairs');
      else if (next.kind === 'story') router.dismissTo('/stories');
      else {
        announcePublished(video);
        router.dismissTo('/');
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <FeatureScreen title={draftId ? 'Редактирование' : 'Новая публикация'}>
      {loading ? <ActivityIndicator color={colors.accent} /> : null}
      {error ? <Text style={featureStyles.error} accessibilityRole="alert">{error}</Text> : null}
      {!editable && !loading ? <FeatureButton label="Повторить" onPress={() => setAttempt((n) => n + 1)} /> : null}
      {editable && !uri ? (
        <>
          <Text style={featureStyles.note}>Выберите видео до {MAX_VIDEO_SECONDS} секунд.</Text>
          <FeatureButton label="Видео из галереи" icon="film-outline" primary onPress={() => fromLibrary()} />
          {!linked ? <FeatureButton label="Фото из галереи" icon="images-outline" onPress={() => fromLibrary(true)} /> : null}
          <FeatureButton label="Снять на камеру" icon="videocam-outline" onPress={() => router.replace({ pathname: '/record', params })} />
        </>
      ) : null}
      {editable && uri ? (
        <>
          <View style={styles.previewRow}>
            {photo ? <Image source={uri} style={styles.preview} contentFit="cover" cachePolicy="none" /> : <Preview key={uri} uri={uri} />}
            <View style={{ flex: 1 }}>
              <Field label="Подпись" value={caption} onChangeText={setCaption} multiline maxLength={300}
                placeholder="#хэштег или @упоминание" style={{ minHeight: 110, textAlignVertical: 'top' }} />
              <Text style={featureStyles.note}>{caption.length}/300</Text>
            </View>
          </View>
          <FeatureButton label="Выбрать другое видео" icon="images-outline" disabled={busy} onPress={() => fromLibrary()} />
          {!linked ? <FeatureButton label="Выбрать фото" icon="image-outline" disabled={busy} onPress={() => fromLibrary(true)} /> : null}

          <View style={featureStyles.group}>
            {!linked ? (
              <>
                <Choice label="История на 24 часа" on={options.kind === 'story'} change={(on) => patch({ kind: on ? 'story' : 'video', coauthor: '' })} />
                <Choice label="Только близкие друзья" on={options.visibility === 'close_friends'}
                  change={(on) => patch({ visibility: on ? 'close_friends' : 'public', coauthor: '' })} />
              </>
            ) : null}
            {options.kind === 'video' && options.visibility === 'public' && !options.revealPairId ? (
              <>
                {!photo ? <Choice label="Разрешить дуэты" on={options.allowDuets} change={(on) => patch({ allowDuets: on })} /> : null}
                {!photo ? <Choice label="Разрешить продолжения лупа" on={options.allowBranches} change={(on) => patch({ allowBranches: on })} /> : null}
                <Field label="Соавтор" value={options.coauthor} onChangeText={(coauthor) => patch({ coauthor })}
                  placeholder="@ник" autoCapitalize="none" maxLength={31} />
              </>
            ) : null}
            <Field label="Отметить людей" value={people} onChangeText={setPeople} placeholder="@ник, @ник" autoCapitalize="none" maxLength={320} />
            {options.loopParentId ? <Field label="Название развилки" value={options.loopLabel} maxLength={60}
              onChangeText={(loopLabel) => patch({ loopLabel })} placeholder="Например, «Открыть коробку»" /> : null}
          </View>

          <View style={featureStyles.group}>
            <Choice label="Добавить опрос" on={!!options.poll}
              change={(on) => patch({ poll: on ? { question: '', options: ['', ''] } : null })} />
            {options.poll ? (
              <>
                <Field label="Вопрос" value={options.poll.question} maxLength={120}
                  onChangeText={(question) => patch({ poll: { ...options.poll!, question } })} />
                {options.poll.options.map((value, index) => (
                  <Field key={index} label={'Вариант ' + (index + 1)} value={value} maxLength={60}
                    onChangeText={(label) => patch({ poll: { ...options.poll!, options: options.poll!.options.map((o, i) => i === index ? label : o) } })} />
                ))}
                {options.poll.options.length < 4 ?
                  <FeatureButton label="Ещё вариант" icon="add" onPress={() => patch({ poll: { ...options.poll!, options: [...options.poll!.options, ''] } })} /> : null}
              </>
            ) : null}
          </View>
          {!options.revealPairId ? <Field label="Отложить публикацию" value={when} onChangeText={setWhen}
            placeholder="ГГГГ-ММ-ДД ЧЧ:ММ" maxLength={16} /> : null}
          {progress !== null ? <Text style={featureStyles.note}>Сохраняем… {Math.round(progress * 100)}%</Text> : null}
          <FeatureButton label={options.revealPairId ? 'Отправить ролик в пару' : when.trim() ? 'Запланировать' : 'Опубликовать'}
            icon="cloud-upload-outline" primary disabled={busy} onPress={() => submit(false)} />
          <FeatureButton label="Сохранить черновик" icon="save-outline" disabled={busy} onPress={() => submit(true)} />
        </>
      ) : null}
    </FeatureScreen>
  );
}

function Choice({ label, on, change }: { label: string; on: boolean; change: (on: boolean) => void }) {
  return (
    <View style={styles.choice}>
      <Text style={[featureStyles.body, { flex: 1 }]}>{label}</Text>
      <Switch accessibilityLabel={label} value={on} onValueChange={change} trackColor={{ true: colors.accent }} />
    </View>
  );
}

function Preview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => { p.loop = true; p.muted = true; p.play(); });
  return <VideoView player={player} style={styles.preview} contentFit="cover" nativeControls={false} />;
}

const styles = StyleSheet.create({
  previewRow: { flexDirection: 'row', gap: space.md },
  preview: { width: 100, height: 174, borderRadius: radius.md, backgroundColor: colors.surfaceRaised },
  choice: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
