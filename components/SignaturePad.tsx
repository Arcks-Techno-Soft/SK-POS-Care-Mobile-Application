/**
 * Full-screen signature capture modal backed by react-native-signature-canvas.
 *
 * Landscape: the app is locked to portrait, so the signer turns the phone
 * sideways (top of the phone to the left) and signs on a wide pad, like a
 * line on paper.
 *
 *  - The pad's WebView stays UPRIGHT. Android WebViews drop touches when an
 *    ancestor View is rotated, so we never rotate it. Instead the library's
 *    own `rotated` option turns the canvas 90° inside the page and maps the
 *    finger position for it. The canvas is landscape in its own layout, so
 *    the saved PNG is wide and upright.
 *  - Only the header (phone's right edge) and the buttons (phone's left edge)
 *    are rotated 90° with RN transforms, so the whole screen reads as one
 *    landscape layout once the phone is turned.
 */

import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SignatureScreen, { type SignatureViewRef } from 'react-native-signature-canvas';

import { Button } from '@/components/ui/kit';
import { saveSignaturePng } from '@/lib/signature';
import { colors, fontSize, spacing } from '@/lib/theme';

const WEB_STYLE = `
  .m-signature-pad { box-shadow: none; border: none; }
  .m-signature-pad--body { border: none; }
  .m-signature-pad--footer { display: none; margin: 0; }
  body, html { height: 100%; background: #fff; }
`;

/** Thickness (in portrait px) of the rotated header and button strips. */
const HEADER_THICKNESS = 76;
const FOOTER_THICKNESS = 70;

interface SignaturePadProps {
  visible: boolean;
  title: string;
  /** Description of who is signing, shown above the pad. */
  caption?: string;
  onCancel: () => void;
  onConfirm: (fileUri: string) => void;
}

export function SignaturePad({
  visible,
  title,
  caption,
  onCancel,
  onConfirm,
}: SignaturePadProps) {
  const ref = useRef<SignatureViewRef>(null);
  const [saving, setSaving] = useState(false);
  const { height: screenH } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Length of the strips along the phone's long side, inside the safe area.
  const stripLength = screenH - insets.top - insets.bottom;

  // The library sizes its canvas ONCE, when the WebView loads, and never
  // again. If the WebView loads before the pad has a size (e.g. while the
  // modal is still sliding in), the canvas stays 0×0 and nothing draws.
  // So only mount the pad once the modal is shown AND the pad area has a
  // real size, and give it a fresh key on every open so it never reuses
  // a stale WebView.
  const [shown, setShown] = useState(false);
  const [padReady, setPadReady] = useState(false);
  const [openCount, setOpenCount] = useState(0);

  useEffect(() => {
    if (!visible) {
      setShown(false);
      return;
    }
    setOpenCount((n) => n + 1);
    // Fallback in case onShow doesn't fire on some devices.
    const t = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(t);
  }, [visible]);

  const handleOK = async (signature: string) => {
    try {
      setSaving(true);
      const uri = await saveSignaturePng(signature);
      onConfirm(uri);
    } catch (e) {
      Alert.alert('Signature', (e as Error).message ?? 'Could not save signature.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onCancel}
      onShow={() => setShown(true)}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View
        style={[
          styles.root,
          {
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
      >
        {/* Phone's left edge = bottom of the landscape screen: buttons. */}
        <RotatedStrip thickness={FOOTER_THICKNESS} length={stripLength}>
          <View style={styles.footer}>
            <Button
              title="Clear"
              variant="secondary"
              fullWidth={false}
              onPress={() => ref.current?.clearSignature()}
              style={{ flex: 1 }}
            />
            <Button
              title="Save signature"
              loading={saving}
              fullWidth={false}
              onPress={() => ref.current?.readSignature()}
              style={{ flex: 2 }}
            />
          </View>
        </RotatedStrip>

        {/* The pad: upright WebView, canvas rotated inside it by the library. */}
        <View
          style={styles.padWrap}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setPadReady(width > 0 && height > 0);
          }}
        >
          {shown && padReady && (
            <SignatureScreen
              key={openCount}
              ref={ref}
              rotated
              onOK={handleOK}
              onEmpty={() => Alert.alert('Signature', 'Please sign before saving.')}
              webStyle={WEB_STYLE}
              backgroundColor="#FFFFFF"
              penColor="#0A0A0A"
              descriptionText=""
            />
          )}
          {/* "Sign above" line: horizontal for the signer = vertical here,
              near the phone's left edge (the signer's bottom). */}
          <View pointerEvents="none" style={styles.signLine} />
          <View pointerEvents="none" style={styles.signHintWrap}>
            <Text style={styles.signHint}>Sign above</Text>
          </View>
        </View>

        {/* Phone's right edge = top of the landscape screen: header. */}
        <RotatedStrip thickness={HEADER_THICKNESS} length={stripLength}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              {caption && (
                <Text style={styles.caption} numberOfLines={1}>
                  {caption}
                </Text>
              )}
            </View>
            <View style={styles.hint}>
              <Ionicons name="phone-landscape-outline" size={16} color={colors.inkSubtle} />
              <Text style={styles.hintText}>Turn your phone sideways to sign</Text>
            </View>
            <Pressable onPress={onCancel} hitSlop={10}>
              <Ionicons name="close" size={26} color={colors.inkMuted} />
            </Pressable>
          </View>
        </RotatedStrip>
      </View>
    </Modal>
  );
}

/**
 * A vertical strip along one long edge of the phone whose content is laid out
 * horizontally (width = `length`) and turned 90° clockwise, matching the
 * canvas rotation so it reads correctly once the phone is turned sideways.
 */
function RotatedStrip({
  thickness,
  length,
  children,
}: {
  thickness: number;
  length: number;
  children: ReactNode;
}) {
  return (
    <View style={{ width: thickness, height: length }}>
      <View
        style={{
          position: 'absolute',
          width: length,
          height: thickness,
          left: (thickness - length) / 2,
          top: (length - thickness) / 2,
          justifyContent: 'center',
          transform: [{ rotate: '90deg' }],
        }}
      >
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: colors.surface },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  title: { fontSize: fontSize.lg, fontWeight: '700', color: colors.ink },
  caption: { fontSize: fontSize.sm, color: colors.inkSubtle, marginTop: 2 },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hintText: { fontSize: fontSize.xs, color: colors.inkSubtle },
  padWrap: {
    flex: 1,
    marginVertical: spacing.xl,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: '#FFFFFF',
  },
  signLine: {
    position: 'absolute',
    left: 28,
    top: 24,
    bottom: 24,
    borderLeftWidth: 1,
    borderLeftColor: colors.lineStrong,
  },
  // Label sits just "below" the line for the signer = left of it here.
  signHintWrap: {
    position: 'absolute',
    left: 6,
    width: 20,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signHint: {
    width: 90,
    textAlign: 'center',
    fontSize: fontSize.xs,
    color: colors.inkFaint,
    transform: [{ rotate: '90deg' }],
  },
  footer: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
  },
});
