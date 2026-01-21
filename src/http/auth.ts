import jwt from "jsonwebtoken";
import { Method, ResourceAuth } from "../types.js";
import { JwtPayload } from "../types.js";

export function extractBearerToken(headers: Record<string, any>): string | null {
    const raw = headers.authorization ?? headers.Authorization;
    if (!raw) return null;
    const v = Array.isArray(raw) ? raw[0] : String(raw);
    return v.startsWith("Bearer ") ? v.slice(7).trim() : null;
}

export function verifyJwt(token: string, secret: string): JwtPayload | null {
    try {
        return jwt.verify(token, secret) as JwtPayload;
    } catch {
        return null;
    }
}

export function signJwt(payload: JwtPayload, secret: string, expiresIn: number) {
    return jwt.sign(payload, secret, { expiresIn });
}

export function isAllowed(opts: {
    auth?: ResourceAuth;
    method: Method;
    user: JwtPayload | null;
    resourceItem?: any;
}): boolean {
    const { auth, method, user, resourceItem } = opts;

    // público
    if (auth?.public?.includes("*" as Method) || auth?.public?.includes(method)) return true;
    if (!user) return false;

    const roles = auth?.roles || {};
    for (const role of user.roles ?? []) {
        const rules = roles[role];
        if (!rules) continue;
        if (rules.includes("*")) return true;
        if (rules.includes(method)) return true;

        const ownTag = `${method}?own`;
        if (rules.includes(ownTag)) {
            const ownerField = auth?.ownerField;
            if (!ownerField) return false;
            const owner = resourceItem?.[ownerField];
            return owner != null && String(owner) === String(user.sub);
        }
    }
    return false;
}
