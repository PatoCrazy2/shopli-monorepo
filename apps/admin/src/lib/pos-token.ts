import crypto from 'node:crypto';
import { Role } from '@shopli/db';

export interface PosTokenPayload {
  empresa_id: string;
  user_id: string;
  role: Role | string;
  tokenVersion: number;
  iat?: number;
  exp?: number;
}

export type PosTokenInspection =
  | { status: 'valid'; payload: PosTokenPayload; shouldRefresh: boolean }
  | { status: 'expired'; payload: PosTokenPayload }
  | { status: 'invalid'; payload: null };

export const POS_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 días
export const POS_TOKEN_REFRESH_THRESHOLD_SECONDS = 15 * 24 * 60 * 60; // Renovar cuando queden < 15 días

function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str: string): string {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf-8');
}

function getSyncJwtSecret(): string {
  const secret = process.env.SYNC_JWT_SECRET || process.env.POS_SYNC_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SYNC_JWT_SECRET is required in production');
    }
    return 'dev-fallback-sync-secret-32-characters-min!!';
  }
  return secret;
}

export function signPosSyncToken(
  payload: Omit<PosTokenPayload, 'iat' | 'exp'>,
  ttlSeconds = POS_TOKEN_TTL_SECONDS
): string {
  const secret = getSyncJwtSecret();
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: PosTokenPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const dataToSign = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(dataToSign)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${dataToSign}.${signature}`;
}

/**
 * Inspecciona un token JWT POS verificando su firma criptográfica primero,
 * y distinguiendo claramente entre un token válido, uno expirado por tiempo (TOKEN_EXPIRED)
 * y uno inválido/adulterado.
 */
export function inspectPosSyncToken(token: string): PosTokenInspection {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return { status: 'invalid', payload: null };
    const [encodedHeader, encodedPayload, signature] = parts;
    const secret = getSyncJwtSecret();
    const dataToSign = `${encodedHeader}.${encodedPayload}`;
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(dataToSign)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { status: 'invalid', payload: null };
    }
    const payloadStr = base64UrlDecode(encodedPayload);
    const payload: PosTokenPayload = JSON.parse(payloadStr);
    if (!payload.empresa_id || !payload.user_id || typeof payload.tokenVersion !== 'number') {
      return { status: 'invalid', payload: null };
    }
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      return { status: 'expired', payload };
    }
    const shouldRefresh = payload.exp
      ? payload.exp - now < POS_TOKEN_REFRESH_THRESHOLD_SECONDS
      : false;
    return { status: 'valid', payload, shouldRefresh };
  } catch {
    return { status: 'invalid', payload: null };
  }
}

export function verifyPosSyncToken(token: string): PosTokenPayload | null {
  const inspection = inspectPosSyncToken(token);
  return inspection.status === 'valid' ? inspection.payload : null;
}
