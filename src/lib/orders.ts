// Pedidos: se crean desde el checkout de la web y el dueño los maneja desde el panel.
// El stock se reserva al crear el pedido y vuelve si el pedido se cancela.
import "server-only";
import type { OrderStatus } from "@prisma/client";
import { formatPrice, shippingFor, store } from "./config";
import { correoConfigured, importOrderToMiCorreo, quoteShipping } from "./correo-argentino";
import { prisma } from "./db";
import { notifyOwner } from "./wa";
import { getShop, revalidateShop } from "./shop";
import { stockKey } from "./products";

export type NewOrder = {
  name: string;
  phone: string;
  delivery: "envio" | "retiro";
  address: string;
  city: string;
  zip: string;
  zone: string; // zona de envío elegida (vacío si no hay zonas o retira)
  shippingService?: "domicilio" | "sucursal" | "";
  agencyCode?: string;
  agencyName?: string;
  payment: "mercadopago" | "transferencia" | "efectivo";
  items: { id: string; color: string; size: string; qty: number }[];
};

export class OrderError extends Error {}

// "color Negro, talle M" o "talle M" si la prenda es de un solo color.
export function itemLabel(it: { color: string; size: string }) {
  return it.color ? `color ${it.color}, talle ${it.size}` : `talle ${it.size}`;
}

export const PAYMENT_LABEL: Record<string, string> = {
  mercadopago: "Mercado Pago",
  transferencia: "Transferencia",
  efectivo: "Efectivo al retirar",
};

export function orderCode(id: number) {
  return `AD-${String(id).padStart(4, "0")}`;
}

// Código de trámite del botón de arrepentimiento.
export function withdrawalCode(id: number) {
  return `ARR-${String(id).padStart(4, "0")}`;
}

export async function createOrder(input: NewOrder) {
  const { products, settings } = await getShop();

  // Los precios salen siempre de la base, nunca de lo que manda el navegador.
  const items = input.items.map((it) => {
    const p = products.find((x) => x.id === it.id);
    if (!p || !(stockKey(it.color, it.size) in p.stock)) throw new OrderError("Una prenda del carrito ya no está disponible.");
    return { productId: p.id, name: p.name, color: it.color, size: it.size, qty: it.qty, price: p.price };
  });

  const subtotal = items.reduce((s, it) => s + it.price * it.qty, 0);
  const zones = settings.shippingZones;
  let shipping = 0;
  let shippingTbd = false;
  let shippingZone = "";
  let shippingProvider = "";
  let shippingService = "";
  let shippingAgencyCode = "";
  let shippingAgencyName = "";

  if (input.delivery === "envio") {
    const requestedService = input.shippingService === "domicilio" || input.shippingService === "sucursal" ? input.shippingService : "";
    let usedMiCorreo = false;

    if (settings.correoArgentinoEnabled && correoConfigured() && requestedService) {
      const quote = await quoteShipping({
        destinationZip: input.zip,
        subtotal,
        items: items.map((it) => ({ productId: it.productId, qty: it.qty })),
        settings,
        products,
        zone: input.zone,
      });
      const opt = quote.source === "correo_argentino" ? quote.options.find((o) => o.service === requestedService) : undefined;
      if (opt) {
        if (opt.service === "sucursal" && !input.agencyCode?.trim()) {
          throw new OrderError("Elegí la sucursal de Correo Argentino.");
        }
        shipping = opt.price;
        shippingProvider = "correo_argentino";
        shippingService = opt.service;
        shippingAgencyCode = opt.service === "sucursal" ? (input.agencyCode?.trim() ?? "") : "";
        shippingAgencyName = opt.service === "sucursal" ? (input.agencyName?.trim() ?? "") : "";
        usedMiCorreo = true;
      }
    }

    if (!usedMiCorreo) {
      // Con zonas cargadas, la zona tiene que existir. "A coordinar" deja el envío afuera del total.
      const zone = zones.length ? zones.find((z) => z.name === input.zone) : undefined;
      if (zones.length && !zone) throw new OrderError("Elegí la zona de envío.");
      const cost = shippingFor(subtotal, settings, zone?.name);
      shippingTbd = cost === null;
      shipping = cost ?? 0;
      shippingZone = zone?.name ?? "";
    }
  }
  const discount =
    input.payment === "transferencia" && settings.transferDiscount > 0
      ? Math.round((subtotal * settings.transferDiscount) / 100)
      : 0;
  const total = subtotal - discount + shipping;

  const order = await prisma.$transaction(async (tx) => {
    // Reserva el stock solo si alcanza (evita vender dos veces la última unidad).
    for (const it of items) {
      const { count } = await tx.variant.updateMany({
        where: { productId: it.productId, color: it.color, size: it.size, stock: { gte: it.qty } },
        data: { stock: { decrement: it.qty } },
      });
      if (count === 0) throw new OrderError(`No queda stock de ${it.name} ${itemLabel(it)}.`);
    }
    return tx.order.create({
      data: {
        name: input.name,
        phone: input.phone,
        delivery: input.delivery,
        address: input.delivery === "envio" ? input.address : "",
        city: input.delivery === "envio" ? input.city : "",
        zip: input.delivery === "envio" ? input.zip : "",
        shippingZone,
        shippingTbd,
        shippingProvider,
        shippingService,
        shippingAgencyCode,
        shippingAgencyName,
        payment: input.payment,
        subtotal,
        shipping,
        discount,
        total,
        stockApplied: true,
        items: { create: items },
      },
      include: { items: true },
    });
  });

  revalidateShop();
  void notifyNewOrder(order);
  return order;
}

