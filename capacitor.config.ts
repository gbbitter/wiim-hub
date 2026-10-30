import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'nl.gijsbitter.wiimhub',
  appName: 'Draaiknop',
  webDir: 'dist',
  android: {
    // De WiiM en radiodatabases worden via de native plugin aangesproken;
    // de webview zelf blijft op https.
    allowMixedContent: false,
  },
};

export default config;
