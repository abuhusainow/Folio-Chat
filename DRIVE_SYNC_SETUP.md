# Google Drive Sync einrichten (ca. 5 Minuten)

Folio Chat synchronisiert deine Chats, Branches und Notizen **kostenlos und privat** über dein eigenes Google-Konto im versteckten Google Drive App-Ordner (`drive.appdata`).

- **Kein eigener Server nötig** — deine Daten bleiben vollständig in deinem Google Drive.
- **Minimaler Zugriff** — Folio Chat sieht ausschließlich seinen eigenen versteckten App-Ordner, niemals deine übrigen Drive-Dateien.
- **Keine Google-App-Verifizierung nötig** — im „Testing“-Modus mit dir selbst als Test User funktioniert alles sofort.

---

## Schritt 1: Kostenloses Google Cloud Projekt erstellen

1. Öffne die [Google Cloud Console](https://console.cloud.google.com/).
2. Klicke oben links auf die Projektauswahl → **Neues Projekt** (z. B. `Folio Chat Sync`) → **Erstellen**.
3. Stelle sicher, dass das neue Projekt oben links ausgewählt ist.

---

## Schritt 2: Google Drive API aktivieren

1. Öffne im Menü **APIs & Dienste → Bibliothek** (oder suche oben nach `Google Drive API`).
2. Wähle **Google Drive API** aus und klicke auf **Aktivieren**.

---

## Schritt 3: OAuth Consent Screen konfigurieren (ohne Verifizierung)

1. Öffne **APIs & Dienste → OAuth-Zustimmungsbildschirm** (bzw. **Google Auth Platform → Zielgruppe / Branding**).
2. Wähle als Nutzertyp **Extern (External)** und lasse den Veröffentlichungsstatus auf **Test (Testing)**.
3. Trage App-Name (z. B. `Folio Chat`), Support-E-Mail und Entwickler-Kontakt-E-Mail ein und speichere.
4. Unter **Bereiche (Scopes)** füge optional den Scope `https://www.googleapis.com/auth/drive.appdata` hinzu (oder speichere direkt weiter).
5. Unter **Testnutzer (Test Users)** füge deine eigene Google-E-Mail-Adresse hinzu und speichere.

> **Wichtig:** Solange die App auf **Testing** steht und deine eigene E-Mail als **Test User** eingetragen ist, brauchst du keine Google-Verifizierung.

---

## Schritt 4: OAuth Client-ID erstellen

Du hast zwei Optionen — **Variante A** (empfohlen für Google Chrome) oder **Variante B** (für Brave, Arc, Edge oder ohne Bearbeiten von `public/manifest.json`):

### Variante A: Chrome-Extension Client-ID (empfohlen für Chrome)

1. Lade die gebaute Extension einmalig unter `chrome://extensions` (Entwicklermodus aktivieren → **Entpackte Erweiterung laden** → Ordner `dist/`) und kopiere die angezeigte **Erweiterungs-ID** (32 Zeichen).
2. Öffne in der Google Cloud Console **APIs & Dienste → Anmeldedaten → + Anmeldedaten erstellen → OAuth-Client-ID**.
3. Wähle als Anwendungstyp **Chrome-Erweiterung** (Chrome Extension).
4. Füge deine **Erweiterungs-ID** unter *Element-ID* ein und klicke auf **Erstellen**.
5. Kopiere die erzeugte **Client-ID** (`....apps.googleusercontent.com`).

### Variante B: Web-Client-ID (für Brave, Arc, Edge oder ohne Manifest-Edit)

1. Öffne in der Google Cloud Console **APIs & Dienste → Anmeldedaten → + Anmeldedaten erstellen → OAuth-Client-ID**.
2. Wähle als Anwendungstyp **Webanwendung** (Web application).
3. Trage unter **Autorisierte Weiterleitungs-URIs** die Redirect-URI deiner Extension ein:
   ```text
   https://<DEINE-EXTENSION-ID>.chromiumapp.org/oauth2
   ```
   *(Du kannst diese URI auch direkt in Folio Chat unter **Google Drive Sync → Erweitert** per Klick kopieren.)*
4. Klicke auf **Erstellen** und kopiere die erzeugte **Client-ID** (`....apps.googleusercontent.com`).

---

## Schritt 5: Client-ID eintragen & Extension bauen

- **Bei Variante A (`public/manifest.json`):**
  1. Öffne `public/manifest.json` und ersetze den Platzhalter `YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com` unter `"oauth2"`:
     ```json
     "oauth2": {
       "client_id": "DEINE-ECHTE-CLIENT-ID.apps.googleusercontent.com",
       "scopes": [
         "https://www.googleapis.com/auth/drive.appdata"
       ]
     }
     ```
  2. Baue die Extension neu:
     ```bash
     npm run build:extension
     ```
- **Bei Variante B (ohne Manifest-Edit):**
  1. Baue die Extension mit `npm run build:extension` (falls noch nicht geschehen).
  2. Trage die Web-Client-ID später direkt in der Folio-Chat-UI unter **Google Drive Sync → Erweitert: Eigene OAuth Client-ID** ein.

---

## Schritt 6: Auf allen Geräten laden & verbinden

1. Öffne auf jedem Gerät `chrome://extensions` (bzw. `brave://extensions` / `edge://extensions`), aktiviere den **Entwicklermodus** und lade den Ordner `dist/` über **Entpackte Erweiterung laden** (oder klicke auf **Aktualisieren**).
   - *Hinweis für Variante A auf mehreren Geräten:* Wenn sich die Erweiterungs-ID auf einem zweiten Gerät unterscheidet, nutze entweder Variante B (Web-Client-ID mit beiden Redirect-URIs) oder hinterlege einen festen `"key"` im Manifest.
2. Öffne [gemini.google.com](https://gemini.google.com/) und aktiviere Folio Chat (`Alt+F` oder Klick auf das Extension-Icon).
3. Klicke unten in der linken Seitenleiste auf **Google Drive Sync → Mit Google verbinden** und melde dich auf jedem Gerät mit demselben Google-Konto an.

Danach synchronisiert Folio Chat deine Änderungen (neue Nachrichten, Branches, Notes und Löschungen) automatisch im Hintergrund sowie beim Zurückkehren in den Tab.
