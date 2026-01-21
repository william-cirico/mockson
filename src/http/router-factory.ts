import { Express } from "express";
import { DatabaseData, JwtPayload, Method, ResourceAuth, ResourceBox } from "../types";
import { applyFilters, applyPagination, applySort, parseListQuery } from "./query";
import { extractBearerToken, isAllowed, verifyJwt } from "./auth";

export class RouterFactory {
    constructor(
        private app: Express,
        private dbOps: { getSnapshot: () => DatabaseData; save: () => Promise<void> },
    ) { }

    register() {
        const collections = Object.keys(this.dbOps.getSnapshot());
        for (const coll of collections) {
            this.registerCollection(coll);
        }

        // índice com as coleções
        this.app.get("/", (req, res) => res.json({ collections }));
    }

    private registerCollection(collection: string) {
        const base = `/${collection}`;
        const box = this.getBox(collection);
        const rows = box.$data;
        const auth = box.$auth;

        // LIST
        this.app.get(base, (req, res) => {
            // TODO: Implement authentication
            const { page, limit, sortFields, orders, filters } = parseListQuery(req.query);
            let result = applyFilters(rows as any[], filters);
            result = applySort(result, sortFields, orders);
            const { data, meta } = applyPagination(result, page, limit);
            res.json({ data, ...meta });
        });

        // READ
        this.app.get(`${base}/:id`, (req, res) => {
            // TODO: Implement authentication            
            const item = rows.find((r: any) => String(r.id) === String(req.params.id));
            if (!item) return res.status(404).json({ error: "Not found" });

            res.json(item);
        });

        // POST
        this.app.post(base, async (req, res) => {
            const id = (req.body?.id ?? crypto.randomUUID()) as string | number;
            const record = { id, ...(req.body ?? {}) };
            rows.push(record);
            await this.dbOps.save();
            res.status(201).json(record);
        });

        // PUT
        this.app.put(`${base}/:id`, async (req, res) => {
            // TODO: Implement authentication   
            const idx = rows.findIndex((r: any) => String(r.id) === String(req.params.id));
            if (idx === -1) return res.status(404).json({ error: "Not found" });

            rows[idx] = { id: rows[idx].id, ...(req.body ?? {}) };
            await this.dbOps.save();
            res.json(rows[idx]);
        });

        // PATCH
        this.app.patch(`${base}/:id`, async (req, res) => {
            const idx = rows.findIndex((r: any) => String(r.id) === String(req.params.id));
            if (idx === -1) return res.status(404).json({ error: "Not found" });

            rows[idx] = { ...(rows[idx] as any), ...(req.body ?? {}) };
            await this.dbOps.save();
            res.json(rows[idx]);
        });

        // DELETE
        this.app.delete(`${base}/:id`, async (req, res) => {
            // TODO: Implement authentication

            const idx = rows.findIndex((r: any) => String(r.id) === String(req.params.id));
            if (idx === -1) return res.status(404).json({ error: "Not found" });

            const [removed] = rows.splice(idx, 1);
            await this.dbOps.save();
            res.json(removed);
        });
    }

    private getBox(collection: string): ResourceBox {
        const raw = (this.dbOps.getSnapshot() as any)[collection];
        return raw as ResourceBox;
    }

    private userOf(req: Request, jwtSecret: string): JwtPayload | null {
        const token = extractBearerToken(req.headers as any);
        if (!token) return null;
        return verifyJwt(token, jwtSecret);
    }

    private guard(auth: ResourceAuth | undefined, method: Method, req: Request, item?: any): boolean {
        const user = this.userOf(req);
        return isAllowed({ auth, method, user, resourceItem: item });
    }

}