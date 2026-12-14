import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { api } from '../lib/api';
import type { Poll, TimedReaction, Video } from '../lib/types';
import { colors, font, space } from '../theme';
import { ActionRail } from './ActionRail';
import { Caption } from './Caption';
import { HeartBurst } from './HeartBurst';
import { VideoPlayback } from './VideoPlayback';
import { LoopChoices, VideoPoll } from './VideoExtras';
import { ReactionAudio } from './VoiceComposer';

const DOUBLE_TAP_MS = 260;

export interface VideoItemActions {
  onAuthor: (handle: string) => void;
  onFollow: (video: Video) => void;
  onLike: (video: Video, on: boolean) => void;
  onComments: (video: Video) => void;
  onSave: (video: Video) => void;
  onShare: (video: Video) => void;
  onTag: (tag: string) => void;
  onSound: (name: string) => void;
  onToggleMute: () => void;
  onPoll: (id: number, poll: Poll) => void;
}

interface Props extends VideoItemActions {
  video: Video;
  height: number;
  /** This is the item on screen right now. */
  visible: boolean;
  active: boolean;
  /** Visible AND its screen is focused, no sheet on top, app in foreground. */
  canPlay: boolean;
  /** Close enough to the visible item to keep a player mounted (preloads the next one). */
  nearby: boolean;
  muted: boolean;
  myId: number | null;
  topInset: number;
  bottomInset: number;
}

