
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { FeatureButton, FeatureScreen, Field, featureStyles } from '../../components/FeatureScreen';
import { FeatureList, VideoCard } from '../../components/FeatureList';
import { api, describeError } from '../../lib/api';
import type { Analytics, Page } from '../../lib/types';
import { usePaged } from '../../lib/usePaged';
import { colors, radius, space } from '../../theme';

export default function StudioSection() {
  const { section } = useLocalSearchParams<{ section: string }>();
  if (section === 'analytics') return <AnalyticsScreen />;
  if (section === 'drafts') return <DraftsScreen />;
  if (section === 'collaborations') return <CollaborationsScreen />;
  if (section === 'close-friends') return <CloseFriendsScreen />;
  if (section === 'pairs') return <PairsScreen />;
  return <FeatureScreen title="Студия"><Text style={featureStyles.error}>Раздел не найден</Text></FeatureScreen>;
}

function useStudioList<T>(fetch: (cursor: string | null) => Promise<Page<T>>) {
  const list = usePaged(fetch);
  const reload = list.reload;
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));
  return list;
}

function useStudioAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await task(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  };
  return { busy, error, run };
}

function AnalyticsScreen() {
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState('');
  const [day, setDay] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError('');
    try { setData(await api.analytics()); }
    catch (err) { setError(describeError(err)); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const selected = data?.days.find((d) => d.day === day) ?? data?.days.at(-1);
  const max = Math.max(1, ...(data?.days.map((d) => d.views) ?? []));
  return (
    <FeatureScreen title="Статистика автора">
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
      {error ? <FeatureButton label="Повторить" onPress={load} /> : null}
      {!error && !data ? <ActivityIndicator color={colors.accent} /> : null}
      {data ? (
        <>
          <View style={featureStyles.group}>
            <Text style={featureStyles.note}>За последние 30 дней · UTC</Text>
            <Text style={featureStyles.body}>{data.views.toLocaleString('ru-RU')} просмотров</Text>
            <Text style={featureStyles.body}>Среднее время {(data.averageWatchMs / 1000).toFixed(1)} с</Text>
            <Text style={featureStyles.body}>Досмотрели {(data.completionRate * 100).toFixed(1)}%</Text>
          </View>
          <View style={featureStyles.group}>
            <Text style={featureStyles.title}>Просмотры по дням</Text>
            <View style={styles.chart}>
              {data.days.map((d) => (
                <Pressable key={d.day} accessibilityRole="button" accessibilityLabel={d.day + ' · ' + d.views + ' просмотров'}
                  onPress={() => setDay(d.day)} style={styles.barButton}>
                  <View style={[styles.bar, { height: 3 + 101 * d.views / max, backgroundColor: d.day === selected?.day ? colors.accent : colors.textFaint }]} />
                </Pressable>
              ))}
            </View>
            <Text style={featureStyles.note}>{selected?.day} · {selected?.views} просмотров</Text>
          </View>
        </>
      ) : null}
    </FeatureScreen>
  );
}

function DraftsScreen() {
  const router = useRouter();
  const list = useStudioList(api.drafts);
  const action = useStudioAction();
  const remove = (id: number) => {
    const confirm = () => action.run(async () => { await api.deleteDraft(id); await list.reload(); });
    if (Platform.OS === 'web') {
      if (window.confirm('Удалить черновик или запланированную публикацию?')) void confirm();
    } else {
      Alert.alert('Удалить публикацию?', 'Её видео и настройки будут удалены.', [
        { text: 'Отмена', style: 'cancel' }, { text: 'Удалить', style: 'destructive', onPress: confirm },
      ]);
    }
  };
  return (
    <FeatureScreen title="Черновики и расписание">
      <FeatureButton label="Новая публикация" icon="add" onPress={() => router.push('/publish')} />
      {action.error ? <Text style={featureStyles.error}>{action.error}</Text> : null}
      <FeatureList list={list} title="Загрузка черновиков" empty="Черновиков и запланированных публикаций нет."
        renderItem={(video) => (
          <View key={video.id} style={featureStyles.group}>
            <VideoCard video={video} note={video.isDraft ? 'Черновик' : 'Выход ' + new Date(video.createdAt).toLocaleString('ru-RU')}
              onPress={() => router.push({ pathname: '/publish', params: { draftId: String(video.id) } })} />
            <FeatureButton label="Удалить" icon="trash-outline" onPress={() => remove(video.id)} disabled={action.busy} />
          </View>
        )} />
    </FeatureScreen>
  );
}

function CollaborationsScreen() {
  const router = useRouter();
  const list = useStudioList(api.collaborations);
  const action = useStudioAction();
  const answer = (id: number, accept: boolean) => action.run(async () => { await api.collaborator(id, accept); await list.reload(); });
  return (
    <FeatureScreen title="Соавторство">
      {action.error ? <Text style={featureStyles.error}>{action.error}</Text> : null}
      <FeatureList list={list} title="Загрузка приглашений" empty="Новых приглашений нет."
        renderItem={(video) => (
          <View key={video.id} style={featureStyles.group}>
            <VideoCard video={video} onPress={() => router.push({ pathname: '/video/[id]', params: { id: String(video.id) } })} />
            <View style={featureStyles.row}>
              <FeatureButton label="Принять" primary disabled={action.busy} onPress={() => answer(video.id, true)} />
              <FeatureButton label="Отклонить" disabled={action.busy} onPress={() => answer(video.id, false)} />
            </View>
          </View>
        )} />
    </FeatureScreen>
  );
}

function CloseFriendsScreen() {
  const list = useStudioList(api.closeFriends);
  const action = useStudioAction();
  const [handle, setHandle] = useState('');
  const add = () => action.run(async () => {
    await api.closeFriend(handle, true);
    setHandle('');
    await list.reload();
  });
  return (
    <FeatureScreen title="Близкие друзья">
      <Field label="Кого добавить" value={handle} onChangeText={setHandle} autoCapitalize="none" maxLength={31} placeholder="@ник" />
      <FeatureButton label="Добавить в круг" icon="person-add-outline" primary onPress={add} disabled={action.busy || !handle.trim()} />
      {action.error ? <Text style={featureStyles.error}>{action.error}</Text> : null}
      <FeatureList list={list} title="Загрузка списка" empty="Ваш круг пока пуст."
        renderItem={(person) => (
          <View key={person.id} style={[featureStyles.group, styles.person]}>
            <Text style={[featureStyles.body, { flex: 1 }]}>{person.displayName} · @{person.handle}</Text>
            <FeatureButton label="Убрать" onPress={() => action.run(async () => { await api.closeFriend(person.handle, false); await list.reload(); })}
              disabled={action.busy} />
          </View>
        )} />
    </FeatureScreen>
  );
}

function PairsScreen() {
  const router = useRouter();
  const list = useStudioList(api.revealPairs);
  const action = useStudioAction();
  const [handle, setHandle] = useState('');
  const [topic, setTopic] = useState('');
  const create = () => action.run(async () => {
    await api.createReveal(handle, topic);
    setHandle('');
    setTopic('');
    await list.reload();
  });
  return (
    <FeatureScreen title="Парные публикации">
      <View style={featureStyles.group}>
        <Field label="Тема" value={topic} onChangeText={setTopic} maxLength={120} />
        <Field label="Другой автор" value={handle} onChangeText={setHandle} autoCapitalize="none" placeholder="@ник" maxLength={31} />
        <FeatureButton label="Пригласить" icon="person-add-outline" primary onPress={create} disabled={action.busy || !handle.trim() || !topic.trim()} />
      </View>
      {action.error ? <Text style={featureStyles.error}>{action.error}</Text> : null}
      <FeatureList list={list} title="Загрузка пар" empty="Парных публикаций пока нет."
        renderItem={(pair) => (
          <View key={pair.id} style={featureStyles.group}>
            <Text style={featureStyles.title}>{pair.topic}</Text>
            <Text style={featureStyles.note}>@{pair.otherHandle} · {pair.partnerSubmitted ? 'ролик отправлен' : 'готовит ответ'}</Text>
            {pair.revealedVideoId ? <FeatureButton label="Смотреть оба ответа" icon="play-outline"
              onPress={() => router.push({ pathname: '/video/[id]', params: { id: String(pair.revealedVideoId) } })} /> :
              !pair.submitted ? <FeatureButton label="Добавить свой ответ" onPress={() => router.push({
                pathname: '/publish', params: { revealPairId: String(pair.id) },
              })} /> : pair.confirmed ? <Text style={featureStyles.note}>Вы подтвердили раскрытие.</Text> :
                <FeatureButton label="Подтвердить раскрытие" primary disabled={action.busy} onPress={() => action.run(async () => {
                  await api.confirmReveal(pair.id);
                  await list.reload();
                })} />}
          </View>
        )} />
    </FeatureScreen>
  );
}

const styles = StyleSheet.create({
  chart: { flexDirection: 'row', alignItems: 'flex-end', minHeight: 108, gap: 2 },
  barButton: { flex: 1, minWidth: 2, alignSelf: 'flex-end' },
  bar: { width: '100%', borderRadius: radius.sm },
  person: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
