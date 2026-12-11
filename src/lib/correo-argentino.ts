// Integración opcional con MiCorreo (Correo Argentino): autenticación JWT,
// cotización en vivo (/rates), sucursales (/agencies) e importación de envíos (/shipping/import).
// Si no hay credenciales, está desactivado en Ajustes o la API falla/tarda, cae al costo fijo/zonas.
import "server-only";
import { DEFAULT_ORIGIN_ZIP, shippingFor, store, type Settings } from "./config";
import { prisma } from "./db";
import type { Product } from "./products";

const DEFAULT_API_URL = "https://api.correoargentino.com.ar/micorreo/v1";
const QUOTE_TIMEOUT_MS = 4500;
const AGENCIES_TTL_MS = 60 * 60 * 1000;

export type ShippingServiceType = "domicilio" | "sucursal";

export type PackageDimensions = {
  weightGrams: number;
  heightCm: number;
  widthCm: number;
  lengthCm: number;
};

export type QuoteOption = {
  service: ShippingServiceType;
  deliveredType: "D" | "S";
  productType: string;
  label: string;
  price: number;
  deliveryTimeMin?: string;
  deliveryTimeMax?: string;
};

export type ShippingQuoteResult = {
  source: "correo_argentino" | "fallback";
  originZip: string;
  destinationZip: string;
  package: PackageDimensions;
  options: QuoteOption[];
  fallbackPrice: number | null;
  fallbackTbd: boolean;
  error?: string;
};

export type CorreoAgency = {
  code: string;
  name: string;
  address: string;
  city: string;
  zip: string;
  provinceCode: string;
  phone?: string;
  hours?: string;
};

type TokenCache = { token: string; expiresAt: number; key: string };
type AgenciesCache = Record<string, { items: CorreoAgency[]; expiresAt: number }>;

const g = globalThis as typeof globalThis & {
  __caToken?: TokenCache;
  __caTokenPromise?: Promise<string>;
  __caAgencies?: AgenciesCache;
};

function apiUrl() {
  return (process.env.CORREO_ARGENTINO_API_URL || DEFAULT_API_URL).replace(/\/$/, "");
}

function envCreds() {
  const user = process.env.CORREO_ARGENTINO_USER?.trim() || "";
  const password = process.env.CORREO_ARGENTINO_PASSWORD?.trim() || "";
  const customerId = process.env.CORREO_ARGENTINO_CUSTOMER_ID?.trim() || "";
  return { user, password, customerId };
}

export function correoConfigured() {
  const { user, password, customerId } = envCreds();
  return Boolean(user && password && customerId);
}

export function resolveOriginZip(settingsOriginZip?: string) {
  if (settingsOriginZip && /^\d{4}$/.test(settingsOriginZip.trim())) return settingsOriginZip.trim();
  const envZip = process.env.CORREO_ARGENTINO_ORIGIN_CP?.trim() || "";
  if (/^\d{4}$/.test(envZip)) return envZip;
  return DEFAULT_ORIGIN_ZIP;
}

// Estima peso y medidas sin obligar a pesar cada prenda:
// 1 a 3 prendas => paquete base de 1000 g y 30x20x10 cm; más unidades escalan proporcionalmente.
export function estimatePackage(
  items: { productId: string; qty: number }[],
  products: Pick<Product, "id" | "weightGrams" | "heightCm" | "widthCm" | "lengthCm">[],
): PackageDimensions {
  let totalUnits = 0;
  let customWeight = 0;
  let unitsWithoutWeight = 0;
  let maxLength = 30;
  let maxWidth = 20;
  let maxCustomHeight = 10;

  for (const it of items) {
    const qty = Math.max(1, Math.floor(it.qty || 1));
    totalUnits += qty;
    const p = products.find((x) => x.id === it.productId);
    if (p?.weightGrams && p.weightGrams > 0) customWeight += p.weightGrams * qty;
    else unitsWithoutWeight += qty;
    if (p?.lengthCm && p.lengthCm > maxLength) maxLength = p.lengthCm;
    if (p?.widthCm && p.widthCm > maxWidth) maxWidth = p.widthCm;
    if (p?.heightCm && p.heightCm > maxCustomHeight) maxCustomHeight = p.heightCm;
  }

  let estimatedBaseWeight = 0;
  if (unitsWithoutWeight > 0) {
    estimatedBaseWeight = unitsWithoutWeight <= 3 ? 1000 : 1000 + (unitsWithoutWeight - 3) * 300;
  }

  const weightGrams = Math.min(25000, Math.max(100, Math.round(customWeight + estimatedBaseWeight || 1000)));
  const scaledHeight = totalUnits <= 3 ? 10 : 10 + (totalUnits - 3) * 3;
  const heightCm = Math.min(100, Math.max(1, Math.round(Math.max(maxCustomHeight, scaledHeight))));

  return {
    weightGrams,
    heightCm,
    widthCm: Math.min(150, Math.max(1, Math.round(maxWidth))),
    lengthCm: Math.min(150, Math.max(1, Math.round(maxLength))),
  };
}

