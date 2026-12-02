import { Text, type TextStyle } from 'react-native';
import { colors } from '../theme';

/** Caption text with #hashtags in bold; tapping a hashtag calls onTag. */
export function Caption({
  text,
  style,
  numberOfLines,
  onTag,
  onMention,
}: {
  text: string;
  style?: TextStyle;
  numberOfLines?: number;
  onTag?: (tag: string) => void;
  onMention?: (handle: string) => void;
}) {
  const parts = text.split(/(#[\p{L}\p{N}_]+|(?<![\p{L}\p{N}])@[a-zA-Z0-9_][a-zA-Z0-9._]{1,29}(?<!\.))/u);
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {parts.map((p, i) =>
        (p.startsWith('#') || p.startsWith('@')) && p.length > 1 ? (
          <Text key={i} style={{ fontWeight: '700', color: colors.text }} onPress={p.startsWith('@') ? () => onMention?.(p.slice(1).toLowerCase()) : () => onTag?.(p.slice(1).toLowerCase())}>
            {p}
          </Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}
