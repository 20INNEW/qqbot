/**
 * Parse a model's JSON answer. Models often wrap JSON in a ```json fence; that
 * wrapper (and surrounding whitespace) is removed, but nothing else is guessed:
 * any other prose around the JSON is still a SyntaxError.
 */
export function parseModelJson(text: string): any {
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
  return JSON.parse(fenced ? fenced[1] : text.trim());
}
