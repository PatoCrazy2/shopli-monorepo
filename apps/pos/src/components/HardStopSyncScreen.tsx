import { useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Loader2, AlertTriangle, WifiOff, CheckCircle2, KeyRound, Mail, Lock } from 'lucide-react';
import { db } from '../lib/db';
import { pushToCloud } from '../lib/sync';
import { refreshPosSyncToken, useAuth } from '../contexts/AuthContext';
import { TurnstileWidget } from './TurnstileWidget';

function formatSyncError(reason?: string, statusCode?: number): { message: string; isOffline: boolean } {
    if (!reason || reason === 'offline') {
        return {
            message: 'Sin conexión a internet. Conéctate a una red Wi-Fi o datos móviles e intenta de nuevo.',
            isOffline: true,
        };
    }
    if (reason === 'auth_expired') {
        return {
            message: 'La sesión del dispositivo expiró por inactividad. Ingresa tu correo y PIN para renovar y subir los datos.',
            isOffline: false,
        };
    }
    if (reason.startsWith('price_mismatch:')) {
        const detail = reason.replace('price_mismatch:', '').trim();
        return {
            message: `Conflicto de precios con el catálogo del servidor (HTTP 422): ${detail}`,
            isOffline: false,
        };
    }
    if (reason === 'subscription_suspended') {
        return {
            message: 'La suscripción de la empresa se encuentra suspendida (HTTP 402).',
            isOffline: false,
        };
    }
    if (reason === 'token_revoked') {
        return {
            message: 'El acceso de este terminal fue revocado (HTTP 401).',
            isOffline: false,
        };
    }
    const prefix = statusCode ? `Error del servidor (HTTP ${statusCode}): ` : 'Error de sincronización: ';
    return {
        message: `${prefix}${reason}`,
        isOffline: false,
    };
}

