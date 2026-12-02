
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Avatar } from '../../components/Avatar';
import { FeatureButton, FeatureScreen, Field, featureStyles } from '../../components/FeatureScreen';
import { FeatureList } from '../../components/FeatureList';
import { api, describeError } from '../../lib/api';
import { usePaged } from '../../lib/usePaged';

export default function ChatListScreen() {
  const router = useRouter();
  const { videoId, handle: initialHandle } = useLocalSearchParams<{ videoId?: string; handle?: string }>();
  const [handle, setHandle] = useState(initialHandle ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = usePaged(api.chats);
  const reload = list.reload;
  useFocusEffect(useCallback(() => { void reload(); }, [reload]));
  const open = (id: number) => router.push({ pathname: '/chats/[id]', params: { id: String(id), ...(videoId ? { videoId } : {}) } });
  const start = async () => {
    setBusy(true);
    setError('');
    try { open((await api.openChat(handle)).id); }
    catch (err) { setError(describeError(err)); }
    finally { setBusy(false); }
  };

  return (
    <FeatureScreen title={videoId ? 'С кем смотреть?' : 'Сообщения'}>
      <View style={featureStyles.group}>
        <Field label="Новый чат" value={handle} onChangeText={setHandle} placeholder="@ник" autoCapitalize="none" maxLength={31} />
        <FeatureButton label="Открыть чат" icon="chatbubble-outline" primary onPress={start} disabled={busy || !handle.trim()} />
      </View>
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
      <FeatureList list={list} title="Загрузка чатов" empty="Откройте чат по нику, чтобы начать переписку."
        renderItem={(chat) => (
          <Pressable key={chat.id} accessibilityRole="button" style={[featureStyles.group, featureStyles.row]}
            onPress={() => open(chat.id)}>
            <Avatar user={chat.peer} size={44} />
            <View style={{ flex: 1 }}>
              <Text style={featureStyles.body}>{chat.peer.displayName}</Text>
              <Text style={featureStyles.note} numberOfLines={1}>{chat.preview ?? '@' + chat.peer.handle}</Text>
            </View>
          </Pressable>
        )} />
    </FeatureScreen>
  );
}
