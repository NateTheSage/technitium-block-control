// background/errors.js
// Fehler mit einem Übersetzungsschlüssel, damit das Popup sie in der gewählten Sprache anzeigt.

export function localizedError(key, message, args) {
  return Object.assign(new Error(message), { key, args });
}

export function errorResponse(e) {
  return { error: e.message || String(e), errorKey: e.key, errorArgs: e.args };
}
