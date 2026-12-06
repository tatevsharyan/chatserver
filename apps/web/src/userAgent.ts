type Rule = [RegExp, string];

// Order matters: most browsers also claim to be Safari, Chrome and Mozilla.
const BROWSERS: Rule[] = [
  [/Edg\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
  [/curl\//, 'curl'],
  [/node|undici/i, 'Node.js'],
];
const SYSTEMS: Rule[] = [
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Windows/, 'Windows'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

const match = (rules: Rule[], ua: string) => rules.find(([re]) => re.test(ua))?.[1];

/**
 * "Chrome on macOS" from a User-Agent string: a rough guess for the Sessions
 * screen (the full string is in the tooltip).
 */
export function describeBrowser(ua: string | null): string {
  if (!ua) return 'Unknown browser';
  const browser = match(BROWSERS, ua) ?? 'Unknown browser';
  const os = match(SYSTEMS, ua);
  return os ? `${browser} on ${os}` : browser;
}
