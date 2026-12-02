
import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { api, describeError } from '../lib/api';
import type { WatchRoom } from '../lib/types';
import { FeatureButton, featureStyles } from './FeatureScreen';
import { WatchTogether } from './WatchTogether';

export function ThreadWatch({ id, viewer, active, watchVideoId }: {
  id: string;
  viewer?: number;
  active: boolean;
  watchVideoId?: string;
}) {
  const [room, setRoom] = useState<WatchRoom | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const started = useRef(0);
  const revision = useRef(0);
  const [error, setError] = useState('');
  const candidate = Number(watchVideoId);

  const change = async (task: () => Promise<{ room: WatchRoom | null }>) => {
    if (pending.current) return;
    pending.current = true;
    revision.current += 1;
    setBusy(true);
    setError('');
    try {
      const result = await task();
      revision.current += 1;
      setRoom(result.room);
    } catch (err) {
      setError(describeError(err));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!active || !Number.isSafeInteger(candidate) || candidate <= 0 || started.current === candidate) return;
    started.current = candidate;
    setExpanded(true);
    void change(() => api.startWatch(id, candidate));
  }, [active, id, candidate]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let reading = false;
    const poll = async () => {
      if (reading || pending.current) return;
      reading = true;
      const version = revision.current;
      try {
        const result = await api.watch(id);
        if (live && version === revision.current) setRoom(result.room);
      } catch {
        // The conversation screen already displays network errors.
      } finally {
        reading = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 1800);
    return () => { live = false; clearInterval(timer); };
  }, [active, id]);

  if (!room && !error) return null;
  return (
    <View style={featureStyles.row}>
      {error ? <Text style={featureStyles.error} accessibilityRole="alert">{error}</Text> : null}
      {room ? (
        <View style={{ gap: 8, width: '100%' }}>
          <FeatureButton label={expanded ? 'Свернуть просмотр' : 'Открыть совместный просмотр'}
            icon="people-outline" onPress={() => setExpanded((on) => !on)} />
          {expanded ? <WatchTogether key={room.video.id} room={room} host={viewer === room.hostId}
            active={active} busy={busy} change={(ms, playing) => change(() => api.syncWatch(id, ms, playing))}
            close={() => change(() => api.stopWatch(id))} /> : null}
        </View>
      ) : null}
    </View>
  );
}