// Mapea códigos postales argentinos de 4 dígitos al código de provincia ISO 3166-2:AR (1 letra).
export function provinceCodeFromZip(rawZip: string): string {
  const n = Number(rawZip.replace(/\D/g, "").slice(0, 4));
  if (!Number.isFinite(n) || n < 1000) return "E";
  if (n <= 1499) return "C"; // CABA
  if (n <= 1999 || (n >= 2700 && n <= 2999) || (n >= 6000 && n <= 6199) || (n >= 6400 && n <= 8199)) return "B"; // Buenos Aires
  if ((n >= 2000 && n <= 2699) || (n >= 3000 && n <= 3099) || (n >= 3550 && n <= 3599)) return "S"; // Santa Fe
  if (n >= 3100 && n <= 3299) return "E"; // Entre Ríos
  if (n >= 3300 && n <= 3399) return "N"; // Misiones
  if (n >= 3400 && n <= 3499) return "W"; // Corrientes
  if (n >= 3500 && n <= 3549) return "H"; // Chaco
  if (n >= 3600 && n <= 3699) return "P"; // Formosa
  if (n >= 3700 && n <= 3799) return "H"; // Chaco
  if (n >= 4000 && n <= 4199) return "T"; // Tucumán
  if (n >= 4200 && n <= 4399) return "G"; // Santiago del Estero
  if (n >= 4400 && n <= 4599) return "A"; // Salta
  if (n >= 4600 && n <= 4699) return "Y"; // Jujuy
  if (n >= 4700 && n <= 4799) return "K"; // Catamarca
  if (n >= 5000 && n <= 5299) return "X"; // Córdoba
  if (n >= 5300 && n <= 5399) return "F"; // La Rioja
  if (n >= 5400 && n <= 5499) return "J"; // San Juan
  if (n >= 5500 && n <= 5699) return "M"; // Mendoza
  if (n >= 5700 && n <= 5899) return "D"; // San Luis
  if (n >= 6200 && n <= 6399) return "L"; // La Pampa
  if (n >= 8200 && n <= 8399) return "Q"; // Neuquén
  if (n >= 8400 && n <= 8599) return "R"; // Río Negro
  if (n >= 9000 && n <= 9299) return "U"; // Chubut
  if (n >= 9300 && n <= 9409) return "Z"; // Santa Cruz
  if (n >= 9410 && n <= 9499) return "V"; // Tierra del Fuego
  return "B";
}

function parseExpire(raw?: string): number {
  if (raw) {
    const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed) && parsed > Date.now()) return parsed;
  }
  return Date.now() + 55 * 60 * 1000;
}

