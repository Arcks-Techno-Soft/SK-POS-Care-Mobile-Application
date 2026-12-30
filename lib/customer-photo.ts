/** The optional customer photo, asked for right after the customer signs. */

import { Alert } from 'react-native';

import { takePhoto } from './images';
import type { PickedImage } from './types';

/**
 * Ask "Take a photo of the customer?" and return the photo, or null for Skip.
 * If the camera is cancelled or fails, the question comes back (with the
 * reason), so the signature that was just drawn is not lost.
 */
export function askCustomerPhoto(problem?: string): Promise<PickedImage | null> {
  return new Promise((resolve) => {
    Alert.alert('Take a photo of the customer?', problem, [
      { text: 'Skip', style: 'cancel', onPress: () => resolve(null) },
      {
        text: 'Take photo',
        onPress: async () => {
          try {
            const [photo] = await takePhoto();
            resolve(photo ?? (await askCustomerPhoto()));
          } catch (e) {
            resolve(
              await askCustomerPhoto((e as Error)?.message ?? 'The camera did not open. Try again.'),
            );
          }
        },
      },
    ]);
  });
}
