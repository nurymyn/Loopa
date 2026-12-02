
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, describeError } from '../lib/api';
import type { LoopMap, Poll, Video } from '../lib/types';
import { colors, font, radius, space } from '../theme';
import { FeatureButton, featureStyles } from './FeatureScreen';

export function LoopChoices({ video, open, close }: { video: Video; open: boolean; close: () => void }) {
  const [map, setMap] = useState<LoopMap | null>(null);
  const [error, setError] = useState('');
  const router = useRouter();
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError('');
    setMap(null);
    api.loop(video.id).then((data) => { if (live) setMap(data); }).catch((err) => { if (live) setError(describeError(err)); });
    return () => { live = false; };
  }, [open, video.id]);
  return (
    <ExtrasSheet title="Как продолжится луп?" open={open} close={close}>
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
      {!error && !map ? <ActivityIndicator color={colors.accent} /> : null}
      {map?.items.filter((item) => item.parentId === video.id).map((item) => (
        <FeatureButton key={item.id} label={item.label + ' · @' + item.handle} icon="git-branch-outline" onPress={() => {
          close();
          router.push({ pathname: '/video/[id]', params: { id: String(item.id) } });
        }} />
      ))}
      {map ? <FeatureButton label="Карта истории" icon="map-outline" onPress={() => {
        close();
        router.push({ pathname: '/loops/[id]', params: { id: String(video.id) } });
      }} /> : null}
    </ExtrasSheet>
  );
}

export function VideoPoll({ video, open, close, update }: { video: Video; open: boolean; close: () => void; update: (p: Poll) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const poll = video.poll;
  if (!poll) return null;
  const vote = async (slot: number) => {
    setBusy(true);
    setError('');
    try { update((await api.vote(video.id, slot)).poll); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  };
  const total = poll.options.reduce((sum, option) => sum + option.votes, 0);
  return (
    <ExtrasSheet title={poll.question} open={open} close={close}>
      {poll.options.map((option) => (
        <FeatureButton key={option.slot} disabled={busy} primary={poll.votedSlot === option.slot}
          label={option.label + ' · ' + (total ? Math.round(100 * option.votes / total) : 0) + '%'} onPress={() => vote(option.slot)} />
      ))}
      <Text style={featureStyles.note}>Голосов: {total}</Text>
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
    </ExtrasSheet>
  );
}

function ExtrasSheet({ title, open, close, children }: { title: string; open: boolean; close: () => void; children: React.ReactNode }) {
  const { bottom } = useSafeAreaInsets();
  return (
    <Modal visible={open} animationType="slide" transparent onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="Закрыть" />
      <View style={[styles.sheet, { paddingBottom: space.lg + bottom }]}>
        <Text style={[featureStyles.title, { textAlign: 'center', fontSize: font.lg }]}>{title}</Text>
        {children}
        <FeatureButton label="Закрыть" onPress={close} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { padding: space.lg, gap: space.sm, backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
});
