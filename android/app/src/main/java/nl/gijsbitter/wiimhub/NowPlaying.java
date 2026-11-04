package nl.gijsbitter.wiimhub;

/**
 * Wat er nu speelt volgens de app (uit de stream of de omroep-API). De WiiM en de
 * telefoonspeler weten dat zelf vaak niet; zo krijgen de melding, het vergrendelscherm
 * en de auto (bluetooth) toch artiest en titel.
 */
final class NowPlaying {
    private NowPlaying() {}

    static volatile String title = "";
    static volatile String artist = "";
    private static volatile long at = 0;

    static void set(String t, String a) {
        title = t == null ? "" : t.trim();
        artist = a == null ? "" : a.trim();
        at = System.currentTimeMillis();
        PlaybackService.onNowPlaying();
    }

    /** Alleen geldig als de app het onlangs (binnen 10 min) heeft doorgegeven. */
    static boolean fresh() {
        return !title.isEmpty() && System.currentTimeMillis() - at < 600_000;
    }
}
