import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import type { DriverApi } from '@rentatoo/core';

Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }) });

/** Pide permiso y registra el token de notificaciones en el backend. Requiere el projectId de EAS (extra.eas.projectId) y credenciales FCM/APNs; si faltan, no hace nada. */
export async function registerPush(api: DriverApi): Promise<'ok' | 'denegado' | 'sin_proyecto' | 'error'> {
  try {
    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
    if (!projectId) return 'sin_proyecto';
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return 'denegado';
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('default', { name: 'Avisos', importance: Notifications.AndroidImportance.DEFAULT });
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api.registerPushToken(data, Platform.OS);
    return 'ok';
  } catch { return 'error'; }
}
