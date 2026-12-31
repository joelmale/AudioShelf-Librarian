import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { readListenerCookie } from "./listenerSessions.js";

export type Role = "viewer" | "curator" | "librarian" | "administrator";
export type RootSessionIdentity = { id: string; username: string };
export type RootSessionVerifier = (
  cookieHeader: string | undefined,
  options?: { force?: boolean },
) => Promise<RootSessionIdentity | null>;

let rootSessionVerifier: RootSessionVerifier | null = null;

export function setRootSessionVerifier(verifier: RootSessionVerifier | null): void {
  rootSessionVerifier = verifier;
}

export async function verifyRootSession(
  cookieHeader: string | undefined,
  options?: { force?: boolean },
): Promise<RootSessionIdentity | null> {
  if (!rootSessionVerifier || !readListenerCookie(cookieHeader)) return null;
  return rootSessionVerifier(cookieHeader, options);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function originMatchesHost(origin: string, host: string | undefined): boolean {
  if (!host) return false;
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') return false;
    const expected = new URL(`${parsedOrigin.protocol}//${host}`);
    if (expected.username || expected.password || expected.pathname !== '/' || expected.search || expected.hash) {
      return false;
    }
    return parsedOrigin.host.toLowerCase() === expected.host.toLowerCase();
  } catch {
    return false;
  }
}

export function isSameOriginOperatorRequest(req: Pick<Request, 'headers' | 'method' | 'get'>): boolean {
  const secFetchSite = req.get('sec-fetch-site')?.toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  const origin = req.get('origin');
  if (origin !== undefined && !originMatchesHost(origin, req.get('host'))) {
    return false;
  }
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (req.get('x-audioshelf-operator') !== '1') return false;
  }
  return true;
}

export function isSameOriginWebSocketUpgrade(headers: Record<string, string | string[] | undefined>): boolean {
  const secFetchSite = headerValue(headers['sec-fetch-site'])?.toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  const origin = headerValue(headers.origin);
  if (!origin) return false;
  return originMatchesHost(origin, headerValue(headers.host));
}
/**
 * Role ordering, exported so every authorization surface compares privilege the
 * same way. The MCP tool guard reuses this rather than redefining the ladder,
 * which would silently drift from the REST rules below.
 */
export const ROLE_RANK: Record<Role, number> = { viewer: 0, curator: 1, librarian: 2, administrator: 3 };
const rank = ROLE_RANK;

declare global {
  namespace Express { interface Request { principal?: { subject: string; role: Role; libraries: string[]; claims: JWTPayload } } }
}

