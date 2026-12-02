
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { Video } from '../lib/types';
import { colors, radius, space } from '../theme';
import { FeatureButton, featureStyles } from './FeatureScreen';

export function FeatureList<T>({ list, title, empty, renderItem }: {
  list: { items: T[] | null; error: string | null; hasMore: boolean; loadingMore: boolean; loadMore: () => void; reload: () => void };
  title: string;
  empty: string;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <>
      {list.error ? <Text style={featureStyles.error}>{list.error}</Text> : null}
      {list.error ? <FeatureButton label="Повторить" onPress={list.reload} /> : null}
      {!list.items && !list.error ? <ActivityIndicator color={colors.accent} accessibilityLabel={title} /> : null}
      {list.items?.length === 0 ? <Text style={featureStyles.note}>{empty}</Text> : null}
      {list.items?.map(renderItem)}
      {list.hasMore ? <FeatureButton label={list.loadingMore ? 'Загрузка…' : 'Ещё'} onPress={list.loadMore} disabled={list.loadingMore} /> : null}
    </>
  );
}

export function VideoCard({ video, note, onPress }: { video: Video; note?: string; onPress: () => void }) {
  return (
    <Pressable style={styles.card} onPress={onPress} accessibilityRole="button">
      <View style={styles.cover}>
        {video.thumbnailUrl ? <Image source={video.thumbnailUrl} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy={video.isDraft || video.visibility === 'close_friends' ? 'none' : 'disk'} /> : null}
      </View>
      <View style={styles.text}>
        <Text style={featureStyles.body} numberOfLines={2}>{video.caption || '@' + video.author.handle}</Text>
        <Text style={featureStyles.note}>@{video.author.handle}</Text>
        {note ? <Text style={featureStyles.note}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.md, flexDirection: 'row', minHeight: 78, alignItems: 'center',
    padding: space.sm, gap: space.md },
  cover: { width: 49, height: 66, backgroundColor: colors.surfaceRaised, borderRadius: radius.sm, overflow: 'hidden' },
  text: { flex: 1, padding: space.xs },
});
