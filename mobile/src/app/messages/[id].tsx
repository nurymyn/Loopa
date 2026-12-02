import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '../../components/Avatar';
import { BackHeader } from '../../components/BackHeader';
import { EmptyState, ErrorState } from '../../components/ErrorState';
import { ListSkeleton } from '../../components/Skeleton';
import { FeatureButton, Field } from '../../components/FeatureScreen';
import { VoiceComposer, VoicePlayback } from '../../components/VoiceComposer';
import { ThreadWatch } from '../../components/ThreadWatch';
import { api, describeError, type UploadFile } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { useSession } from '../../lib/session';
import type { DirectConversation, DirectMessage } from '../../lib/types';
import { useAppActive } from '../../lib/useAppActive';
import { useFocused } from '../../lib/useFocused';
import { colors, font, radius, space } from '../../theme';

const POLL_MS = 4000;
const MAX_MESSAGE_LENGTH = 2000;

function mergeMessages(current: DirectMessage[], fresh: DirectMessage[]) {
  const merged = new Map(current.map((item) => [item.id, item]));
  for (const message of fresh) merged.set(message.id, message);
  return [...merged.values()].sort((a, b) => b.id - a.id);
}

export default function MessageThreadScreen() {
  const { id, watchVideoId } = useLocalSearchParams<{ id: string; watchVideoId?: string }>();
  return <Thread key={id} id={id ?? ''} watchVideoId={watchVideoId} />;
}

