// URL, hostname, and domain-pattern helpers. Pure functions with no Chrome
// or storage dependencies, so they're trivially testable in isolation.

/**
 * Lowercase a hostname and drop a leading "www." so comparisons are stable.
 * @param {string} hostname
 * @returns {string}
 */
export function normalizeHost(hostname) {
  return String(hostname || "").toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
}

/**
 * Normalize a group title for identity comparison: NFKC-normalized, trimmed,
 * lowercased. Used everywhere a group is matched to a rule by name so that
 * case/width/whitespace differences never cause a managed group to be treated
 * as unmanaged (or vice versa).
 * @param {string} title
 * @returns {string}
 */
export function normalizeGroupTitle(title) {
  return String(title || "").normalize("NFKC").trim().toLowerCase();
}

/**
 * The best-known URL for a tab, preferring pendingUrl (set during navigation
 * before url is committed) so classification works on not-yet-loaded tabs.
 * @param {chrome.tabs.Tab} tab
 * @returns {string}
 */
export function getTabUrl(tab) {
  return tab?.pendingUrl || tab?.url || "";
}

/**
 * Parse a URL, returning a URL object only for http(s) schemes. Non-web
 * schemes (chrome:, file:, about:, etc.) and invalid input return null so
 * callers can skip them uniformly.
 * @param {string} url
 * @returns {URL | null}
 */
export function parseUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
}

function stripPatternScheme(domain) {
  return String(domain || "").trim().toLowerCase().replace(/^(?:\*|[a-z]+):\/\//, "");
}

/**
 * Reduce a user-entered domain pattern to a bare, comparable hostname.
 * Handles Chrome match-pattern prefixes ("*://*.github.com/*"), explicit
 * schemes and ports. Keep reading legacy entries containing paths, but
 * validate them separately on explicit save/import.
 * @param {string} domain
 * @returns {string}
 */
export function normalizeDomainPattern(domain) {
  const wanted = stripPatternScheme(domain);
  if (!wanted || wanted.startsWith("/") || /[\s@\\]/.test(wanted)) {
    return "";
  }
  try {
    const parsed = new URL("https://" + wanted);
    // Accept both "*.www.example.com" and "www.*.example.com".
    const host = normalizeHost(parsed.hostname.replace(/^\*?\./, "")).replace(/^\*\./, "");
    if (host.includes("*") || host.includes("..") || host.startsWith(".")) {
      return "";
    }
    return host;
  } catch {
    return "";
  }
}

/**
 * Whether a domain pattern includes a non-wildcard path, query, or hash
 * (e.g. "github.com/org/repo" — likely meant for urlIncludes). Trailing "/"
 * or Chrome match-pattern wildcards like "/*" are allowed.
 * @param {string} domain
 * @returns {boolean}
 */
export function domainPatternHasPath(domain) {
  return /[/?#]/.test(stripPatternScheme(domain).replace(/\/\*?$/, ""));
}

/** Whether a normalized host is a literal IPv4 or IPv6 address rather than a domain name. */
function isIpAddress(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/**
 * Common two-label public suffixes so multi-part ccTLD domains (e.g.
 * "docs.example.co.jp" and "news.yahoo.co.jp") cluster by their own site
 * rather than collapsing under "co.jp".
 */
const MULTI_PART_TLDS = new Set([
  "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp", "ed.jp", "gr.jp", "lg.jp",
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "net.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "org.nz", "govt.nz", "ac.nz",
  "co.kr", "or.kr", "go.kr", "ac.kr", "ne.kr",
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
  "com.tw", "org.tw", "edu.tw", "gov.tw",
  "com.hk", "org.hk", "edu.hk",
  "com.sg", "org.sg", "edu.sg",
  "com.br", "org.br", "gov.br",
  "co.in", "org.in", "ac.in", "gov.in",
  "co.za", "org.za",
  "com.mx",
  "co.il", "org.il"
]);

/**
 * The registrable-ish domain of a hostname: its last two labels, or last
 * three labels for common two-part public suffixes (e.g. "example.co.jp" from
 * "docs.example.co.jp"). IP addresses are returned as-is rather than being
 * sliced into a bogus last-two-labels "domain" (e.g. "1.10" from "192.168.1.10").
 * @param {string} hostname
 * @returns {string}
 */
export function registrableDomain(hostname) {
  const host = normalizeHost(hostname);
  if (isIpAddress(host)) {
    return host;
  }
  const parts = host.split(".");
  if (parts.length <= 2) {
    return host;
  }
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_TLDS.has(lastTwo)) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

/**
 * Decompose a URL into [domain, subdomain, path] sort components so the
 * apex domain (subdomain === "") sorts before its subdomains. Non-web URLs
 * return [lowercasedRawUrl, "", ""].
 * @param {string} url
 * @returns {[string, string, string]}
 */
export function urlSortParts(url) {
  const parsed = parseUrl(url || "");
  if (!parsed) {
    return [String(url || "").toLowerCase(), "", ""];
  }
  const domain = registrableDomain(parsed.hostname);
  const host = normalizeHost(parsed.hostname);
  const subdomain =
    host === domain ? "" : host.endsWith("." + domain) ? host.slice(0, -(domain.length + 1)) : host;
  const path = (parsed.pathname + parsed.search + parsed.hash).toLowerCase();
  return [domain, subdomain, path];
}

/**
 * Sort key for the "url" tab sort method: orders by domain first (so
 * subdomains of the same site cluster together), then by subdomain (with the
 * apex domain first), then by path/query/hash. Non-web URLs fall back to the
 * lowercased raw string.
 * @param {string} url
 * @returns {string}
 */
export function urlSortKey(url) {
  const [domain, subdomain, path] = urlSortParts(url);
  return path ? `${domain}|${subdomain}|${path}` : domain;
}

/**
 * Whether a hostname matches a domain pattern, including subdomains
 * ("github.com" matches "docs.github.com").
 * @param {string} hostname
 * @param {string} domain
 * @returns {boolean}
 */
export function domainMatches(hostname, domain) {
  const host = normalizeHost(hostname);
  const wanted = normalizeDomainPattern(domain);
  if (!wanted) {
    return false;
  }
  return host === wanted || host.endsWith("." + wanted);
}

/**
 * Produce a canonical key for duplicate detection based on the chosen match
 * mode. Returns null for non-web URLs so they're never treated as duplicates.
 * "exact" keeps the hostname as-is (including any leading "www."); looser
 * modes normalize away a leading "www.".
 * @param {string} url
 * @param {"exact"|"withoutHash"|"withoutHashOrQuery"} mode
 * @returns {string | null}
 */
export function normalizeDuplicateUrl(url, mode) {
  const parsed = parseUrl(url || "");
  if (!parsed) {
    return null;
  }
  parsed.protocol = parsed.protocol.toLowerCase();
  if (mode !== "exact") {
    // Trailing-dot normalization is for grouping and sorting only. Avoid
    // broadening the set of tabs that a duplicate cleanup may close.
    parsed.hostname = parsed.hostname.replace(/^www\./, "");
  }
  if (mode === "withoutHash" || mode === "withoutHashOrQuery") {
    parsed.hash = "";
  }
  if (mode === "withoutHashOrQuery") {
    parsed.search = "";
  }
  return parsed.href;
}
