import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import "fake-indexeddb/auto";
import { db } from "../../lib/db";
import { pushToCloud } from "../../lib/sync-push";
import { refreshPosSyncToken } from "../../contexts/AuthContext";
import * as apiClientModule from "../../lib/api-client";

describe("Fase 2 - Mutex Single-Flight en pushToCloud y Renovación Segura de syncToken", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.stubGlobal("navigator", { onLine: true });
    await db.turnos.clear();
    await db.sales.clear();
    await db.sale_details.clear();
    await db.audits.clear();
    await db.gastos.clear();
    await db.dynamicAudits.clear();
    await db.dynamicAuditItems.clear();
    await db.meta.clear();

    await db.meta.put({ key: "empresaId", value: "emp-123" });
    await db.meta.put({ key: "syncToken", value: "token-initial" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("1. Serializa llamadas concurrentes a pushToCloud(): la segunda ve la venta ya SYNCED y no dispara un segundo POST con la misma venta", async () => {
    const saleId = crypto.randomUUID();
    await db.sales.add({
      id: saleId,
      turno_id: crypto.randomUUID(),
      sucursal_id: crypto.randomUUID(),
      total: 150,
      estado: "COMPLETADA",
      sync_status: "PENDING",
      fecha: new Date().toISOString(),
    });
    await db.sale_details.add({
      id: crypto.randomUUID(),
      venta_id: saleId,
      producto_id: crypto.randomUUID(),
      nombre_producto: "Producto Test",
      cantidad: 1,
      precio_unitario_historico: 150,
    });

    const spy = vi.spyOn(apiClientModule, "apiClient").mockImplementation(async (_endpoint, opts: any) => {
      // Simular latencia de red mientras una segunda llamada intenta entrar en paralelo
      await new Promise((r) => setTimeout(r, 30));
      const sentVentas = (opts?.body?.ventas ?? []).map((v: any) => v.id);
      return {
        success: true,
        procesados: {
          turnos: [],
          ventas: sentVentas,
          auditorias: [],
          gastos: [],
          auditoriasDinamicas: [],
        },
      };
    });

    // Disparo concurrente: Hilo principal + Service Worker + Cierre de turno
    const [r1, r2, r3] = await Promise.all([pushToCloud(), pushToCloud(), pushToCloud()]);

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r3.success).toBe(true);

    // Solo la primera hizo POST por red; la 2da y 3ra entraron después del lock, vieron 0 pendientes y cortaron en corto
    expect(spy).toHaveBeenCalledTimes(1);
    expect(r1.pushed?.ventas).toBe(1);
    expect(r2.pushed?.ventas).toBe(0);
    expect(r3.pushed?.ventas).toBe(0);

    const savedSale = await db.sales.get(saleId);
    expect(savedSale?.sync_status).toBe("SYNCED");
  });

  it("2. Marca syncAuthExpired y devuelve reason='auth_expired' en HTTP 401 TOKEN_EXPIRED sin marcar tokenRevoked", async () => {
    const saleId = crypto.randomUUID();
    await db.sales.add({
      id: saleId,
      turno_id: crypto.randomUUID(),
      sucursal_id: crypto.randomUUID(),
      total: 80,
      estado: "COMPLETADA",
      sync_status: "PENDING",
      fecha: new Date().toISOString(),
    });

    vi.spyOn(apiClientModule, "apiClient").mockRejectedValue(
      Object.assign(new Error("La credencial de sincronización del dispositivo expiró"), {
        status: 401,
        data: { error: "TOKEN_EXPIRED" },
      })
    );

    const res = await pushToCloud();
    expect(res.success).toBe(false);
    expect(res.reason).toBe("auth_expired");

    const authExpiredMeta = await db.meta.get("syncAuthExpired");
    const revokedMeta = await db.meta.get("tokenRevoked");
    expect(authExpiredMeta?.value).toBe(true);
    expect(Boolean(revokedMeta?.value)).toBe(false);

    // La venta pendiente sigue intacta en Dexie
    const pendingSale = await db.sales.get(saleId);
    expect(pendingSale?.sync_status).toBe("PENDING");
  });

  it("3. refreshPosSyncToken renueva el token para la misma empresa conservando las ventas PENDING intactas y rechaza otra empresa", async () => {
    const saleId = crypto.randomUUID();
    await db.sales.add({
      id: saleId,
      turno_id: crypto.randomUUID(),
      sucursal_id: crypto.randomUUID(),
      total: 320,
      estado: "COMPLETADA",
      sync_status: "PENDING",
      fecha: new Date().toISOString(),
    });
    await db.meta.put({ key: "syncAuthExpired", value: true });

    // Caso A: Intento con usuario de OTRA empresa -> rechaza sin borrar la venta pendiente
    vi.spyOn(apiClientModule, "apiClient").mockResolvedValueOnce({
      id: "user-other",
      empresa_id: "otra-empresa-999",
      sync_token: "token-other",
    });

    const wrongTenant = await refreshPosSyncToken("otro@empresa.com", "123456");
    expect(wrongTenant.success).toBe(false);
    expect(await db.sales.count()).toBe(1);

    // Caso B: Usuario válido de la MISMA empresa -> actualiza syncToken, limpia syncAuthExpired y conserva la venta PENDING
    vi.spyOn(apiClientModule, "apiClient").mockImplementation(async (endpoint: string) => {
      if (endpoint === "pos/auth") {
        return {
          id: "user-1",
          empresa_id: "emp-123",
          sync_token: "token-fresh-renewed",
        };
      }
      // pullFromCloud posterior
      return {
        products: [],
        inventory: [],
        users: [],
        branches: [],
        syncedAt: new Date().toISOString(),
      };
    });

    const ok = await refreshPosSyncToken("cajero@emp123.com", "123456");
    expect(ok.success).toBe(true);

    const tokenMeta = await db.meta.get("syncToken");
    const expiredMeta = await db.meta.get("syncAuthExpired");
    const preservedSale = await db.sales.get(saleId);

    expect(tokenMeta?.value).toBe("token-fresh-renewed");
    expect(expiredMeta?.value).toBe(false);
    expect(preservedSale).toBeDefined();
    expect(preservedSale?.sync_status).toBe("PENDING");
  });
});
