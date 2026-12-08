export const JSON_TEMPLATE = {
  title: 'Thema / Kapitelname',
  description: 'Kurze Beschreibung dieses Kartensets',
  cards: [
    {
      type: 'basic',
      front: 'Was ist die zentrale Frage zu diesem Konzept?',
      back: 'Die präzise und verständliche Antwort.',
      hint: 'Optionaler Denkanstoß oder Stichwort',
      explanation: 'Optionale ausführliche Erklärung, Beispiel oder Quellenangabe.',
      tags: ['grundlagen', 'kapitel-1'],
    },
    {
      type: 'cloze',
      front: 'Bei der Spaced Repetition werden schwierige Karten {{häufiger}} und leichte Karten {{seltener}} abgefragt.',
      back: 'häufiger | seltener',
      hint: 'Denke an den SM-2-Algorithmus',
      explanation: 'Lückentext-Karten markieren Lücken einfach mit {{Begriff}}.',
      tags: ['lernmethode'],
    },
    {
      type: 'mc',
      front: 'Welcher HTTP-Statuscode steht für "Erfolgreich erstellt"?',
      back: '201 Created',
      options: ['200 OK', '201 Created', '204 No Content', '404 Not Found'],
      hint: '2xx Bereich für Erstellung',
      explanation: '201 Created wird zurückgegeben, wenn eine neue Ressource angelegt wurde.',
      tags: ['web', 'http'],
    },
  ],
};

export const CSV_TEMPLATE = `Frage;Antwort;Hinweis;Erklaerung;Tags;Typ;Optionen
"Was ist das Ziel von Spaced Repetition?";"Langfristiges Behalten durch Wiederholung kurz vor dem Vergessen.";"Zeitliche Abstände";"Der SM-2 Algorithmus passt das Intervall dynamisch an.";"lernmethode,grundlagen";"basic";""
"Die Hauptstadt von Österreich ist {{Wien}}.";"Wien";"Liegt an der Donau";"Wien ist gleichzeitig Bundesland und Hauptstadt.";"geografie";"cloze";""
"Welche Datenstruktur arbeitet nach dem LIFO-Prinzip?";"Stack";"Last-In, First-Out";"Ein Stack legt Elemente oben ab und nimmt sie von oben wieder herunter.";"informatik";"mc";"Queue|Stack|Heap|Graph"
`;

export const MARKDOWN_TEMPLATE = `# Thema / Kapitelname

Frage: Was ist der Unterschied zwischen Stack und Queue?
Antwort: Ein Stack arbeitet nach LIFO (Last-In, First-Out), eine Queue nach FIFO (First-In, First-Out).
Hinweis: Denke an einen Tellerstapel vs. eine Warteschlange.
Erklärung: Stacks werden z. B. für Funktionsaufrufe genutzt, Queues für Aufgabenwarteschlangen.
Tags: informatik, datenstrukturen

---

Frage: Bei der Photosynthese wird Lichtenergie in {{chemische}} Energie umgewandelt.
Antwort: chemische
Hinweis: Speicherung in Glucose
Tags: biologie
Typ: cloze

---

Frage: Schnelle Einzeiler-Syntax? :: Einfach mit doppeltem Doppelpunkt trennen :: Optionaler Hinweis
`;

export const AI_PROMPT_TEMPLATE = `Erstelle aus dem folgenden Lernmaterial strukturierte Karteikarten für mein Karteikarten-Tool.

Gib das Ergebnis ausschließlich als gültigen JSON-Codeblock in genau diesem Format aus:

\`\`\`json
{
  "title": "Titel des Themas",
  "description": "Kurze Zusammenfassung des Inhalts",
  "cards": [
    {
      "type": "basic",
      "front": "Klare, eindeutige Frage",
      "back": "Präzise, gut lernbare Antwort",
      "hint": "Kurzer Hinweis (optional, sonst leer lassen)",
      "explanation": "Ausführlichere Erklärung oder Beispiel (optional)",
      "tags": ["thema", "unterthema"]
    },
    {
      "type": "cloze",
      "front": "Ein wichtiger Merksatz mit {{Lückentext}}.",
      "back": "Lückentext",
      "hint": "Optionaler Hinweis",
      "explanation": "Kontext zum Merksatz",
      "tags": ["definition"]
    },
    {
      "type": "mc",
      "front": "Multiple-Choice-Frage?",
      "back": "Richtige Antwort",
      "options": ["Option A", "Richtige Antwort", "Option C", "Option D"],
      "hint": "Optionaler Hinweis",
      "explanation": "Warum diese Option richtig ist",
      "tags": ["quiz"]
    }
  ]
}
\`\`\`

Regeln:
1. Halte jede Karte atomar (ein Konzept pro Karte).
2. Nutze eine gute Mischung aus "basic", "cloze" (mit {{...}}) und "mc" (mit 4 Optionen, wobei "back" exakt einer der "options" entspricht).
3. Sprache: Deutsch.

Hier ist mein Lernmaterial:
[HIER DEINEN TEXT / SKRIPT EINFÜGEN]`;

export function getTemplatesPayload() {
  return {
    json: JSON.stringify(JSON_TEMPLATE, null, 2),
    csv: CSV_TEMPLATE,
    markdown: MARKDOWN_TEMPLATE,
    aiPrompt: AI_PROMPT_TEMPLATE,
  };
}
