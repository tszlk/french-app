// One KEY=value line for .env that dotenv reads back exactly: a bare value is cut at " #"
// and trimmed, so values with #, spaces or quotes are wrapped in a quote they do not contain.
export function envLine(key, value) {
  const text = String(value ?? '');
  if (!/[#\s'"`\\]/.test(text)) return `${key}=${text}`;
  // Double quotes last: inside them dotenv turns \n into a newline.
  const quote = ["'", '`', '"'].find((q) => !text.includes(q));
  if (!quote) throw new Error(`${key} cannot be written to .env safely; set it there by hand`);
  return `${key}=${quote}${text}${quote}`;
}