export const listenerEnabled = process.env.ABS_LISTENER_ENABLED?.toLowerCase() === 'true';
const enabled = process.env.AUTH_ENABLED?.toLowerCase() === "true";
const issuer = process.env.OIDC_ISSUER?.replace(/\/$/, "");
const audience = process.env.OIDC_AUDIENCE;
const groupsClaim = process.env.OIDC_GROUPS_CLAIM || "groups";
const roleGroups: Record<Role, string> = {
  viewer: process.env.OIDC_VIEWER_GROUP || "audioshelf-viewer",
  curator: process.env.OIDC_CURATOR_GROUP || "audioshelf-curator",
  librarian: process.env.OIDC_LIBRARIAN_GROUP || "audioshelf-librarian",
  administrator: process.env.OIDC_ADMIN_GROUP || "audioshelf-admin",
};
if (enabled && (!issuer || !audience)) throw new Error("AUTH_ENABLED requires OIDC_ISSUER and OIDC_AUDIENCE");
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
async function getJwks(): Promise<ReturnType<typeof createRemoteJWKSet> | null> {
  if (!issuer) return null;
  if (jwks) return jwks;
  const configured = process.env.OIDC_JWKS_URI;
  if (configured) return (jwks = createRemoteJWKSet(new URL(configured)));
  // Bounded: this runs on the first authenticated request, so a hung identity
  // provider would otherwise stall every request that triggers discovery.
  const discovery = await fetch(`${issuer}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!discovery.ok) throw new Error('OIDC discovery failed');
  const metadata = await discovery.json() as { jwks_uri?: string };
  if (!metadata.jwks_uri) throw new Error('OIDC discovery did not provide jwks_uri');
  return (jwks = createRemoteJWKSet(new URL(metadata.jwks_uri)));
}

export function authEnabled(): boolean { return enabled; }

export async function verifyAccessToken(token: string) {
  if (!enabled) return { subject:'internal', role:'administrator' as Role, libraries:[], claims:{} as JWTPayload };
  if (!issuer || !audience) throw new Error('OIDC is not configured');
  const keySet=await getJwks(); if(!keySet)throw new Error('OIDC is not configured');
  const {payload}=await jwtVerify(token,keySet,{issuer,audience});
  const groups=Array.isArray(payload[groupsClaim])?payload[groupsClaim] as string[]:[];
  const role=(Object.keys(rank) as Role[]).filter(r=>groups.includes(roleGroups[r])).sort((a,b)=>rank[b]-rank[a])[0];
  if(!role||!payload.sub)throw new Error('AudioShelf access has not been assigned');
  const libraries=Array.isArray(payload.audioshelf_libraries)?payload.audioshelf_libraries.filter((v):v is string=>typeof v==='string'):[];
  return {subject:payload.sub,role,libraries,claims:payload};
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  // In listener mode the old surface includes global data and admin actions.
  // An ordinary ABS listener cookie is never authorization for it; only an
  // OIDC administrator or a verified ABS root operator session is permitted.
  if (req.method === 'POST' && req.baseUrl === '/api' && req.path === '/webhooks/abs') { next(); return; }
  if (listenerEnabled) {
    const token = req.headers?.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (enabled && token) {
      if (!issuer || !audience) { res.status(401).json({ error: "Authentication required" }); return; }
      try {
        req.principal = await verifyAccessToken(token);
        if (req.principal.role !== 'administrator') { res.sendStatus(403); return; }
        next();
      } catch { res.status(401).json({ error: "Invalid or expired access token" }); }
      return;
    }
    const cookieHeader = req.headers?.cookie;
    if (readListenerCookie(cookieHeader) && rootSessionVerifier) {
      if (!isSameOriginOperatorRequest(req)) { res.sendStatus(403); return; }
      const rootUser = await verifyRootSession(cookieHeader);
      if (rootUser) {
        req.principal = {
          subject: `abs-root:${rootUser.id}`,
          role: 'administrator',
          libraries: [],
          claims: { sub: `abs-root:${rootUser.id}`, preferred_username: rootUser.username },
        };
        next();
        return;
      }
    }
    if (!enabled) { res.sendStatus(403); return; }
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (!enabled) { req.principal = { subject: "internal", role: "administrator", libraries: [], claims: {} }; next(); return; }
  const token = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token || !issuer || !audience) { res.status(401).json({ error: "Authentication required" }); return; }
  try {
    req.principal = await verifyAccessToken(token);
    next();
  } catch { res.status(401).json({ error: "Invalid or expired access token" }); }
}

export function requireRole(minimum: Role) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.principal || rank[req.principal.role] < rank[minimum]) { res.status(403).json({ error: "Insufficient permission" }); return; }
    next();
  };
}

export function authorizeApi(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/webhooks/abs') { next(); return; }
  let role: Role = 'viewer';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (req.path.startsWith('/system/settings') || req.path.includes('/encode') || req.path.includes('/admin')) role = 'administrator';
    else if (req.path.startsWith('/librarian') || req.path.includes('/sync')) role = 'librarian';
    else role = 'curator';
  }
  requireRole(role)(req,res,()=>{
    const requested=typeof req.query.libraryId==='string'?req.query.libraryId:typeof req.body?.libraryId==='string'?req.body.libraryId:undefined;
    if(requested && req.principal?.libraries.length && !req.principal.libraries.includes(requested)){res.status(403).json({error:'Library access denied'});return;}
    next();
  });
}
