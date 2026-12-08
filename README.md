# Karteikarten — Online-App für PC & Handy

Eine mobil-optimierte Karteikarten- & Lern-App mit **SM-2 Spaced Repetition**, Themen-Ordnern, Vorlagen-System, Datei-Upload und Offline-Modus.

**App-Link:** https://janvogel004.github.io/Karteikarten/

## Architektur (Öffentlicher Code + Private Daten)

- **Dieses Repo (`Karteikarten`, öffentlich):** Enthält ausschließlich den App-Code unter `app/` und wird kostenlos über GitHub Pages bereitgestellt.
- **Privates Daten-Repo (`Karteikarten_daten`, privat):** Enthält ausschließlich deine Themen-Ordner (`themen/`), Fragen und Lernstände (`data/`). Die App greift direkt über die GitHub-API auf dein privates Repo zu.

## Einmalig pro Gerät: Token einrichten (Login)

1. Öffne https://github.com/settings/personal-access-tokens/new
2. **Token name:** z. B. `Karteikarten` · **Expiration:** z. B. 1 Jahr
3. **Repository access:** **Only select repositories** → `Karteikarten_daten` auswählen
4. **Permissions → Repository permissions → Contents:** **Read and write**
5. Auf **Generate token** klicken und den Token kopieren
6. Öffne https://janvogel004.github.io/Karteikarten/ (oder in der App unter **Sync & Einstellungen**) und füge den Token dort ein.

> **Sicherheitshinweis:** Teile diesen Token niemals mit anderen und speichere ihn nicht dauerhaft auf fremden bzw. öffentlichen PCs. Auf einem fremden PC kannst du ihn nach dem Lernen unter *Sync & Einstellungen → Token von Gerät entfernen* wieder löschen.

## Auf dem Handy als App installieren (PWA)

- **iPhone (Safari):** App-Link öffnen → Teilen-Symbol antippen → **„Zum Home-Bildschirm“**
- **Android (Chrome):** App-Link öffnen → Menü (`⋮`) → **„App installieren“**

Danach startet die App im Vollbild, funktioniert auch offline und synchronisiert automatisch, sobald wieder Internet verfügbar ist.

## Unterstützte Dateiformate

- **JSON:** Standard-Kartensets (`{ title, description, cards: [...] }`)
- **CSV / TSV:** Spalten wie `Frage;Antwort;Hinweis;Erklaerung;Tags;Typ;Optionen`
- **Markdown / Text (`.md`, `.txt`):** Blöcke mit `Frage:` / `Antwort:` getrennt durch `---`, oder Einzeiler `Frage :: Antwort`

## Tastaturkürzel am PC (im Lern-Modus)

- `Leertaste` / `Enter`: Karte umdrehen (Antwort zeigen)
- `1`: Nochmal · `2`: Schwer · `3`: Gut · `4`: Leicht
- `H`: Hinweis anzeigen/verbergen
- `S`: Favorit (Stern) umschalten
- `E`: Aktuelle Karte bearbeiten

## Entwicklung & Tests

```powershell
npm test
npm run serve
```
