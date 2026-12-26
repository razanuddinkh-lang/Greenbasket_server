// @ts-nocheck
import axios from "axios";

const SANDBOX_BASE = "https://sandbox.sslcommerz.com";
const LIVE_BASE = "https://securepay.sslcommerz.com";

export function sslConfig() {
  const live = String(process.env.SSLCOMMERZ_IS_LIVE || "false").trim().toLowerCase() === "true";
  const storeId = String(process.env.SSLCOMMERZ_STORE_ID || "").trim();
  const storePassword = String(process.env.SSLCOMMERZ_STORE_PASSWORD || process.env.SSLCOMMERZ_STORE_PASSWD || "").trim();
  return {
    live,
    mode: live ? "live" : "sandbox",
    storeId,
    storePassword,
    base: live ? LIVE_BASE : SANDBOX_BASE,
    configured: Boolean(storeId && storePassword)
  };
}

function credentialHint(reason = "") {
  const text = String(reason || "");
  let message = text || "SSLCommerz did not accept the payment request. Check the server payment configuration and merchant account status.";
  if (/store\s*credential|credential\s*mismatch|invalid\s*(store|credential)|authentication\s*fail|store\s*password/i.test(text)) {
    message = "SSLCommerz rejected the Store ID/Store Password. Use the API integration credentials issued for this exact store and environment. Do not use your merchant-panel login password. Sandbox credentials must be used with SSLCOMMERZ_IS_LIVE=false; live credentials require SSLCOMMERZ_IS_LIVE=true. Check for extra spaces, save the server environment variables, then restart/redeploy the API.";
  }
  const error = new Error(message);
  error.isGreenBasketSSL = true;
  return error;
}

function assertConfigured(config) {
  if (!config.configured) {
    throw new Error("SSLCommerz is not configured on the API server. Set SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD in server/.env (or the production server environment). Keep both values private.");
  }
  if (config.storeId.length > 30 || config.storePassword.length > 30) {
    throw new Error("The SSLCommerz Store ID and Store Password must match the credentials issued for your merchant store. Check that you copied the API credentials, not the merchant-panel password.");
  }
}

function handleGatewayError(error) {
  const body = error?.response?.data;
  if (body) {
    let parsed = body;
    if (typeof body === "string") {
      try { parsed = JSON.parse(body); } catch { parsed = body; }
    }
    const detail = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
    const reason = typeof parsed === "object" ? (parsed.failedreason || parsed.message || parsed.error || parsed.status || detail) : parsed;
    throw credentialHint(reason);
  }
  if (error?.code === "ECONNABORTED") throw new Error("SSLCommerz did not respond before the request timed out. Check server internet access and try again.");
  if (error?.isGreenBasketSSL) throw error;
  throw new Error(`Could not connect to SSLCommerz: ${error?.message || "unknown network error"}`);
}

export async function initializeSSL(payload) {
  const config = sslConfig();
  assertConfigured(config);

  const amount = Number(payload.total_amount);
  if (!Number.isFinite(amount) || amount < 10 || amount > 500000) {
    throw new Error("SSLCommerz checkout amount must be between ৳10.00 and ৳500,000.00.");
  }
  if (String(payload.currency || "").toUpperCase() !== "BDT") {
    throw new Error("GreenBasket online checkout must use BDT currency.");
  }

  // Append server-owned credentials last so a caller cannot override them.
  const fields = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (["store_id", "store_passwd"].includes(key) || value === undefined || value === null) continue;
    fields.set(key, key === "total_amount" ? amount.toFixed(2) : String(value));
  }
  fields.set("store_id", config.storeId);
  fields.set("store_passwd", config.storePassword);

  try {
    const response = await axios.post(`${config.base}/gwprocess/v4/api.php`, fields, {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 30000,
      maxRedirects: 0
    });
    let data = response.data;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch { /* keep the raw response for a useful error */ }
    }
    const status = String(data?.status || "").toUpperCase();
    const gatewayDetail = typeof data === "object" ? JSON.stringify(data) : String(data || "");
    if (status !== "SUCCESS" || !data?.GatewayPageURL) {
      if (/store.?credential|credential.?mismatch|authentication.?fail|invalid.?store|store.?password/i.test(gatewayDetail)) {
        throw credentialHint(gatewayDetail);
      }
      throw credentialHint(data?.failedreason || data?.message || "SSLCommerz did not return a payment page URL. Check the API Store ID, API Store Password, store activation and sandbox/live mode.");
    }
    if (!/^https:\/\//i.test(data.GatewayPageURL)) {
      throw new Error("SSLCommerz returned an invalid payment page URL. Please contact merchant support.");
    }
    return data;
  } catch (error) {
    if (error?.isGreenBasketSSL) throw error;
    return handleGatewayError(error);
  }
}

function assertGatewayApiConnection(data) {
  const connection = String(data?.APIConnect || "").toUpperCase();
  if (connection === "FAILED") {
    throw credentialHint("Store Credential Mismatch: SSLCommerz reports API Authentication Failed. Check the API Store ID/password pair and sandbox/live mode.");
  }
  if (connection === "INACTIVE") {
    throw new Error("SSLCommerz reports that this API Store ID is inactive. Contact SSLCommerz merchant support to activate the integration store.");
  }
  if (connection && connection !== "DONE") {
    throw new Error(`SSLCommerz API connection status: ${connection}. Check the merchant integration settings.`);
  }
  return data;
}

export async function validateSSL(valId) {
  const config = sslConfig();
  assertConfigured(config);
  if (!valId || String(valId).length > 100) throw new Error("SSLCommerz validation ID is missing or invalid.");
  try {
    const response = await axios.get(`${config.base}/validator/api/validationserverAPI.php`, {
      params: {
        val_id: String(valId),
        store_id: config.storeId,
        store_passwd: config.storePassword,
        format: "json"
      },
      timeout: 20000
    });
    return assertGatewayApiConnection(response.data);
  } catch (error) {
    if (error?.isGreenBasketSSL) throw error;
    return handleGatewayError(error);
  }
}

export async function querySSLBySessionKey(sessionKey) {
  const config = sslConfig();
  assertConfigured(config);
  if (!sessionKey) return null;
  try {
    const response = await axios.get(`${config.base}/validator/api/merchantTransIDvalidationAPI.php`, {
      params: {
        sessionkey: String(sessionKey),
        store_id: config.storeId,
        store_passwd: config.storePassword,
        v: 1,
        format: "json"
      },
      timeout: 20000
    });
    return assertGatewayApiConnection(response.data);
  } catch (error) {
    if (error?.isGreenBasketSSL) throw error;
    return handleGatewayError(error);
  }
}
