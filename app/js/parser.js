const VALID_TYPES = new Set(['basic', 'cloze', 'mc']);

const uuid = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2);

function extname(n) {
  const m = /\.[^./\\]+$/.exec(n || '');
  return m ? m[0].toLowerCase() : '';
}

function basename(n, ext) {
  const b = String(n || '').split(/[\\/]/).pop();
  return ext && b.toLowerCase().endsWith(ext) ? b.slice(0, -ext.length) : b;
}

export function normalizeTags(rawTags) {
  if (Array.isArray(rawTags)) {
    return [...new Set(rawTags.map((t) => String(t).trim()).filter(Boolean))];
  }
  if (typeof rawTags === 'string') {
    return [
      ...new Set(
        rawTags
          .split(/[,;|]/)
          .map((t) => t.trim())
          .filter(Boolean)
      ),
    ];
  }
  return [];
}

export function normalizeOptions(rawOptions) {
  if (Array.isArray(rawOptions)) {
    return rawOptions.map((o) => String(o).trim()).filter(Boolean);
  }
  if (typeof rawOptions === 'string') {
    return rawOptions
      .split(/\s*\|\s*|\n/)
      .map((o) => o.trim())
      .filter(Boolean);
  }
  return [];
}

export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Ungültiges Karten-Objekt.');
  }
  const front = String(raw.front ?? raw.frage ?? raw.question ?? raw.vorderseite ?? '').trim();
  const back = String(raw.back ?? raw.antwort ?? raw.answer ?? raw.rueckseite ?? raw.rückseite ?? '').trim();

  if (!front || !back) {
    throw new Error('Jede Karte benötigt mindestens eine Frage (front) und eine Antwort (back).');
  }

  let type = String(raw.type ?? raw.typ ?? 'basic').trim().toLowerCase();
  if (!VALID_TYPES.has(type)) {
    if (front.includes('{{') && front.includes('}}')) {
      type = 'cloze';
    } else {
      type = 'basic';
    }
  }
  if (type === 'basic' && /\{\{.+?\}\}/.test(front)) {
    type = 'cloze';
  }

  const options = normalizeOptions(raw.options ?? raw.optionen ?? []);
  if (options.length >= 2 && type === 'basic') {
    type = 'mc';
  }

  return {
    id: raw.id ? String(raw.id) : uuid(),
    type,
    front,
    back,
    hint: String(raw.hint ?? raw.hinweis ?? '').trim(),
    explanation: String(raw.explanation ?? raw.erklaerung ?? raw.erklärung ?? raw.quelle ?? '').trim(),
    options,
    tags: normalizeTags(raw.tags ?? raw.kategorien ?? []),
  };
}

function splitCsvLine(line, delimiter) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(headerLine) {
  const counts = {
    ';': (headerLine.match(/;/g) || []).length,
    ',': (headerLine.match(/,/g) || []).length,
    '\t': (headerLine.match(/\t/g) || []).length,
  };
  let best = ';';
  let max = -1;
  for (const [delim, count] of Object.entries(counts)) {
    if (count > max) {
      max = count;
      best = delim;
    }
  }
  return max > 0 ? best : ';';
}

export function parseCsvContent(content, defaultTitle = 'Importiertes Set') {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error('Die CSV-Datei ist leer.');
  }

  const delimiter = detectDelimiter(lines[0]);
  const firstRow = splitCsvLine(lines[0], delimiter);
  const normalizedHeaders = firstRow.map((h) => h.toLowerCase().replace(/[^a-z0-9äöüß]/g, ''));

  const headerKeywords = ['frage', 'front', 'question', 'vorderseite', 'antwort', 'back', 'answer'];
  const hasHeader = normalizedHeaders.some((h) => headerKeywords.includes(h));

  const startIdx = hasHeader ? 1 : 0;
  const headerMap = hasHeader
    ? normalizedHeaders
    : ['frage', 'antwort', 'hinweis', 'erklaerung', 'tags', 'typ', 'optionen'];

  const cards = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i], delimiter);
    if (cells.every((c) => !c)) continue;

    const raw = {};
    cells.forEach((value, idx) => {
      const key = headerMap[idx];
      if (key) {
        raw[key] = value;
      }
    });
    if (raw.front || raw.frage || raw.question || raw.vorderseite) {
      cards.push(normalizeCard(raw));
    }
  }

  if (cards.length === 0) {
    throw new Error('Keine gültigen Karten in der CSV-Datei gefunden.');
  }

  return {
    title: defaultTitle,
    description: '',
    cards,
  };
}

