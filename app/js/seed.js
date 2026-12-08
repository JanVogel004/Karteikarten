export const SEED_FILES = {
  'themen/Beispiel-Thema/Willkommen.json': JSON.stringify(
    {
      title: 'Willkommen im Karteikarten-Tool',
      description: 'Kleines Starter-Set mit Beispielen für klassische Karten, Lückentexte und Multiple Choice.',
      cards: [
        {
          id: 'demo-card-1',
          type: 'basic',
          front: 'Wie funktioniert das **Spaced Repetition** Prinzip (SM-2) in diesem Tool?',
          back: 'Karten werden genau dann wiederholt, bevor man sie vergisst. Je sicherer du antwortest (*Gut* oder *Leicht*), desto größer wird das Intervall bis zur nächsten Wiederholung.',
          hint: 'Denke an die 4 Bewertungsbuttons 1–4',
          explanation: 'Alle Lernstände werden automatisch in `data/progress.json` gespeichert.',
          options: [],
          tags: ['einstieg', 'sm2'],
        },
        {
          id: 'demo-card-2',
          type: 'cloze',
          front: 'Bei einer Lückentext-Karte werden gesuchte Begriffe einfach in {{doppelte geschweifte Klammern}} gesetzt.',
          back: 'doppelte geschweifte Klammern',
          hint: 'Syntax mit {{ ... }}',
          explanation: 'Das Tool erkennt `{{...}}` automatisch als Lückentext-Karte.',
          options: [],
          tags: ['einstieg', 'vorlage'],
        },
        {
          id: 'demo-card-3',
          type: 'mc',
          front: 'Welche Dateiformate kannst du direkt in deine Themen-Ordner hochladen?',
          back: 'JSON, CSV/TSV, Markdown (.md) und Text (.txt)',
          hint: 'Alle gängigen Text- und Tabellenformate',
          explanation:
            "Unter 'Vorlagen & Upload' findest du außerdem einen fertigen KI-Prompt, um aus Skripten sofort passende Dateien zu erzeugen.",
          options: [
            'Nur .apkg Dateien',
            'JSON, CSV/TSV, Markdown (.md) und Text (.txt)',
            'Ausschließlich Word-Dokumente',
            'Nur Bilder',
          ],
          tags: ['einstieg', 'upload'],
        },
        {
          id: 'demo-card-4',
          type: 'basic',
          front: 'Welche Tastaturkürzel beschleunigen das Lernen?',
          back: '`Leertaste` = Antwort zeigen, `1–4` = Bewerten, `H` = Hinweis, `S` = Favorit, `E` = Bearbeiten',
          hint: 'Leertaste + Zifferntasten',
          explanation: 'So kannst du ganze Stapel lernen, ohne die Maus zu benutzen.',
          options: [],
          tags: ['bedienung', 'shortcuts'],
        },
      ],
    },
    null,
    2
  ),
  'data/progress.json': '{}',
  'data/stats.json': '{"totalReviews":0,"daily":{},"ratings":{"1":0,"2":0,"3":0,"4":0}}',
};
