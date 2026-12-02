
import { useEventListener } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { WatchRoom } from '../lib/types';
import { colors, radius, space } from '../theme';
import { FeatureButton, featureStyles } from './FeatureScreen';

export function WatchTogether({ room, host, active, change, close, busy }: {
  room: WatchRoom;
  host: boolean;
  active: boolean;
  change: (ms: number, playing: boolean) => void;
  close: () => void;
  busy: boolean;
}) {
  const source = useRef(room.video.videoUrl).current;
  const [muted, setMuted] = useState(true);
  const [ready, setReady] = useState(false);
  const player = useVideoPlayer(source, (p) => { p.muted = true; });
  const clock = useRef({ updatedAt: room.updatedAt, target: 0 });
  const { positionMs, playing, updatedAt, serverNow } = room;
  const show = active && ready;
  const target = positionMs / 1000 + (playing ? Math.max(0, Date.parse(serverNow) - Date.parse(updatedAt)) / 1000 : 0);

  useEventListener(player, 'sourceLoad', () => setReady(true));
  useEventListener(player, 'statusChange', (status) => {
    if (status.status === 'readyToPlay') setReady(true);
  });
  useEventListener(player, 'playToEnd', () => {
    if (host && active && playing) change(Math.round((player.duration || player.currentTime) * 1000), false);
  });

  useEffect(() => {
    player.muted = muted;
  }, [muted, player]);

  useEffect(() => {
    if (!show) { player.pause(); return; }
    const duration = player.duration;
    const end = duration > 0 && target >= duration - 0.05;
    const position = duration > 0 ? Math.min(target, duration) : target;
    if (clock.current.updatedAt !== updatedAt || Math.abs(player.currentTime - position) > 0.8) {
      player.currentTime = position;
    }
    clock.current = { updatedAt, target };
    if (playing && !end) player.play();
    else player.pause();
  }, [show, target, updatedAt, playing, player]);

  const move = (delta: number) => {
    change(Math.round(1000 * Math.max(0, Math.min(player.duration || 3600, player.currentTime + delta))), playing);
  };

  return (
    <View style={styles.panel}>
      <Text style={featureStyles.body}>Совместный просмотр · @{room.video.author.handle}</Text>
      <VideoView player={player} nativeControls={false} contentFit="contain" style={styles.video} />
      <View style={featureStyles.row}>
        {host ? (
          <>
            <FeatureButton label={playing ? 'Пауза' : 'Старт'} disabled={busy || !ready}
              icon={playing ? 'pause-outline' : 'play-outline'}
              onPress={() => change(Math.round(1000 * (!playing && player.currentTime >= player.duration - 0.05 ? 0 : player.currentTime)), !playing)}
              primary />
            <FeatureButton label="−10 с" disabled={busy || !ready} onPress={() => move(-10)} />
            <FeatureButton label="+10 с" disabled={busy || !ready} onPress={() => move(10)} />
          </>
        ) : <Text style={featureStyles.note}>Воспроизведением управляет собеседник.</Text>}
        <FeatureButton label={muted ? 'Включить звук' : 'Выключить звук'} disabled={!ready} onPress={() => setMuted((v) => !v)} />
        <FeatureButton label="Завершить" onPress={close} disabled={busy} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginHorizontal: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, gap: space.sm, padding: space.md },
  video: { width: '100%', height: 190, backgroundColor: colors.bg, borderRadius: radius.md },
});