export function parseMarkdownContent(content, defaultTitle = 'Importiertes Set') {
  const cleaned = content.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new Error('Die Markdown-/Textdatei ist leer.');
  }

  let title = defaultTitle;
  const h1Match = cleaned.match(/^#\s+(.+)$/m);
  if (h1Match) {
    title = h1Match[1].trim();
  }

  const cards = [];

  const blocks = cleaned
    .split(/^\s*---\s*$/m)
    .map((b) => b.trim())
    .filter(Boolean);

  for (const block of blocks) {
    const qMatch = block.match(
      /(?:^|\n)\s*(?:Frage|Q|Vorderseite|##\s*Frage)\s*:?\s*([\s\S]*?)(?=\n\s*(?:Antwort|A|Rückseite|Rueckseite|##\s*Antwort)\s*:?)/i
    );
    if (qMatch) {
      const rest = block.slice(qMatch.index + qMatch[0].length);
      const aMatch = rest.match(
        /^\s*(?:Antwort|A|Rückseite|Rueckseite|##\s*Antwort)\s*:?\s*([\s\S]*?)(?=\n\s*(?:Hinweis|Hint|Erklärung|Erklaerung|Explanation|Tags|Typ|Type|Optionen|Options)\s*:|$)/i
      );
      if (aMatch) {
        const front = qMatch[1].trim();
        const back = aMatch[1].trim();
        const hintMatch = block.match(/(?:^|\n)\s*(?:Hinweis|Hint)\s*:\s*(.+)/i);
        const expMatch = block.match(
          /(?:^|\n)\s*(?:Erklärung|Erklaerung|Explanation)\s*:\s*([\s\S]*?)(?=\n\s*(?:Tags|Typ|Type|Optionen|Options)\s*:|$)/i
        );
        const tagsMatch = block.match(/(?:^|\n)\s*Tags\s*:\s*(.+)/i);
        const typeMatch = block.match(/(?:^|\n)\s*(?:Typ|Type)\s*:\s*(.+)/i);
        const optMatch = block.match(/(?:^|\n)\s*(?:Optionen|Options)\s*:\s*(.+)/i);

        cards.push(
          normalizeCard({
            front,
            back,
            hint: hintMatch ? hintMatch[1].trim() : '',
            explanation: expMatch ? expMatch[1].trim() : '',
            tags: tagsMatch ? tagsMatch[1].trim() : '',
            type: typeMatch ? typeMatch[1].trim() : 'basic',
            options: optMatch ? optMatch[1].trim() : [],
          })
        );
      }
    }
  }

  if (cards.length === 0) {
    const lines = cleaned.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('::')) continue;
      const [front, back, hint] = trimmed.split('::').map((s) => s.trim());
      if (front && back) {
        cards.push(normalizeCard({ front, back, hint: hint || '' }));
      }
    }
  }

  if (cards.length === 0) {
    throw new Error(
      'Keine gültigen Karten erkannt. Nutze Blöcke mit "Frage:" / "Antwort:" (getrennt durch ---) oder "Frage :: Antwort".'
    );
  }

  return { title, description: '', cards };
}

export function parseCardsFromContent(filename, content) {
  const ext = extname(filename || '');
  const baseName = basename(filename || 'Kartenset', ext) || 'Kartenset';
  const trimmed = String(content || '').trim();

  if (!trimmed) {
    throw new Error('Der Inhalt ist leer.');
  }

  if (ext === '.json' || (!ext && (trimmed.startsWith('{') || trimmed.startsWith('[')))) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return {
        title: baseName,
        description: '',
        cards: parsed.map(normalizeCard),
      };
    }
    if (parsed && typeof parsed === 'object') {
      const rawCards = Array.isArray(parsed.cards)
        ? parsed.cards
        : Array.isArray(parsed.fragen)
          ? parsed.fragen
          : parsed.front || parsed.frage
            ? [parsed]
            : null;
      if (!rawCards) {
        throw new Error('JSON muss ein Array von Karten oder ein Objekt mit "cards": [...] sein.');
      }
      return {
        title: String(parsed.title || parsed.titel || baseName).trim(),
        description: String(parsed.description || parsed.beschreibung || '').trim(),
        cards: rawCards.map(normalizeCard),
      };
    }
  }

  if (ext === '.csv' || ext === '.tsv') {
    return parseCsvContent(trimmed, baseName);
  }

  if (ext === '.md' || ext === '.txt') {
    return parseMarkdownContent(trimmed, baseName);
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseCardsFromContent('import.json', trimmed);
  }
  if (/(?:Frage|Q|Vorderseite)\s*:/i.test(trimmed) || trimmed.includes('::')) {
    return parseMarkdownContent(trimmed, baseName);
  }
  return parseCsvContent(trimmed, baseName);
}
