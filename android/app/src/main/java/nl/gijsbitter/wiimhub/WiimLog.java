package nl.gijsbitter.wiimhub;

import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Locale;

/**
 * Logboek van wat de WiiM doet en wat de app hem vraagt (Gijs, 22 nov 2026: blijft overslaan).
 * Zo is te zien of een hapering samenvalt met iets van de app (opdracht, zoeken) of uit de WiiM zelf komt.
 * Alleen in het geheugen, laatste 600 regels (ruim een dag bij normaal gebruik).
 */
final class WiimLog {
    private WiimLog() {}

    private static final ArrayDeque<String> lines = new ArrayDeque<>();
    private static final SimpleDateFormat FMT = new SimpleDateFormat("dd-MM HH:mm:ss", Locale.ROOT);

    static synchronized void add(String what) {
        lines.addLast(FMT.format(new Date()) + "  " + what);
        while (lines.size() > 600) lines.removeFirst();
    }

    static synchronized String text() {
        StringBuilder b = new StringBuilder();
        for (String l : lines) b.append(l).append('\n');
        return b.length() == 0 ? "(nog niets)" : b.toString();
    }
}
