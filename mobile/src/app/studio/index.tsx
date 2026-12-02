
import { useRouter } from 'expo-router';
import { FeatureButton, FeatureScreen } from '../../components/FeatureScreen';

export default function StudioScreen() {
  const router = useRouter();
  return (
    <FeatureScreen title="Студия автора">
      <FeatureButton label="Статистика" icon="stats-chart-outline" onPress={() => router.push('/studio/analytics')} />
      <FeatureButton label="Черновики и расписание" icon="calendar-outline" onPress={() => router.push('/studio/drafts')} />
      <FeatureButton label="Приглашения в соавторство" icon="people-outline" onPress={() => router.push('/studio/collaborations')} />
      <FeatureButton label="Близкие друзья" icon="heart-outline" onPress={() => router.push('/studio/close-friends')} />
      <FeatureButton label="Парные публикации" icon="albums-outline" onPress={() => router.push('/studio/pairs')} />
    </FeatureScreen>
  );
}
