import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '../../components/Avatar';
import { BackHeader } from '../../components/BackHeader';
import { EmptyState, ErrorState } from '../../components/ErrorState';
import { ListSkeleton } from '../../components/Skeleton';
import { api, describeError } from '../../lib/api';
import { useSession } from '../../lib/session';
import type { Person } from '../../lib/types';
import { colors, font, radius, space } from '../../theme';

export default function NewConversationScreen() {
  const router = useRouter();
  const { watchVideoId } = useLocalSearchParams<{ watchVideoId?: string }>();
  const insets = useSafeAreaInsets();
  const { me, refreshChatUnread } = useSession();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Person[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [opening, setOpening] = useState<number | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  const text = query.trim();
  const viewer = me?.id;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    setSearchError(null);
    setOpenError(null);
    setMatches(null);
    if (!text) return;
    let current = true;
    const timer = setTimeout(() => {
      api.searchChatPeople(text).then(({ users }) => {
        if (current) setMatches(users.filter((person) => person.id !== viewer));
      }).catch((error) => {
        if (current) setSearchError(describeError(error));
      });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text, viewer, retry]);

  const open = async (person: Person) => {
    if (pending.current) return;
    pending.current = true;
    setOpening(person.id);
    setOpenError(null);
    try {
      const chat = await api.openChat(person.id);
      refreshChatUnread();
      if (mounted.current) router.replace({ pathname: '/messages/[id]', params: { id: String(chat.id), ...(watchVideoId ? { watchVideoId } : {}) } });
    } catch (error) {
      setOpenError(describeError(error));
    } finally {
      pending.current = false;
      setOpening(null);
    }
  };

  return (
    <View style={[styles.screen, { paddingBottom: insets.bottom }]}>
      <BackHeader title={watchVideoId ? 'С кем смотреть?' : 'Новый чат'} />
      <View style={styles.search}>
        <Ionicons name="search" size={20} color={colors.textMuted} />
        <TextInput
          accessibilityLabel="Имя или ник"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={60}
          value={query}
          onChangeText={setQuery}
          placeholder="Имя или @ник"
          placeholderTextColor={colors.textMuted}
          returnKeyType="search"
          style={styles.input}
        />
      </View>
      {openError ? <Text accessibilityRole="alert" style={styles.error}>{openError}</Text> : null}
      {!text ? (
        <EmptyState icon="person-outline" text="Введите имя или ник человека, которому хотите написать" />
      ) : searchError ? (
        <ErrorState message={searchError} onRetry={() => setRetry((value) => value + 1)} />
      ) : matches === null ? (
        <ListSkeleton />
      ) : (
        <FlatList
          data={matches}
          keyExtractor={(person) => String(person.id)}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={matches.length ? undefined : styles.emptyList}
          ListEmptyComponent={<EmptyState icon="search-outline" text="Пользователи не найдены" />}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              disabled={opening !== null}
              onPress={() => void open(item)}
              style={styles.row}
            >
              <Avatar user={item} size={44} />
              <View style={styles.person}>
                <Text numberOfLines={1} style={styles.name}>{item.displayName}</Text>
                <Text numberOfLines={1} style={styles.handle}>@{item.handle}</Text>
              </View>
              {opening === item.id ? (
                <ActivityIndicator color={colors.accent} />
              ) : (
                <Text style={styles.action}>{item.isFollowing && item.followsYou ? 'Открыть чат' : 'Запросить чат'}</Text>
              )}
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  search: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm,
    backgroundColor: colors.surfaceRaised, borderRadius: radius.md,
    margin: space.lg, paddingHorizontal: space.md,
  },
  input: { flex: 1, color: colors.text, minHeight: 44, fontSize: font.md },
  error: { color: colors.danger, marginHorizontal: space.lg, marginBottom: space.sm, fontSize: font.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  person: { flex: 1, gap: space.xs },
  name: { color: colors.text, fontSize: font.md, fontWeight: '700' },
  handle: { color: colors.textMuted, fontSize: font.sm },
  action: { color: colors.accent, fontSize: font.sm, fontWeight: '700' },
  emptyList: { flexGrow: 1 },
});
