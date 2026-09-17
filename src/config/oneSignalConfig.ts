export interface OneSignalConfig {
  appId: string;
  apiKey: string;
  apiBaseUrl: string;
}

export const oneSignalConfig = (): OneSignalConfig => ({
  appId: process.env.ONESIGNAL_APP_ID ?? '',
  apiKey: process.env.ONESIGNAL_API_KEY ?? '',
  apiBaseUrl: process.env.ONESIGNAL_API_BASE_URL ?? 'https://api.onesignal.com',
});