async function getToken(forceRefresh = false): Promise<string> {
  const { user, password } = envCreds();
  if (!user || !password) throw new Error("Credenciales de Correo Argentino no configuradas.");
  const base = apiUrl();
  const key = `${base}|${user}`;

  if (!forceRefresh && g.__caToken && g.__caToken.key === key && Date.now() < g.__caToken.expiresAt - 60_000) {
    return g.__caToken.token;
  }
  if (!forceRefresh && g.__caTokenPromise) return g.__caTokenPromise;

  const task = (async () => {
    const basic = Buffer.from(`${user}:${password}`).toString("base64");
    const res = await fetch(`${base}/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}` },
      signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`MiCorreo token ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { token?: string; expire?: string };
    if (!data.token) throw new Error("MiCorreo no devolvió token JWT.");
    g.__caToken = { token: data.token, expiresAt: parseExpire(data.expire), key };
    return data.token;
  })();

  g.__caTokenPromise = task;
  try {
    return await task;
  } finally {
    if (g.__caTokenPromise === task) g.__caTokenPromise = undefined;
  }
}

async function miCorreoFetch<T>(path: string, init?: RequestInit, timeoutMs = QUOTE_TIMEOUT_MS): Promise<T> {
  const base = apiUrl();
  let token = await getToken(false);

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...init?.headers,
      },
      signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    if (res.status === 401 && attempt === 0) {
      g.__caToken = undefined;
      token = await getToken(true);
      continue;
    }

    if (!res.ok) {
      throw new Error(`MiCorreo ${res.status}: ${(await res.text()).slice(0, 250)}`);
    }
    return res.json() as Promise<T>;
  }
  throw new Error("MiCorreo: no se pudo autenticar.");
}

type MiCorreoRate = {
  deliveredType?: string;
  productType?: string;
  productName?: string;
  price?: number;
  deliveryTimeMin?: string;
  deliveryTimeMax?: string;
};

export async function quoteShipping(params: {
  destinationZip: string;
  subtotal: number;
  items: { productId: string; qty: number }[];
  settings: Settings;
  products: Pick<Product, "id" | "weightGrams" | "heightCm" | "widthCm" | "lengthCm">[];
  zone?: string;
}): Promise<ShippingQuoteResult> {
  const { destinationZip, subtotal, items, settings, products, zone } = params;
  const originZip = resolveOriginZip(settings.originZip);
  const pkg = estimatePackage(items, products);
  const fallbackCost = shippingFor(subtotal, settings, zone);
  const fallbackTbd = fallbackCost === null;
  const fallback: ShippingQuoteResult = {
    source: "fallback",
    originZip,
    destinationZip,
    package: pkg,
    options: [],
    fallbackPrice: fallbackCost,
    fallbackTbd,
  };

  if (!settings.correoArgentinoEnabled || !correoConfigured() || !/^\d{4}$/.test(destinationZip)) {
    return fallback;
  }

  const { customerId } = envCreds();
  const isFree = settings.freeShippingFrom > 0 && subtotal >= settings.freeShippingFrom;

  try {
    const data = await miCorreoFetch<{ rates?: MiCorreoRate[] }>("/rates", {
      method: "POST",
      body: JSON.stringify({
        customerId,
        postalCodeOrigin: originZip,
        postalCodeDestination: destinationZip,
        dimensions: {
          weight: pkg.weightGrams,
          height: pkg.heightCm,
          width: pkg.widthCm,
          length: pkg.lengthCm,
        },
      }),
    });

    const rates = Array.isArray(data.rates) ? data.rates : [];
    const options: QuoteOption[] = [];

    for (const type of ["D", "S"] as const) {
      const matching = rates.filter((r) => r.deliveredType === type && Number.isFinite(Number(r.price)));
      if (matching.length === 0) continue;
      // Elegimos la tarifa más económica por modalidad (clásico antes que expreso si hubiera más de una).
      matching.sort((a, b) => Number(a.price) - Number(b.price));
      const best = matching[0];
      options.push({
        service: type === "D" ? "domicilio" : "sucursal",
        deliveredType: type,
        productType: best.productType || "CP",
        label:
          type === "D"
            ? `Correo Argentino a domicilio${best.productName ? ` (${best.productName})` : ""}`
            : `Correo Argentino a sucursal${best.productName ? ` (${best.productName})` : ""}`,
        price: isFree ? 0 : Math.max(0, Math.round(Number(best.price))),
        deliveryTimeMin: best.deliveryTimeMin,
        deliveryTimeMax: best.deliveryTimeMax,
      });
    }

    if (options.length === 0) {
      return { ...fallback, error: "MiCorreo no devolvió tarifas para ese código postal." };
    }

    return {
      source: "correo_argentino",
      originZip,
      destinationZip,
      package: pkg,
      options,
      fallbackPrice: fallbackCost,
      fallbackTbd,
    };
  } catch (err) {
    console.warn("[correo-argentino] fallback en cotización:", err instanceof Error ? err.message : err);
    return { ...fallback, error: "No pudimos cotizar en vivo; usamos el envío estándar." };
  }
}

type RawAgency = {
  code?: string;
  name?: string;
  phone?: string;
  hours?: string;
  location?: {
    address?: {
      streetName?: string;
      streetNumber?: string;
      city?: string;
      locality?: string;
      provinceCode?: string;
      postalCode?: string;
    };
  };
};

export async function listAgencies(zip: string): Promise<CorreoAgency[]> {
  if (!correoConfigured() || !/^\d{4}$/.test(zip)) return [];
  const { customerId } = envCreds();
  const provinceCode = provinceCodeFromZip(zip);

  const cache = (g.__caAgencies ??= {});
  const hit = cache[provinceCode];
  let agencies: CorreoAgency[];

  if (hit && Date.now() < hit.expiresAt) {
    agencies = hit.items;
  } else {
    const raw = await miCorreoFetch<RawAgency[]>(
      `/agencies?customerId=${encodeURIComponent(customerId)}&provinceCode=${encodeURIComponent(provinceCode)}`,
      { method: "GET" },
      6000,
    );
    const list = Array.isArray(raw) ? raw : [];
    agencies = list
      .filter((a) => a.code && a.name)
      .map((a) => {
        const addr = a.location?.address;
        const street = [addr?.streetName, addr?.streetNumber].filter(Boolean).join(" ").trim();
        return {
          code: String(a.code),
          name: String(a.name),
          address: street,
          city: String(addr?.locality || addr?.city || ""),
          zip: String(addr?.postalCode || ""),
          provinceCode: String(addr?.provinceCode || provinceCode),
          phone: a.phone || undefined,
          hours: a.hours || undefined,
        };
      });
    cache[provinceCode] = { items: agencies, expiresAt: Date.now() + AGENCIES_TTL_MS };
  }

  // Prioriza sucursales cuyo código postal coincida o esté más cerca del ingresado.
  const targetNum = Number(zip);
  return [...agencies].sort((a, b) => {
    const da = Math.abs((Number(a.zip) || 0) - targetNum);
    const db = Math.abs((Number(b.zip) || 0) - targetNum);
    return da - db;
  });
}

function parseStreet(raw: string) {
  const clean = raw.trim();
  const m = clean.match(/^(.*?)\s+(\d+[^\s]*)$/);
  if (m && m[1].trim()) return { streetName: m[1].trim(), streetNumber: m[2].trim() };
  return { streetName: clean || "S/N", streetNumber: "S/N" };
}

export async function importOrderToMiCorreo(orderId: number): Promise<{ ok: boolean; trackingNumber?: string; error?: string }> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) return { ok: false, error: "Pedido no encontrado." };
  if (order.delivery !== "envio") return { ok: false, error: "El pedido es para retirar en el local." };
  if (order.trackingNumber) return { ok: true, trackingNumber: order.trackingNumber };
  if (!correoConfigured()) return { ok: false, error: "Credenciales de Correo Argentino no configuradas." };

  const [settingsRow, productsRows] = await Promise.all([
    prisma.settings.findUnique({ where: { id: 1 } }),
    prisma.product.findMany({
      where: { id: { in: order.items.map((i) => i.productId) } },
      select: { id: true, weightGrams: true, heightCm: true, widthCm: true, lengthCm: true },
    }),
  ]);

  const products = productsRows.map((p) => ({
    id: p.id,
    weightGrams: p.weightGrams ?? undefined,
    heightCm: p.heightCm ?? undefined,
    widthCm: p.widthCm ?? undefined,
    lengthCm: p.lengthCm ?? undefined,
  }));
  const pkg = estimatePackage(
    order.items.map((i) => ({ productId: i.productId, qty: i.qty })),
    products,
  );
  const { customerId } = envCreds();
  const originZip = resolveOriginZip(settingsRow?.originZip);
  const extOrderId = `AD-${String(order.id).padStart(4, "0")}`;
  const originStreet = parseStreet(settingsRow?.address || "");
  const destStreet = parseStreet(order.address || "");
  const isAgency = order.shippingService === "sucursal" && Boolean(order.shippingAgencyCode);
  const fallbackEmail = settingsRow?.email?.trim() || "ventas@tienda.local";

  const payload = {
    customerId,
    extOrderId,
    orderNumber: extOrderId,
    sender: {
      name: settingsRow?.legalName?.trim() || store.name,
      phone: settingsRow?.whatsapp || order.phone,
      cellPhone: settingsRow?.whatsapp || order.phone,
      email: fallbackEmail,
      originAddress: {
        streetName: originStreet.streetName,
        streetNumber: originStreet.streetNumber,
        floor: "",
        apartment: "",
        city: settingsRow?.city?.trim() || "Entre Ríos",
        provinceCode: provinceCodeFromZip(originZip),
        postalCode: originZip,
      },
    },
    recipient: {
      name: order.name,
      phone: order.phone,
      cellPhone: order.phone,
      email: fallbackEmail,
    },
    shipping: {
      deliveryType: isAgency ? "S" : "D",
      ...(isAgency ? { agency: order.shippingAgencyCode } : {}),
      productType: "CP",
      declaredValue: Math.max(1, order.subtotal),
      weight: pkg.weightGrams,
      height: pkg.heightCm,
      length: pkg.lengthCm,
      width: pkg.widthCm,
      address: {
        streetName: destStreet.streetName,
        streetNumber: destStreet.streetNumber,
        floor: "",
        apartment: "",
        city: order.city || "",
        provinceCode: provinceCodeFromZip(order.zip),
        postalCode: order.zip,
      },
    },
  };

  try {
    const res = await miCorreoFetch<{
      trackingNumber?: string;
      tracking?: string;
      extOrderId?: string;
      createdAt?: string;
    }>("/shipping/import", {
      method: "POST",
      body: JSON.stringify(payload),
    }, 8000);

    const trackingNumber = res.trackingNumber || res.tracking || extOrderId;
    await prisma.order.update({
      where: { id: order.id },
      data: {
        shippingProvider: "correo_argentino",
        trackingNumber,
        correoExternalId: res.extOrderId || extOrderId,
        correoImportError: "",
      },
    });
    return { ok: true, trackingNumber };
  } catch (err) {
    const message = (err instanceof Error ? err.message : "Error al importar en MiCorreo").slice(0, 400);
    await prisma.order.update({
      where: { id: order.id },
      data: { correoImportError: message },
    });
    return { ok: false, error: message };
  }
}
