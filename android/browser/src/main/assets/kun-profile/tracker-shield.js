/* Local-only request blocking for the embedded Gecko profile. No network updates or other lists. */
(function (root) {
  "use strict";

  const SECTIONS = new Set(["core", "block", "cloak", "rules", "allow"]);
  const RESOURCE_BITS = Object.freeze({
    script: 1,
    image: 2,
    xmlhttprequest: 4,
    ping: 8,
    sub_frame: 16,
    media: 32,
    font: 64,
    stylesheet: 128,
    websocket: 256,
    other: 512,
  });
  const TRACKED_TYPES = new Set(Object.keys(RESOURCE_BITS));
  const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "CONNECT"]);

  function parseList(text) {
    if (typeof text !== "string" || !text.length) throw new Error("empty ruleset");
    const parsed = { core: new Set(), block: new Set(), cloak: new Set(), rules: [], allow: [] };
    let section = "";
    const seenSections = new Set();
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (SECTIONS.has(line)) {
        section = line;
        seenSections.add(line);
        continue;
      }
      if (!section) throw new Error(`rule before section at line ${i + 1}`);
      if (section === "core" || section === "block" || section === "cloak") {
        const host = normalizeDomain(line);
        if (!host) throw new Error(`invalid domain at line ${i + 1}`);
        parsed[section].add(host);
      } else {
        const rule = parseFilterRule(line);
        if (!rule) throw new Error(`invalid filter rule at line ${i + 1}`);
        parsed[section].push(rule);
      }
    }
    for (const name of SECTIONS) if (!seenSections.has(name)) throw new Error(`missing ${name} section`);
    if (!parsed.core.size && !parsed.block.size && !parsed.cloak.size && !parsed.rules.length) {
      throw new Error("ruleset contains no blocking rules");
    }
    return parsed;
  }

  function normalizeDomain(value) {
    const host = String(value || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    if (!host || host.length > 253 || !/^[a-z0-9_.-]+$/.test(host) || host.includes("..")) return "";
    return host;
  }

  function parseFilterRule(line) {
    const columns = line.split("\t");
    const pattern = (columns.shift() || "").trim();
    if (!pattern) return null;
    let typeMask = null;
    const domains = [];
    const methods = [];
    for (const raw of columns) {
      const value = raw.trim();
      if (!value) continue;
      if (typeMask === null && /^\d+$/.test(value)) {
        typeMask = Number(value);
        continue;
      }
      const tokens = value.split("|").map(token => token.trim()).filter(Boolean);
      if (tokens.length && tokens.every(token => METHODS.has(token.toUpperCase()))) {
        methods.push(...tokens.map(token => token.toUpperCase()));
      } else {
        for (const token of tokens) {
          const domain = normalizeDomain(token);
          if (domain) domains.push(domain);
        }
      }
    }
    return {
      pattern,
      regex: compileFilter(pattern),
      typeMask,
      types: typeMask === null || typeMask === 0 ? null : typesForMask(typeMask),
      domains: domains.length ? domains : null,
      methods: methods.length ? new Set(methods) : null,
    };
  }

  function typesForMask(mask) {
    if (!Number.isSafeInteger(mask) || mask < 0) throw new Error("invalid resource type mask");
    return new Set(Object.entries(RESOURCE_BITS).filter(([, bit]) => (mask & bit) !== 0).map(([type]) => type));
  }

  // The supplied file uses URL-filter tokens: || host anchor, | URL boundary,
  // * wildcard, and ^ separator. Unanchored fragments are substring matches.
  function compileFilter(source) {
    let text = source;
    const hostAnchored = text.startsWith("||");
    if (hostAnchored) text = text.slice(2);
    const leftAnchored = !hostAnchored && text.startsWith("|");
    if (leftAnchored) text = text.slice(1);
    const rightAnchored = text.endsWith("|");
    if (rightAnchored) text = text.slice(0, -1);
    let out = "";
    for (const char of text) {
      if (char === "*") out += ".*";
      else if (char === "^") out += "(?:[^a-zA-Z0-9_.%-]|$)";
      else out += char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    }
    if (hostAnchored) out = "^[a-z][a-z0-9+.-]*:\\/\\/(?:[^/?#]*\\.)?" + out;
    else if (leftAnchored) out = "^" + out;
    if (rightAnchored) out += "$";
    try { return new RegExp(out, "i"); }
    catch (_) { throw new Error("invalid URL pattern"); }
  }

  function hostFromUrl(value) {
    try { return new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, ""); }
    catch (_) { return ""; }
  }

  function domainMatches(host, domain) {
    return Boolean(host && domain && (host === domain || host.endsWith("." + domain)));
  }

  function domainSetMatches(host, domains) {
    if (!host) return false;
    let candidate = host;
    while (candidate) {
      if (domains.has(candidate)) return true;
      const dot = candidate.indexOf(".");
      candidate = dot < 0 ? "" : candidate.slice(dot + 1);
    }
    return false;
  }

  // No public-suffix or extra-domain list is bundled. Treat directly related
  // hosts as same-site; distinct sibling subdomains conservatively count as third-party.
  function isThirdParty(requestHost, initiatorHost) {
    if (!requestHost || !initiatorHost) return false;
    return !domainMatches(requestHost, initiatorHost) && !domainMatches(initiatorHost, requestHost);
  }

  function ruleApplies(rule, details, requestHost, initiatorHost) {
    const type = String(details.type || "other");
    if (!TRACKED_TYPES.has(type) || !rule.regex.test(String(details.url || ""))) return false;
    if (rule.types && rule.types.size && !rule.types.has(type)) return false;
    if (rule.types && !rule.types.size) return false;
    if (rule.methods && !rule.methods.has(String(details.method || "GET").toUpperCase())) return false;
    if (rule.domains && !rule.domains.some(domain => domainMatches(initiatorHost, domain))) return false;
    return true;
  }

  function createMatcher(parsed) {
    return function shouldBlock(details) {
      if (!details || !/^https?:/i.test(String(details.url || ""))) return false;
      const type = String(details.type || "other");
      if (!TRACKED_TYPES.has(type)) return false; // Main-frame navigation is intentionally not blocked.
      const requestHost = hostFromUrl(details.url);
      const initiatorUrl = details.documentUrl || details.originUrl || details.initiator || "";
      const initiatorHost = hostFromUrl(initiatorUrl);
      const thirdParty = isThirdParty(requestHost, initiatorHost);

      // allow is an explicit, higher-priority exception to every blocking section.
      if (parsed.allow.some(rule => ruleApplies(rule, details, requestHost, initiatorHost))) return false;
      if (domainSetMatches(requestHost, parsed.cloak)) return true;
      if (thirdParty && domainSetMatches(requestHost, parsed.core)) return true;
      if (thirdParty && domainSetMatches(requestHost, parsed.block)) return true;
      return parsed.rules.some(rule => ruleApplies(rule, details, requestHost, initiatorHost));
    };
  }

  function install(parsed, webRequest) {
    if (!webRequest || !webRequest.onBeforeRequest || typeof webRequest.onBeforeRequest.addListener !== "function") {
      throw new Error("blocking webRequest API unavailable");
    }
    const matches = createMatcher(parsed);
    const listener = details => matches(details) ? { cancel: true } : {};
    webRequest.onBeforeRequest.addListener(
      listener,
      { urls: ["http://*/*", "https://*/*"] },
      ["blocking"],
    );
    return listener;
  }

  const api = Object.freeze({
    parseList,
    parseFilterRule,
    compileFilter,
    createMatcher,
    install,
    domainMatches,
    isThirdParty,
    RESOURCE_BITS,
    TRACKED_TYPES,
  });
  root.KunTrackerShield = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
