// English and German for the guests' API messages and the closing days' names. The Italian text is
// the original and the key; the booking pages ask for a language with Accept-Language (public/i18n.js).
// Translations are drafts to be checked by someone fluent.

export type Lang = 'it' | 'en' | 'de';

/** The language the booking pages asked for, from Accept-Language; Italian by default. */
export function langOf(request: Request): Lang {
  const first = request.headers.get('accept-language')?.split(',')[0]?.trim().slice(0, 2).toLowerCase();
  return first === 'en' || first === 'de' ? first : 'it';
}

const fixed: Record<string, { en: string; de: string }> = {
  // Messages
  'Richiesta non valida.': { en: 'Invalid request.', de: 'Ungültige Anfrage.' },
  'Verifica anti-spam non riuscita. Ricarica la pagina e riprova.': {
    en: 'The anti-spam check failed. Reload the page and try again.',
    de: 'Die Spam-Prüfung ist fehlgeschlagen. Laden Sie die Seite neu und versuchen Sie es noch einmal.',
  },
  'Per prenotare serve il consenso al trattamento dei dati.': {
    en: 'To book, please agree to the processing of your data.',
    de: 'Für die Buchung benötigen wir Ihre Einwilligung zur Datenverarbeitung.',
  },
  'Non ci sono più posti sufficienti per questo orario in questa lingua. Scegli un altro orario o un altro giorno.': {
    en: 'There are no longer enough places at this time in this language. Please choose another time or day.',
    de: 'Zu dieser Uhrzeit sind in dieser Sprache nicht mehr genügend Plätze frei. Bitte wählen Sie eine andere Uhrzeit oder einen anderen Tag.',
  },
  'Scegli la lingua della visita.': { en: 'Please choose the language of the visit.', de: 'Bitte wählen Sie die Sprache der Führung.' },
  'Data non valida.': { en: 'Invalid date.', de: 'Ungültiges Datum.' },
  'Prenotazione non trovata.': { en: 'Booking not found.', de: 'Buchung nicht gefunden.' },
  'La visita è già iniziata o passata: non si può più annullare.': {
    en: 'The visit has already started or passed, so it can no longer be cancelled.',
    de: 'Der Besuch hat bereits begonnen oder ist vorbei und kann nicht mehr storniert werden.',
  },
  'Non trovato.': { en: 'Not found.', de: 'Nicht gefunden.' },
  'Errore del server. Riprova tra poco.': { en: 'Server error. Please try again shortly.', de: 'Serverfehler. Bitte versuchen Sie es gleich noch einmal.' },
  'Inserisci nome e cognome.': { en: 'Please enter your full name.', de: 'Bitte geben Sie Ihren Vor- und Nachnamen ein.' },
  'Indirizzo email non valido.': { en: 'Invalid email address.', de: 'Ungültige E-Mail-Adresse.' },
  'Numero di telefono non valido.': { en: 'Invalid phone number.', de: 'Ungültige Telefonnummer.' },
  'Inserisci almeno un contatto: email o telefono.': { en: 'Please enter an email or a phone number.', de: 'Bitte geben Sie eine E-Mail-Adresse oder Telefonnummer ein.' },
  'Inserisci un indirizzo email valido.': { en: 'Please enter a valid email address.', de: 'Bitte geben Sie eine gültige E-Mail-Adresse ein.' },
  'Inserisci un numero di telefono valido.': { en: 'Please enter a valid phone number.', de: 'Bitte geben Sie eine gültige Telefonnummer ein.' },
  'Data o orario non validi.': { en: 'Invalid date or time.', de: 'Ungültiges Datum oder ungültige Uhrzeit.' },
  'Scegli una degustazione.': { en: 'Please choose a tasting.', de: 'Bitte wählen Sie eine Verkostung.' },
  'Numero di persone non valido.': { en: 'Invalid number of people.', de: 'Ungültige Personenzahl.' },
  // Closing days
  'Domenica': { en: 'Sunday', de: 'Sonntag' },
  'Capodanno': { en: "New Year's Day", de: 'Neujahr' },
  'Epifania': { en: 'Epiphany', de: 'Heilige Drei Könige' },
  'Pasqua': { en: 'Easter Sunday', de: 'Ostersonntag' },
  "Lunedì dell'Angelo": { en: 'Easter Monday', de: 'Ostermontag' },
  'Festa della Liberazione': { en: 'Liberation Day', de: 'Tag der Befreiung' },
  'Festa del Lavoro': { en: 'Labour Day', de: 'Tag der Arbeit' },
  'Festa della Repubblica': { en: 'Republic Day', de: 'Tag der Republik' },
  'Ferragosto': { en: 'Ferragosto (15 August)', de: 'Mariä Himmelfahrt' },
  'Ognissanti': { en: "All Saints' Day", de: 'Allerheiligen' },
  'Immacolata Concezione': { en: 'Immaculate Conception', de: 'Mariä Empfängnis' },
  'Natale': { en: 'Christmas Day', de: 'Weihnachten' },
  'Santo Stefano': { en: "St Stephen's Day", de: 'Stephanstag' },
  'San Silvestro': { en: "New Year's Eve", de: 'Silvester' },
  'Chiusura straordinaria': { en: 'Closed', de: 'Geschlossen' },
};

// Messages with names and numbers in them (rules.ts, partyProblem).
const patterns: [RegExp, { en: string; de: string }][] = [
  [/^Per (.+) il numero di adulti deve essere tra (\d+) e (\d+)\.$/,
    { en: 'For $1 the number of adults must be between $2 and $3.', de: 'Für $1 muss die Zahl der Erwachsenen zwischen $2 und $3 liegen.' }],
  [/^(.+) è riservata agli adulti\.$/, { en: '$1 is for adults only.', de: '$1 ist nur für Erwachsene.' }],
  [/^Si può prenotare online fino a (\d+) minuti prima dell'inizio\.$/,
    { en: 'Online bookings close $1 minutes before the start.', de: 'Online-Buchungen sind bis $1 Minuten vor Beginn möglich.' }],
  [/^Online si possono prenotare al massimo (\d+) persone\. Per gruppi più numerosi, contattaci\.$/,
    { en: 'Online bookings are for up to $1 people. For larger groups, please contact us.', de: 'Online können höchstens $1 Personen buchen. Für größere Gruppen kontaktieren Sie uns bitte.' }],
];

/** The text in the given language. Text without a translation (e.g. a closing reason staff typed) stays Italian. */
export function tr(lang: Lang, italian: string): string {
  if (lang === 'it') return italian;
  const hit = fixed[italian];
  if (hit) return hit[lang];
  for (const [re, t] of patterns) if (re.test(italian)) return italian.replace(re, t[lang]);
  return italian;
}
