/** Resolution & sign-off — customer signature, field-sign link, and PDF. */

import { useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';

import { AttachmentGallery } from '@/components/AttachmentGallery';
import { KeyboardAwareSheet } from '@/components/KeyboardAwareSheet';
import { SignaturePad } from '@/components/SignaturePad';
import { Section } from '@/components/ui/Section';
import { Badge, Banner, Button, Divider, Field } from '@/components/ui/kit';
import { ApiError } from '@/lib/api';
import { useApi, useAuth } from '@/lib/auth';
import { askCustomerPhoto } from '@/lib/customer-photo';
import { formatDateTime } from '@/lib/format';
import { isAdminLevel } from '@/lib/options';
import { colors, fontSize, radius, spacing } from '@/lib/theme';
import type { PickedImage, TicketDetail } from '@/lib/types';

interface Props {
  reference: string;
  ticket: TicketDetail;
  reload: () => void;
}

function errMsg(e: unknown): string {
  return e instanceof ApiError
    ? e.message
    : (e as Error)?.message ?? 'Something went wrong.';
}

export default function TicketSignoff({ reference, ticket, reload }: Props) {
  const api = useApi();
  const { user } = useAuth();
  const isManagerOrAdmin = user?.role === 'MANAGER' || isAdminLevel(user?.role);

  const resolution = ticket.resolution;
  const customerSigned = !!resolution?.customer_signed_at;
  // Third-party tickets have no signature, customer photo or field sign-off
  // link. The assignee confirms sign-off once the device name and issue info
  // are saved (the backend checks the same). The PDF is only made on
  // confirmation, so its date marks the ticket as confirmed.
  const isThirdParty = ticket.service_type === 'THIRD_PARTY_SUPPORT';
  const signoffConfirmed = isThirdParty && !!resolution?.pdf_generated_at;
  const isAssignee = ticket.assigned_engineer?.id === user?.id;
  const thirdPartyDetailsSaved =
    !!ticket.third_party_device_name?.trim() && !!ticket.third_party_issue_info?.trim();

  const serverPhotoCaptured = !!resolution?.customer_photo_captured_at;

  // The photo just taken on this device, shown while it uploads.
  const [pendingPhoto, setPendingPhoto] = useState<PickedImage | null>(null);

  // Customer signature flow: name modal -> signature pad.
  const [nameModalOpen, setNameModalOpen] = useState(false);
  const [signerName, setSignerName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [customerPadOpen, setCustomerPadOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);

  // The customer has signed: ask for the optional photo, then send both together.
  // This completes sign-off — the backend makes the PDF and closes the ticket.
  const submitCustomerSignature = async (fileUri: string) => {
    setCustomerPadOpen(false);
    const photo = await askCustomerPhoto();
    setPendingPhoto(photo);
    setBusy(true);
    setError(null);
    try {
      await api.signTicketCustomer(reference, signerName.trim(), fileUri, photo);
      setSignerName('');
      reload();
    } catch (e) {
      setPendingPhoto(null);
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmSignoff = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.confirmTicketSignoff(reference);
      reload();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const askConfirmSignoff = () => {
    Alert.alert(
      'Confirm sign-off',
      'Confirm the work is complete? This generates the service document and closes the ticket.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Confirm', onPress: confirmSignoff },
      ],
    );
  };

  const generateLink = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.fieldSignLink(reference);
      setLinkUrl(res.url);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const shareLink = async (url: string) => {
    try {
      await Share.share({
        message: `Field sign-off link for ticket ${reference}: ${url}`,
        url,
      });
    } catch {
      // user cancelled — ignore
    }
  };

  const openPdf = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.getTicketPdf(reference);
      await WebBrowser.openBrowserAsync(res.url);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setError('The resolution PDF is not ready yet. Try regenerating it.');
      } else {
        setError(errMsg(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const regeneratePdf = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.regenerateTicketPdf(reference);
      await WebBrowser.openBrowserAsync(res.url);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Resolution & sign-off">
      <View style={styles.body}>
        {error && <Banner message={error} />}

        {/* Resolution summary */}
        <View>
          <Text style={styles.label}>Resolution summary</Text>
          <Text style={styles.summary}>
            {ticket.resolution_summary?.trim() || 'No summary recorded.'}
          </Text>
        </View>

        <Divider style={{ marginVertical: spacing.sm }} />

        {/* Customer signature — not used on third-party tickets */}
        {!isThirdParty && (
          <>
            <View style={styles.signRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>Customer signature</Text>
                {customerSigned ? (
                  <Text style={styles.signedText}>
                    Signed by {resolution?.customer_signer_name ?? 'customer'} ·{' '}
                    {formatDateTime(resolution?.customer_signed_at)}
                  </Text>
                ) : (
                  <Text style={styles.pending}>
                    Capture the customer’s signature to close the ticket.
                  </Text>
                )}
              </View>
              {customerSigned && <Badge label="Signed" tone="success" />}
            </View>
            {!customerSigned && (
              <Button
                title="Capture customer signature"
                icon="create-outline"
                variant="secondary"
                loading={busy}
                onPress={() => {
                  setSignerName('');
                  setNameError(null);
                  setNameModalOpen(true);
                }}
              />
            )}

            <Divider style={{ marginVertical: spacing.sm }} />
          </>
        )}

        {/* Third-party: confirm sign-off, no signature */}
        {isThirdParty && (
          <>
            <View style={styles.signRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>Sign-off</Text>
                <Text style={styles.pending}>
                  {signoffConfirmed
                    ? 'Sign-off confirmed.'
                    : ticket.status !== 'RESOLVED'
                      ? 'Sign-off was not confirmed.'
                      : !isAssignee
                        ? 'The assigned engineer confirms sign-off.'
                        : thirdPartyDetailsSaved
                          ? 'Generates the service document and closes the ticket. No signature is needed.'
                          : 'Enter the third-party device name and issue info above and save them first.'}
                </Text>
              </View>
              {signoffConfirmed && <Badge label="Confirmed" tone="success" />}
            </View>
            {isAssignee && ticket.status === 'RESOLVED' && !signoffConfirmed && (
              <Button
                title="Confirm sign-off"
                icon="checkmark-circle-outline"
                disabled={!thirdPartyDetailsSaved}
                loading={busy}
                onPress={askConfirmSignoff}
              />
            )}

            <Divider style={{ marginVertical: spacing.sm }} />
          </>
        )}

        {/* Customer photo + field sign-off link — not used on third-party */}
        {!isThirdParty && (
          <>
            {/* Customer photo — asked for after the customer signs (read-only here) */}
            <View style={styles.signRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.label}>Customer photo</Text>
                {serverPhotoCaptured ? (
                  <Text style={styles.signedText}>
                    Captured · {formatDateTime(resolution?.customer_photo_captured_at)}
                  </Text>
                ) : pendingPhoto ? (
                  <Text style={styles.signedText}>
                    Uploading photo…
                  </Text>
                ) : (
                  <Text style={styles.pending}>
                    {customerSigned
                      ? 'No photo captured.'
                      : 'Asked for after the customer signs.'}
                  </Text>
                )}
              </View>
              {serverPhotoCaptured && <Badge label="Added" tone="success" />}
            </View>
            {pendingPhoto ? (
              <AttachmentGallery urls={[pendingPhoto.uri]} size={96} />
            ) : (
              !!resolution?.customer_photo_url && (
                <AttachmentGallery urls={[resolution.customer_photo_url]} size={96} />
              )
            )}

            <Divider style={{ marginVertical: spacing.sm }} />

            {/* Field sign-off link */}
            <Button
              title="Generate field sign-off link"
              icon="link-outline"
              variant="secondary"
              loading={busy}
              onPress={generateLink}
            />
            {!!linkUrl && (
              <View style={styles.linkBox}>
                <Text style={styles.linkText} selectable numberOfLines={2}>
                  {linkUrl}
                </Text>
                <Button
                  title="Share link"
                  icon="share-outline"
                  size="sm"
                  onPress={() => shareLink(linkUrl)}
                />
              </View>
            )}

            <Divider style={{ marginVertical: spacing.sm }} />
          </>
        )}

        {/* PDF */}
        <Button
          title="View resolution PDF"
          icon="document-text-outline"
          variant="secondary"
          loading={busy}
          onPress={openPdf}
        />
        {isManagerOrAdmin && (
          <Button
            title="Regenerate PDF"
            icon="refresh-outline"
            variant="ghost"
            size="sm"
            loading={busy}
            onPress={regeneratePdf}
          />
        )}
      </View>

      {/* Customer signer name modal */}
      <Modal
        visible={nameModalOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setNameModalOpen(false)}
      >
        <KeyboardAwareSheet>
        <Pressable style={styles.backdrop} onPress={() => setNameModalOpen(false)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.sheetTitle}>Customer sign-off</Text>
            <Text style={styles.sheetHint}>
              Enter the name of the person signing on the customer&apos;s behalf.
            </Text>
            <Field
              label="Signer name"
              value={signerName}
              onChangeText={(t) => {
                setSignerName(t);
                if (nameError) setNameError(null);
              }}
              placeholder="Full name"
              error={nameError ?? undefined}
              required
            />
            <View style={styles.sheetActions}>
              <Button
                title="Cancel"
                variant="secondary"
                fullWidth={false}
                onPress={() => setNameModalOpen(false)}
                style={{ flex: 1 }}
              />
              <Button
                title="Continue"
                fullWidth={false}
                onPress={() => {
                  if (!signerName.trim()) {
                    setNameError('Signer name is required.');
                    return;
                  }
                  setNameModalOpen(false);
                  setCustomerPadOpen(true);
                }}
                style={{ flex: 1 }}
              />
            </View>
          </Pressable>
        </Pressable>
        </KeyboardAwareSheet>
      </Modal>

      {/* Customer signature pad */}
      <SignaturePad
        visible={customerPadOpen}
        title="Customer signature"
        caption={signerName ? `Signing as ${signerName}` : undefined}
        onCancel={() => setCustomerPadOpen(false)}
        onConfirm={submitCustomerSignature}
      />

    </Section>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  label: { fontSize: fontSize.sm, fontWeight: '600', color: colors.inkSoft },
  summary: {
    fontSize: fontSize.sm,
    color: colors.inkSoft,
    lineHeight: 21,
    marginTop: 4,
  },

  signRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  signedText: { fontSize: fontSize.xs, color: colors.inkSubtle, marginTop: 3 },
  pending: { fontSize: fontSize.xs, color: colors.inkSubtle, marginTop: 3 },

  linkBox: {
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  linkText: {
    fontSize: fontSize.xs,
    color: colors.info,
    fontFamily: 'monospace',
  },

  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(10,10,10,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.xl,
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  sheetTitle: { fontSize: fontSize.lg, fontWeight: '700', color: colors.ink },
  sheetHint: { fontSize: fontSize.sm, color: colors.inkSubtle },
  sheetActions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
});
