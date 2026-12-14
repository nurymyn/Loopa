
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { FeatureButton, FeatureScreen, Field, featureStyles } from '../../components/FeatureScreen';
import { VoiceComposer } from '../../components/VoiceComposer';
import { api, describeError } from '../../lib/api';
import { useSession } from '../../lib/session';
import type { Video } from '../../lib/types';
import { colors } from '../../theme';

export default function VideoToolsScreen() {
  const router = useRouter();
  const { id, at } = useLocalSearchParams<{ id: string; at?: string }>();
  const { me, announcePublished } = useSession();
  const videoId = Number(id);
  const position = Math.max(0, Number(at) || 0);
  const [video, setVideo] = useState<Video | null>(null);
  const [quote, setQuote] = useState('');
  const [reaction, setReaction] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.video(videoId).then((v) => { if (live) setVideo(v); }).catch((err) => { if (live) setError(describeError(err)); });
    return () => { live = false; };
  }, [videoId]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setMessage('');
    try { await action(); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  };
  const original = video?.visibility === 'public' && video.kind === 'video';
  const owner = video?.author.id === me?.id;
  const sendReaction = (kind: 'text' | 'sticker', body: string) => run(async () => {
    await api.sendReaction(videoId, position, kind, body);
    setReaction('');
    setMessage('Реакция добавлена');
  });

  return (
    <FeatureScreen title="Действия с видео">
      {error ? <Text style={featureStyles.error} accessibilityRole="alert">{error}</Text> : null}
      {message ? <Text style={featureStyles.body} accessibilityLiveRegion="polite">{message}</Text> : null}
      {!video && !error ? <ActivityIndicator color={colors.accent} /> : null}
      {video && owner && original && video.mediaType === 'video' && !video.quoted && !video.paired ? (
        <FeatureButton label="Продвинуть видео" icon="rocket-outline" primary
          onPress={() => router.push({ pathname: '/promote/[id]', params: { id } })} />
      ) : null}
      {video && original && video.mediaType !== 'photo' ? (
        <View style={featureStyles.group}>
          <Text style={featureStyles.title}>Луп и дуэт</Text>
          <FeatureButton label="Карта лупа" icon="map-outline"
            onPress={() => router.push({ pathname: '/loops/[id]', params: { id } })} />
          {owner || video.allowBranches ? <FeatureButton label="Добавить продолжение" icon="git-branch-outline"
            onPress={() => router.push({ pathname: '/publish', params: { loopParentId: id } })} /> : null}
          {owner ? (
            <>
              <FeatureButton label={video.allowBranches ? 'Закрыть продолжения' : 'Разрешить продолжения'} disabled={busy}
                onPress={() => run(async () => setVideo({ ...video, ...(await api.videoOptions(videoId, { allowBranches: !video.allowBranches })) }))} />
              <FeatureButton label={video.allowDuets ? 'Запретить новые дуэты' : 'Разрешить дуэты'} disabled={busy}
                onPress={() => run(async () => setVideo({ ...video, ...(await api.videoOptions(videoId, { allowDuets: !video.allowDuets })) }))} />
            </>
          ) : video.allowDuets && !video.duet ? <FeatureButton label="Записать дуэт" icon="videocam-outline"
            onPress={() => router.push({ pathname: '/record', params: { duetSourceId: id } })} /> : null}
          <FeatureButton label="Смотреть вместе" icon="people-outline"
            onPress={() => router.push({ pathname: '/messages/new', params: { watchVideoId: id } })} />
        </View>
      ) : null}
      {video && original && !owner ? (
        <View style={featureStyles.group}>
          <Text style={featureStyles.title}>Репост с комментарием</Text>
          <Field label="Что вы хотите добавить?" value={quote} onChangeText={setQuote} maxLength={300} multiline />
          <FeatureButton label="Опубликовать репост" icon="repeat-outline" disabled={busy || !quote.trim()}
            onPress={() => run(async () => { announcePublished(await api.quote(videoId, quote)); router.dismissTo('/'); })} />
        </View>
      ) : null}
      {video && video.mediaType !== 'photo' ? (
        <View style={featureStyles.group}>
          <Text style={featureStyles.title}>Реакция на {(position / 1000).toFixed(1)} с</Text>
          <Text style={featureStyles.note}>Её увидят люди из вашего списка близких друзей.</Text>
          <Field label="Текст реакции" value={reaction} onChangeText={setReaction} maxLength={160} />
          <FeatureButton label="Добавить текст" disabled={busy || !reaction.trim()} onPress={() => sendReaction('text', reaction)} />
          <View style={featureStyles.row}>
            {['😂', '🔥', '💚', '👏'].map((sticker) => (
              <FeatureButton key={sticker} label={sticker} onPress={() => sendReaction('sticker', sticker)} disabled={busy} />
            ))}
          </View>
          <VoiceComposer disabled={busy} send={async (file) => {
            await api.sendAudioReaction(videoId, position, file);
            setMessage('Голосовая реакция добавлена');
          }} />
        </View>
      ) : null}
    </FeatureScreen>
  );
}
