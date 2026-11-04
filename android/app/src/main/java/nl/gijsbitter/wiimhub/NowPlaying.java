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
    static volatile String station = "";
    private static volatile long at = 0;

    static void set(String t, String a, String st) {
        title = t == null ? "" : t.trim();
        artist = a == null ? "" : a.trim();
        station = st == null ? "" : st.trim();
        at = System.currentTimeMillis();
        PlaybackService.onNowPlaying();
    }

    /** Tweede regel van de melding: "Artiest · Zender". */
    static String subline(CharSequence fallbackStation) {
        String st = station.isEmpty() && fallbackStation != null ? fallbackStation.toString() : station;
        if (artist.isEmpty()) return st;
        return st.isEmpty() ? artist : artist + " · " + st;
    }

    /** Alleen geldig als de app het onlangs (binnen 10 min) heeft doorgegeven. */
    static boolean fresh() {
        return !title.isEmpty() && System.currentTimeMillis() - at < 600_000;
    }
}
