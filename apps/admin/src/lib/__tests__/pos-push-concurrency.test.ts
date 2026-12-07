import { describe, it, expect, vi, beforeEach } from "vitest";
import { signPosSyncToken } from "../pos-token";

// Estado en memoria simulando PostgreSQL con lock transaccional serializado (pg_advisory_xact_lock)
const mockState = {
  sales: new Map<string, any>(),
  inventory: new Map<string, number>(),
  lockChain: Promise.resolve(),
};

vi.mock("@/lib/auth", () => ({
  auth: vi.fn().mockResolvedValue(null),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue(null),
}));

vi.mock("@shopli/db", () => {
  return {
    SyncStatus: { PENDING: "PENDING", SYNCED: "SYNCED" },
    EstadoTurno: { ABIERTO: "ABIERTO", CERRADO: "CERRADO" },
    EstadoVenta: { COMPLETADA: "COMPLETADA", CANCELADA: "CANCELADA" },
    GastoCategoria: { CAJA_CHICA: "CAJA_CHICA" },
    SubscriptionPlan: { CRECIMIENTO: "CRECIMIENTO" },
    SubscriptionStatus: { ACTIVE: "ACTIVE", PAST_DUE: "PAST_DUE", UNPAID: "UNPAID" },
    Role: { CAJERO: "CAJERO", ENCARGADO: "ENCARGADO", DUENO: "DUENO" },
    db: {
      empresa: {
        findUnique: vi.fn(),
      },
      sucursal: {
        findMany: vi.fn(),
      },
      user: {
        findMany: vi.fn(),
      },
      $transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => {
        let releaseLock!: () => void;
        const nextLock = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        const prevLock = mockState.lockChain;
        let acquiredAdvisoryLock = false;

        const tx = {
          $executeRaw: vi.fn(async () => {
            // Simula pg_advisory_xact_lock(hashtext(empresaId)):
            // serializa transacciones concurrentes de la misma empresa
            mockState.lockChain = nextLock;
            acquiredAdvisoryLock = true;
            await prevLock;
            return 1;
          }),
          turno: {
            upsert: vi.fn(async () => ({})),
            findUnique: vi.fn(async () => ({ usuario_id: "00000000-0000-4000-8000-000000000002" })),
          },
          inventoryAudit: {
            upsert: vi.fn(async () => ({})),
          },
          producto: {
            findMany: vi.fn(async () => [
              {
                id: "00000000-0000-4000-8000-000000000004",
                precio_publico: 100,
                precio_mayoreo: null,
                min_cantidad_mayoreo: null,
                parent_id: null,
              },
            ]),
          },
          venta: {
            findUnique: vi.fn(async ({ where }: any) => {
              // Pequeña latencia asíncrona para forzar condición de carrera si no existiera el lock
              await new Promise((r) => setTimeout(r, 15));
              return mockState.sales.get(where.id) ?? null;
            }),
            create: vi.fn(async ({ data }: any) => {
              if (mockState.sales.has(data.id)) {
                const err: any = new Error("Unique constraint failed on the fields: (`id`)");
                err.code = "P2002";
                throw err;
              }
              mockState.sales.set(data.id, data);
              return data;
            }),
            update: vi.fn(async ({ where, data }: any) => {
              const existing = mockState.sales.get(where.id);
              const updated = { ...existing, ...data };
              mockState.sales.set(where.id, updated);
              return updated;
            }),
          },
          inventario_Sucursal: {
            upsert: vi.fn(async ({ where, update, create }: any) => {
              const key = `${where.sucursal_id_producto_id.sucursal_id}:${where.sucursal_id_producto_id.producto_id}`;
              const current = mockState.inventory.get(key) ?? 50;
              if (mockState.inventory.has(key)) {
                mockState.inventory.set(key, current - update.cantidad.decrement);
              } else {
                mockState.inventory.set(key, create.cantidad);
              }
            }),
          },
          dynamicAuditItem: {
            findMany: vi.fn(async () => []),
          },
          gasto: {
            upsert: vi.fn(async () => ({})),
          },
          dynamicAudit: {
            findUnique: vi.fn(async () => null),
          },
        };

        try {
          return await cb(tx);
        } finally {
          if (acquiredAdvisoryLock) {
            releaseLock();
          }
        }
      }),
    },
  };
});

import { db } from "@shopli/db";
import { POST } from "@/app/api/pos/sync/push/route";

