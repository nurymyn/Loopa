
import { useEventListener } from 'expo';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../lib/api';
import type { Video } from '../lib/types';
import { colors, font, radius, space } from '../theme';

const speeds = [1, 1.5, 2, 0.5] as const;

export function VideoPlayback({ video, active, visible, playing, muted, bottomInset, onPosition, onEnd }: {
  video: Video;
  active: boolean;
  visible: boolean;
  playing: boolean;
  muted: boolean;
  bottomInset: number;
  onPosition: (ms: number) => void;
  onEnd: () => void;
}) {
  const player = useVideoPlayer(video.videoUrl, (p) => {
    p.timeUpdateEventInterval = 0.25;
  });
  const duet = useVideoPlayer(video.duet?.videoUrl ?? null);
  const [loaded, setLoaded] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(video.durationMs / 1000);
  const [trackWidth, setTrackWidth] = useState(0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const speed = speeds[speedIndex];
  const hasDuet = !!video.duet;
  const initialized = useRef(false);
  const visit = useRef({ ms: 0, position: 0, completed: false, last: null as number | null });

  const flush = useCallback(() => {
    const last = visit.current;
    if (last.ms > 0 || last.completed) {
      void api.view(video.id, Math.round(last.ms), last.completed, Math.round(last.position * 1000), video.promotionToken).catch(() => {});
    }
    visit.current = { ms: 0, position: last.position, completed: false, last: null };
  }, [video.id, video.promotionToken]);
  useEffect(() => () => flush(), [flush]);
  useEffect(() => { if (!active) flush(); }, [active, flush]);

  const seek = (sec: number) => {
    const target = Math.max(0, Math.min(sec, duration || player.duration || 0));
    visit.current.last = null;
    visit.current.position = target;
    player.currentTime = target;
    if (hasDuet) duet.currentTime = Math.min(target, duet.duration || target);
    setPosition(target);
    onPosition(Math.round(target * 1000));
  };

  const ready = () => {
    if (initialized.current) return;
    const seconds = player.duration || video.durationMs / 1000;
    if (seconds <= 0) return;
    initialized.current = true;
    setDuration(seconds);
    const from = video.resumePositionMs / 1000;
    if (from > 0 && seconds > 0 && from < seconds - 0.35) {
      player.currentTime = from;
      visit.current.position = from;
      setPosition(from);
    }
  };

  useEventListener(player, 'sourceLoad', ready);
  useEventListener(player, 'statusChange', (s) => { if (s.status === 'readyToPlay') ready(); });
  useEventListener(player, 'playToEnd', () => {
    if (!visible || !playing) return;
    visit.current.completed = true;
    visit.current.last = null;
    visit.current.position = 0;
    if (hasDuet && !video.hasBranches) duet.currentTime = 0;
    onEnd();
  });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (!active) return;
    const watch = visit.current;
    const delta = watch.last === null ? 0 : currentTime - watch.last;
    if (playing && delta > 0 && delta < 0.85 * speed) watch.ms += delta * 1000 / speed;
    watch.last = playing ? currentTime : null;
    watch.position = currentTime;
    if (visible) {
      setPosition(currentTime);
      onPosition(Math.round(currentTime * 1000));
    }
    if (hasDuet && duet.duration > 0 && Math.abs(duet.currentTime - Math.min(currentTime, duet.duration)) > 0.6) {
      duet.currentTime = Math.min(currentTime, duet.duration);
    }
  });

  useEffect(() => {
    player.muted = muted;
    duet.muted = true;
  }, [muted, player, duet]);

  useEffect(() => {
    player.loop = !video.hasBranches;
    duet.loop = false;
  }, [player, duet, video.hasBranches]);

  useEffect(() => {
    player.playbackRate = speed;
    duet.playbackRate = speed;
  }, [player, duet, speed]);

  useEffect(() => {
    visit.current.last = playing ? player.currentTime : null;
    if (playing) {
      player.play();
      if (hasDuet) {
        duet.currentTime = Math.min(player.currentTime, duet.duration || 0);
        duet.play();
      }
    } else {
      player.pause();
      duet.pause();
    }
  }, [playing, hasDuet, player, duet]);

  const fraction = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  return (
    <>
      <VideoView player={player} style={hasDuet ? styles.right : StyleSheet.absoluteFill} contentFit="cover"
        nativeControls={false} pointerEvents="none" onFirstFrameRender={() => { ready(); setLoaded(true); }} />
      {hasDuet ? <VideoView player={duet} style={styles.left} contentFit="cover" nativeControls={false} pointerEvents="none" /> : null}
      {!loaded && video.thumbnailUrl ? (
        <Image source={{ uri: video.thumbnailUrl }} style={hasDuet ? styles.right : StyleSheet.absoluteFill} contentFit="cover" pointerEvents="none" />
      ) : null}
      {visible ? (
        <View style={[styles.controls, { bottom: space.xs + bottomInset }]}>
          <Pressable style={styles.scrub} onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
            accessibilityRole="adjustable" accessibilityLabel="Перемотка видео"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => seek(position + (e.nativeEvent.actionName === 'increment' ? 5 : -5))}
            onPress={(e) => { if (trackWidth && duration > 0) seek(duration * e.nativeEvent.locationX / trackWidth); }}>
            <View style={styles.track} pointerEvents="none">
              <View style={[styles.fill, { width: `${fraction * 100}%` }]} />
            </View>
          </Pressable>
          <Pressable style={styles.speed} accessibilityRole="button" accessibilityLabel={'Скорость ' + speed + '×'}
            onPress={() => setSpeedIndex((i) => (i + 1) % speeds.length)}>
            <Text style={styles.speedText}>{speed}×</Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  left: { ...StyleSheet.absoluteFill, right: '50%' },
  right: { ...StyleSheet.absoluteFill, left: '50%' },
  controls: { position: 'absolute', left: space.md, right: space.md, flexDirection: 'row',
    alignItems: 'center', gap: space.md, zIndex: 3 },
  scrub: { flex: 1, minHeight: 30, justifyContent: 'center', paddingVertical: space.sm },
  track: { height: 4, borderRadius: radius.sm, backgroundColor: colors.textFaint, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.accent },
  speed: { minWidth: 44, padding: space.xs, alignItems: 'center', borderRadius: radius.sm, backgroundColor: colors.overlay },
  speedText: { color: colors.text, fontSize: font.sm, fontWeight: '700' },
});
