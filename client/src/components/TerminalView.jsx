import { useEffect, useRef, useState } from 'react';
import { buildQueryString } from '../api.js';

/** The widest a character cell gets, and the narrowest, in pixels of font size. */
const MAX_FONT_SIZE = 14;
const MIN_FONT_SIZE = 7;
/** A monospace character is about this much of its font size wide. */
const CHARACTER_WIDTH_RATIO = 0.6;

/**
 * The console of an AFK Monitor EDJT runs hidden, drawn by xterm.js (loaded only when a console is
 * opened) from GET /api/afk-monitor/console. It's read-only, and the same size as the hidden
 * console (columns × rows), as the program draws its screen for that size; the font is sized to
 * fit the width instead, again whenever that changes (a console window being resized).
 */
export default function TerminalView({ commanderId, columns, rows }) {
  const containerRef = useRef(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isCurrent = true;
    let terminal = null;
    let eventSource = null;
    let resizeObserver = null;
    const fittingFontSize = () => {
      const width = containerRef.current.clientWidth;
      return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.floor((width - 16) / (columns * CHARACTER_WIDTH_RATIO))));
    };
    Promise.all([import('@xterm/xterm'), import('@xterm/addon-unicode-graphemes'), import('@xterm/xterm/css/xterm.css')])
      .then(([{ Terminal }, { UnicodeGraphemesAddon }]) => {
        if (!isCurrent) return;
        terminal = new Terminal({
          cols: columns,
          rows,
          fontSize: fittingFontSize(),
          fontFamily: 'Cascadia Mono, Consolas, Menlo, monospace',
          disableStdin: true,
          cursorBlink: false,
          scrollback: 5000,
          theme: { background: '#0c0e12' },
          // The Unicode width addon is one of xterm's "proposed" APIs.
          allowProposedApi: true,
        });
        // Emoji are two cells wide in the hidden console, as is one made an emoji by a variation
        // selector (AFK Monitor's ⏱️). xterm's default widths (Unicode 6) count most as one, so they
        // were squeezed into one cell and cut off, and Unicode 11's still counts ⏱️ as one; the
        // graphemes addon lays out AFK Monitor's lines exactly as the console does.
        terminal.loadAddon(new UnicodeGraphemesAddon());
        terminal.open(containerRef.current);
        resizeObserver = new ResizeObserver(() => {
          const fontSize = fittingFontSize();
          if (terminal.options.fontSize !== fontSize) terminal.options.fontSize = fontSize;
        });
        resizeObserver.observe(containerRef.current);
        eventSource = new EventSource(`/api/afk-monitor/console${buildQueryString({ commander: commanderId })}`);
        let hasOutput = false;
        eventSource.addEventListener('output', (messageEvent) => {
          hasOutput = true;
          terminal.write(JSON.parse(messageEvent.data));
        });
        // Ended: what it wrote last stays on screen.
        eventSource.addEventListener('exit', () => eventSource.close());
        eventSource.onerror = () => {
          // Refused (no console here, or logged out), or EDJT stopped: it isn't opened again.
          eventSource.close();
          if (isCurrent) setError(hasOutput ? 'Lost touch with EDJT; close this and open it again to carry on.' : 'There\'s no console to show for this journal.');
        };
      })
      .catch((loadError) => {
        if (isCurrent) setError(`Couldn't load the console: ${loadError.message}`);
      });
    return () => {
      isCurrent = false;
      resizeObserver?.disconnect();
      eventSource?.close();
      terminal?.dispose();
    };
  }, [commanderId, columns, rows]);

  return (
    <>
      {error && <div className="notice notice-warning">{error}</div>}
      <div className="terminal-view" ref={containerRef} />
    </>
  );
}