describe("POST /api/pos/sync/push - Concurrencia e Idempotencia y Tokens", () => {
  const EMPRESA_ID = "00000000-0000-4000-8000-000000000001";
  const USER_ID = "00000000-0000-4000-8000-000000000002";
  const SUCURSAL_ID = "00000000-0000-4000-8000-000000000003";
  const PRODUCTO_ID = "00000000-0000-4000-8000-000000000004";
  const TURNO_ID = "00000000-0000-4000-8000-000000000005";
  const VENTA_ID = "00000000-0000-4000-8000-000000000006";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SYNC_JWT_SECRET = "test-sync-jwt-secret-key-minimum-32-chars-long";
    mockState.sales.clear();
    mockState.inventory.clear();
    mockState.inventory.set(`${SUCURSAL_ID}:${PRODUCTO_ID}`, 50);
    mockState.lockChain = Promise.resolve();

    vi.mocked(db.empresa.findUnique).mockResolvedValue({
      id: EMPRESA_ID,
      tokenVersion: 1,
      plan: "CRECIMIENTO",
      subscriptionStatus: "ACTIVE",
      trialEndsAt: null,
      gracePeriodEndsAt: null,
      stripeSubscriptionId: "sub_test",
    } as any);

    vi.mocked(db.sucursal.findMany).mockResolvedValue([{ id: SUCURSAL_ID }] as any);
    vi.mocked(db.user.findMany).mockResolvedValue([{ id: USER_ID }] as any);
  });

  it("procesa dos peticiones POST simultáneas con la misma venta sin lanzar P2002 ni descontar stock dos veces", async () => {
    const token = signPosSyncToken({
      empresa_id: EMPRESA_ID,
      user_id: USER_ID,
      role: "CAJERO",
      tokenVersion: 1,
    });

    const payload = {
      turnos: [
        {
          id: TURNO_ID,
          usuario_id: USER_ID,
          sucursal_id: SUCURSAL_ID,
          estado: "CERRADO",
          monto_inicial: 500,
          monto_final: 700,
          total_ventas: 200,
          fecha_apertura: new Date(Date.now() - 3600000).toISOString(),
          fecha_cierre: new Date().toISOString(),
        },
      ],
      ventas: [
        {
          id: VENTA_ID,
          turno_id: TURNO_ID,
          sucursal_id: SUCURSAL_ID,
          total: 200,
          estado: "COMPLETADA",
          fecha: new Date().toISOString(),
          detalles: [
            {
              producto_id: PRODUCTO_ID,
              cantidad: 2,
              precio_unitario_historico: 100,
              descuento_manual: 0,
            },
          ],
        },
      ],
      auditorias: [],
      gastos: [],
      auditoriasDinamicas: [],
    };

    const makeReq = () =>
      new Request("http://localhost:3000/api/pos/sync/push", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

    // Disparo en paralelo idéntico al hilo principal + Service Worker
    const [res1, res2] = await Promise.all([POST(makeReq()), POST(makeReq())]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const body1 = await res1.json();
    const body2 = await res2.json();
    expect(body1.success).toBe(true);
    expect(body2.success).toBe(true);
    expect(body1.procesados.ventas).toContain(VENTA_ID);
    expect(body2.procesados.ventas).toContain(VENTA_ID);

    // La venta existe 1 sola vez y el stock bajó de 50 a 48 (solo 2 unidades, NO 4)
    expect(mockState.sales.size).toBe(1);
    expect(mockState.inventory.get(`${SUCURSAL_ID}:${PRODUCTO_ID}`)).toBe(48);
  });

  it("responde 401 TOKEN_EXPIRED cuando el token del dispositivo venció por tiempo pero tokenVersion sigue vigente", async () => {
    const expiredToken = signPosSyncToken(
      {
        empresa_id: EMPRESA_ID,
        user_id: USER_ID,
        role: "CAJERO",
        tokenVersion: 1,
      },
      -60 // expirado hace 60s
    );

    const req = new Request("http://localhost:3000/api/pos/sync/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${expiredToken}`,
      },
      body: JSON.stringify({ turnos: [], ventas: [] }),
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("TOKEN_EXPIRED");
  });

  it("emite header x-renewed-sync-token cuando quedan menos de 15 días de vigencia", async () => {
    const agingToken = signPosSyncToken(
      {
        empresa_id: EMPRESA_ID,
        user_id: USER_ID,
        role: "CAJERO",
        tokenVersion: 1,
      },
      10 * 24 * 60 * 60 // quedan 10 días (< 15 días)
    );

    const req = new Request("http://localhost:3000/api/pos/sync/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agingToken}`,
      },
      body: JSON.stringify({ turnos: [], ventas: [], auditorias: [], gastos: [], auditoriasDinamicas: [] }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-renewed-sync-token")).toBeTruthy();
  });
});
