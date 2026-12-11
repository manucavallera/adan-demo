"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CircleNotch, Lock, WhatsappLogo } from "@phosphor-icons/react";
import { useShop } from "@/components/shop";
import { useCart, cartToWhatsApp, lineLabel } from "@/components/cart";
import { imagesOf } from "@/lib/products";
import { formatPrice, shippingFor, zonePriceLabel } from "@/lib/config";
import { WaLink } from "@/components/wa-link";

type Delivery = "envio" | "retiro";
type Payment = "mercadopago" | "transferencia" | "efectivo";
type ShippingService = "domicilio" | "sucursal";
type Errors = Partial<Record<"name" | "phone" | "zone" | "shippingService" | "agency" | "address" | "city" | "zip", string>>;

type QuoteOption = {
  service: ShippingService;
  deliveredType: "D" | "S";
  productType: string;
  label: string;
  price: number;
  deliveryTimeMin?: string;
  deliveryTimeMax?: string;
};

type QuoteResponse = {
  source: "correo_argentino" | "fallback";
  options: QuoteOption[];
  fallbackPrice: number | null;
  fallbackTbd: boolean;
  error?: string;
};

type Agency = {
  code: string;
  name: string;
  address: string;
  city: string;
  zip: string;
};

const input =
  "h-12 w-full border border-line bg-surface px-4 text-base text-ink outline-none transition-colors placeholder:text-muted focus:border-ink focus-visible:ring-2 focus-visible:ring-accent";

