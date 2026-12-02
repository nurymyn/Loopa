
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback } from 'react';
import { FeatureButton, FeatureScreen } from '../components/FeatureScreen';
import { FeatureList, VideoCard } from '../components/FeatureList';
import { api } from '../lib/api';
import { usePaged } from '../lib/usePaged';
import { timeAgo } from '../lib/format';

export default function StoriesScreen() {
  const router = useRouter();
  const list = usePaged(api.stories);
  const reload = list.reload;
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));
  return (
    <FeatureScreen title="Истории">
      <FeatureButton label="Добавить историю" icon="add-circle-outline" primary
        onPress={() => router.push({ pathname: '/publish', params: { kind: 'story' } })} />
      <FeatureList list={list} title="Загрузка историй" empty="Активных историй пока нет."
        renderItem={(video) => <VideoCard key={video.id} video={video} note={timeAgo(video.createdAt)}
          onPress={() => router.push({ pathname: '/video/[id]', params: { id: String(video.id) } })} />} />
    </FeatureScreen>
  );
}