type FullOrder = Awaited<ReturnType<typeof getOrder>> & {};

export function getOrder(id: number) {
  return prisma.order.findUnique({ where: { id }, include: { items: true } });
}

// Cambia el estado. Si se cancela, devuelve el stock; si se reactiva, lo vuelve a reservar.
export async function setOrderStatus(id: number, status: OrderStatus) {
  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id }, include: { items: true } });
    if (!order) throw new OrderError("El pedido no existe.");
    let stockApplied = order.stockApplied;
    if (status === "CANCELADO" && order.stockApplied) {
      for (const it of order.items) {
        await tx.variant.updateMany({
          where: { productId: it.productId, color: it.color, size: it.size },
          data: { stock: { increment: it.qty } },
        });
      }
      stockApplied = false;
    } else if (status !== "CANCELADO" && !order.stockApplied) {
      for (const it of order.items) {
        const { count } = await tx.variant.updateMany({
          where: { productId: it.productId, color: it.color, size: it.size, stock: { gte: it.qty } },
          data: { stock: { decrement: it.qty } },
        });
        if (count === 0) throw new OrderError(`No hay stock de ${it.name} ${itemLabel(it)} para reactivar el pedido.`);
      }
      stockApplied = true;
    }
    await tx.order.update({ where: { id }, data: { status, stockApplied } });
  });
  revalidateShop();
}

async function notifyNewOrder(order: NonNullable<FullOrder>) {
  const lines = [
    `Pedido nuevo en la web de ${store.name}: ${orderCode(order.id)}`,
    `${order.name} · wa.me/${order.phone}`,
    ...order.items.map((it) => `- ${it.qty} x ${it.name} ${itemLabel(it)}`),
    order.delivery === "envio" ? `Envío a ${order.address}, ${order.city} (${order.zip})` : "Retira en el local",
    ...(order.shippingProvider === "correo_argentino"
      ? [
          order.shippingService === "sucursal"
            ? `Correo Argentino · Sucursal: ${order.shippingAgencyName || order.shippingAgencyCode}`
            : "Correo Argentino · A domicilio",
        ]
      : []),
    ...(order.shippingZone ? [`Zona: ${order.shippingZone}${order.shippingTbd ? " (envío a coordinar, no está en el total)" : ""}`] : []),
    `Pago: ${PAYMENT_LABEL[order.payment] ?? order.payment}`,
    `Total: ${formatPrice(order.total)}`,
  ];
  await notifyOwner(lines.join("\n"));
}

// Mercado Pago avisó un pago aprobado. Marca el pedido como pagado y avisa al dueño.
// Si el pedido estaba cancelado, no lo toca: deja una nota y avisa, porque el stock ya se liberó.
export async function confirmMpPayment(orderId: number, paymentId: string, amount: number) {
  const order = await getOrder(orderId);
  if (!order || order.mpPaymentId === paymentId) return;

  const short = amount + 1 < order.total;
  const problem =
    order.status === "CANCELADO"
      ? "llegó un pago de un pedido CANCELADO: revisá si hay stock o devolvé el dinero desde Mercado Pago"
      : short
        ? `el pago (${formatPrice(amount)}) es menor al total`
        : "";
  const note = `MP pago ${paymentId}${problem ? `: ${problem}` : ""}`;

  await prisma.order.update({
    where: { id: orderId },
    data: { mpPaymentId: paymentId, notes: [order.notes, note].filter(Boolean).join("\n") },
  });
  if (!problem && order.status === "PENDIENTE") await setOrderStatus(orderId, "PAGADO");

  let trackingNote = "";
  if (!problem && order.delivery === "envio" && order.shippingProvider === "correo_argentino" && !order.trackingNumber) {
    const res = await importOrderToMiCorreo(orderId).catch(() => ({ ok: false as const, trackingNumber: undefined, error: "Error inesperado" }));
    if (res.ok && res.trackingNumber) trackingNote = ` Envío importado en MiCorreo (seguimiento: ${res.trackingNumber}).`;
    else if (res.error) trackingNote = ` No se pudo importar en MiCorreo (${res.error}); podés reintentarlo desde el panel.`;
  }

  const text = problem
    ? `Ojo con el pedido ${orderCode(orderId)}: ${problem}.`
    : `Pago aprobado en Mercado Pago: pedido ${orderCode(orderId)} de ${order.name} por ${formatPrice(amount)}. Ya está marcado como pagado.${trackingNote}`;
  await notifyOwner(text);
}
