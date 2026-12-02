
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { FeatureButton, FeatureScreen, featureStyles } from '../../components/FeatureScreen';
import { api, describeError } from '../../lib/api';
import type { LoopMap } from '../../lib/types';
import { colors, space } from '../../theme';

export default function LoopMapScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [data, setData] = useState<LoopMap | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api.loop(Number(id)).then((map) => { if (live) setData(map); }).catch((err) => { if (live) setError(describeError(err)); });
    return () => { live = false; };
  }, [id]);
  return (
    <FeatureScreen title="Карта лупа">
      {!data && !error ? <ActivityIndicator color={colors.accent} /> : null}
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
      {data?.items.map((item) => {
        const parent = data.items.find((entry) => entry.id === item.parentId);
        return (
          <View key={item.id} style={[featureStyles.group, { marginLeft: Math.min(item.depth, 4) * space.md }]}>
            <Text style={featureStyles.title}>{item.label ?? 'Начало'}</Text>
            <Text style={featureStyles.note}>@{item.handle}{parent ? ' · после «' + (parent.label ?? 'Начало') + '»' : ''}</Text>
            {item.caption ? <Text style={featureStyles.body} numberOfLines={2}>{item.caption}</Text> : null}
            <FeatureButton label="Смотреть" icon="play-outline"
              onPress={() => router.push({ pathname: '/video/[id]', params: { id: String(item.id) } })} />
          </View>
        );
      })}
    </FeatureScreen>
  );
}
