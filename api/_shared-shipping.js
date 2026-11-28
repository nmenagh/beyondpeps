// Free shipping when the customer already has a paid, not-yet-shipped order at our shared
// fulfillment location. Server-side only: credentials come from env vars and are never sent
// to the browser. Read-only: the only request made is one filtered SELECT.
//
// Off unless SHARED_FULFILLMENT_ENABLED=true. Any error or timeout means "no match", so
// checkout always falls back to normal shipping prices.
//
// Env vars:
//   SHARED_FULFILLMENT_ENABLED   "true" to turn on
//   SHARED_FULFILLMENT_URL       https://<ref>.supabase.co
//   SHARED_FULFILLMENT_ANON_KEY  public anon key (needed with the staff login)
//   SHARED_FULFILLMENT_EMAIL     staff login email    } option A: a fulfillment staff login
//   SHARED_FULFILLMENT_PASSWORD  staff login password }
//   SHARED_FULFILLMENT_KEY       option B: service role key (used only if no staff login is set)

const OPEN_STATUSES = ["paid", "processing", "crypto_confirmed", "crypto_overpaid"];
const TIMEOUT_MS = 3000;

let cachedSession = null; // { token, expiresAt }

function env(name) {
  return String(process.env[name] || "").trim();
}

function normalizeName(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeZip(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 5);
}

// "Mary Ann Smith" -> { first: "mary", last: "smith" }. Suffixes like "Jr" are dropped.
function splitFullName(fullName) {
  const parts = normalizeName(fullName).split(" ").filter(Boolean)
    .filter((part) => !["jr", "sr", "ii", "iii", "iv"].includes(part));
  if (parts.length < 2) return null;
  return { first: parts[0], last: parts[parts.length - 1] };
}

function sameCustomer(order, customer) {
  const first = normalizeName(order.first).split(" ")[0];
  const lastParts = normalizeName(order.last).split(" ").filter(Boolean);
  const last = lastParts[lastParts.length - 1];
  return Boolean(first && last) &&
    first === customer.first &&
    last === customer.last &&
    normalizeZip(order.zip) === customer.zip;
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function staffToken(baseUrl, anonKey) {
  if (cachedSession && cachedSession.expiresAt > Date.now() + 60000) return cachedSession.token;
  const response = await fetchWithTimeout(`${baseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email: env("SHARED_FULFILLMENT_EMAIL"), password: env("SHARED_FULFILLMENT_PASSWORD") })
  });
  if (!response.ok) throw new Error(`login failed (${response.status})`);
  const data = await response.json();
  cachedSession = { token: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return cachedSession.token;
}

async function authHeaders(baseUrl) {
  const anonKey = env("SHARED_FULFILLMENT_ANON_KEY");
  if (env("SHARED_FULFILLMENT_EMAIL") && env("SHARED_FULFILLMENT_PASSWORD") && anonKey) {
    return { apikey: anonKey, Authorization: `Bearer ${await staffToken(baseUrl, anonKey)}` };
  }
  const key = env("SHARED_FULFILLMENT_KEY");
  if (key) return { apikey: key, Authorization: `Bearer ${key}` };
  return null;
}

function isEnabled() {
  return env("SHARED_FULFILLMENT_ENABLED").toLowerCase() === "true" && Boolean(env("SHARED_FULFILLMENT_URL"));
}

// Returns true only when a matching paid, unshipped order exists. Never throws.
async function hasOpenSharedOrder(address = {}) {
  if (!isEnabled()) return false;
  const name = splitFullName(address.name);
  const zip = normalizeZip(address.zip);
  if (!name || zip.length !== 5) return false;

  try {
    const baseUrl = env("SHARED_FULFILLMENT_URL").replace(/\/+$/, "");
    const headers = await authHeaders(baseUrl);
    if (!headers) return false;

    const params = new URLSearchParams();
    params.set("select", "first:shipping_address->>firstName,last:shipping_address->>lastName,zip:shipping_address->>zip");
    params.set("status", `in.(${OPEN_STATUSES.join(",")})`);
    params.set("is_prelaunch_test", "eq.false");
    params.set("shipping_address->>zip", `like.${zip}*`);
    params.set("limit", "50");

    const response = await fetchWithTimeout(`${baseUrl}/rest/v1/orders?${params}`, { method: "GET", headers });
    if (!response.ok) {
      if (response.status === 401) cachedSession = null;
      console.warn("shared fulfillment check unavailable", response.status);
      return false;
    }
    const rows = await response.json();
    return Array.isArray(rows) && rows.some((row) => sameCustomer(row, { ...name, zip }));
  } catch (error) {
    console.warn("shared fulfillment check failed", error.message);
    return false;
  }
}

module.exports = { hasOpenSharedOrder, splitFullName, sameCustomer, normalizeZip, OPEN_STATUSES };
