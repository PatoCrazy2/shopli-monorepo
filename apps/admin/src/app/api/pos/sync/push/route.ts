import { NextResponse } from "next/server";
import { db, SyncStatus, EstadoTurno, EstadoVenta, GastoCategoria, SubscriptionStatus } from "@shopli/db";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { getEffectiveSubscription } from "@/lib/subscription-plans";

// ==========================================
// Utilidades Financieras (mirror del cliente)
// ==========================================
/**
 * Redondeo personalizado: igual al cliente (useCart.ts / db.ts).
 * >= 0.6 → ceil, de lo contrario → floor.
 * Debe mantenerse sincronizado con apps/pos/src/lib/db.ts#roundCustom
 */
function roundCustom(value: number): number {
  const floorVal = Math.floor(value);
  const decimal = Math.round((value - floorVal) * 1000) / 1000;
  return decimal >= 0.6 ? Math.ceil(value) : floorVal;
}

// ==========================================
// Tipos Exportados
// ==========================================
export type PushSyncResponse = {
  success: boolean;
  procesados: {
    turnos: string[];
    ventas: string[];
    auditorias: string[];
    gastos: string[];
    auditoriasDinamicas: string[];
  };
};

// ==========================================
// Validación Zod
// ==========================================
const pushSyncSchema = z.object({
  turnos: z.array(
    z.object({
      id: z.string().uuid(),
      usuario_id: z.string().uuid(),
      sucursal_id: z.string().uuid(),
      estado: z.enum(["ABIERTO", "CERRADO"]),
      monto_inicial: z.number().nonnegative(),
      monto_final: z.number().nullable().optional(),
      total_ventas: z.number().nonnegative(),
      fecha_apertura: z.string().datetime(),
      fecha_cierre: z.string().datetime().nullable().optional()
    })
  ).default([]),
  ventas: z.array(
    z.object({
      id: z.string().uuid(),
      turno_id: z.string().uuid(),
      sucursal_id: z.string().uuid(),
      total: z.number().nonnegative(),
      estado: z.enum(["COMPLETADA", "CANCELADA"]),
      fecha: z.string().datetime(),
      detalles: z.array(
        z.object({
          producto_id: z.string().uuid(),
          cantidad: z.number().positive().int(),
          precio_unitario_historico: z.number().nonnegative(),
          descuento_manual: z.number().nonnegative().optional().default(0),
          nota_descuento: z.string().nullable().optional()
        })
      ).min(1)
    })
  ).default([]),
  auditorias: z.array(
    z.object({
      id: z.string().uuid(),
      turno_id: z.string().uuid().optional(),
      shiftId: z.string().uuid().optional(),
      usuario_id: z.string().uuid().optional(),
      userId: z.string().uuid().optional(),
      sucursal_id: z.string().uuid().optional(),
      branchId: z.string().uuid().optional(),
      createdAt: z.string().datetime(),
      items: z.array(
        z.object({
          productId: z.string().uuid(),
          expectedStock: z.number().int(),
          countedStock: z.number().int(),
          discrepancy: z.number().int(),
          reason: z.string().nullable().optional(),
          comments: z.string().nullable().optional()
        })
      )
    })
  ).default([]),
  gastos: z.array(
    z.object({
      id: z.string().uuid(),
      turno_id: z.string().uuid(),
      sucursal_id: z.string().uuid(),
      categoria: z.string(),
      monto: z.number().positive(),
      descripcion: z.string(),
      fecha: z.string().datetime(),
      proveedor_id: z.string().uuid().optional().nullable(),
    })
  ).default([]),
  auditoriasDinamicas: z.array(
    z.object({
      id: z.string().uuid(),
      sucursal_id: z.string().uuid(),
      startedAt: z.string().datetime(),
      finishedAt: z.string().datetime().nullable().optional(),
      iniciadaPorId: z.string().uuid().nullable().optional(),
      finalizadaPorId: z.string().uuid().nullable().optional(),
      contadoPorId: z.string().uuid().nullable().optional(),
      items: z.array(
        z.object({
          productId: z.string().uuid(),
          countedQuantity: z.number().int().nonnegative().nullable(),
          countedAt: z.string().datetime().nullable()
        })
      )
    })
  ).default([])
});

