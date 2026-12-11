// Lista sucursales de Correo Argentino cercanas al código postal ingresado.
import { correoConfigured, listAgencies } from "@/lib/correo-argentino";
import { getShop } from "@/lib/shop";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const zip = (new URL(req.url).searchParams.get("zip") ?? "").replace(/\D/g, "").slice(0, 4);
  if (!/^\d{4}$/.test(zip)) {
    return Response.json({ agencies: [] });
  }

  const { settings } = await getShop();
  if (!settings.correoArgentinoEnabled || !correoConfigured()) {
    return Response.json({ agencies: [] });
  }

  try {
    const agencies = await listAgencies(zip);
    return Response.json({ agencies: agencies.slice(0, 40) });
  } catch (err) {
    console.warn("[correo-argentino] no se pudieron listar sucursales:", err instanceof Error ? err.message : err);
    return Response.json({ agencies: [] });
  }
}