function Thread({ id, watchVideoId }: { id: string; watchVideoId?: string }) {
  const insets = useSafeAreaInsets();
  const focused = useFocused();
  const active = useAppActive();
  const { me, refreshChatUnread } = useSession();
  const viewer = me?.id;
  const [conversation, setConversation] = useState<DirectConversation | null>(null);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [transcribing, setTranscribing] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<DirectMessage[] | null>(null);
  const [matchCursor, setMatchCursor] = useState<string | null>(null);
  const voiceAttempt = useRef<{ uri: string; clientId: string } | null>(null);
  const list = useRef<FlatList<DirectMessage>>(null);
  const polling = useRef(false);
  const visible = useRef(false);
  const fetchingOlder = useRef(false);
  const action = useRef(false);
  const newestFetched = useRef<number | undefined>(undefined);
  const newestIncoming = useRef(0);
  const markedThrough = useRef(0);
  const lastSendAttempt = useRef<{ body: string; clientId: string } | null>(null);

  const load = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    try {
      const after = newestFetched.current;
      const data = await api.chatThread(id, { after });
      setConversation((current) =>
        current && current.status !== 'pending' && data.conversation.status === 'pending'
          ? current : data.conversation,
      );
      if (after === undefined) setCursor(data.nextCursor);
      if (data.items.length) {
        setMessages((current) => mergeMessages(current, data.items));
        for (const item of data.items) {
          newestFetched.current = Math.max(newestFetched.current ?? 0, item.id);
          if (item.senderId !== viewer) newestIncoming.current = Math.max(newestIncoming.current, item.id);
        }
      }
      setLoadError(null);
      if (visible.current && newestIncoming.current > markedThrough.current) {
        const through = newestIncoming.current;
        try {
          await api.markChatRead(id, through);
          markedThrough.current = through;
          refreshChatUnread();
        } catch {
          // Retry the same watermark on the next successful poll.
        }
      }
    } catch (error) {
      setLoadError(describeError(error));
    } finally {
      polling.current = false;
    }
  }, [id, refreshChatUnread, viewer]);

  useEffect(() => {
    if (!focused || !active) return;
    visible.current = true;
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      visible.current = false;
      clearInterval(timer);
    };
  }, [active, focused, load]);

  const loadOlder = async () => {
    if (!cursor || fetchingOlder.current) return;
    fetchingOlder.current = true;
    setLoadingOlder(true);
    try {
      const page = await api.chatThread(id, { cursor });
      setMessages((current) => mergeMessages(current, page.items));
      setCursor(page.nextCursor);
      setActionError(null);
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      fetchingOlder.current = false;
      setLoadingOlder(false);
    }
  };

  const respond = async (accept: boolean) => {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setActionError(null);
    try {
      setConversation(await api.respondToChat(id, accept));
      refreshChatUnread();
      if (accept) void load();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      action.current = false;
      setBusy(false);
    }
  };

  const send = async () => {
    const body = draft.trim();
    if (!body || action.current) return;
    action.current = true;
    setBusy(true);
    setActionError(null);
    if (lastSendAttempt.current?.body !== body) {
      // The key deduplicates retries for this sender and chat; it is not a credential.
      lastSendAttempt.current = { body, clientId: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    }
    try {
      const sent = await api.sendMessage(id, body, lastSendAttempt.current.clientId);
      lastSendAttempt.current = null;
      setDraft('');
      setMessages((current) => mergeMessages(current, [sent]));
      list.current?.scrollToOffset({ offset: 0, animated: true });
      void load();
    } catch (error) {
      setActionError(describeError(error));
    } finally {
      action.current = false;
      setBusy(false);
    }
  };


  const openTranscript = (message: DirectMessage) => {
    const recognize = async () => {
      setTranscribing(message.id);
      setActionError(null);
      try {
        const result = await api.transcribe(id, message.id);
        setMessages((list) => mergeMessages(list, [result]));
        setMatches((list) => list?.map((item) => item.id === result.id ? result : item) ?? null);
      } catch (err) {
        setActionError(describeError(err));
      } finally {
        setTranscribing(null);
      }
    };
    const notice = 'Для расшифровки аудио будет отправлено сервису OpenAI.';
    if (Platform.OS === 'web') {
      if (window.confirm(notice)) void recognize();
    } else {
      Alert.alert('Расшифровать сообщение?', notice, [
        { text: 'Отмена', style: 'cancel' }, { text: 'Расшифровать', onPress: recognize },
      ]);
    }
  };

  const sendVoice = async (file: UploadFile) => {
    if (voiceAttempt.current?.uri !== file.uri) {
      voiceAttempt.current = { uri: file.uri, clientId: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) };
    }
    const sent = await api.sendVoice(id, file, voiceAttempt.current.clientId);
    voiceAttempt.current = null;
    setMessages((list) => mergeMessages(list, [sent]));
    setVoiceOpen(false);
    void load();
  };

  const showSearch = conversation?.status === 'accepted' && searching;
  const needle = showSearch ? query.trim() : '';
  const displayed = needle ? matches ?? [] : messages;
  useEffect(() => {
    if (!needle) return;
    let live = true;
    setMatches(null);
    setMatchCursor(null);
    const timer = setTimeout(() => {
      api.chatThread(id, { q: needle }).then((page) => {
        if (!live) return;
        setMatches(page.items);
        setMatchCursor(page.nextCursor);
      }).catch((err) => { if (live) setActionError(describeError(err)); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [id, needle]);

  const loadMatches = async () => {
    if (!matchCursor || fetchingOlder.current) return;
    fetchingOlder.current = true;
    setLoadingOlder(true);
    try {
      const page = await api.chatThread(id, { q: needle, cursor: matchCursor });
      setMatches((items) => mergeMessages(items ?? [], page.items));
      setMatchCursor(page.nextCursor);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      fetchingOlder.current = false;
      setLoadingOlder(false);
    }
  };

  const error = actionError ?? loadError;
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.screen}>
      <BackHeader title={conversation?.person.displayName ?? 'Чат'} right={conversation?.status === 'accepted' ? (
        <Pressable accessibilityLabel="Поиск в чате" onPress={() => setSearching((on) => !on)} hitSlop={8}>
          <Ionicons name={searching ? 'close' : 'search'} size={22} color={colors.text} />
        </Pressable>
      ) : undefined} />
      {!conversation ? (
        loadError ? <ErrorState message={loadError} onRetry={load} /> : <ListSkeleton />
      ) : (
        <>
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          {conversation.status === 'accepted' ? (
            <>
              <ThreadWatch id={id} viewer={viewer} active={focused && active} watchVideoId={watchVideoId} />
              {showSearch ? <View style={styles.controls}><Field label="Поиск по сообщениям и расшифровкам"
                value={query} onChangeText={setQuery} maxLength={120} autoFocus /></View> : null}
              {needle && !matches ? <ActivityIndicator color={colors.accent} /> : displayed.length === 0 ? (
                <EmptyState icon="chatbubble-outline" text={needle ? 'Совпадений нет' : 'Напишите первое сообщение'} />
              ) : (
                <FlatList
                  ref={list}
                  inverted
                  data={displayed}
                  keyExtractor={(message) => String(message.id)}
                  contentContainerStyle={styles.messages}
                  onEndReached={() => void (needle ? loadMatches() : loadOlder())}
                  onEndReachedThreshold={0.35}
                  keyboardShouldPersistTaps="handled"
                  ListFooterComponent={loadingOlder ? <ActivityIndicator color={colors.accent} style={styles.spinner} /> : undefined}
                  renderItem={({ item }) => {
                    const own = item.senderId === viewer;
                    return (
                      <View style={[styles.bubble, own ? styles.outgoing : styles.incoming]}>
                        {item.audioUrl ? <VoicePlayback url={item.audioUrl} /> :
                          <Text style={own ? styles.outgoingText : styles.incomingText} selectable>{item.body}</Text>}
                        {item.audioUrl && item.transcript != null ?
                          <Text style={own ? styles.outgoingText : styles.incomingText} selectable>{item.transcript || 'Речь не распознана.'}</Text> : null}
                        {item.audioUrl && item.transcript == null ? <FeatureButton
                          label={transcribing === item.id ? 'Распознаём…' : 'Расшифровать'}
                          disabled={transcribing !== null} onPress={() => openTranscript(item)} /> : null}
                        <Text style={[styles.time, own && styles.outgoingTime]}>{timeAgo(item.createdAt)}</Text>
                      </View>
                    );
                  }}
                />
              )}
              {voiceOpen ? <View style={styles.controls}><VoiceComposer send={sendVoice} disabled={busy} /></View> : null}
              <View style={[styles.composer, { paddingBottom: Math.max(insets.bottom, space.sm) }]}>
                <TextInput
                  accessibilityLabel="Сообщение"
                  editable={!busy}
                  maxLength={MAX_MESSAGE_LENGTH}
                  multiline
                  onChangeText={setDraft}
                  placeholder="Сообщение"
                  placeholderTextColor={colors.textMuted}
                  style={styles.input}
                  value={draft}
                />
                <Pressable accessibilityRole="button" accessibilityLabel={voiceOpen ? 'Закрыть запись' : 'Записать голосовое'}
                  onPress={() => setVoiceOpen((on) => !on)} style={[styles.send, styles.voice]}>
                  <Ionicons name={voiceOpen ? 'close' : 'mic-outline'} size={20} color={colors.text} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Отправить сообщение"
                  disabled={busy || !draft.trim()}
                  onPress={() => void send()}
                  style={[styles.send, (busy || !draft.trim()) && styles.disabled]}
                >
                  {busy ? <ActivityIndicator color={colors.onAccent} /> : <Ionicons name="send" size={18} color={colors.onAccent} />}
                </Pressable>
              </View>
            </>
          ) : (
            <View style={[styles.request, { paddingBottom: insets.bottom + space.lg }]}>
              <Avatar user={conversation.person} size={56} />
              <Text style={styles.handle}>@{conversation.person.handle}</Text>
              <Text style={styles.requestTitle}>
                {conversation.status === 'declined' ? 'Запрос отклонён'
                  : conversation.requestedByMe ? 'Запрос отправлен' : 'Запрос на переписку'}
              </Text>
              {conversation.status === 'pending' ? (
                <Text style={styles.requestText}>
                  {conversation.requestedByMe ? 'Вы сможете писать, когда собеседник примет запрос.'
                    : 'Примите запрос, чтобы начать чат.'}
                </Text>
              ) : null}
              {conversation.status === 'pending' && !conversation.requestedByMe ? (
                <View style={styles.buttons}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    style={[styles.reply, styles.decline, busy && styles.disabled]}
                    onPress={() => void respond(false)}
                  >
                    <Text style={styles.declineText}>Отклонить</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    style={[styles.reply, styles.accept, busy && styles.disabled]}
                    onPress={() => void respond(true)}
                  >
                    <Text style={styles.acceptText}>Принять</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )}
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  messages: { gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  bubble: { maxWidth: '82%', borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  outgoing: { alignSelf: 'flex-end', backgroundColor: colors.accent },
  incoming: { alignSelf: 'flex-start', backgroundColor: colors.surfaceRaised },
  outgoingText: { color: colors.onAccent, fontSize: font.md, lineHeight: 21 },
  incomingText: { color: colors.text, fontSize: font.md, lineHeight: 21 },
  time: { color: colors.textMuted, fontSize: font.xs, marginTop: space.xs, textAlign: 'right' },
  outgoingTime: { color: colors.onAccent, opacity: 0.72 },
  composer: {
    flexDirection: 'row', alignItems: 'flex-end', gap: space.sm, paddingHorizontal: space.lg, paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  input: {
    flex: 1, color: colors.text, minHeight: 44, maxHeight: 125, paddingHorizontal: space.md,
    paddingVertical: space.sm, backgroundColor: colors.surfaceRaised, borderRadius: radius.md, fontSize: font.md,
  },
  send: {
    width: 44, height: 44, borderRadius: radius.md, alignItems: 'center',
    justifyContent: 'center', backgroundColor: colors.accent,
  },
  controls: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  voice: { backgroundColor: colors.surfaceRaised },
  disabled: { opacity: 0.45 },
  error: { color: colors.danger, marginHorizontal: space.lg, paddingVertical: space.sm, fontSize: font.sm },
  spinner: { margin: space.lg },
  request: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, paddingHorizontal: space.xl },
  handle: { color: colors.textMuted, fontSize: font.sm },
  requestTitle: { color: colors.text, fontSize: font.xl, fontWeight: '800', textAlign: 'center' },
  requestText: { color: colors.textMuted, fontSize: font.md, textAlign: 'center' },
  buttons: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  reply: { paddingHorizontal: space.lg, paddingVertical: space.md, borderRadius: radius.md },
  accept: { backgroundColor: colors.accent },
  decline: { backgroundColor: colors.surfaceRaised },
  acceptText: { color: colors.onAccent, fontWeight: '700' },
  declineText: { color: colors.text, fontWeight: '700' },
});
