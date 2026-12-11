// Cotiza el envío en vivo con MiCorreo (Correo Argentino) o devuelve la tarifa fija/zonas de Ajustes.
import { getShop } from "@/lib/shop";
import { quoteShipping } from "@/lib/correo-argentino";

export const runtime = "nodejs";

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const zip = typeof body.zip === "string" ? body.zip.replace(/\D/g, "").slice(0, 4) : "";
  const zone = typeof body.zone === "string" ? body.zone.trim().slice(0, 60) : "";
  const rawItems = Array.isArray(body.items) ? body.items.slice(0, 30) : [];

  if (!/^\d{4}$/.test(zip)) {
    return Response.json({ error: "Ingresá un código postal válido de 4 dígitos." }, { status: 400 });
  }

  const { products, settings } = await getShop();

  let subtotal = 0;
  const items: { productId: string; qty: number }[] = [];
  for (const raw of rawItems as Record<string, unknown>[]) {
    const id = typeof raw?.id === "string" ? raw.id.trim() : "";
    const qty = Math.floor(Number(raw?.qty));
    const p = products.find((x) => x.id === id);
    if (!p || !(qty >= 1 && qty <= 20)) continue;
    subtotal += p.price * qty;
    items.push({ productId: p.id, qty });
  }

  if (items.length === 0) {
    return Response.json({ error: "El carrito está vacío." }, { status: 400 });
  }

  const quote = await quoteShipping({
    destinationZip: zip,
    subtotal,
    items,
    settings,
    products,
    zone,
  });

  return Response.json(quote);
}
