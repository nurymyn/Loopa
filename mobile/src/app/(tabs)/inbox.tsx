import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar } from '../../components/Avatar';
import { EmptyState, ErrorState } from '../../components/ErrorState';
import { InboxNotifications } from '../../components/InboxNotifications';
import { ListSkeleton } from '../../components/Skeleton';
import { api } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { useFocused } from '../../lib/useFocused';
import { usePaged } from '../../lib/usePaged';
import { useSession } from '../../lib/session';
import type { ConversationBox, DirectConversation } from '../../lib/types';
import { colors, font, radius, space } from '../../theme';

type Panel = ConversationBox | 'activity';

const panels: { key: Panel; title: string }[] = [
  { key: 'chats', title: 'Чаты' },
  { key: 'requests', title: 'Запросы' },
  { key: 'activity', title: 'Уведомления' },
];

export default function InboxScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { unreadCount, chatUnread } = useSession();
  const [panel, setPanel] = useState<Panel>('chats');
  const counts = { chats: chatUnread.messages, requests: chatUnread.requests, activity: unreadCount };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>Сообщения</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Новый чат"
          onPress={() => router.push('/messages/new')}
          style={styles.compose}
        >
          <Ionicons name="create-outline" size={22} color={colors.onAccent} />
        </Pressable>
      </View>
      <View style={styles.panels}>
        {panels.map(({ key, title }) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: panel === key }}
            onPress={() => setPanel(key)}
            style={[styles.tab, panel === key && styles.activeTab]}
          >
            <Text style={[styles.tabLabel, panel === key && styles.activeTabLabel]} numberOfLines={1}>
              {title}{counts[key] > 0 ? ' ' + (counts[key] > 99 ? '99+' : counts[key]) : ''}
            </Text>
          </Pressable>
        ))}
      </View>
      {panel === 'activity' ? <InboxNotifications /> : <ConversationList key={panel} box={panel} count={counts[panel]} />}
    </View>
  );
}

function ConversationList({ box, count }: { box: ConversationBox; count: number }) {
  const router = useRouter();
  const focused = useFocused();
  const { me, refreshChatUnread } = useSession();
  const loadPage = useCallback((cursor: string | null) => api.chatList(box, cursor), [box]);
  const list = usePaged<DirectConversation>(loadPage);
  const { items, error, reload } = list;
  const previousCount = useRef(count);

  useFocusEffect(useCallback(() => {
    void reload();
    refreshChatUnread();
  }, [reload, refreshChatUnread]));

  useEffect(() => {
    if (focused && previousCount.current !== count) void reload();
    previousCount.current = count;
  }, [count, focused, reload]);

  if (!items && error) return <ErrorState message={error} onRetry={reload} />;
  if (!items) return <ListSkeleton />;

  return (
    <FlatList
      data={items}
      keyExtractor={(item) => String(item.id)}
      contentContainerStyle={items.length ? undefined : styles.emptyList}
      refreshControl={<RefreshControl refreshing={list.refreshing} tintColor={colors.accent} onRefresh={list.refresh} />}
      onEndReached={list.loadMore}
      onEndReachedThreshold={0.5}
      ListFooterComponent={list.loadingMore ? <ActivityIndicator color={colors.accent} style={styles.listSpinner} /> : undefined}
      ListEmptyComponent={
        <EmptyState
          icon={box === 'chats' ? 'chatbubble-ellipses-outline' : 'mail-outline'}
          text={box === 'chats' ? 'Начните переписку через кнопку нового чата' : 'Здесь будут входящие и отправленные запросы'}
        />
      }
      renderItem={({ item }) => {
        const last = item.lastMessage;
        const text = item.status === 'pending'
          ? item.requestedByMe ? 'Запрос отправлен' : 'Хочет начать переписку'
          : last ? (last.senderId === me?.id ? 'Вы: ' : '') + last.body : 'Напишите первое сообщение';
        return (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push({ pathname: '/messages/[id]', params: { id: String(item.id) } })}
            style={styles.row}
          >
            <Avatar user={item.person} size={46} />
            <View style={styles.rowContent}>
              <Text style={styles.name} numberOfLines={1}>{item.person.displayName}</Text>
              <Text style={item.unreadCount ? styles.unreadPreview : styles.preview} numberOfLines={1}>{text}</Text>
            </View>
            <View style={styles.rowMeta}>
              <Text style={styles.time}>{timeAgo(item.updatedAt)}</Text>
              {item.unreadCount > 0 ? (
                <Text style={styles.count}>{item.unreadCount > 99 ? '99+' : item.unreadCount}</Text>
              ) : null}
            </View>
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.lg },
  title: { color: colors.text, fontSize: font.xxl, fontWeight: '800' },
  compose: {
    width: 44, height: 44, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.accent, borderRadius: radius.md,
  },
  panels: { flexDirection: 'row', paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.xs },
  tab: {
    flexGrow: 1, minHeight: 40, justifyContent: 'center', alignItems: 'center',
    paddingHorizontal: space.xs, borderRadius: radius.md, backgroundColor: colors.surface,
  },
  activeTab: { backgroundColor: colors.surfaceRaised, borderColor: colors.accent, borderWidth: 1 },
  tabLabel: { color: colors.textMuted, fontSize: font.sm, fontWeight: '600' },
  activeTabLabel: { color: colors.accent },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border,
  },
  rowContent: { flex: 1, gap: space.xs },
  rowMeta: { alignItems: 'flex-end', gap: space.xs },
  name: { color: colors.text, fontSize: font.md, fontWeight: '700' },
  preview: { color: colors.textMuted, fontSize: font.sm },
  unreadPreview: { color: colors.text, fontSize: font.sm, fontWeight: '600' },
  time: { color: colors.textMuted, fontSize: font.xs },
  count: {
    color: colors.onAccent, backgroundColor: colors.accent, textAlign: 'center',
    minWidth: 20, paddingHorizontal: space.xs, borderRadius: radius.pill, fontSize: font.xs, fontWeight: '700',
  },
  emptyList: { flexGrow: 1 },
  listSpinner: { margin: space.lg },
});