import { getCorsHeaders, handleCorsPreflight } from "@/lib/cors";
import { inspectPosSyncToken, signPosSyncToken } from "@/lib/pos-token";
import { checkRateLimit } from "@/lib/rate-limit";
import { reconstructInitialStock, computeDynamicAuditItemMetrics } from "@/lib/dynamic-audit-math";

export async function OPTIONS(req: Request) {
  return handleCorsPreflight(req);
}

export async function POST(req: Request) {
  const corsHeaders = getCorsHeaders(req);
  const responseHeaders = new Headers({
    ...corsHeaders,
    "Cache-Control": "no-store",
  });

  try {
    // 1. Extraer y verificar Token de Sincronización Bearer
    const authHeader = req.headers.get("authorization");
    let syncPayload = null;
    let shouldRefreshToken = false;
    let expiredPayload = null;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7).trim();
      const inspection = inspectPosSyncToken(token);
      if (inspection.status === "valid") {
        syncPayload = inspection.payload;
        shouldRefreshToken = inspection.shouldRefresh;
      } else if (inspection.status === "expired") {
        expiredPayload = inspection.payload;
      }
    }

    const { searchParams } = new URL(req.url);

    // Compatibilidad Transicional: Soporte temporal para el cliente POS en producción
    // que aún envía x-pos-sync-secret mientras sus cajeros se actualizan a la nueva versión
    const legacySecretHeader = req.headers.get("x-pos-sync-secret");
    const legacySecretQuery = searchParams.get("secret");
    const configuredLegacySecret = process.env.POS_SYNC_SECRET;
    const isLegacySecretValid =
      configuredLegacySecret &&
      (legacySecretHeader === configuredLegacySecret || legacySecretQuery === configuredLegacySecret);

    // Bypass exclusivo para CI en modo test con cabecera de control
    const isTestBypass =
      process.env.NODE_ENV === "test" && req.headers.get("x-test-bypass") === "true";

    let empresaId: string | null = null;

    if (syncPayload) {
      empresaId = syncPayload.empresa_id;
    } else if (isLegacySecretValid || isTestBypass) {
      empresaId = searchParams.get("empresaId");
    } else {
      const session = await auth();
      if (session?.user?.empresa_id) {
        empresaId = session.user.empresa_id;
      }
    }

    if (!empresaId) {
      if (expiredPayload) {
        const empCheck = await db.empresa.findUnique({
          where: { id: expiredPayload.empresa_id },
          select: { tokenVersion: true },
        });
        if (empCheck && empCheck.tokenVersion !== expiredPayload.tokenVersion) {
          return NextResponse.json(
            {
              error: "TOKEN_REVOKED",
              message:
                "El token del dispositivo ha sido revocado o la sesión fue reiniciada. Por favor vuelva a vincular el terminal.",
            },
            { status: 401, headers: responseHeaders }
          );
        }
        return NextResponse.json(
          {
            error: "TOKEN_EXPIRED",
            message:
              "La credencial de sincronización del dispositivo expiró por inactividad. Ingresa tu correo y PIN para renovarla sin perder tus ventas pendientes.",
          },
          { status: 401, headers: responseHeaders }
        );
      }

      return NextResponse.json(
        { error: "No autorizado. Token de sincronización inválido o ausente." },
        { status: 401, headers: responseHeaders }
      );
    }

    // Rate Limiting (Sliding Window: 30 req/min por usuario/empresa con Circuit Breaker)
    if (!isTestBypass) {
      const rateLimitKey = syncPayload?.user_id || empresaId;
      const rateLimitResponse = await checkRateLimit("push", rateLimitKey, responseHeaders);
      if (rateLimitResponse) {
        return rateLimitResponse;
      }
    }

    // 2. Consulta y validación de la Empresa (tokenVersion y Suscripción SaaS)
    const empresa = await db.empresa.findUnique({
      where: { id: empresaId },
      select: {
        id: true,
        tokenVersion: true,
        plan: true,
        subscriptionStatus: true,
        trialEndsAt: true,
        gracePeriodEndsAt: true,
        stripeSubscriptionId: true,
      },
    });

    if (!empresa) {
      return NextResponse.json(
        { error: "Empresa no encontrada" },
        { status: 404, headers: responseHeaders }
      );
    }

    // 3. Validar tokenVersion contra la BD si vino por token POS
    if (syncPayload && syncPayload.tokenVersion !== empresa.tokenVersion) {
      return NextResponse.json(
        {
          error: "TOKEN_REVOKED",
          message:
            "El token del dispositivo ha sido revocado o la sesión fue reiniciada. Por favor vuelva a vincular el terminal.",
        },
        { status: 401, headers: responseHeaders }
      );
    }

    // 3.5 Renovación deslizante (Rolling Refresh): si quedan < 15 días, emitir token fresco
    if (syncPayload && shouldRefreshToken) {
      const renewedToken = signPosSyncToken({
        empresa_id: empresa.id,
        user_id: syncPayload.user_id,
        role: syncPayload.role,
        tokenVersion: empresa.tokenVersion,
      });
      responseHeaders.set("x-renewed-sync-token", renewedToken);
    }

    // 4. Validación de Suscripción SaaS
    const effectiveSub = getEffectiveSubscription(empresa);
    if (
      effectiveSub.effectiveStatus === SubscriptionStatus.PAST_DUE ||
      effectiveSub.effectiveStatus === SubscriptionStatus.UNPAID
    ) {
      return NextResponse.json(
        {
          error: "SUBSCRIPTION_SUSPENDED",
          message:
            "Tu suscripción ha vencido o se encuentra suspendida. Contacta al dueño de la cuenta para reactivar el servicio.",
        },
        { status: 402, headers: responseHeaders }
      );
    }

    const body = await req.json().catch(() => ({}));

    // 1. Valida body completo con Zod
    const parseResult = pushSyncSchema.safeParse(body);
    if (!parseResult.success) {
      return NextResponse.json(
        { error: "Estructura de payload inválida", details: parseResult.error.format() },
        { status: 400 }
      );
    }

    const { turnos, ventas, auditorias, gastos, auditoriasDinamicas } = parseResult.data;

    // Aislamiento Multi-Tenant: Validar sucursales y usuarios contra el empresaId
    const sucursalIds = new Set<string>();
    for (const t of turnos) if (t.sucursal_id) sucursalIds.add(t.sucursal_id);
    for (const v of ventas) if (v.sucursal_id) sucursalIds.add(v.sucursal_id);
    for (const g of gastos) if (g.sucursal_id) sucursalIds.add(g.sucursal_id);
    for (const a of auditorias) {
      const sid = a.sucursal_id || a.branchId;
      if (sid) sucursalIds.add(sid);
    }
    for (const da of auditoriasDinamicas) if (da.sucursal_id) sucursalIds.add(da.sucursal_id);

    if (sucursalIds.size > 0) {
      const validSucursales = await db.sucursal.findMany({
        where: {
          id: { in: Array.from(sucursalIds) },
          empresa_id: empresaId
        },
        select: { id: true }
      });
      const validIds = new Set(validSucursales.map(s => s.id));
      for (const id of sucursalIds) {
        if (!validIds.has(id)) {
          return NextResponse.json(
            { error: `La sucursal ${id} no pertenece a la empresa proporcionada.` },
            { status: 403 }
          );
        }
      }
    }

    const userIds = new Set<string>();
    for (const t of turnos) if (t.usuario_id) userIds.add(t.usuario_id);
    for (const a of auditorias) {
      const uid = a.usuario_id || a.userId;
      if (uid) userIds.add(uid);
    }
    for (const da of auditoriasDinamicas) {
      if (da.iniciadaPorId) userIds.add(da.iniciadaPorId);
      if (da.finalizadaPorId) userIds.add(da.finalizadaPorId);
      if (da.contadoPorId) userIds.add(da.contadoPorId);
    }

    if (userIds.size > 0) {
      const validUsers = await db.user.findMany({
        where: {
          id: { in: Array.from(userIds) },
          empresa_id: empresaId
        },
        select: { id: true }
      });
      const validIds = new Set(validUsers.map(u => u.id));
      for (const id of userIds) {
        if (!validIds.has(id)) {
          return NextResponse.json(
            { error: `El usuario ${id} no pertenece a la empresa proporcionada.` },
            { status: 403 }
          );
        }
      }
    }

    const procesados = {
      turnos: [] as string[],
      ventas: [] as string[],
      auditorias: [] as string[],
      gastos: [] as string[],
      auditoriasDinamicas: [] as string[]
    };

    // 2. Transaccionalidad: Implementa un db.$transaction de Prisma. Todo el lote debe procesarse de forma atómica.
    await db.$transaction(async (tx) => {
      // Lock transaccional por tenant en PostgreSQL para serializar lotes concurrentes de la misma empresa.
      // Evita condiciones de carrera check-then-insert (P2002 en Venta.id) y dobles descuentos delta de inventario
      // cuando el POS y su Service Worker disparan dos peticiones simultáneas. El lock se libera automáticamente en COMMIT/ROLLBACK.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${empresaId}))`;

      // 2.1 Para turnos: Realiza un upsert usando el UUID.
      for (const turno of turnos) {
        await tx.turno.upsert({
          where: { id: turno.id },
          create: {
            id: turno.id,
            usuario_id: turno.usuario_id,
            sucursal_id: turno.sucursal_id,
            estado: turno.estado === "ABIERTO" ? EstadoTurno.ABIERTO : EstadoTurno.CERRADO,
            monto_inicial: turno.monto_inicial,
            monto_final: turno.monto_final || null,
            total_ventas: turno.total_ventas,
            fecha_apertura: new Date(turno.fecha_apertura),
            fecha_cierre: turno.fecha_cierre ? new Date(turno.fecha_cierre) : null,
          },
          update: {
            estado: turno.estado === "ABIERTO" ? EstadoTurno.ABIERTO : EstadoTurno.CERRADO,
            monto_final: turno.monto_final || null,
            total_ventas: turno.total_ventas,
            fecha_cierre: turno.fecha_cierre ? new Date(turno.fecha_cierre) : null,
          }
        });
        procesados.turnos.push(turno.id);
      }

      // 2.2 Para auditorias: Realiza un upsert usando el UUID.
      for (const auditoria of auditorias) {
        const turno_id = auditoria.turno_id || auditoria.shiftId;
        const usuario_id = auditoria.usuario_id || auditoria.userId;
        const sucursal_id = auditoria.sucursal_id || auditoria.branchId;

        if (!turno_id || !usuario_id || !sucursal_id) {
            throw new Error(`Referencia de auditoria incompleta: ${auditoria.id}`);
        }

        await tx.inventoryAudit.upsert({
          where: { id: auditoria.id },
          create: {
            id: auditoria.id,
            turno_id: turno_id,
            usuario_id: usuario_id,
            sucursal_id: sucursal_id,
            createdAt: new Date(auditoria.createdAt),
            items: {
              create: auditoria.items.map(item => ({
                productId: item.productId,
                expectedStock: item.expectedStock,
                countedStock: item.countedStock,
                discrepancy: item.discrepancy,
                reason: item.reason || null,
                comments: item.comments || null
              }))
            }
          },
          update: {
            // Upsert Idempotencia: asumimos que las auditorías no modifican items aquí si ya existen.
          }
        });
        procesados.auditorias.push(auditoria.id);
      }

      // 2.2.5 Zero-Trust: Recálculo de precios antes de insertar ventas nuevas
      // Estrategia: una sola query precarga todos los productos del lote para O(1) lookup por ítem
      const allProductIds = new Set<string>();
      for (const venta of ventas) {
        for (const detalle of venta.detalles) {
          allProductIds.add(detalle.producto_id);
        }
      }
      // Una sola query: precargar catálogo oficial dentro del tenant
      const catalogProducts = await tx.producto.findMany({
        where: {
          id: { in: Array.from(allProductIds) },
          empresa_id: empresaId,
        },
        select: {
          id: true,
          precio_publico: true,
          precio_mayoreo: true,
          min_cantidad_mayoreo: true,
          parent_id: true,
        }
      });
      const productMap = new Map(catalogProducts.map(p => [p.id, p]));
      // Validar cada venta nueva contra el catálogo oficial
      for (const venta of ventas) {
        // Solo validar ventas nuevas (las existentes ya fueron aceptadas previamente)
        const existingSaleCheck = await tx.venta.findUnique({
          where: { id: venta.id },
          select: { id: true }
        });
        if (existingSaleCheck) continue; // Ya existe: skip validación
        if (venta.estado === 'CANCELADA') continue; // Ventas canceladas no tienen total real que validar
        // Paso 1: Calcular familyQuantity por familia de variantes (mirror de useCart.ts)
        const familyQtyMap = new Map<string, number>();
        for (const detalle of venta.detalles) {
          const prod = productMap.get(detalle.producto_id);
          const familyKey = prod?.parent_id ?? detalle.producto_id;
          familyQtyMap.set(familyKey, (familyQtyMap.get(familyKey) ?? 0) + detalle.cantidad);
        }
        // Paso 2: Calcular serverTotal replicando exactamente la lógica de useCart.ts
        let serverTotal = 0;
        for (const detalle of venta.detalles) {
          const prod = productMap.get(detalle.producto_id);
          if (!prod) {
            // Producto no encontrado en el catálogo del tenant → posible inyección cross-tenant
            throw Object.assign(
              new Error(`Producto ${detalle.producto_id} no existe en el catálogo de esta empresa.`),
              { statusCode: 422 }
            );
          }
          const familyKey = prod.parent_id ?? detalle.producto_id;
          const familyQty = familyQtyMap.get(familyKey) ?? 0;
          const hasMayoreo =
            prod.min_cantidad_mayoreo !== null &&
            prod.precio_mayoreo !== null &&
            familyQty >= prod.min_cantidad_mayoreo;
          const basePrice = hasMayoreo ? Number(prod.precio_mayoreo!) : Number(prod.precio_publico);
          const subtotalItem = roundCustom(basePrice * detalle.cantidad);
          const descuento = detalle.descuento_manual ?? 0;
          // Validar que el descuento manual no supere el subtotal del ítem
          if (descuento > subtotalItem) {
            throw Object.assign(
              new Error(
                `Venta ${venta.id}: descuento_manual ($${descuento}) supera el subtotal del ítem ($${subtotalItem}) para producto ${detalle.producto_id}.`
              ),
              { statusCode: 422 }
            );
          }
          serverTotal += Math.max(0, subtotalItem - descuento);
        }
        // Paso 3: Comparar total del cliente vs total recalculado (tolerancia ±$0.01)
        const clientTotal = Number(venta.total);
        if (Math.abs(clientTotal - serverTotal) > 0.01) {
          throw Object.assign(
            new Error(
              `Venta ${venta.id}: total del cliente ($${clientTotal}) no coincide con recálculo del servidor ($${serverTotal.toFixed(2)}). Posible manipulación de precio.`
            ),
            { statusCode: 422 }
          );
        }
      }

      // 2.3 Para ventas: Upsert. Si es create, usa creación anidada para insertar detalles. 
      // Si es update, asume que la venta ya existe y no modifiques detalles.
      for (const venta of ventas) {
        // Checar si la venta existe
        const existingSale = await tx.venta.findUnique({
          where: { id: venta.id },
          select: { id: true }
        });

        if (existingSale) {
          // Si es update, asume que la venta ya existe y NO modifiques detalles
          await tx.venta.update({
             where: { id: venta.id },
             data: {
               estado: venta.estado === 'COMPLETADA' ? EstadoVenta.COMPLETADA : EstadoVenta.CANCELADA,
               sync_status: SyncStatus.SYNCED
             }
          });
        } else {
          // Solución Delta (Inventario): decrementa stock central sin sobrescribir con cálculos locales
          if (venta.estado === 'COMPLETADA') {
            for (const detalle of venta.detalles) {
               await tx.inventario_Sucursal.upsert({
                 where: {
                   sucursal_id_producto_id: {
                     sucursal_id: venta.sucursal_id,
                     producto_id: detalle.producto_id
                   }
                 },
                 update: {
                   cantidad: {
                     decrement: detalle.cantidad
                   }
                 },
                 create: {
                   sucursal_id: venta.sucursal_id,
                   producto_id: detalle.producto_id,
                   cantidad: -detalle.cantidad
                 }
               });
            }
          }

          // Si es create, usa creación anidada para insertar detalles al mismo tiempo
          await tx.venta.create({
            data: {
              id: venta.id,
              turno_id: venta.turno_id,
              sucursal_id: venta.sucursal_id,
              total: venta.total,
              estado: venta.estado === 'COMPLETADA' ? EstadoVenta.COMPLETADA : EstadoVenta.CANCELADA,
              sync_status: SyncStatus.SYNCED,
              fecha: new Date(venta.fecha),
              detalles: {
                create: venta.detalles.map(d => ({
                  producto_id: d.producto_id,
                  cantidad: d.cantidad,
                  precio_unitario_historico: d.precio_unitario_historico,
                  descuento_manual: d.descuento_manual,
                  nota_descuento: d.nota_descuento
                }))
              }
            }
          });

          // Reconciliación Retroactiva Idempotente de Auditorías Dinámicas (Hard Cutoff 72h)
          if (venta.estado === 'COMPLETADA') {
            const saleDate = new Date(venta.fecha);
            const seventyTwoHoursAgo = new Date(Date.now() - 72 * 60 * 60 * 1000);
            const saleProductIds = venta.detalles.map(d => d.producto_id);

            // Buscar items de auditorías que intersecten con la fecha de la venta y pertenezcan a la sucursal
            const targetAuditItems = await tx.dynamicAuditItem.findMany({
              where: {
                productId: { in: saleProductIds },
                countedQuantity: { not: null },
                countedAt: { gte: saleDate },
                audit: {
                  sucursalId: venta.sucursal_id,
                  isApplied: false,
                  status: { not: 'CANCELED' },
                  startedAt: {
                    gte: seventyTwoHoursAgo,
                    lte: saleDate
                  }
                }
              },
              include: {
                audit: true
              }
            });

            // Obtener el usuario_id del turno de la venta para los logs de trazabilidad
            const turnoVenta = await tx.turno.findUnique({
              where: { id: venta.turno_id },
              select: { usuario_id: true }
            });
            const fallbackUserId = turnoVenta?.usuario_id;

            for (const item of targetAuditItems) {
              if (item.countedQuantity === null || !item.countedAt) continue;

              // Recalcular soldQty vía tx.detalle_Venta.aggregate fresco
              const salesAggregate = await tx.detalle_Venta.aggregate({
                _sum: { cantidad: true },
                where: {
                  producto_id: item.productId,
                  venta: {
                    sucursal_id: item.audit.sucursalId,
                    fecha: {
                      gte: item.audit.startedAt,
                      lte: item.countedAt
                    },
                    estado: 'COMPLETADA'
                  }
                }
              });

              const freshSoldQty = salesAggregate._sum.cantidad || 0;
              const newExpectedAtCount = item.initialStock - freshSoldQty;
              const newDifference = item.countedQuantity - newExpectedAtCount;
              const oldDifference = item.difference;

              // Actualizar el item con los nuevos valores recalculados
              await tx.dynamicAuditItem.update({
                where: { id: item.id },
                data: {
                  expectedAtCount: newExpectedAtCount,
                  difference: newDifference
                }
              });

              // Trazabilidad estricta: Si la auditoría está CLOSED y la discrepancia cambia, registrar log en MovimientoInventario
              if (item.audit.status === 'CLOSED' && oldDifference !== null && oldDifference !== newDifference) {
                if (fallbackUserId) {
                  await tx.movimientoInventario.create({
                    data: {
                      id: crypto.randomUUID(),
                      producto_id: item.productId,
                      sucursal_id: item.audit.sucursalId,
                      cantidad: newDifference - oldDifference,
                      tipo: 'AJUSTE',
                      motivo: `Reconciliación retroactiva por venta tardía ${venta.id}. Discrepancia previa: ${oldDifference}, nueva discrepancia: ${newDifference}`,
                      usuario_id: fallbackUserId,
                      referencia_id: item.audit.id
                    }
                  });
                }
              }
            }
          }
        }
        procesados.ventas.push(venta.id);
      }

      // 2.4 Para gastos: Upsert.
      for (const gasto of gastos) {
        await tx.gasto.upsert({
          where: { id: gasto.id },
          create: {
            id: gasto.id,
            turno_id: gasto.turno_id,
            sucursal_id: gasto.sucursal_id,
            categoria: gasto.categoria as GastoCategoria,
            monto: gasto.monto,
            descripcion: gasto.descripcion,
            fecha: new Date(gasto.fecha),
            proveedor_id: gasto.proveedor_id || null,
            sync_status: SyncStatus.SYNCED
          },
          update: {
            monto: gasto.monto,
            descripcion: gasto.descripcion,
            sync_status: SyncStatus.SYNCED
          }
        });
        procesados.gastos.push(gasto.id);
      }

            // 2.5 Para auditorías dinámicas: Reconciliación
      for (const da of auditoriasDinamicas) {
        // En este flujo offline-first directo, el POS es quien inicializa la auditoría
        // Revisamos si la auditoría enviada por el POS ya existe en la DB central
        let dbAudit = await tx.dynamicAudit.findUnique({
          where: { id: da.id },
          include: { items: true }
        });

        // Si la auditoría fue cancelada en servidor (ej. limpieza de mantenimiento), ignoramos cambios tardíos
        // pero enviamos ACK para liberar la cola offline del POS.
        if (dbAudit && dbAudit.status === 'CANCELED') {
          procesados.auditoriasDinamicas.push(da.id);
          continue;
        }

        // Si la auditoria no existe, la creamos
        if (!dbAudit) {
          dbAudit = await tx.dynamicAudit.create({
            data: {
              id: da.id, // Forzamos el uso del UUID que genero el POS para mantener sincronia
              sucursalId: da.sucursal_id,
              status: da.finishedAt ? 'CLOSED' : 'OPEN',
              startedAt: new Date(da.startedAt), // Usamos el tiempo exacto en que POS la inicio
              finishedAt: da.finishedAt ? new Date(da.finishedAt) : null,
              iniciadaPorId: da.iniciadaPorId || null,
              finalizadaPorId: da.finalizadaPorId || null,
            },
            include: { items: true }
          });
        } else {
          // Actualizar con datos más recientes si los hay
          const dataToUpdate: any = {};
          if (da.finishedAt && !dbAudit.finishedAt) {
            dataToUpdate.status = 'CLOSED';
            dataToUpdate.finishedAt = new Date(da.finishedAt);
          }
          if (da.finalizadaPorId && !dbAudit.finalizadaPorId) dataToUpdate.finalizadaPorId = da.finalizadaPorId;
          if (da.iniciadaPorId && !dbAudit.iniciadaPorId) dataToUpdate.iniciadaPorId = da.iniciadaPorId;

          if (Object.keys(dataToUpdate).length > 0) {
            dbAudit = await tx.dynamicAudit.update({
              where: { id: da.id },
              data: dataToUpdate,
              include: { items: true }
            });
          }
        }

        // Si la auditoria no tiene items (es nueva o se quedó a medias en un sync anterior), hacemos el Snapshot
        if (dbAudit && dbAudit.items.length === 0) {
          // Snapshot del inventario actual en el servidor al momento de recibir la primera sync (excluyendo productos padre)
          const branchInventory = await tx.inventario_Sucursal.findMany({
            where: { 
              sucursal_id: dbAudit.sucursalId,
              producto: {
                OR: [
                  { parent_id: { not: null } },
                  { parent_id: null, variants: { none: {} } }
                ]
              }
            },
            select: { producto_id: true, cantidad: true }
          });

          if (branchInventory.length > 0) {
            // Conseguir cantidades vendidas desde startedAt hasta AHORA
            const salesSinceStart = await tx.detalle_Venta.groupBy({
              by: ['producto_id'],
              _sum: { cantidad: true },
              where: {
                venta: {
                  sucursal_id: dbAudit.sucursalId,
                  fecha: { gte: dbAudit.startedAt },
                  estado: 'COMPLETADA'
                }
              }
            });
            const soldMap = new Map(salesSinceStart.map(s => [s.producto_id, s._sum.cantidad || 0]));

            await tx.dynamicAuditItem.createMany({
              data: branchInventory.map(item => {
                const sold = soldMap.get(item.producto_id) || 0;
                return {
                  id: crypto.randomUUID(), // id para prisma
                  auditId: dbAudit!.id,
                  productId: item.producto_id,
                  initialStock: reconstructInitialStock(item.cantidad, sold)
                };
              })
            });
            
            // Recargar con los items recien creados para que el procesamiento de conteos funcione
            dbAudit = await tx.dynamicAudit.findUnique({
              where: { id: da.id },
              include: { items: true }
            }) || dbAudit;
          }
        }

        if (dbAudit && dbAudit.items.length > 0) {
          for (const item of da.items) {
            // Solo procesamos si el POS mandó un conteo real (no nulo)
            if (item.countedQuantity === null || !item.countedAt) continue;

            const dbItem = dbAudit.items.find(i => i.productId === item.productId);
            // Si el POS manda un item que ni existia en el snapshot
            if (!dbItem) continue; 

            const newCountedAt = new Date(item.countedAt);
            
            // Idempotencia: Solo actualizamos si es un conteo más reciente o si no había sido procesado
            if (!dbItem.countedAt || newCountedAt.getTime() > dbItem.countedAt.getTime()) {
              
              // Paso A: Sumar ventas desde que inició la auditoría (startedAt) hasta que se contó el producto
              const sales = await tx.detalle_Venta.aggregate({
                _sum: { cantidad: true },
                where: {
                  producto_id: item.productId,
                  venta: {
                    sucursal_id: dbAudit.sucursalId,
                    fecha: {
                      gte: dbAudit.startedAt,
                      lte: newCountedAt
                    },
                    estado: 'COMPLETADA'
                  }
                }
              });

              const soldQty = sales._sum.cantidad || 0;
              
              const metrics = computeDynamicAuditItemMetrics({
                initialStock: dbItem.initialStock,
                countedQuantity: item.countedQuantity,
                soldInWindow: soldQty
              });

              // Actualizar el Item de Auditoría
              await tx.dynamicAuditItem.update({
                where: { id: dbItem.id },
                data: {
                  countedQuantity: item.countedQuantity,
                  countedAt: newCountedAt,
                  expectedAtCount: metrics.expectedAtCount,
                  difference: metrics.difference,
                  contadoPorId: da.contadoPorId || null
                }
              });
            }
          }

          // Validamos nuevamente consultando la DB para checar el progreso (si todos los items del snapshot ya tienen contado)
          if (dbAudit.status !== 'CLOSED') {
             const currentAuditItems = await tx.dynamicAuditItem.findMany({ where: { auditId: dbAudit.id } });
             if (currentAuditItems.length > 0 && currentAuditItems.every(i => i.countedQuantity !== null)) {
               await tx.dynamicAudit.update({
                 where: { id: dbAudit.id },
                 data: { status: 'CLOSED' }
               });
             }
          }
        }

        
        // Marcamos la auditoria local del POS como procesada independiente de si existía en backend.
        // Eso permite liberar la cola offline.
        procesados.auditoriasDinamicas.push(da.id);
        
        // Revalidar caché del dashboard de administración
        revalidatePath("/dashboard/audits");
        revalidatePath(`/dashboard/audits/${da.id}`);
      }

    });

    // 3. Respuesta: Devuelve un HTTP 200 con { success: true, procesados: {...} }
    return NextResponse.json({
      success: true,
      procesados
    } satisfies PushSyncResponse, { status: 200, headers: responseHeaders });

  } catch (error) {
    if (error instanceof Error && error.message.includes("Record to update not found")) {
      return NextResponse.json(
        { error: "Transacción abortada: Inconsistencia referencial (por ej. Inventario no encontrado)", details: error.message },
        { status: 409, headers: responseHeaders }
      );
    }

    // Zero-Trust: precio manipulado o descuento inválido
    if (error instanceof Error && (error as any).statusCode === 422) {
      return NextResponse.json(
        { error: "Validación de precio fallida", details: error.message },
        { status: 422, headers: responseHeaders }
      );
    }

    console.error("Error in POST /api/pos/sync/push:", error);
    return NextResponse.json(
      { error: String(error) },
      { status: 500, headers: responseHeaders }
    );
  }
}