export default function CheckoutPage() {
  const router = useRouter();
  const { lines, subtotal, clear } = useCart();
  const { products, settings } = useShop();
  const [delivery, setDelivery] = useState<Delivery>("envio");
  const [payment, setPayment] = useState<Payment>("mercadopago");
  const [serverError, setServerError] = useState("");
  const [form, setForm] = useState({ name: "", phone: "", address: "", city: "", zip: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [paying, setPaying] = useState(false);
  const [zone, setZone] = useState("");
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [shippingService, setShippingService] = useState<ShippingService | "">("");
  const [agencies, setAgencies] = useState<Agency[]>([]);
  const [loadingAgencies, setLoadingAgencies] = useState(false);
  const [agencyCode, setAgencyCode] = useState("");

  const correoLive = Boolean(settings.correoArgentinoEnabled && settings.correoOn);
  const itemsPayloadKey = lines.map((l) => `${l.id}:${l.qty}`).join(",");

  useEffect(() => {
    if (!correoLive || delivery !== "envio" || !/^\d{4}$/.test(form.zip) || lines.length === 0) {
      setQuote(null);
      setQuoting(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setQuoting(true);
      try {
        const res = await fetch("/api/shipping/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            zip: form.zip,
            zone,
            items: lines.map((l) => ({ id: l.id, qty: l.qty })),
          }),
        });
        if (!res.ok) throw new Error("quote");
        const data = (await res.json()) as QuoteResponse;
        setQuote(data);
        if (data.source === "correo_argentino" && data.options.length > 0) {
          setShippingService((prev) =>
            prev && data.options.some((o) => o.service === prev) ? prev : data.options[0].service,
          );
        } else {
          setShippingService("");
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setQuote(null);
          setShippingService("");
        }
      } finally {
        if (!ctrl.signal.aborted) setQuoting(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [correoLive, delivery, form.zip, zone, itemsPayloadKey]);

  useEffect(() => {
    if (!correoLive || delivery !== "envio" || shippingService !== "sucursal" || !/^\d{4}$/.test(form.zip)) {
      setAgencies([]);
      setAgencyCode("");
      return;
    }
    const ctrl = new AbortController();
    setLoadingAgencies(true);
    fetch(`/api/shipping/agencies?zip=${encodeURIComponent(form.zip)}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((data: { agencies?: Agency[] }) => {
        const list = Array.isArray(data.agencies) ? data.agencies : [];
        setAgencies(list);
        setAgencyCode((prev) => (prev && list.some((a) => a.code === prev) ? prev : list[0]?.code ?? ""));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) {
          setAgencies([]);
          setAgencyCode("");
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadingAgencies(false);
      });
    return () => ctrl.abort();
  }, [correoLive, delivery, shippingService, form.zip]);

  // Con zonas cargadas en Ajustes, el cliente elige la suya. "A coordinar" no suma al total.
  const zones = settings.shippingZones;
  const hasZones = zones.length > 0;
  const usingMiCorreo = delivery === "envio" && quote?.source === "correo_argentino" && quote.options.length > 0;
  const selectedMiCorreoOption = usingMiCorreo ? quote.options.find((o) => o.service === shippingService) : undefined;
  const selectedAgency = agencies.find((a) => a.code === agencyCode);

  const fallbackCost = delivery === "retiro" ? 0 : shippingFor(subtotal, settings, zone);
  const shipping = delivery === "retiro" ? 0 : selectedMiCorreoOption ? selectedMiCorreoOption.price : (fallbackCost ?? 0);
  const tbd = delivery === "envio" && !usingMiCorreo && hasZones && zone !== "" && fallbackCost === null;
  const discount =
    payment === "transferencia" && settings.transferDiscount > 0
      ? Math.round((subtotal * settings.transferDiscount) / 100)
      : 0;
  const total = subtotal - discount + shipping;

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setErrors((er) => ({ ...er, [k]: undefined }));
  };

  function validate() {
    const e: Errors = {};
    if (form.name.trim().length < 3) e.name = "Escribí tu nombre y apellido.";
    if (form.phone.replace(/\D/g, "").length < 8) e.phone = "Revisá el número, te avisamos por acá.";
    if (delivery === "envio") {
      if (!/^\d{4}$/.test(form.zip)) e.zip = "Son 4 números.";
      if (!form.city.trim()) e.city = "Falta la ciudad.";
      if (usingMiCorreo) {
        if (!selectedMiCorreoOption) e.shippingService = "Elegí cómo querés recibir el envío.";
        if (shippingService === "sucursal") {
          if (!agencyCode) e.agency = "Elegí una sucursal de Correo Argentino.";
        } else if (!form.address.trim()) {
          e.address = "Falta la dirección.";
        }
      } else {
        if (hasZones && !zone) e.zone = "Elegí tu zona.";
        if (!form.address.trim()) e.address = "Falta la dirección.";
      }
    }
    setErrors(e);
    // Lleva el foco al primer campo con error para que no tenga que buscarlo.
    const first = Object.keys(e)[0];
    if (first) document.getElementById(first)?.focus();
    return !first;
  }

  // Guarda el pedido (el servidor recalcula precios y reserva el stock) y pasa a la página de gracias.
  async function pay(e: React.FormEvent) {
    e.preventDefault();
    if (!validate()) return;
    setPaying(true);
    setServerError("");
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          delivery,
          zone: delivery === "envio" && !usingMiCorreo ? zone : "",
          shippingService: usingMiCorreo ? shippingService : "",
          agencyCode: usingMiCorreo && shippingService === "sucursal" ? agencyCode : "",
          agencyName: usingMiCorreo && shippingService === "sucursal" && selectedAgency ? `${selectedAgency.name} (${selectedAgency.address})` : "",
          payment,
          items: lines.map((l) => ({ id: l.id, color: l.color ?? "", size: l.size, qty: l.qty })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "No pudimos guardar el pedido.");
      clear();
      if (data.payUrl) window.location.href = data.payUrl;
      else router.push(`/gracias?pedido=${data.id}`);
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "No pudimos guardar el pedido.");
      setPaying(false);
    }
  }

  const waExtra = [
    form.name && `Nombre: ${form.name}`,
    delivery === "retiro"
      ? "Entrega: retiro en el local"
      : form.address && `Envío a: ${form.address}, ${form.city} (${form.zip})${zone ? ` · zona ${zone}` : ""}`,
  ]
    .filter(Boolean)
    .join("\n");

  if (lines.length === 0) {
    return (
      <main className="mx-auto flex min-h-[60dvh] max-w-3xl flex-col justify-center px-4 py-20 md:px-8">
        <h1 className="font-display text-5xl uppercase">Tu carrito está vacío</h1>
        <p className="mt-3 text-muted">Elegí una prenda y tu talle para empezar.</p>
        <Link href="/#ropa" className="mt-8 inline-flex h-13 w-fit items-center bg-accent px-7 font-semibold text-on-accent">
          Ver la ropa
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-10 md:px-8 md:py-16">
      <h1 className="font-display text-5xl uppercase md:text-6xl">Finalizar compra</h1>

      <div className="mt-10 grid gap-12 lg:grid-cols-12">
        <form onSubmit={pay} noValidate className="space-y-10 lg:col-span-7">
          <fieldset className="space-y-5">
            <legend className="mb-5 text-xl font-semibold">Tus datos</legend>
            <Field id="name" label="Nombre y apellido" error={errors.name}>
              <input id="name" autoComplete="name" value={form.name} onChange={set("name")} className={input} aria-invalid={!!errors.name} aria-describedby="name-err" />
            </Field>
            <Field id="phone" label="WhatsApp" hint="Te avisamos el estado del pedido por acá." error={errors.phone}>
              <input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="351 123 4567" value={form.phone} onChange={set("phone")} className={input} aria-invalid={!!errors.phone} aria-describedby="phone-hint phone-err" />
            </Field>
          </fieldset>

          <fieldset>
            <legend className="mb-5 text-xl font-semibold">Entrega</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  [
                    "envio",
                    correoLive ? "Envío por Correo Argentino" : "Envío a domicilio",
                    correoLive
                      ? quoting
                        ? "Cotizando..."
                        : selectedMiCorreoOption
                          ? selectedMiCorreoOption.price === 0
                            ? "Gratis"
                            : formatPrice(selectedMiCorreoOption.price)
                          : "Ingresá tu código postal"
                      : hasZones
                        ? "Según tu zona"
                        : shippingFor(subtotal, settings) === 0
                          ? "Gratis"
                          : formatPrice(settings.shippingCost),
                  ],
                  ["retiro", "Retiro en el local", settings.address ? `Gratis, en ${settings.address}` : "Gratis"],
                ] as const
              ).map(([value, title, sub]) => (
                <label
                  key={value}
                  className={`flex cursor-pointer items-start gap-3 border p-4 transition-colors ${
                    delivery === value ? "border-ink" : "border-line hover:border-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="delivery"
                    value={value}
                    checked={delivery === value}
                    onChange={() => {
                      setDelivery(value);
                      // Efectivo solo si retira en el local.
                      if (value === "envio" && payment === "efectivo") setPayment("mercadopago");
                    }}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="block font-semibold">{title}</span>
                    <span className="text-sm text-muted">{sub}</span>
                  </span>
                </label>
              ))}
            </div>

            {delivery === "envio" && !usingMiCorreo && hasZones && (
              <div className="mt-6">
                <p id="zone-label" className="text-sm font-semibold">¿A dónde lo mandamos?</p>
                <div id="zone" tabIndex={-1} role="radiogroup" aria-labelledby="zone-label" aria-describedby="zone-err" className="mt-2 grid gap-2 sm:grid-cols-2">
                  {zones.map((z) => (
                    <label
                      key={z.name}
                      className={`flex cursor-pointer items-center justify-between gap-3 border px-4 py-3 transition-colors ${
                        zone === z.name ? "border-ink" : "border-line hover:border-muted"
                      }`}
                    >
                      <span className="flex items-center gap-3">
                        <input
                          type="radio"
                          name="zone"
                          value={z.name}
                          checked={zone === z.name}
                          onChange={() => {
                            setZone(z.name);
                            setErrors((er) => ({ ...er, zone: undefined }));
                          }}
                          className="accent-[var(--accent)]"
                        />
                        <span className="font-medium">{z.name}</span>
                      </span>
                      <span className="text-sm text-muted tabular-nums">{zonePriceLabel(subtotal, settings, z)}</span>
                    </label>
                  ))}
                </div>
                {tbd && <p className="mt-2 text-sm text-muted">El costo del envío te lo pasamos por WhatsApp. Se paga aparte.</p>}
                <p id="zone-err" role={errors.zone ? "alert" : undefined} className="mt-2 text-sm font-medium text-accent empty:hidden">
                  {errors.zone}
                </p>
              </div>
            )}

            {delivery === "envio" && (
              <div className="mt-6 grid gap-5 sm:grid-cols-6">
                <div className="sm:col-span-2">
                  <Field id="zip" label="Código postal" error={errors.zip}>
                    <input id="zip" inputMode="numeric" autoComplete="postal-code" maxLength={4} value={form.zip} onChange={set("zip")} className={input} aria-invalid={!!errors.zip} aria-describedby="zip-err" />
                  </Field>
                </div>
                <div className="sm:col-span-4">
                  <Field id="city" label="Ciudad" error={errors.city}>
                    <input id="city" autoComplete="address-level2" value={form.city} onChange={set("city")} className={input} aria-invalid={!!errors.city} aria-describedby="city-err" />
                  </Field>
                </div>

                {correoLive && quoting && (
                  <p className="flex items-center gap-2 text-sm text-muted sm:col-span-6">
                    <CircleNotch size={16} className="animate-spin" /> Cotizando envío con Correo Argentino...
                  </p>
                )}

                {correoLive && !quoting && quote?.error && (
                  <p className="text-sm text-muted sm:col-span-6">{quote.error}</p>
                )}

                {usingMiCorreo && (
                  <div className="space-y-3 sm:col-span-6">
                    <p className="text-sm font-semibold">Opciones de Correo Argentino</p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {quote.options.map((opt) => (
                        <label
                          key={opt.service}
                          className={`flex cursor-pointer items-center justify-between gap-3 border px-4 py-3 transition-colors ${
                            shippingService === opt.service ? "border-ink" : "border-line hover:border-muted"
                          }`}
                        >
                          <span className="flex items-center gap-3">
                            <input
                              type="radio"
                              name="shippingService"
                              value={opt.service}
                              checked={shippingService === opt.service}
                              onChange={() => {
                                setShippingService(opt.service);
                                setErrors((er) => ({ ...er, shippingService: undefined, agency: undefined }));
                              }}
                              className="accent-[var(--accent)]"
                            />
                            <span>
                              <span className="block font-medium">
                                {opt.service === "domicilio" ? "A domicilio" : "A sucursal"}
                              </span>
                              {(opt.deliveryTimeMin || opt.deliveryTimeMax) && (
                                <span className="block text-xs text-muted">
                                  Demora estimada: {opt.deliveryTimeMin ?? opt.deliveryTimeMax}
                                  {opt.deliveryTimeMax && opt.deliveryTimeMax !== opt.deliveryTimeMin ? ` a ${opt.deliveryTimeMax}` : ""} días hábiles
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="text-sm font-semibold tabular-nums">
                            {opt.price === 0 ? "Gratis" : formatPrice(opt.price)}
                          </span>
                        </label>
                      ))}
                    </div>
                    {errors.shippingService && (
                      <p role="alert" className="text-sm font-medium text-accent">{errors.shippingService}</p>
                    )}

                    {shippingService === "sucursal" && (
                      <Field id="agency" label="Sucursal de Correo Argentino" error={errors.agency}>
                        {loadingAgencies ? (
                          <p className="flex items-center gap-2 text-sm text-muted">
                            <CircleNotch size={16} className="animate-spin" /> Buscando sucursales cercanas...
                          </p>
                        ) : agencies.length > 0 ? (
                          <select
                            id="agency"
                            value={agencyCode}
                            onChange={(e) => {
                              setAgencyCode(e.target.value);
                              setErrors((er) => ({ ...er, agency: undefined }));
                            }}
                            className={input}
                          >
                            {agencies.map((a) => (
                              <option key={a.code} value={a.code}>
                                {a.name} — {a.address}{a.city ? `, ${a.city}` : ""}{a.zip ? ` (CP ${a.zip})` : ""}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <p className="text-sm text-muted">No encontramos sucursales disponibles para este código postal. Probá envío a domicilio.</p>
                        )}
                      </Field>
                    )}
                  </div>
                )}

                {(!usingMiCorreo || shippingService !== "sucursal") && (
                  <div className="sm:col-span-6">
                    <Field id="address" label="Calle y número" error={errors.address}>
                      <input id="address" autoComplete="street-address" value={form.address} onChange={set("address")} className={input} aria-invalid={!!errors.address} aria-describedby="address-err" />
                    </Field>
                  </div>
                )}
              </div>
            )}
          </fieldset>

          <fieldset>
            <legend className="mb-5 text-xl font-semibold">Pago</legend>
            <div className="grid gap-3">
              {(
                [
                  settings.mpOn
                    ? ["mercadopago", "Mercado Pago", settings.installments || "Tarjeta, débito o dinero en cuenta"]
                    : ["mercadopago", "Tarjeta o débito", "Te mandamos el link de pago por WhatsApp"],
                  [
                    "transferencia",
                    settings.transferQr ? "Transferencia o QR" : "Transferencia",
                    settings.transferDiscount > 0 ? `${settings.transferDiscount}% de descuento` : "Te pasamos los datos",
                  ],
                  ...(delivery === "retiro" ? [["efectivo", "Efectivo al retirar", "Pagás en el local"]] : []),
                ] as [Payment, string, string][]
              ).map(([value, title, sub]) => (
                <label
                  key={value}
                  className={`flex cursor-pointer items-start gap-3 border p-4 transition-colors ${
                    payment === value ? "border-ink" : "border-line hover:border-muted"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment"
                    value={value}
                    checked={payment === value}
                    onChange={() => setPayment(value)}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="block font-semibold">{title}</span>
                    <span className="text-sm text-muted">{sub}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-3">
            {serverError && (
              <p role="alert" className="border border-accent p-3 text-sm font-medium text-accent">
                {serverError}
              </p>
            )}
            <button
              type="submit"
              disabled={paying}
              className="flex h-14 w-full cursor-pointer items-center justify-center gap-2 bg-accent text-lg font-semibold text-on-accent transition-transform active:scale-[0.98] disabled:cursor-wait disabled:opacity-80"
            >
              {paying ? (
                <>
                  <CircleNotch size={20} className="animate-spin" /> Guardando tu pedido
                </>
              ) : (
                <>
                  <Lock size={18} weight="bold" /> Confirmar pedido · {formatPrice(total)}
                </>
              )}
            </button>
            <p className="text-center text-sm text-muted">Te reservamos las prendas y te escribimos por WhatsApp para coordinar.</p>
            <WaLink
              message={cartToWhatsApp(lines, products, waExtra)}
              className="flex h-13 w-full items-center justify-center gap-2 border border-ink font-semibold transition-transform active:scale-[0.98]"
            >
              <WhatsappLogo size={20} weight="fill" /> Prefiero pagar por WhatsApp
            </WaLink>
          </div>
        </form>

        <aside className="lg:col-span-5">
          <div className="border border-line bg-surface p-6 lg:sticky lg:top-32">
            <h2 className="text-xl font-semibold">Tu pedido</h2>
            <ul className="mt-5 space-y-4">
              {lines.map((l) => {
                const p = products.find((x) => x.id === l.id);
                if (!p) return null;
                return (
                  <li key={`${l.id}-${l.color ?? ""}-${l.size}`} className="flex gap-4">
                    <div className="relative h-20 w-16 shrink-0 overflow-hidden bg-line">
                      <Image src={imagesOf(p, l.color)[0] ?? p.image} alt={p.name} fill sizes="64px" className="object-cover" />
                    </div>
                    <div className="flex flex-1 justify-between gap-3">
                      <div>
                        <p className="font-medium leading-tight">{p.name}</p>
                        <p className="text-sm text-muted">
                          <span className="inline-block first-letter:uppercase">{lineLabel(l)}</span> · {l.qty} {l.qty === 1 ? "unidad" : "unidades"}
                        </p>
                      </div>
                      <p className="tabular-nums">{formatPrice(p.price * l.qty)}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
            <dl className="mt-6 space-y-2 border-t border-line pt-5 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted">Subtotal</dt>
                <dd className="tabular-nums">{formatPrice(subtotal)}</dd>
              </div>
              {discount > 0 && (
                <div className="flex justify-between">
                  <dt className="text-muted">Descuento transferencia</dt>
                  <dd className="tabular-nums">−{formatPrice(discount)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-muted">Envío</dt>
                <dd className="tabular-nums">
                  {delivery === "envio" && !usingMiCorreo && hasZones && !zone
                    ? "Elegí tu zona"
                    : delivery === "envio" && correoLive && quoting
                      ? "Cotizando..."
                      : delivery === "envio" && correoLive && !/^\d{4}$/.test(form.zip) && !usingMiCorreo && !hasZones
                        ? "Ingresá tu CP"
                        : tbd
                          ? "A coordinar"
                          : shipping === 0
                            ? "Gratis"
                            : formatPrice(shipping)}
                </dd>
              </div>
              <div className="flex justify-between pt-2 text-lg font-semibold">
                <dt>Total</dt>
                <dd className="tabular-nums">{formatPrice(total)}</dd>
              </div>
            </dl>
          </div>
        </aside>
      </div>
    </main>
  );
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      <p id={`${id}-err`} role={error ? "alert" : undefined} className="text-sm font-medium text-accent empty:hidden">
        {error}
      </p>
    </div>
  );
}
