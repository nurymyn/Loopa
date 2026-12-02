
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { FeatureButton, FeatureScreen, Field } from '../components/FeatureScreen';
import { FeatureList, VideoCard } from '../components/FeatureList';
import { api } from '../lib/api';
import { usePaged } from '../lib/usePaged';

export default function HistoryScreen() {
  const router = useRouter();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const list = usePaged(useCallback((cursor: string | null) => api.history(cursor, search), [search]));
  const reload = list.reload;
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));
  const submit = () => {
    const next = input.trim();
    if (next === search) void reload();
    else setSearch(next);
  };
  return (
    <FeatureScreen title="История просмотров">
      <Field label="Найти просмотренное видео" value={input} onChangeText={setInput}
        maxLength={100} onSubmitEditing={submit} returnKeyType="search" placeholder="Подпись или @ник" />
      <FeatureButton label="Найти" icon="search-outline" onPress={submit} />
      <FeatureList list={list} title="Загрузка истории" empty="Здесь появятся просмотренные видео."
        renderItem={(video) => <VideoCard key={video.id} video={video}
          note={video.lastViewedAt ? new Date(video.lastViewedAt).toLocaleString('ru-RU') : undefined}
          onPress={() => router.push({ pathname: '/video/[id]', params: { id: String(video.id) } })} />} />
    </FeatureScreen>
  );
}
