import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNative } from './native';

/** Volumeknoppen van de telefoon koppelen aan de WiiM (alleen Android-app). */
interface WiimVolumePlugin {
  activate(o: { host: string; volume: number; title: string; artist: string; playing: boolean }): Promise<void>;
  deactivate(): Promise<void>;
  addListener(event: 'volume', fn: (e: { value: number }) => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<WiimVolumePlugin>('WiimVolume');

export const hardwareVolume = {
  supported: isNative,
  activate: (o: Parameters<WiimVolumePlugin['activate']>[0]) => (isNative ? Native.activate(o).catch(() => undefined) : Promise.resolve()),
  deactivate: () => (isNative ? Native.deactivate().catch(() => undefined) : Promise.resolve()),
  onVolume: (fn: (v: number) => void) => (isNative ? Native.addListener('volume', (e) => fn(e.value)) : null),
};