export function HardStopSyncScreen() {
    const { hasActiveShift } = useAuth();
    const [isSyncing, setIsSyncing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isOfflineError, setIsOfflineError] = useState(false);
    const [successMessage, setSuccessMessage] = useState<string | null>(null);

    // Estado para renovación inline de syncToken sin perder datos pendientes
    const [reauthEmail, setReauthEmail] = useState('');
    const [reauthPin, setReauthPin] = useState('');
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [turnstileResetKey, setTurnstileResetKey] = useState(0);
    const [isReauthing, setIsReauthing] = useState(false);

    // Observar todos los registros pendientes en Dexie
    const pendingSalesCount = useLiveQuery(() => db.sales.where('sync_status').equals('PENDING').count(), []) ?? 0;
    const pendingTurnosCount = useLiveQuery(() => db.turnos.where('sync_status').equals('PENDING').count(), []) ?? 0;
    const pendingAuditsCount = useLiveQuery(() => db.audits.where('sync_status').equals('PENDING').count(), []) ?? 0;
    const pendingGastosCount = useLiveQuery(() => db.gastos.where('sync_status').equals('PENDING').count(), []) ?? 0;
    const pendingDynamicAuditsCount = useLiveQuery(async () => {
        const [headers, items] = await Promise.all([
            db.dynamicAudits.where('sync_status').equals('PENDING').count(),
            db.dynamicAuditItems.where('sync_status').equals('PENDING').count(),
        ]);
        return headers + items;
    }, []) ?? 0;

    const isClosingShiftSync = useLiveQuery(async () => {
        const record = await db.meta.get('isClosingShiftSync');
        return Boolean(record?.value);
    }, []) ?? false;

    const isAuthExpired = useLiveQuery(async () => {
        const record = await db.meta.get('syncAuthExpired');
        return Boolean(record?.value);
    }, []) ?? false;

    const totalPending =
        pendingSalesCount +
        pendingTurnosCount +
        pendingAuditsCount +
        pendingGastosCount +
        pendingDynamicAuditsCount;

    // Mostrar SOLO cuando no hay turno activo, quedan datos pendientes locales y no estamos en la pantalla de cierre animado
    const shouldBlock = !hasActiveShift && totalPending > 0 && !isClosingShiftSync;

    const handleManualSync = async () => {
        setIsSyncing(true);
        setError(null);
        setIsOfflineError(false);
        setSuccessMessage(null);

        try {
            const result = await pushToCloud();
            if (result.success) {
                setSuccessMessage('Datos sincronizados correctamente');
                setTimeout(() => {
                    setSuccessMessage(null);
                }, 3000);
            } else {
                const formatted = formatSyncError(result.reason, result.statusCode);
                setError(formatted.message);
                setIsOfflineError(formatted.isOffline);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Fallo de conexión al intentar sincronizar.');
            setIsOfflineError(false);
        } finally {
            setIsSyncing(false);
        }
    };

    const handleInlineReauth = async (e: FormEvent) => {
        e.preventDefault();
        if (!reauthEmail || reauthPin.length !== 6) return;

        setIsReauthing(true);
        setError(null);
        setIsOfflineError(false);

        try {
            const authRes = await refreshPosSyncToken(reauthEmail, reauthPin, turnstileToken);
            if (!authRes.success) {
                setError(authRes.error || 'No se pudo renovar la sesión.');
                setTurnstileResetKey((prev) => prev + 1);
                return;
            }

            // Token renovado sin borrar pendientes: intentar subir inmediatamente
            const pushRes = await pushToCloud();
            if (pushRes.success) {
                setSuccessMessage('Sesión renovada y datos sincronizados');
                setReauthPin('');
            } else {
                const formatted = formatSyncError(pushRes.reason, pushRes.statusCode);
                setError(formatted.message);
                setIsOfflineError(formatted.isOffline);
            }
        } finally {
            setIsReauthing(false);
        }
    };

    if (!shouldBlock) return null;

    return (
        <div className="fixed inset-0 z-[99999] bg-zinc-950 flex flex-col items-center justify-center p-6 text-white text-center font-sans overflow-y-auto">
            {(error || successMessage) && (
                <div className="mb-6 w-full max-w-lg">
                    {error && (
                        <div className="bg-red-50 text-red-900 border border-red-200 px-5 py-3.5 rounded-2xl shadow-lg flex items-start gap-3 text-left">
                            {isOfflineError ? (
                                <WifiOff className="w-5 h-5 shrink-0 text-red-600 mt-0.5" />
                            ) : (
                                <AlertTriangle className="w-5 h-5 shrink-0 text-red-600 mt-0.5" />
                            )}
                            <span className="font-semibold text-sm leading-snug">{error}</span>
                        </div>
                    )}
                    {successMessage && (
                        <div className="bg-emerald-50 text-emerald-900 border border-emerald-200 px-5 py-3.5 rounded-2xl shadow-lg flex items-center gap-3 text-left">
                            <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-600" />
                            <span className="font-semibold text-sm">{successMessage}</span>
                        </div>
                    )}
                </div>
            )}

            <div className="max-w-lg w-full bg-zinc-900 border border-zinc-800 rounded-3xl p-8 sm:p-10 shadow-2xl">
                <div className="w-20 h-20 bg-amber-500/10 rounded-full flex items-center justify-center mx-auto mb-6 border-2 border-amber-500/20">
                    {isAuthExpired ? (
                        <KeyRound className="w-9 h-9 text-amber-400" />
                    ) : (
                        <AlertTriangle className="w-9 h-9 text-amber-400" />
                    )}
                </div>

                <h1 className="text-2xl sm:text-3xl font-black mb-3 tracking-tight">
                    {isAuthExpired ? 'Sesión de Sincronización Expirada' : 'Sincronización Pendiente'}
                </h1>

                <p className="text-zinc-400 text-sm sm:text-base mb-6 leading-relaxed">
                    {isAuthExpired ? (
                        <>
                            Hay <strong className="text-white">{totalPending} registro(s)</strong> guardados localmente, pero la credencial del dispositivo caducó por inactividad. Renueva tu sesión aquí sin perder ningún dato.
                        </>
                    ) : (
                        <>
                            El turno cerró localmente y hay <strong className="text-white">{totalPending} registro(s)</strong> pendientes de enviar al servidor central.
                        </>
                    )}
                </p>

                <div className="p-4 bg-zinc-800/50 rounded-2xl border border-zinc-800 mb-6 flex flex-col gap-2 text-sm text-left font-medium text-zinc-300">
                    <div className="flex justify-between"><span>Ventas pendientes:</span> <span className="text-white tabular-nums">{pendingSalesCount}</span></div>
                    <div className="flex justify-between"><span>Auditorías de cierre:</span> <span className="text-white tabular-nums">{pendingAuditsCount}</span></div>
                    <div className="flex justify-between"><span>Auditorías dinámicas:</span> <span className="text-white tabular-nums">{pendingDynamicAuditsCount}</span></div>
                    <div className="flex justify-between"><span>Gastos pendientes:</span> <span className="text-white tabular-nums">{pendingGastosCount}</span></div>
                    <div className="flex justify-between"><span>Turno pendiente:</span> <span className="text-white tabular-nums">{pendingTurnosCount}</span></div>
                </div>

                {isAuthExpired ? (
                    <form onSubmit={handleInlineReauth} className="space-y-3 text-left">
                        <div className="relative flex items-center">
                            <Mail className="w-4 h-4 text-zinc-400 absolute left-4 pointer-events-none" />
                            <input
                                type="email"
                                required
                                autoCapitalize="none"
                                autoCorrect="off"
                                autoComplete="email"
                                value={reauthEmail}
                                onChange={(e) => setReauthEmail(e.target.value)}
                                placeholder="Correo de cajero o encargado"
                                className="w-full h-12 pl-11 pr-4 rounded-xl bg-zinc-950 border border-zinc-700 text-white text-sm placeholder:text-zinc-500 focus:outline-none focus:border-white"
                            />
                        </div>
                        <div className="relative flex items-center">
                            <Lock className="w-4 h-4 text-zinc-400 absolute left-4 pointer-events-none" />
                            <input
                                type="password"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                maxLength={6}
                                required
                                value={reauthPin}
                                onChange={(e) => setReauthPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                placeholder="PIN de 6 dígitos"
                                className="w-full h-12 pl-11 pr-4 rounded-xl bg-zinc-950 border border-zinc-700 text-white text-sm tracking-[0.25em] placeholder:tracking-normal placeholder:text-zinc-500 focus:outline-none focus:border-white"
                            />
                        </div>
                        <TurnstileWidget
                            onToken={setTurnstileToken}
                            resetKey={turnstileResetKey}
                            theme="dark"
                        />
                        <button
                            type="submit"
                            disabled={isReauthing || !reauthEmail || reauthPin.length !== 6}
                            className="w-full h-14 bg-white text-black font-extrabold text-base rounded-xl disabled:opacity-50 hover:bg-zinc-200 active:scale-[0.98] flex items-center justify-center cursor-pointer"
                        >
                            {isReauthing ? (
                                <>
                                    <Loader2 className="w-5 h-5 animate-spin mr-2" />
                                    Renovando y enviando...
                                </>
                            ) : (
                                'Renovar Sesión y Cargar Datos'
                            )}
                        </button>
                    </form>
                ) : (
                    <button
                        type="button"
                        onClick={handleManualSync}
                        disabled={isSyncing}
                        className="w-full h-14 bg-white text-black font-extrabold text-lg rounded-xl disabled:opacity-50 hover:bg-zinc-200 active:scale-[0.98] flex items-center justify-center cursor-pointer"
                    >
                        {isSyncing ? (
                            <>
                                <Loader2 className="w-5 h-5 animate-spin mr-3" />
                                Enviando datos...
                            </>
                        ) : (
                            'Cargar Datos'
                        )}
                    </button>
                )}
            </div>

            <p className="mt-6 text-zinc-500 text-sm font-medium max-w-sm">
                No puedes iniciar un nuevo turno hasta que estos datos sean sincronizados con el servidor.
            </p>
        </div>
    );
}
