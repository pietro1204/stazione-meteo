# Meteo SA6 Plus – app Android (PWA)

Mostra i dati della tua stazione Sainlogic SA6 Plus in schede e grafici (temperatura, umidità, pressione, vento, pioggia, UV, radiazione), li archivia sul telefono e li salva in automatico su Google Drive. Su un nuovo dispositivo li ripristini con un tocco.

## Come funziona
- La SA6 Plus usa l'app Weatherseed e non ha un'API locale documentata, quindi l'app legge i dati da **Wunderground** (la stazione deve già caricare lì).
- Ogni N minuti (default 10) l'app scarica l'ultima osservazione. All'avvio recupera anche gli ultimi 7 giorni (un dato all'ora) per riempire i buchi di quando era chiusa.
- I dati più vecchi di 14 giorni vengono compattati a un dato all'ora, così l'archivio resta leggero.
- Su Drive viene creato il file `Meteo SA6 Plus - dati.json` (visibile in "Il mio Drive"; l'app accede solo a questo file). Contiene anche ID stazione e chiave API, per ripristinare tutto su un nuovo dispositivo. Sincronizzazione automatica ogni 30 minuti e quando l'app va in background.

## Configurazione (una volta sola)

### 1. Wunderground
1. La stazione deve inviare i dati a Wunderground (ID stazione tipo `IXXXXXX`).
2. Dalla pagina https://www.wunderground.com/member/api-keys crea/copia la tua **chiave API**.

### 2. Google Drive
1. Vai su https://console.cloud.google.com e crea un progetto.
2. "API e servizi" → "Libreria" → abilita **Google Drive API**.
3. "Schermata consenso OAuth": tipo Esterno, compila nome app ed email. Poi **Pubblica l'app** ("In produzione"): lo scope `drive.file` non richiede verifica, e così l'accesso non scade dopo 7 giorni come in modalità test.
4. "Credenziali" → Crea credenziali → **ID client OAuth** → tipo "Applicazione web".
5. In "Origini JavaScript autorizzate" inserisci l'indirizzo dove ospiterai l'app (es. `https://tuonome.github.io`), senza percorso finale.
6. Copia l'ID client in `config.js`.

### 3. Pubblicare l'app (serve HTTPS)
Carica tutti i file di questa cartella su un hosting statico gratuito, per esempio GitHub Pages, Netlify (Drop) o Cloudflare Pages. Poi, da Chrome su Android, apri l'indirizzo e scegli ⋮ → **Installa app**.

### 4. Primo avvio
Tocca ⚙, inserisci ID stazione e chiave API, salva, poi "Connetti / sincronizza Drive".

## Nuovo dispositivo
Installa l'app dallo stesso indirizzo, tocca ⚙ → "Connetti / sincronizza Drive" con lo stesso account Google: dati storici e impostazioni tornano da soli.

## Limiti da sapere
- L'app registra un dato ogni N minuti solo mentre è aperta; per il resto si affida allo storico orario di Wunderground (ultimi 7 giorni). Se resta chiusa più di una settimana, ci saranno buchi.
- La riconnessione automatica a Drive può chiedere un tocco su "Drive: tocca per riconnettere" (il browser non sempre permette il rinnovo silenzioso).
- Unità metriche (°C, km/h, hPa, mm).