export function VideoItem(props: Props) {
  const { video, height, visible, active, canPlay, nearby, muted, myId, topInset, bottomInset } = props;
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [loopOpen, setLoopOpen] = useState(false);
  const [showReactions, setShowReactions] = useState(true);
  const [reactions, setReactions] = useState<TimedReaction[]>([]);
  const [position, setPosition] = useState(0);
  const reaction = active && showReactions ? reactions.findLast((r) => position >= r.positionMs && position < r.positionMs + 3300) : undefined;

  useEffect(() => {
    if (!active || myId === null || !showReactions) return;
    let live = true;
    api.reactions(video.id).then((result) => { if (live) setReactions(result.items); }).catch(() => {});
    return () => { live = false; };
  }, [active, myId, showReactions, video.id]);
  const openVideo = (id: number) => router.push({ pathname: '/video/[id]', params: { id: String(id) } });
  const [hearts, setHearts] = useState<{ id: number; x: number; y: number; tilt: number }[]>([]);
  const lastTap = useRef<{ t: number; timer: ReturnType<typeof setTimeout> | null }>({ t: 0, timer: null });

  // Coming back to a video always starts it playing.
  useEffect(() => {
    if (!visible) setPaused(false);
  }, [visible]);

  const like = (on: boolean) => {
    if (on) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    props.onLike(video, on);
  };

  const onPress = (e: GestureResponderEvent) => {
    const { locationX, locationY } = e.nativeEvent;
    const now = Date.now();
    const tap = lastTap.current;
    if (now - tap.t < DOUBLE_TAP_MS && tap.timer) {
      // Double tap: big heart where the finger was; likes but never unlikes.
      clearTimeout(tap.timer);
      tap.timer = null;
      tap.t = 0;
      setHearts((h) => [...h, { id: now, x: locationX, y: locationY, tilt: Math.random() * 30 - 15 }]);
      if (!video.likedByMe) like(true);
      else Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      return;
    }
    tap.t = now;
    tap.timer = setTimeout(() => {
      tap.timer = null;
      if (video.mediaType !== 'photo') setPaused((p) => !p);
    }, DOUBLE_TAP_MS);
  };

  useEffect(
    () => () => {
      if (lastTap.current.timer) clearTimeout(lastTap.current.timer);
    },
    [],
  );

  return (
    <View style={[styles.item, { height }]}>
      {video.mediaType === 'photo' ? (
        <Image source={video.videoUrl} style={StyleSheet.absoluteFill} contentFit="contain" cachePolicy={video.visibility === 'close_friends' ? 'none' : 'disk'} />
      ) : nearby ? (
        <VideoPlayback video={video} visible={visible} active={active} bottomInset={bottomInset}
          playing={canPlay && !paused && !pollOpen && !loopOpen} muted={muted} onPosition={setPosition}
          onEnd={() => { if (video.hasBranches) { setPaused(true); setLoopOpen(true); } }} />
      ) : video.thumbnailUrl ? (
        <Image source={{ uri: video.thumbnailUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
      ) : null}

      <Pressable style={StyleSheet.absoluteFill} onPress={onPress} accessibilityLabel="Пауза или воспроизведение" />

      {visible && paused ? (
        <View pointerEvents="none" style={styles.pauseIcon}>
          <Ionicons name="play" size={72} color="rgba(255,255,255,0.75)" />
        </View>
      ) : null}

      {hearts.map((h) => (
        <HeartBurst key={h.id} x={h.x} y={h.y} tilt={h.tilt} onDone={() => setHearts((all) => all.filter((x) => x.id !== h.id))} />
      ))}

      <Pressable
        style={[styles.mute, { top: topInset + 52 }]}
        onPress={props.onToggleMute}
        hitSlop={10}
        accessibilityLabel={muted ? 'Включить звук' : 'Выключить звук'}
      >
        <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={18} color={colors.text} />
      </Pressable>

      <Pressable style={[styles.mute, { top: topInset + 94 }]} onPress={() => router.push({
        pathname: '/video-tools/[id]', params: { id: String(video.id), at: String(position) },
      })} accessibilityLabel="Действия с видео">
        <Ionicons name="ellipsis-horizontal" size={18} color={colors.text} />
      </Pressable>
      {myId !== null && video.mediaType !== 'photo' ? (
        <Pressable style={[styles.mute, { top: topInset + 136 }]} onPress={() => setShowReactions((on) => !on)}
          accessibilityLabel={showReactions ? 'Скрыть реакции друзей' : 'Показать реакции друзей'}>
          <Ionicons name={showReactions ? 'sparkles' : 'sparkles-outline'} size={16} color={showReactions ? colors.accent : colors.text} />
        </Pressable>
      ) : null}
      <View style={[styles.overlays, { top: topInset + 68 }]} pointerEvents="box-none">
        {video.replyTo ? (
          <Pressable style={styles.annotation} onPress={() => openVideo(video.replyTo!.videoId)}>
            <Text style={styles.annotationLabel}>Ответ на комментарий @{video.replyTo.handle}</Text>
            <Text style={styles.annotationText} numberOfLines={3}>{video.replyTo.body}</Text>
          </Pressable>
        ) : null}
        {reaction ? (
          <View style={styles.annotation} pointerEvents="none">
            <Text style={styles.annotationLabel}>@{reaction.handle}</Text>
            <Text style={styles.annotationText}>{reaction.body ?? 'Голосовая реакция'}</Text>
            {reaction.audioUrl && !muted && canPlay && !pollOpen && !loopOpen && !paused ?
              <ReactionAudio key={reaction.id} url={reaction.audioUrl} /> : null}
          </View>
        ) : null}
      </View>
      <View style={[styles.bottom, { paddingBottom: space.xxl + space.md + bottomInset }]} pointerEvents="box-none">
        <View style={styles.meta} pointerEvents="box-none">
          {video.recommendation?.reason === 'promoted' ? (
            <View style={styles.sponsored} pointerEvents="none">
              <Text style={styles.sponsoredText}>Реклама</Text>
            </View>
          ) : null}
          <Pressable onPress={() => props.onAuthor(video.author.handle)} hitSlop={6}>
            <Text style={styles.handle}>@{video.author.handle}</Text>
          </Pressable>
          {video.coauthor ? (
            <Text style={styles.actionText} onPress={() => props.onAuthor(video.coauthor!.handle)}>с @{video.coauthor.handle}</Text>
          ) : null}
          <Caption text={video.caption} style={styles.caption} numberOfLines={3} onTag={props.onTag} onMention={props.onAuthor} />
          {video.people?.length ? <Text style={styles.actionText} numberOfLines={2}>
            {video.people.map((p) => <Text key={p.id} onPress={() => props.onAuthor(p.handle)}>@{p.handle} </Text>)}
          </Text> : null}
          {video.visibility === 'close_friends' ? <Text style={styles.actionText}>Близкие друзья</Text> : null}
          {video.quoted ? <Text style={styles.actionText} onPress={() => openVideo(video.quoted!.id)}>Репост · @{video.quoted.handle} ↗</Text> : null}
          {video.duet ? <Text style={styles.actionText} onPress={() => openVideo(video.duet!.id)}>Дуэт · @{video.duet.handle} ↗</Text> : null}
          {video.paired ? <Text style={styles.actionText} onPress={() => openVideo(video.paired!.id)}>Второй ответ · @{video.paired.handle} ↗</Text> : null}
          {video.poll ? <Text style={styles.actionText} onPress={() => setPollOpen(true)}>Опрос · {video.poll.question}</Text> : null}
          {video.hasBranches ? <Text style={styles.actionText} onPress={() => setLoopOpen(true)}>Развилки лупа ↗</Text> : null}
          <Pressable style={styles.sound} onPress={() => props.onSound(video.soundName)} hitSlop={6}>
            <Ionicons name="musical-notes" size={14} color={colors.text} />
            <Text style={styles.soundText} numberOfLines={1}>
              {video.soundName}
            </Text>
          </Pressable>
        </View>
        <ActionRail
          video={video}
          isMine={myId === video.author.id}
          onAuthor={() => props.onAuthor(video.author.handle)}
          onFollow={() => props.onFollow(video)}
          onLike={() => like(!video.likedByMe)}
          onComments={() => props.onComments(video)}
          onSave={() => props.onSave(video)}
          onShare={() => props.onShare(video)}
        />
      </View>
      {pollOpen ? <VideoPoll video={video} open close={() => setPollOpen(false)} update={(poll) => props.onPoll(video.id, poll)} /> : null}
      {loopOpen ? <LoopChoices video={video} open close={() => setLoopOpen(false)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  item: { width: '100%', backgroundColor: colors.bg, overflow: 'hidden' },
  overlays: { position: 'absolute', left: space.md, right: 90, gap: space.sm, alignItems: 'flex-start' },
  annotation: { backgroundColor: colors.overlay, padding: space.sm, borderRadius: 10, gap: space.xs },
  annotationLabel: { color: colors.accent, fontSize: font.xs, fontWeight: '700' },
  annotationText: { color: colors.text, fontSize: font.sm },
  actionText: { color: colors.accent, fontSize: font.sm, fontWeight: '700', textShadowColor: colors.overlay, textShadowRadius: 3 },
  pauseIcon: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  mute: {
    position: 'absolute',
    right: space.md,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: space.md,
  },
  sponsored: { alignSelf: 'flex-start', backgroundColor: colors.onAccent, paddingHorizontal: space.sm,
    paddingVertical: space.xs, borderRadius: space.xs },
  sponsoredText: { color: colors.accent, fontWeight: '700', fontSize: font.sm },
  meta: { flex: 1, paddingRight: space.md, gap: 6 },
  handle: { color: colors.text, fontWeight: '700', fontSize: font.md + 1, textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 3 },
  caption: { color: colors.text, fontSize: font.sm + 1, lineHeight: 19, textShadowColor: 'rgba(0,0,0,0.5)', textShadowRadius: 3 },
  sound: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '85%' },
  soundText: { color: colors.text, fontSize: font.sm },
});
