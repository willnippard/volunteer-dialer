// Shared parser for Qomon's contact CSV export.
//
// Qomon's export uses human-readable headers ("Qomon ID", "Mobile Phone",
// "state" for province) rather than the snake_case names our tables use.
// Unrecognized headers pass through unchanged, so an already-snake_case file
// keeps working too.
const HEADER_ALIASES: Record<string, string> = {
  "qomon id": "qomon_id",
  "first name": "first_name",
  "last name": "last_name",
  "membership status": "member_status",
  "preferred language": "preferred_language",
  "donation total": "total_donations",
  "mobile phone": "phone",
  email: "email",
  mail: "email",
  city: "city",
  riding: "riding",
  state: "province",
  // Confirmed against a real export: a single quoted cell holding
  // comma-separated values, e.g. "green party member, youth".
  tags: "tags",
};

// A quoted field can contain the field separator (a tags cell like
// "campaign donor, 9/23/26"), so a plain split(",") would silently shift every
// later column on that row. Standard RFC-4180 single-line splitter: a comma
// only ends a field outside quotes, and "" inside quotes is a literal quote.
// Real exports contain no embedded newlines, so parsing line by line is safe.
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

// Rows whose width doesn't match the header carry __malformed rather than being
// dropped here: qomon_id is the only link to a real Qomon contact, so the
// caller decides how loudly to complain instead of losing the row silently.
export function parseQomonCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const headers = parseCsvLine(lines[0]).map(
    (header) => HEADER_ALIASES[header.trim().toLowerCase()] || header.trim(),
  );

  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] || "").trim();
    });
    if (cells.length !== headers.length) row.__malformed = "true";
    return row;
  });
}
