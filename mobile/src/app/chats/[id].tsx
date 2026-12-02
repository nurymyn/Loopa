
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BackHeader } from '../../components/BackHeader';
import { FeatureButton, Field, featureStyles } from '../../components/FeatureScreen';
import { VoiceComposer, VoicePlayback } from '../../components/VoiceComposer';
import { WatchTogether } from '../../components/WatchTogether';
import { api, describeError } from '../../lib/api';
import { useSession } from '../../lib/session';
import type { Message, WatchRoom } from '../../lib/types';
import { useAppActive } from '../../lib/useAppActive';
import { useFocused } from '../../lib/useFocused';
import { colors, radius, space } from '../../theme';

const pollInterval = 1800;

export default function ChatScreen() {
  const params = useLocalSearchParams<{ id: string; videoId?: string }>();
  const id = Number(params.id);
  const { me } = useSession();
  const insets = useSafeAreaInsets();
  const focused = useFocused();
  const active = useAppActive() && focused;
  const [title, setTitle] = useState('Чат');
  const [latest, setLatest] = useState<Message[] | null>(null);
  const [older, setOlder] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [room, setRoom] = useState<WatchRoom | null>(null);
  const [showRoom, setShowRoom] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [voice, setVoice] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const [transcribing, setTranscribing] = useState<number | null>(null);
  const [moreLoading, setMoreLoading] = useState(false);
  const requestedVideo = Number(params.videoId ?? 0);
  const initializedWatch = useRef(0);
  const revision = useRef(0);
  const mediaRevision = useRef(0);
  const olderCursor = useRef<string | null | undefined>(undefined);
  const messageSearch = searching ? search.trim() : '';

  useEffect(() => {
    setLatest(null);
    setOlder([]);
    olderCursor.current = undefined;
    setCursor(null);
  }, [id, messageSearch]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let poll = false;
    const check = async () => {
      if (poll) return;
      poll = true;
      const snapshot = revision.current;
      const watchSnapshot = mediaRevision.current;
      try {
        const next = await api.messages(id, null, messageSearch);
        if (live && snapshot === revision.current) {
          setLatest(next.items);
          setTitle(next.peer.displayName);
          setCursor(olderCursor.current === undefined ? next.nextCursor : olderCursor.current);
        }
      } catch (err) {
        if (live) setError(describeError(err));
      }
      try {
        const next = await api.watch(id);
        if (live && watchSnapshot === mediaRevision.current) setRoom(next.room);
      } catch {
        // The message request reports connectivity errors in this panel.
      } finally {
        poll = false;
      }
    };
    void check();
    const timer = setInterval(check, pollInterval);
    return () => { live = false; clearInterval(timer); };
  }, [id, active, messageSearch]);

  useEffect(() => {
    if (!requestedVideo || initializedWatch.current === requestedVideo) return;
    initializedWatch.current = requestedVideo;
    mediaRevision.current += 1;
    setWatchBusy(true);
    api.startWatch(id, requestedVideo).then((result) => {
      mediaRevision.current += 1;
      setRoom(result.room);
      setShowRoom(true);
    }).catch((err) => setError(describeError(err))).finally(() => setWatchBusy(false));
  }, [id, requestedVideo]);

  const add = (message: Message) => {
    revision.current += 1;
    if (messageSearch) return;
    setLatest((items) => [message, ...(items ?? []).filter((item) => item.id !== message.id)]);
  };

  const send = async () => {
    if (sending || !draft.trim()) return;
    setSending(true);
    setError('');
    try { add(await api.sendMessage(id, draft)); setDraft(''); }
    catch (err) { setError(describeError(err)); }
    finally { setSending(false); }
  };

  const loadOlder = async () => {
    if (!cursor || moreLoading) return;
    setMoreLoading(true);
    try {
      const result = await api.messages(id, cursor, messageSearch);
      setOlder((items) => [...items, ...result.items]);
      olderCursor.current = result.nextCursor;
      setCursor(result.nextCursor);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setMoreLoading(false);
    }
  };

  const transcribeMessage = (message: number) => {
    const run = async () => {
      setError('');
      setTranscribing(message);
      try {
        const updated = await api.transcribe(id, message);
        revision.current += 1;
        const patch = (item: Message) => item.id === updated.id ? updated : item;
        setLatest((items) => items?.map(patch) ?? null);
        setOlder((items) => items.map(patch));
      } catch (err) {
        setError(describeError(err));
      } finally {
        setTranscribing(null);
      }
    };
    const notice = 'Для расшифровки аудио будет отправлено сервису OpenAI.';
    if (Platform.OS === 'web') {
      if (window.confirm(notice)) void run();
    } else {
      Alert.alert('Расшифровать сообщение?', notice, [
        { text: 'Отмена', style: 'cancel' }, { text: 'Расшифровать', onPress: run },
      ]);
    }
  };

  const updateWatch = async (change: () => Promise<{ room: WatchRoom | null }>) => {
    if (watchBusy) return;
    setWatchBusy(true);
    setError('');
    mediaRevision.current += 1;
    try {
      const result = await change();
      mediaRevision.current += 1;
      setRoom(result.room);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setWatchBusy(false);
    }
  };

  const messages = [...new Map([...older, ...(latest ?? [])].map((item) => [item.id, item])).values()].sort((a, b) => b.id - a.id);

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <BackHeader title={title} right={
        <Pressable onPress={() => setSearching((v) => !v)} hitSlop={10} accessibilityLabel="Поиск в чате">
          <Ionicons name={searching ? 'close' : 'search'} size={22} color={colors.text} />
        </Pressable>
      } />
      {searching ? <View style={styles.inset}>
        <Field label="Поиск по сообщениям и расшифровкам" value={search} onChangeText={setSearch} maxLength={120} autoFocus />
      </View> : null}
      {room ? (
        <View style={styles.room}>
          <FeatureButton label={showRoom ? 'Свернуть плеер' : 'Открыть совместный просмотр'} onPress={() => setShowRoom((v) => !v)} />
          {showRoom ? <WatchTogether key={room.video.id} room={room} active={active} host={me?.id === room.hostId} busy={watchBusy}
            change={(ms, playing) => updateWatch(() => api.syncWatch(id, ms, playing))}
            close={() => updateWatch(() => api.stopWatch(id))} /> : null}
        </View>
      ) : null}
      {error ? <Text style={[featureStyles.error, styles.inset]} accessibilityRole="alert">{error}</Text> : null}
      {latest === null && !error ? <ActivityIndicator color={colors.accent} /> : null}
      <FlatList data={messages} inverted keyExtractor={(item) => String(item.id)}
        keyboardShouldPersistTaps="handled" contentContainerStyle={styles.messages}
        ListEmptyComponent={latest ? <Text style={featureStyles.note}>{messageSearch ? 'Совпадений нет.' : 'Напишите первое сообщение.'}</Text> : undefined}
        ListFooterComponent={cursor && messages.length ? <FeatureButton label="Ранние сообщения" disabled={moreLoading} onPress={loadOlder} /> : undefined}
        renderItem={({ item }) => (
          <View style={[styles.bubble, item.senderId === me?.id && styles.mine]}>
            {item.body ? <Text style={featureStyles.body}>{item.body}</Text> : null}
            {item.audioUrl ? <VoicePlayback url={item.audioUrl} /> : null}
            {item.transcript !== null ? <Text style={featureStyles.body}>{item.transcript || 'Речь не распознана.'}</Text> : null}
            {item.audioUrl && item.transcript === null ? <FeatureButton
              label={transcribing === item.id ? 'Распознаём…' : 'Расшифровать'}
              disabled={transcribing !== null} onPress={() => transcribeMessage(item.id)} /> : null}
            <Text style={featureStyles.note}>{new Date(item.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}</Text>
          </View>
        )} />
      {voice ? <View style={styles.inset}>
        <VoiceComposer send={async (file) => { add(await api.sendVoice(id, file)); }} />
      </View> : null}
      <View style={[styles.compose, { paddingBottom: insets.bottom + space.sm }]}>
        <View style={{ flex: 1 }}><Field label="Сообщение" value={draft} onChangeText={setDraft} maxLength={2000} multiline /></View>
        <Pressable style={styles.small} onPress={() => setVoice((on) => !on)} accessibilityLabel={voice ? 'Закрыть запись' : 'Голосовое сообщение'}>
          <Ionicons name={voice ? 'close' : 'mic-outline'} size={20} color={colors.text} />
        </Pressable>
        <Pressable style={[styles.small, styles.send]} onPress={send} disabled={sending || !draft.trim()} accessibilityLabel="Отправить сообщение">
          <Ionicons name="send" size={19} color={colors.onAccent} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  inset: { marginHorizontal: space.md, paddingVertical: space.sm },
  messages: { padding: space.md, gap: space.sm },
  room: { gap: space.sm, paddingBottom: space.sm },
  bubble: { alignSelf: 'flex-start', maxWidth: '86%', backgroundColor: colors.surface,
    borderRadius: radius.lg, padding: space.md, gap: space.sm },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.surfaceRaised },
  compose: { flexDirection: 'row', alignItems: 'flex-end', padding: space.md, gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  small: { backgroundColor: colors.surface, height: 45, width: 45, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  send: { backgroundColor: colors.accent },
});
