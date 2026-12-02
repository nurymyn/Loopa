
import { Ionicons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, font, radius, space } from '../theme';
import { BackHeader } from './BackHeader';

export function FeatureScreen({ title, children }: { title: string; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.screen}>
      <BackHeader title={title} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xl }]}>
        {children}
      </ScrollView>
    </View>
  );
}

export function FeatureButton({ label, icon, onPress, primary, disabled }: {
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.primary, (disabled || pressed) && styles.dim]}>
      {icon ? <Ionicons name={icon} size={19} color={primary ? colors.onAccent : colors.accent} /> : null}
      <Text style={[styles.buttonLabel, primary && styles.primaryLabel]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput {...props} style={[styles.input, props.style]} placeholderTextColor={colors.textFaint}
        accessibilityLabel={props.accessibilityLabel ?? label} />
    </View>
  );
}

export const featureStyles = StyleSheet.create({
  title: { color: colors.text, fontSize: font.xl, fontWeight: '700' },
  body: { color: colors.text, fontSize: font.md, lineHeight: 22 },
  note: { color: colors.textMuted, fontSize: font.sm, lineHeight: 19 },
  error: { color: colors.danger, fontSize: font.sm },
  group: { backgroundColor: colors.surface, padding: space.lg, borderRadius: radius.lg, gap: space.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: space.lg, paddingTop: space.md, gap: space.md },
  button: { minHeight: 45, backgroundColor: colors.surfaceRaised, borderRadius: radius.md, padding: space.md,
    flexDirection: 'row', gap: space.sm, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.accent },
  buttonLabel: { color: colors.text, fontSize: font.sm, fontWeight: '700', flexShrink: 1 },
  primaryLabel: { color: colors.onAccent },
  dim: { opacity: 0.65 },
  field: { gap: space.xs },
  label: { color: colors.textMuted, fontSize: font.sm, fontWeight: '600' },
  input: { minHeight: 45, borderRadius: radius.md, backgroundColor: colors.surfaceRaised, color: colors.text,
    fontSize: font.md, paddingHorizontal: space.md, paddingVertical: space.sm },
});
