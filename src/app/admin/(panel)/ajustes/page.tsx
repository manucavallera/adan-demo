import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/db";
import { revalidateShop } from "@/lib/shop";
import { CheckCircle } from "@phosphor-icons/react/dist/ssr";
import { Field, Notice, PageTitle, btnPrimary, input } from "@/components/admin/ui";
import { ZonesEditor } from "@/components/admin/zones-editor";
import { parseZones } from "@/lib/config";
import { correoConfigured } from "@/lib/correo-argentino";
import { deleteImage, saveImage } from "@/lib/uploads";

const TEXT = ["whatsapp", "address", "city", "hours", "installments", "transferAlias", "transferCbu", "transferHolder", "legalName", "cuit", "email"] as const;
const NUM = ["shippingCost", "freeShippingFrom", "transferDiscount"] as const;

async function save(formData: FormData) {
  "use server";
  await requireAdmin();
  const data: Record<string, string | number | boolean | object> = {};
  for (const k of TEXT) data[k] = String(formData.get(k) ?? "").trim().slice(0, 200);
  for (const k of NUM) data[k] = Math.max(0, Math.round(Number(formData.get(k)) || 0));
  data.correoArgentinoEnabled = formData.get("correoArgentinoEnabled") === "1";
  const rawOriginZip = String(formData.get("originZip") ?? "").replace(/\D/g, "").slice(0, 4);
  data.originZip = /^\d{4}$/.test(rawOriginZip) ? rawOriginZip : "3117";
  data.whatsapp = String(data.whatsapp).replace(/\D/g, "");
  data.ignoredNumbers = String(formData.get("ignoredNumbers") ?? "")
    .split("\n")
    .map((l) => l.trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 300)
    .join("\n");
  data.transferDiscount = Math.min(50, Number(data.transferDiscount));
  let zones: unknown = [];
  try {
    zones = JSON.parse(String(formData.get("shippingZones") ?? "[]"));
  } catch {}
  data.shippingZones = parseZones(zones);
  // QR para cobrar: foto nueva reemplaza a la anterior; "Sacar QR" la borra.
  const qr = formData.get("transferQr");
  const old = (await prisma.settings.findUnique({ where: { id: 1 }, select: { transferQr: true } }))?.transferQr ?? "";
  if (qr instanceof File && qr.size > 0 && qr.type.startsWith("image/")) {
    data.transferQr = await saveImage(await qr.arrayBuffer());
    await deleteImage(old);
  } else if (formData.get("removeQr") === "1") {
    data.transferQr = "";
    await deleteImage(old);
  }
  await prisma.settings.upsert({ where: { id: 1 }, update: data, create: { id: 1, ...data } });
  revalidateShop();
  revalidatePath("/admin/ajustes");
  redirect("/admin/ajustes?ok=1");
}

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const { ok } = await searchParams;
  const s = (await prisma.settings.findUnique({ where: { id: 1 } })) ?? {
    whatsapp: "", address: "", city: "", hours: "", installments: "", shippingCost: 0, freeShippingFrom: 0, shippingZones: [],
    correoArgentinoEnabled: false, originZip: "3117",
    transferDiscount: 0, transferAlias: "", transferCbu: "", transferHolder: "", transferQr: "", legalName: "", cuit: "", email: "", ignoredNumbers: "",
  };
  const hasCorreoCreds = correoConfigured();

  return (
    <>
      <PageTitle title="Ajustes" />
      {ok && <Notice tone="ok" icon={<CheckCircle size={20} weight="fill" />} className="mb-4">Guardado. La web y el bot ya usan los datos nuevos.</Notice>}
      <form action={save} className="grid max-w-3xl gap-10">
        <fieldset className="grid gap-5 sm:grid-cols-2">
          <legend className="mb-4 text-lg font-semibold">Local y contacto</legend>
          <Field label="WhatsApp de la tienda" htmlFor="whatsapp" hint="Con 549 y característica, sin espacios. Ej: 5493431234567">
            <input id="whatsapp" name="whatsapp" defaultValue={s.whatsapp} inputMode="tel" className={input} />
          </Field>
          <Field label="Horario" htmlFor="hours" hint="Ej: Lunes a sábado de 9 a 13 y de 17 a 21">
            <input id="hours" name="hours" defaultValue={s.hours} className={input} />
          </Field>
          <Field label="Dirección del local" htmlFor="address">
            <input id="address" name="address" defaultValue={s.address} className={input} />
          </Field>
          <Field label="Ciudad" htmlFor="city">
            <input id="city" name="city" defaultValue={s.city} className={input} />
          </Field>
        </fieldset>

        <fieldset className="grid gap-5 sm:grid-cols-2">
          <legend className="mb-4 text-lg font-semibold">Envíos</legend>
          <div className="border border-line bg-surface p-4 sm:col-span-2">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                name="correoArgentinoEnabled"
                value="1"
                defaultChecked={s.correoArgentinoEnabled}
                className="mt-1 size-4 accent-[var(--accent)]"
              />
              <span>
                <span className="block font-semibold">Cotización automática con Correo Argentino (MiCorreo)</span>
                <span className="block text-sm text-muted">
                  Calcula envío a domicilio y a sucursal según el código postal del comprador. Si la API falla o no hay credenciales, usa automáticamente la tarifa fija o zonas de abajo.
                </span>
                <span className="mt-1 block text-xs text-muted">
                  Estado de credenciales en servidor:{" "}
                  <strong className={hasCorreoCreds ? "text-ok" : "text-warn"}>
                    {hasCorreoCreds ? "Configuradas" : "Faltan variables CORREO_ARGENTINO_*"}
                  </strong>
                </span>
              </span>
            </label>
            <div className="mt-4 max-w-xs">
              <Field label="Código postal de origen" htmlFor="originZip" hint="4 dígitos del despacho. Por defecto: 3117 (Entre Ríos).">
                <input id="originZip" name="originZip" inputMode="numeric" maxLength={4} defaultValue={s.originZip || "3117"} className={input} />
              </Field>
            </div>
          </div>
          <Field label="Costo de envío" htmlFor="shippingCost" hint="En pesos. Se usa solo si no cargás zonas (o como respaldo).">
            <input id="shippingCost" name="shippingCost" type="number" min={0} defaultValue={s.shippingCost} className={input} />
          </Field>
          <Field label="Envío gratis desde" htmlFor="freeShippingFrom" hint="En pesos. 0 = no hay envío gratis. Vale para todas las zonas con precio.">
            <input id="freeShippingFrom" name="freeShippingFrom" type="number" min={0} defaultValue={s.freeShippingFrom} className={input} />
          </Field>
          <ZonesEditor initial={parseZones(s.shippingZones)} />
        </fieldset>

        <fieldset className="grid gap-5 sm:grid-cols-2">
          <legend className="mb-4 text-lg font-semibold">Pagos</legend>
          <Field label="Cuotas con Mercado Pago" htmlFor="installments" hint="Ej: 3 cuotas sin interés. Vacío si no hay.">
            <input id="installments" name="installments" defaultValue={s.installments} className={input} />
          </Field>
          <Field label="Descuento por transferencia (%)" htmlFor="transferDiscount" hint="0 = sin descuento. El bot no ofrece más que esto.">
            <input id="transferDiscount" name="transferDiscount" type="number" min={0} max={50} defaultValue={s.transferDiscount} className={input} />
          </Field>
          <Field label="Alias" htmlFor="transferAlias">
            <input id="transferAlias" name="transferAlias" defaultValue={s.transferAlias} className={input} />
          </Field>
          <Field label="CBU o CVU" htmlFor="transferCbu">
            <input id="transferCbu" name="transferCbu" defaultValue={s.transferCbu} inputMode="numeric" className={input} />
          </Field>
          <Field label="Titular de la cuenta" htmlFor="transferHolder">
            <input id="transferHolder" name="transferHolder" defaultValue={s.transferHolder} className={input} />
          </Field>
          <Field
            label="QR para cobrar"
            htmlFor="transferQr"
            hint="Foto o captura del QR de tu cuenta (ej: +Pagos Nación). Sale junto al alias cuando el cliente elige transferencia."
          >
            <input id="transferQr" name="transferQr" type="file" accept="image/*" className={input + " py-2"} />
          </Field>
          {s.transferQr && (
            <div className="flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.transferQr} alt="QR cargado" className="size-24 border border-line bg-white object-contain" />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="removeQr" value="1" /> Sacar QR
              </label>
            </div>
          )}
        </fieldset>

        <fieldset className="grid gap-5">
          <legend className="mb-4 text-lg font-semibold">Bot de WhatsApp</legend>
          <Field
            label="Números que el bot no contesta"
            htmlFor="ignoredNumbers"
            hint="Familia, amigos, proveedores. Uno por renglón, con característica. Podés poner el nombre al lado. Ej: Mamá 343 412-3456"
          >
            <textarea id="ignoredNumbers" name="ignoredNumbers" rows={6} defaultValue={s.ignoredNumbers} className={input} />
          </Field>
        </fieldset>

        <fieldset className="grid gap-5 sm:grid-cols-2">
          <legend className="mb-4 text-lg font-semibold">Datos legales</legend>
          <p className="-mt-2 text-sm text-muted sm:col-span-2">
            La ley pide mostrarlos en la web. Salen al pie de página y en los términos y condiciones.
          </p>
          <Field label="Nombre o razón social" htmlFor="legalName" hint="Como figura en ARCA (AFIP).">
            <input id="legalName" name="legalName" defaultValue={s.legalName} className={input} />
          </Field>
          <Field label="CUIT" htmlFor="cuit" hint="Ej: 20-12345678-9">
            <input id="cuit" name="cuit" defaultValue={s.cuit} className={input} />
          </Field>
          <Field label="Email de contacto" htmlFor="email" hint="Para reclamos y arrepentimientos.">
            <input id="email" name="email" type="email" defaultValue={s.email} className={input} />
          </Field>
        </fieldset>

        <div>
          <button type="submit" className={btnPrimary}>Guardar ajustes</button>
        </div>
      </form>
    </>
  );
}
