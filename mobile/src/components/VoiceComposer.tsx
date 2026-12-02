
import { useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState,
  RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { describeError, type UploadFile } from '../lib/api';
import { FeatureButton, featureStyles } from './FeatureScreen';

export function VoiceComposer({ send, disabled }: { send: (file: UploadFile) => Promise<void>; disabled?: boolean }) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const status = useAudioRecorderState(recorder, 250);
  const [recording, setRecording] = useState(false);
  const [audio, setAudio] = useState<UploadFile | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inProgress = useRef(false);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (inProgress.current) setAudioModeAsync({ allowsRecording: false }).catch(() => {});
  }, []);

  const stop = async () => {
    if (!inProgress.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setWorking(true);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) throw new Error('Аудио не записалось');
      const ext = Platform.OS === 'web' ? 'webm' : 'm4a';
      setAudio({ uri, name: 'voice.' + ext, type: ext === 'webm' ? 'audio/webm' : 'audio/mp4' });
    } catch {
      setError('Не удалось сохранить голосовое');
    } finally {
      inProgress.current = false;
      setRecording(false);
      setWorking(false);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    }
  };

  const start = async () => {
    setWorking(true);
    setError('');
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) { setError('Разрешите доступ к микрофону'); return; }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      inProgress.current = true;
      setRecording(true);
      timer.current = setTimeout(() => { void stop(); }, 30_000);
    } catch {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      setError('Не удалось включить микрофон');
    } finally {
      setWorking(false);
    }
  };

  const upload = async () => {
    if (!audio) return;
    setError('');
    setWorking(true);
    try {
      await send(audio);
      setAudio(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setWorking(false);
    }
  };

  return (
    <View style={{ gap: 8 }}>
      {error ? <Text style={featureStyles.error}>{error}</Text> : null}
      {audio ? (
        <>
          <VoicePlayback url={audio.uri} />
          <View style={featureStyles.row}>
            <FeatureButton label="Отправить голосовое" primary onPress={upload} disabled={working || disabled} />
            <FeatureButton label="Отменить" onPress={() => setAudio(null)} disabled={working} />
          </View>
        </>
      ) : (
        <FeatureButton icon={recording ? 'stop-circle-outline' : 'mic-outline'}
          label={recording ? 'Остановить · ' + Math.floor(status.durationMillis / 1000) + ' с' : 'Записать голосовое'}
          onPress={recording ? stop : start} disabled={working || disabled} />
      )}
    </View>
  );
}

export function VoicePlayback({ url }: { url: string }) {
  const source = useRef(url).current;
  const player = useAudioPlayer(source);
  const status = useAudioPlayerStatus(player);
  return <FeatureButton label={status.playing ? 'Пауза' : 'Воспроизвести голосовое'}
    icon={status.playing ? 'pause-outline' : 'play-outline'}
    onPress={() => {
      if (status.playing) player.pause();
      else {
        if (status.didJustFinish || (status.duration > 0 && status.currentTime >= status.duration - 0.05)) {
          void player.seekTo(0).then(() => player.play());
        } else player.play();
      }
    }} />;
}

export function ReactionAudio({ url }: { url: string }) {
  const player = useAudioPlayer(url);
  useEffect(() => {
    player.play();
  }, [player]);
  return null;
}
